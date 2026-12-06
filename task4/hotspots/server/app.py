"""FastAPI app serving the AR web app, pipeline results and a re-run endpoint."""
from __future__ import annotations

import hmac
import json
import os
import re
import threading
import time
import zlib
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from ..config import Config
from .analytics import add_analytics_routes
from .deliverables import add_deliverables_routes
from .readings import add_readings_routes
from .runs import RunIndex, SiteHotspots, add_runs_routes
from .sessions import add_session_routes
from .sites import add_site_routes

TASK_DIR = Path(__file__).resolve().parents[2]
_RUN_LOCK = threading.Lock()  # pyproj transformers are shared: one run at a time
MAX_LOG_BYTES = 25 * 1024 * 1024
MAX_LIVE_CHUNK = 512 * 1024        # one live-link POST
MAX_LIVE_FILE = 64 * 1024 * 1024   # one live stream file
MAX_LIVE_TOTAL = 512 * 1024 * 1024  # all live streams (appends are open: this bounds the disk they can use)
MAX_LIVE_STREAMS = 300
LIVE_RETENTION_S = 7 * 24 * 3600    # live streams (phone positions) older than this are deleted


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


def create_app(cfg: Config, results_dir: Path, web_dir: Path,
               dotenv_path: Path | None = None, splats_dir: Path | None = None,
               logs_dir: Path | None = None, allow_run: bool = True,
               sessions_dir: Path | None = None, sites_dir: Path | None = None,
               public: bool = False) -> FastAPI:
    """public (serve --public-host): no /docs, /redoc, /openapi.json, and the log-token routes are closed
    while HOTSPOTS_LOG_TOKEN is unset (instead of open, as on a developer's machine)."""
    off = {"docs_url": None, "redoc_url": None, "openapi_url": None} if public else {}
    # Native OpenTelemetry is unused here and breaks with some opentelemetry-api versions.
    app = FastAPI(title="hotspots", **off,
                  telemetry={"tracing": False, "metrics": False, "logs": False})

    @app.get("/", include_in_schema=False)
    def root():
        return RedirectResponse("/web/")

    @app.get("/api/config")
    def api_config():
        return {"googleMapsApiKey": maps_api_key(dotenv_path),
                "cesiumIonToken": client_key("CESIUM_ION_TOKEN", dotenv_path),
                "resultsUrl": "../results/",
                "liveLink": live_mode(dotenv_path)}

    @app.post("/api/run")
    def api_run():  # sync handler -> runs in FastAPI's threadpool
        if not allow_run:
            raise HTTPException(403, "pipeline runs are disabled on this server")
        if not _RUN_LOCK.acquire(blocking=False):
            raise HTTPException(409, "a pipeline run is already in progress")
        try:
            import dataclasses

            import importlib
            # lazy (heavy imports); import_module honours sys.modules for test doubles
            pipeline = importlib.import_module("..pipeline", __package__)
            # write into the directory that is actually being served
            pipeline.run(dataclasses.replace(cfg, out_dir=Path(results_dir)))
        except Exception as e:  # report failure to the web app
            return JSONResponse({"ok": False, "error": str(e)}, status_code=500)
        finally:
            _RUN_LOCK.release()
        return {"ok": True, "manifest": "../results/manifest.json"}

    logs_dir = Path(logs_dir) if logs_dir else TASK_DIR / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)

    def check_token(request: Request) -> None:
        token = os.environ.get("HOTSPOTS_LOG_TOKEN")
        if not token and public:
            raise HTTPException(401, "HOTSPOTS_LOG_TOKEN is not set on this server")
        if token and not hmac.compare_digest(
                request.headers.get("X-Log-Token", "").encode(), token.encode()):
            raise HTTPException(401, "bad or missing X-Log-Token")

    def is_admin(request: Request) -> bool:
        """The log token edits any session; with no token configured nobody is admin."""
        token = os.environ.get("HOTSPOTS_LOG_TOKEN")
        return bool(token) and hmac.compare_digest(request.headers.get("X-Log-Token", "").encode(), token.encode())

    async def read_body(request: Request, limit: int, too_large: str) -> bytes:
        """The request body, at most limit bytes; Content-Encoding: gzip (recorder.js encodeBody) is inflated, and
        the limit holds for the inflated bytes too, so a small bomb cannot get past it."""
        if int(request.headers.get("content-length") or 0) > limit:
            raise HTTPException(413, too_large)
        body = b""
        async for chunk in request.stream():
            body += chunk
            if len(body) > limit:
                raise HTTPException(413, too_large)
        enc = request.headers.get("content-encoding", "").strip().lower()
        if enc in ("", "identity"):
            return body
        if enc != "gzip":
            raise HTTPException(415, "unsupported content encoding")
        d = zlib.decompressobj(wbits=31)
        try:
            out = d.decompress(body, limit + 1)
        except zlib.error:
            raise HTTPException(400, "bad gzip body")
        if len(out) > limit or d.unconsumed_tail:
            raise HTTPException(413, too_large)
        return out

    @app.post("/api/logs")
    async def api_logs_write(request: Request):
        check_token(request)
        body = await read_body(request, MAX_LOG_BYTES, "log too large")
        try:
            data = json.loads(body)
        except ValueError:
            raise HTTPException(400, "body must be JSON")
        label = None
        if isinstance(data, dict):
            meta = data.get("meta")
            label = data.get("label") or (meta.get("label") if isinstance(meta, dict) else None)
        slug = re.sub(r"[^a-z0-9-]+", "-", str(label or "").lower()).strip("-")[:40].strip("-")
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        name = f"{stamp}-{slug}.json" if slug else f"{stamp}.json"
        n = 1
        while (logs_dir / name).exists():  # same-second uploads
            n += 1
            name = f"{stamp}-{slug}-{n}.json" if slug else f"{stamp}-{n}.json"
        (logs_dir / name).write_bytes(body)
        return {"name": name, "url": f"/logs/{name}"}

    @app.get("/api/logs")
    def api_logs_list(request: Request):
        check_token(request)
        items = [{"name": f.name, "size": f.stat().st_size, "mtime": f.stat().st_mtime}
                 for f in logs_dir.glob("*.json")]
        return sorted(items, key=lambda i: i["mtime"], reverse=True)

    @app.get("/logs/{name}")
    def logs_file(name: str, request: Request):
        """An uploaded log (the url POST /api/logs returns): field traces with positions, so token only."""
        check_token(request)
        path = logs_dir / name
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json", name) or not path.is_file():
            raise HTTPException(404, "no such log")
        return FileResponse(path, media_type="application/json", headers={"Cache-Control": "no-store"})

    # Live link (recorder.js startLiveLink): the phone appends its recorder events every few seconds so a
    # developer can follow a field test as it happens; HOTSPOTS_LIVE (live_mode) switches it. Appending needs no
    # token (MAX_LIVE_* cap the disk it can use; the oldest streams make room); listing and reading need the log
    # token. <logs>/../live/<name>.jsonl, one event a line. Streams untouched for LIVE_RETENTION_S are deleted.
    live_dir = logs_dir.parent / "live"
    live_lock = threading.Lock()

    def prune_live() -> None:
        """Delete streams older than LIVE_RETENTION_S (call under live_lock)."""
        cutoff = time.time() - LIVE_RETENTION_S
        for f in live_dir.glob("*.jsonl") if live_dir.exists() else ():
            try:
                if f.stat().st_mtime < cutoff:
                    f.unlink(missing_ok=True)
            except OSError:
                pass

    with live_lock:
        prune_live()

    def live_path(name: str) -> Path:
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", name):
            raise HTTPException(400, "bad stream name")
        return live_dir / f"{name}.jsonl"

    @app.post("/api/live/{name}")
    async def api_live_append(name: str, request: Request):
        path = live_path(name)
        if live_mode(dotenv_path) == "off":
            raise HTTPException(403, "the live link is disabled on this server")
        body = await read_body(request, MAX_LIVE_CHUNK, "chunk too large")
        try:
            events = json.loads(body).get("events")
        except (ValueError, AttributeError):
            raise HTTPException(400, "body must be {events: [...]}")
        if not isinstance(events, list) or not all(isinstance(e, dict) for e in events):
            raise HTTPException(400, "events must be a list of objects")
        lines = "".join(json.dumps(e, separators=(",", ":")) + "\n" for e in events)
        with live_lock:
            live_dir.mkdir(parents=True, exist_ok=True)
            prune_live()
            if path.exists() and path.stat().st_size + len(lines) > MAX_LIVE_FILE:
                raise HTTPException(413, "stream full")
            # With HOTSPOTS_LIVE=auto every AR run streams: make room by dropping the oldest other streams.
            files = sorted((f for f in live_dir.glob("*.jsonl") if f != path), key=lambda f: f.stat().st_mtime)
            total = sum(f.stat().st_size for f in files) + (path.stat().st_size if path.exists() else 0)
            while files and (len(files) + 1 > MAX_LIVE_STREAMS or total + len(lines) > MAX_LIVE_TOTAL):
                old = files.pop(0)
                total -= old.stat().st_size
                old.unlink(missing_ok=True)
            if total + len(lines) > MAX_LIVE_TOTAL:
                raise HTTPException(507, "live storage full")
            with path.open("a", encoding="utf-8") as f:
                f.write(lines)
        return {"n": len(events)}

    @app.get("/api/live")
    def api_live_list(request: Request):
        check_token(request)
        with live_lock:
            prune_live()
        items = [{"name": f.stem, "size": f.stat().st_size, "mtime": f.stat().st_mtime}
                 for f in live_dir.glob("*.jsonl")] if live_dir.exists() else []
        return sorted(items, key=lambda i: i["mtime"], reverse=True)

    @app.get("/api/live/{name}")
    def api_live_read(name: str, request: Request, offset: int = 0):
        """Lines from byte offset on (whole lines only); X-Next-Offset is where the next poll starts."""
        check_token(request)
        path = live_path(name)
        if not path.exists():
            raise HTTPException(404, "no such stream")
        with path.open("rb") as f:
            f.seek(max(0, offset))
            data = f.read(MAX_LIVE_CHUNK * 4)
        end = data.rfind(b"\n") + 1
        return PlainTextResponse(data[:end].decode("utf-8"), headers={"X-Next-Offset": str(max(0, offset) + end)})

    # Dig sessions (sessions.py): next to the logs unless given.
    sessions_dir = Path(sessions_dir) if sessions_dir else logs_dir.parent / "sessions"
    Path(results_dir).mkdir(parents=True, exist_ok=True)
    # Site management (sites.py): uploaded files -> pipeline / import jobs -> /results/sites/<id>/ (a route,
    # registered before the /results mount so it wins). Next to sessions/ unless given: outside the deployed app tree.
    site_store = add_site_routes(app, cfg, Path(sites_dir) if sites_dir else sessions_dir.parent / "sites",
                                 Path(results_dir), lambda: client_key("HOTSPOTS_ADMIN_TOKEN", dotenv_path))
    add_deliverables_routes(app, site_store)
    # A session on an uploaded site: its QR link carries that site's results URL.
    store = add_session_routes(app, sessions_dir, check_token, is_admin, site_store.results_url)
    site_store.sessions = store  # /api/me lists a device's sessions; session files count against the upload limit
    add_readings_routes(app, is_admin)
    add_analytics_routes(app, sessions_dir.parent / "analytics", check_token, store)
    # Admin console (web/console.html): AR runs from the uploaded logs and live streams, admin (log token) only.
    add_runs_routes(app, RunIndex(logs_dir, live_dir, SiteHotspots(Path(results_dir))), is_admin, store.all,
                    lambda: live_mode(dotenv_path))

    app.mount("/results", _NoStoreStatic(directory=str(results_dir)), name="results")
    # Local copies of the splat scenes (web/js/sim/splat-source.js: scene.json, .splat, tiles/), gitignored.
    splats_dir = Path(splats_dir) if splats_dir else TASK_DIR / "data" / "splats"
    splats_dir.mkdir(parents=True, exist_ok=True)
    app.mount("/splats", _RevalidateStatic(directory=str(splats_dir)), name="splats")
    app.mount("/web", _RevalidateStatic(directory=str(web_dir), html=True), name="web")
    return app
