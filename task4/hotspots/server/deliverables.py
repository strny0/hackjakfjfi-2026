"""GET /api/sites/<id>/deliverables and /deliverables.zip (what goes in the zip: hotspots.report.deliverables)."""
from __future__ import annotations

import re

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse

from ..report.deliverables import collect, public, stream_zip
from .sites import BUILTIN_NAME, SiteStore


def add_deliverables_routes(app: FastAPI, store: SiteStore) -> None:
    def site(sid: str) -> tuple[str, dict]:
        if store.is_builtin(sid):  # a named placement shows the same results elsewhere
            return store.placements().get(sid, BUILTIN_NAME), collect(store.results_dir, None)
        meta = store.meta(sid)  # store.path: 404 unless sid is a well-formed id (no path traversal)
        if meta is None:
            raise HTTPException(404, "no such site")
        if meta.get("state") != "done":
            raise HTTPException(409, f"the site has no results yet ({meta.get('state') or 'unknown state'})")
        return str(meta.get("name") or sid), collect(store.path(sid) / "results", meta)

    @app.get("/api/sites/{sid}/deliverables")
    def deliverables(sid: str):
        name, info = site(sid)
        return {"id": sid, "name": name, "zip": f"/api/sites/{sid}/deliverables.zip", **public(info)}

    @app.get("/api/sites/{sid}/deliverables.zip")
    def deliverables_zip(sid: str):
        name, info = site(sid)
        fname = re.sub(r"[^A-Za-z0-9._-]", "_", f"{sid}-deliverables.zip")
        return StreamingResponse(stream_zip(sid, name, info), media_type="application/zip",
                                 headers={"Content-Disposition": f'attachment; filename="{fname}"',
                                          "Cache-Control": "no-store"})
