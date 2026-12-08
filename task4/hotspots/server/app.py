"""FastAPI app serving the AR web app, pipeline results and a re-run endpoint; the routes live in one module
per resource and are wired here."""
from __future__ import annotations

import dataclasses
import hmac
import importlib
import os
import threading
from pathlib import Path
from typing import Callable

from fastapi import APIRouter, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from ..config import Config
from .analytics import add_analytics_routes
from .deliverables import add_deliverables_routes
from .live import live_router
from .logs import logs_router
from .readings import add_readings_routes
from .runs import RunIndex, SiteHotspots, add_runs_routes
from .session_routes import add_session_routes
from .sites import add_site_routes

TASK_DIR = Path(__file__).resolve().parents[2]
_RUN_LOCK = threading.Lock()  # pyproj transformers are shared: one run at a time


class _NoStoreStatic(StaticFiles):
    async def get_response(self, path, scope):
        resp = await super().get_response(path, scope)
        resp.headers["Cache-Control"] = "no-store"
        return resp


class _RevalidateStatic(StaticFiles):
    """Files swapped in place (splat scenes, the web app on redeploy): cache, but revalidate (ETag -> 304)."""
    async def get_response(self, path, scope):
        resp = await super().get_response(path, scope)
        resp.headers["Cache-Control"] = "no-cache"
        return resp


def read_dotenv(path: Path) -> dict[str, str]:
    """Minimal KEY=VALUE parser (comments, blank lines, optional quotes)."""
    out: dict[str, str] = {}
    if not path.is_file():
        return out
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip().removeprefix("export ").strip()
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
            v = v[1:-1]
        out[k] = v
    return out


def client_key(name: str, dotenv_path: Path | None = None) -> str | None:
    """A browser-side key: env var, else dotenv_path (default task4/.env, then the repo-root .env).
    Empty counts as unset."""
    key = os.environ.get(name)
    paths = [dotenv_path] if dotenv_path else [TASK_DIR / ".env", TASK_DIR.parent / ".env"]
    for p in paths:
        key = key or read_dotenv(p).get(name)
    return key or None


def maps_api_key(dotenv_path: Path | None = None) -> str | None:
    return client_key("GOOGLE_MAPS_API_KEY", dotenv_path)


LIVE_MODES = ("auto", "optin", "off")


def live_mode(dotenv_path: Path | None = None) -> str:
    """Server setting HOTSPOTS_LIVE (env or .env): off (default, also for unknown values) = no live link
    (appends refused), optin = only after the phone's "Start live link" button / ?live=1, auto = every AR run
    streams its log to /api/live."""
    v = (client_key("HOTSPOTS_LIVE", dotenv_path) or "off").strip().lower()
    return v if v in LIVE_MODES else "off"


def _core_router(cfg: Config, results_dir: Path, dotenv_path: Path | None, allow_run: bool) -> APIRouter:
    router = APIRouter()

    @router.get("/", include_in_schema=False)
    def root():
        return RedirectResponse("/web/")

    @router.get("/api/config")
    def api_config():
        return {"googleMapsApiKey": maps_api_key(dotenv_path),
                "cesiumIonToken": client_key("CESIUM_ION_TOKEN", dotenv_path),
                "resultsUrl": "../results/",
                "liveLink": live_mode(dotenv_path)}

    @router.post("/api/run")
    def api_run():  # sync handler -> runs in FastAPI's threadpool
        if not allow_run:
            raise HTTPException(403, "pipeline runs are disabled on this server")
        if not _RUN_LOCK.acquire(blocking=False):
            raise HTTPException(409, "a pipeline run is already in progress")
        try:
            # lazy (heavy imports); import_module honours sys.modules for test doubles
            pipeline = importlib.import_module("..pipeline", __package__)
            # write into the directory that is actually being served
            pipeline.run(dataclasses.replace(cfg, out_dir=Path(results_dir)))
        except Exception as e:  # report failure to the web app
            return JSONResponse({"ok": False, "error": str(e)}, status_code=500)
        finally:
            _RUN_LOCK.release()
        return {"ok": True, "manifest": "../results/manifest.json"}

    return router


def _token_guards(public: bool) -> tuple[Callable[[Request], None], Callable[[Request], bool]]:
    """check_token raises 401 without the log token (open on a developer's machine with no token set, closed
    when public); is_admin is true only for a configured token."""
    def given(request: Request, token: str) -> bool:
        return hmac.compare_digest(request.headers.get("X-Log-Token", "").encode(), token.encode())

    def check_token(request: Request) -> None:
        token = os.environ.get("HOTSPOTS_LOG_TOKEN")
        if not token and public:
            raise HTTPException(401, "HOTSPOTS_LOG_TOKEN is not set on this server")
        if token and not given(request, token):
            raise HTTPException(401, "bad or missing X-Log-Token")

    def is_admin(request: Request) -> bool:
        token = os.environ.get("HOTSPOTS_LOG_TOKEN")
        return bool(token) and given(request, token)

    return check_token, is_admin


def create_app(cfg: Config, results_dir: Path, web_dir: Path,
               dotenv_path: Path | None = None, splats_dir: Path | None = None,
               logs_dir: Path | None = None, allow_run: bool = True,
               sessions_dir: Path | None = None, sites_dir: Path | None = None,
               public: bool = False) -> FastAPI:
    """public (serve --public-host): no /docs, /redoc, /openapi.json, and the log-token routes stay closed
    while HOTSPOTS_LOG_TOKEN is unset."""
    off = {"docs_url": None, "redoc_url": None, "openapi_url": None} if public else {}
    # Native OpenTelemetry is unused here and breaks with some opentelemetry-api versions.
    app = FastAPI(title="hotspots", **off,
                  telemetry={"tracing": False, "metrics": False, "logs": False})
    check_token, is_admin = _token_guards(public)
    app.include_router(_core_router(cfg, results_dir, dotenv_path, allow_run))

    logs_dir = Path(logs_dir) if logs_dir else TASK_DIR / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    live_dir = logs_dir.parent / "live"
    app.include_router(logs_router(logs_dir, check_token))
    app.include_router(live_router(live_dir, lambda: live_mode(dotenv_path), check_token))

    sessions_dir = Path(sessions_dir) if sessions_dir else logs_dir.parent / "sessions"
    Path(results_dir).mkdir(parents=True, exist_ok=True)
    # Uploaded sites: registered before the /results mount so /results/sites/<id>/ wins. Next to sessions/ unless
    # given: outside the deployed app tree.
    site_store = add_site_routes(app, cfg, Path(sites_dir) if sites_dir else sessions_dir.parent / "sites",
                                 Path(results_dir), lambda: client_key("HOTSPOTS_ADMIN_TOKEN", dotenv_path))
    add_deliverables_routes(app, site_store)
    # A session on an uploaded site: its QR link carries that site's results URL.
    store = add_session_routes(app, sessions_dir, check_token, is_admin, site_store.results_url)
    site_store.sessions = store  # /api/me lists a device's sessions; session files count against the upload limit
    add_readings_routes(app, is_admin)
    add_analytics_routes(app, sessions_dir.parent / "analytics", check_token, store)
    add_runs_routes(app, RunIndex(logs_dir, live_dir, SiteHotspots(Path(results_dir))), is_admin, store.all,
                    lambda: live_mode(dotenv_path))

    app.mount("/results", _NoStoreStatic(directory=str(results_dir)), name="results")
    # Local copies of the splat scenes (web/js/ui/splat-source.js), gitignored.
    splats_dir = Path(splats_dir) if splats_dir else TASK_DIR / "data" / "splats"
    splats_dir.mkdir(parents=True, exist_ok=True)
    app.mount("/splats", _RevalidateStatic(directory=str(splats_dir)), name="splats")
    app.mount("/web", _RevalidateStatic(directory=str(web_dir), html=True), name="web")
    return app
