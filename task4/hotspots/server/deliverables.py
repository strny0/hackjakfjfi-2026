"""A site's deliverables (what goes in the zip: hotspots.report.deliverables), made fresh by an export run:

  POST /api/sites/<id>/deliverables/run  queue a pipeline run for the site (202, its job); while one is queued or
                                         running, the same job (one export run per site); at most EXPORT_RATE runs
                                         per client address (the admin token is not limited)
  GET  /api/sites/<id>/deliverables/run  that job: state (queued|running|done|failed or null), log tail, error
  GET  /api/sites/<id>/deliverables      what the zip holds and what is missing, and why (JSON; `run`: the job)
  GET  /api/sites/<id>/deliverables.zip  the zip

An export run writes to its own directory, never to the results the AR app is served: <sites_dir>/<id>/export/ for
an uploaded site (its stored input, its config.yaml with out_dir moved, the same steps as its first run) and
<sites_dir>/.builtin-export/ for the built-in site, <sites_dir>/.builtin-export-<id>/ for each of its named
placements (the server's own config and dataset, at that placement).
The results land in export/results.tmp, renamed to export/results when the run succeeds; the listing and the zip
come from export/results when there is one, else from the site's results. A failed run keeps the earlier ones.
A results-only site (finished layers, no analysis) has nothing to run (409). The last step moves the results to the
site's placement (hotspots.report.place: GeoJSON, GeoTIFF and rough.png at the site, the survey moved rigidly); a
site at its original place is left as it is. The served results stay in original coordinates.
"""
from __future__ import annotations

import json
import logging
import os
import re
import shutil
import sys
import threading
import time
from pathlib import Path

import yaml
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse

from ..report.deliverables import collect, public, site_kind, stream_zip
from . import sites as S
from .sessions import RateLimiter, client_addr

log = logging.getLogger(__name__)

EXPORT_RATE = (6, 3600.0)            # export runs per client address per window (the admin token is not limited)
BUILTIN_EXPORT = ".builtin-export"   # in sites_dir (not a site id: never listed, never evicted)
KIND = "export"                      # the job kind on SiteStore's queue ("export:<id>")
PRIVATE = ("owner", "editors", "share_nonce", "share_key_hash")  # not copied into the export's site.json


def place_cmd(out: Path, config: Path) -> list[str]:
    """The export's last step: move the results in out to the site's placement (tests may replace it)."""
    return [sys.executable, "-m", "hotspots.report.place", str(out), str(config)]


def add_deliverables_routes(app: FastAPI, store: S.SiteStore) -> None:
    lock = threading.Lock()  # export.json
    limit = RateLimiter(*EXPORT_RATE)

    def key(sid: str) -> str:
        """The export a site id uses: its own (each named placement of the built-in site is exported there)."""
        return sid

    def export_dir(k: str) -> Path:
        if k == S.BUILTIN_ID:
            return store.dir / BUILTIN_EXPORT
        return store.dir / f"{BUILTIN_EXPORT}-{k}" if store.is_builtin(k) else store.path(k) / "export"

    def builtin_placement(k: str) -> dict:
        """Where the built-in site k is shown ({lat, lon, rotation_deg}; {} = original): the served manifest's
        site k, the default site for the built-in id."""
        try:
            m = json.loads((store.results_dir / "manifest.json").read_text(encoding="utf-8"))
            s = m["sites"][store.default_placement() if k == S.BUILTIN_ID else k]
            return {"lat": float(s["center_lat"]), "lon": float(s["center_lon"]),
                    "rotation_deg": float(s.get("rotation_deg") or 0)}
        except (OSError, ValueError, KeyError, TypeError):
            return {}

    def state(k: str) -> dict:
        try:
            st = json.loads((export_dir(k) / "export.json").read_text(encoding="utf-8"))
            return st if isinstance(st, dict) else {}
        except (OSError, ValueError):
            return {}

    def set_state(k: str, **kw) -> dict:
        """Call with lock held."""
        d = export_dir(k)
        d.mkdir(parents=True, exist_ok=True)
        st = {**state(k), **kw}
        tmp = d / "export.json.tmp"
        tmp.write_text(json.dumps(st, indent=1), encoding="utf-8")
        for attempt in range(S.WIN_RETRIES):
            try:
                os.replace(tmp, d / "export.json")
                break
            except PermissionError:  # Windows: a reader (job(), unlocked) has export.json open
                if attempt == S.WIN_RETRIES - 1:
                    raise
                time.sleep(0.02 * (attempt + 1))
        return st

    def update(k: str, **kw) -> dict:
        with lock:
            return set_state(k, **kw)

    def job(k: str) -> dict:
        st = state(k)
        tail = ""
        try:
            with (export_dir(k) / "job.log").open("rb") as f:
                f.seek(0, os.SEEK_END)
                f.seek(max(0, f.tell() - S.LOG_TAIL_BYTES))
                tail = f.read().decode("utf-8", "replace")
        except OSError:
            pass
        out = {"state": st.get("state"), "started": st.get("started"), "finished": st.get("finished"),
               "error": st.get("error"), "generated": st.get("generated"), "log_tail": tail}
        if st.get("state") == "queued":
            with store.q.mutex:
                pending = list(store.q.queue)
            item = f"{KIND}:{k}"
            out["queue_position"] = pending.index(item) + 1 if item in pending else 1
        return out

    def uploaded_meta(sid: str) -> dict:
        meta = store.meta(sid)  # store.path: 404 unless sid is a well-formed id (no path traversal)
        if meta is None:
            raise HTTPException(404, "no such site")
        return meta

    def run_export(k: str) -> None:
        """The queued export run of k (on SiteStore's worker thread)."""
        if state(k).get("state") != "queued":
            return
        builtin = store.is_builtin(k)
        meta = None if builtin else store.meta(k)
        if not builtin and meta is None:  # deleted while queued
            return
        d = export_dir(k)
        tmp = d / "results.tmp"
        shutil.rmtree(tmp, ignore_errors=True)
        update(k, state="running", started=S._now(), finished=None, error=None)
        try:
            if builtin:  # the server's own config and dataset, at the placement k is shown at
                conf = S.site_config(store.cfg, Path(store.cfg.input), tmp, store.cfg.name, builtin_placement(k), None)
                conf.update(synth=store.cfg.synth)
                meta = {"mode": "pipeline"}
            else:  # the site's first run again, from its stored input
                conf = yaml.safe_load((store.path(k) / "config.yaml").read_text(encoding="utf-8"))
                conf["out_dir"] = str(tmp.resolve())
                (d / "site.json").write_text(json.dumps({x: v for x, v in meta.items() if x not in PRIVATE}),
                                             encoding="utf-8")
            (d / "config.yaml").write_text(yaml.safe_dump(conf, sort_keys=False, allow_unicode=True), encoding="utf-8")
            steps = [*S.job_steps(meta, d), ("the placement", place_cmd(tmp, d / "config.yaml"))]
            error = S.run_steps(steps, d / "job.log", tmp)
            if not error:
                shutil.rmtree(d / "results", ignore_errors=True)
                try:
                    os.replace(tmp, d / "results")
                except OSError:  # Windows: a download still has the previous export open
                    error = "the previous export is in use (a download?); try again"
        except Exception as e:
            log.exception("site %s: export run failed", k)
            error = f"internal error: {e}"
        if error:
            shutil.rmtree(tmp, ignore_errors=True)
            update(k, state="failed", finished=S._now(), error=error)
            return
        now = S._now()
        update(k, state="done", finished=now, error=None, generated=now)
        if not builtin:  # the export counts against the upload limit like the rest of the site
            store._sizes.pop(k, None)
            with store.lock:
                store.make_room(0, keep=k)

    store.tasks[KIND] = run_export
    for k in [S.BUILTIN_ID, *store.placements(), *store.ids()]:  # a restart: runs in progress or queued are lost
        if state(k).get("state") in ("queued", "running"):
            update(k, state="failed", finished=S._now(), error="interrupted by a server restart")

    def site(sid: str) -> tuple[str, dict]:
        k = key(sid)
        fresh = export_dir(k) / "results"
        fresh = fresh if (fresh / "manifest.json").is_file() else None
        if store.is_builtin(k):  # a named placement: the same dataset, exported at its own place
            name = store.placements().get(sid, S.BUILTIN_NAME)
            return name, collect(fresh, None, store.results_dir) if fresh else collect(store.results_dir, None)
        meta = uploaded_meta(sid)
        if meta.get("state") != "done":
            raise HTTPException(409, f"the site has no results yet ({meta.get('state') or 'unknown state'})")
        return str(meta.get("name") or sid), collect(fresh or store.path(sid) / "results", meta)

    @app.get("/api/sites/{sid}/deliverables")
    def deliverables(sid: str):
        name, info = site(sid)
        return {"id": sid, **public(info), "name": name, "zip": f"/api/sites/{sid}/deliverables.zip",
                "runnable": info["kind"] != "results-only", "run": job(key(sid))}

    @app.get("/api/sites/{sid}/deliverables.zip")
    def deliverables_zip(sid: str):
        name, info = site(sid)
        fname = re.sub(r"[^A-Za-z0-9._-]", "_", f"{sid}-deliverables.zip")
        return StreamingResponse(stream_zip(sid, name, info), media_type="application/zip",
                                 headers={"Content-Disposition": f'attachment; filename="{fname}"',
                                          "Cache-Control": "no-store"})

    @app.get("/api/sites/{sid}/deliverables/run")
    def deliverables_job(sid: str):
        k = key(sid)
        if not store.is_builtin(k):
            uploaded_meta(k)
        return job(k)

    @app.post("/api/sites/{sid}/deliverables/run", status_code=202)
    def deliverables_run(sid: str, request: Request):
        k = key(sid)
        if not store.is_builtin(k):
            meta = uploaded_meta(k)
            if meta.get("state") != "done":
                raise HTTPException(409, f"the site's first run has not finished ({meta.get('state') or 'unknown state'})")
            if site_kind(meta) == "results-only":
                raise HTTPException(409, "results-only import: there is no analysis to run; the zip holds the "
                                         "uploaded layers as converted")
        with lock:
            if state(k).get("state") not in ("queued", "running"):  # else: that run, once
                if not store.is_admin(request) and not limit.allow(client_addr(request)):
                    raise HTTPException(429, "too many export runs from this address, try again later")
                set_state(k, state="queued", requested=S._now(), started=None, finished=None, error=None)
                store.enqueue(f"{KIND}:{k}")
        return job(k)
