"""Dig-session HTTP API (sessions.py holds the store): the plan (create, read, edit), sharing (operator link, QR,
export) and the field (phone heartbeats, Server-Sent Events)."""
from __future__ import annotations

import asyncio
import json
import re
import secrets
import time
from pathlib import Path
from typing import Callable

from fastapi import APIRouter, FastAPI, HTTPException, Query, Request
from fastapi.responses import Response, StreamingResponse
from starlette.concurrency import run_in_threadpool

from ..io.readings import readings_csv, readings_geojson
from .sessions import (RateLimiter, SessionStore, _origin, _read_json, chooser_url, clean_create, clean_status,
                       client_addr, device_slug, key_hash, public, session_url, uid_of)

MAX_CREATE_BYTES = 8 * 1024 * 1024  # a duplicate or an imported session file carries a full survey grid
MAX_STATUS_BYTES = 128 * 1024
MAX_PATCH_BYTES = 6 * 1024 * 1024
CREATE_RATE = (30, 3600.0)  # sessions per client address per window (anyone may create one)
MAX_STREAMS = 20        # open SSE streams per session
SSE_POLL_S = 0.5        # store revision check interval
SSE_PING_S = 15.0       # comment line keeps proxies from closing an idle stream
SSE_MAX_S = 300.0       # the stream ends after this; EventSource reconnects on its own

IsAdmin = Callable[[Request], bool]


def _exists_or_404(store: SessionStore, sid: str) -> None:
    if store.revs(sid) is None:  # no deep copy of a session holding thousands of measurements
        raise HTTPException(404, "no such session")


def _frame_response(store: SessionStore, sid: str, full: bool = True) -> Response:
    f = store.frame(sid, full)
    if f is None:
        raise HTTPException(404, "no such session")
    return Response(f[2], media_type="application/json")


def _is_manager(store: SessionStore, is_admin: IsAdmin, sid: str, request: Request) -> bool:
    """The admin, the owner device, or the edit key (X-Edit-Key, or ?key= where headers cannot be set)."""
    return (is_admin(request) or store.is_owner(sid, uid_of(request))
            or store.can_edit(sid, request.headers.get("X-Edit-Key") or request.query_params.get("key")))


def _require_edit(store: SessionStore, is_admin: IsAdmin, sid: str, request: Request) -> None:
    _exists_or_404(store, sid)
    if is_admin(request):
        return
    if not store.can_edit(sid, request.headers.get("X-Edit-Key")):
        raise HTTPException(403, "bad or missing X-Edit-Key")


def _plan_router(store: SessionStore, check_token: Callable[[Request], None], is_admin: IsAdmin) -> APIRouter:
    router = APIRouter()
    create_limit = RateLimiter(*CREATE_RATE)

    @router.post("/api/sessions")
    async def sessions_create(request: Request):
        if not is_admin(request) and not create_limit.allow(client_addr(request)):
            raise HTTPException(429, "too many new sessions, try again later")
        fields = clean_create(await _read_json(request, MAX_CREATE_BYTES))
        key = secrets.token_urlsafe(24)
        s = await run_in_threadpool(store.create, fields, uid_of(request), key_hash(key))
        return {"id": s["id"], "url": session_url(_origin(request, None), s["id"]), "edit_key": key,
                "operator_key": store.operator_key(s["id"])}

    @router.get("/api/sessions")
    def sessions_list(request: Request):
        check_token(request)
        return store.list()

    @router.get("/api/my/sessions")
    def sessions_mine(request: Request):
        uid = uid_of(request)
        if uid is None:
            raise HTTPException(400, "X-Hotspots-User header required")
        return store.mine(uid)

    @router.get("/api/sessions/all")  # before /api/sessions/{sid}, which would take "all" for an id
    def sessions_all(request: Request):
        """Summaries only, admin only: the ids are capabilities."""
        if not is_admin(request):
            raise HTTPException(403, "the list of all sessions needs the admin token")
        return store.summaries()

    @router.get("/api/sessions/{sid}")
    def sessions_get(sid: str, request: Request):
        _exists_or_404(store, sid)
        return _frame_response(store, sid, _is_manager(store, is_admin, sid, request))

    @router.patch("/api/sessions/{sid}")
    async def sessions_patch(sid: str, request: Request, slim: int = 0):
        """?slim=1 returns only the summary and rev (a chunked import does not re-download the grid)."""
        await run_in_threadpool(_require_edit, store, is_admin, sid, request)
        raw = await _read_json(request, MAX_PATCH_BYTES)
        out = await run_in_threadpool(store.patch, sid, raw)
        if out is None:
            raise HTTPException(404, "no such session")
        return out if slim else await run_in_threadpool(_frame_response, store, sid)

    @router.delete("/api/sessions/{sid}")
    def sessions_delete(sid: str, request: Request):
        _require_edit(store, is_admin, sid, request)
        return {"deleted": store.delete(sid)}

    return router


def _export(s: dict, sid: str, what: str, fmt: str, full: bool) -> Response:
    if what == "session":
        if fmt != "json":
            raise HTTPException(400, "a session exports as format=json")
        body, media = json.dumps({"format": "hotspots-session", "version": 1, **public(s, full)},
                                 separators=(",", ":")), "application/json"
    elif fmt == "csv":
        body, media = readings_csv(s.get("measurements") or []), "text/csv; charset=utf-8"
    elif fmt == "geojson":
        body, media = json.dumps(readings_geojson(s.get("measurements") or []),
                                 separators=(",", ":")), "application/geo+json"
    else:
        raise HTTPException(400, "readings export as format=csv or format=geojson")
    name = f"{device_slug(s.get('title')) or 'session'}-{sid[:8]}{'-readings' if what == 'readings' else ''}.{fmt}"
    return Response(body, media_type=media, headers={"Content-Disposition": f'attachment; filename="{name}"',
                                                     "Cache-Control": "no-store"})


def _share_router(store: SessionStore, is_admin: IsAdmin,
                  site_results: Callable[[str], str | None]) -> APIRouter:
    router = APIRouter()

    @router.get("/api/sessions/{sid}/operator")
    def sessions_operator(sid: str, request: Request):
        """The operator key and the crew's link carrying it (what the QR encodes); managers only."""
        _exists_or_404(store, sid)
        if not _is_manager(store, is_admin, sid, request):
            raise HTTPException(403, "bad or missing X-Edit-Key")
        op = store.operator_key(sid)
        return {"operator_key": op,
                "url": chooser_url(session_url(_origin(request, None), sid) + f"&role=operator&op={op}")}

    @router.get("/api/sessions/{sid}/export")
    def sessions_export(request: Request, sid: str, what: str = "session",
                        fmt: str | None = Query(None, alias="format")):
        """what=session (format=json, re-importable via POST /api/sessions) or what=readings (format=csv or
        geojson; POST /api/readings/parse reads both back)."""
        if what not in ("session", "readings"):
            raise HTTPException(400, "what must be session or readings")
        s = store.get(sid)
        if s is None:
            raise HTTPException(404, "no such session")
        return _export(s, sid, what, fmt or ("json" if what == "session" else "csv"),
                       what == "session" and _is_manager(store, is_admin, sid, request))

    @router.get("/api/sessions/{sid}/qr.svg")
    def sessions_qr(sid: str, request: Request, origin: str | None = None):
        """The crew's QR code: with the operator key (&op=) for a manager, else a view-only link."""
        site = store.site(sid)
        if site is None:
            raise HTTPException(404, "no such session")
        import qrcode
        import qrcode.image.svg
        results = site_results(site)  # an uploaded site: the field app loads its results
        op = f"&op={store.operator_key(sid)}" if _is_manager(store, is_admin, sid, request) else ""
        img = qrcode.make(chooser_url(session_url(_origin(request, origin), sid) + "&role=operator" + op
                                      + (f"&results={results}" if results else "")),
                          image_factory=qrcode.image.svg.SvgPathImage, border=2)
        return Response(img.to_string(encoding="unicode"), media_type="image/svg+xml",
                        headers={"Cache-Control": "no-store"})

    return router


async def _event_stream(store: SessionStore, sid: str, request: Request, full: bool, split: int, delta: int,
                        since: int | None):
    """SSE frames: status (split, no plan change), delta (one per PATCH on top of the plan_rev held), or the
    full session when neither applies. Event ids are "<rev>.<plan_rev>" when split."""
    yield "retry: 3000\n\n"
    last_rev, last_plan, start = None, since if split else None, time.monotonic()
    last_out = start
    while True:
        now = time.monotonic()
        revs = store.revs(sid)
        if revs is None:
            break
        if revs[0] != last_rev:
            frames = None  # [(rev, plan_rev the client then holds, event, data)]
            if split and revs[1] == last_plan:
                data = await run_in_threadpool(store.status_frame, sid, full)
                frames = data and [(revs[0], last_plan, "status", data)]
            elif delta and last_plan is not None:
                ds = await run_in_threadpool(store.deltas_since, sid, last_plan)
                frames = ds and [(r, p, "delta", d) for r, p, d in ds]
            if not frames:
                f = await run_in_threadpool(store.frame, sid, full)
                if f is None:
                    break
                frames = [(f[0], f[1], "session", f[2])]
            last_out = now
            for r, p, event, data in frames:
                last_rev, last_plan = r, p
                yield f"id: {f'{r}.{p}' if split else r}\nevent: {event}\ndata: {data}\n\n"
        elif now - last_out > SSE_PING_S:
            last_out = now
            yield ": ping\n\n"
        if now - start > SSE_MAX_S or await request.is_disconnected():
            break
        await asyncio.sleep(SSE_POLL_S)


def _field_router(store: SessionStore, is_admin: IsAdmin) -> APIRouter:
    router = APIRouter()
    streams: dict[str, int] = {}

    @router.post("/api/sessions/{sid}/status")
    async def sessions_status(sid: str, request: Request):
        """A phone's heartbeat: the operator key (X-Operator-Key, from the QR link), or a manager."""
        ids = await run_in_threadpool(store.dig_ids, sid)
        if ids is None:
            raise HTTPException(404, "no such session")
        if not (store.is_operator(sid, request.headers.get("X-Operator-Key"))
                or await run_in_threadpool(_is_manager, store, is_admin, sid, request)):
            raise HTTPException(403, "bad or missing X-Operator-Key: scan the session's QR code again")
        status, events = clean_status(await _read_json(request, MAX_STATUS_BYTES), ids)
        return await run_in_threadpool(store.post_status, sid, status, events)

    @router.get("/api/sessions/{sid}/events")
    async def sessions_events(sid: str, request: Request, split: int = 0, delta: int = 0,
                              since: int | None = None):
        """`event: session` on every change; ?split=1 sends heartbeats as `event: status`, ?delta=1 (implies
        split) sends PATCHes as `event: delta` (see apply_patch). A reconnect (Last-Event-ID) or ?since=<plan_rev>
        naming the current plan_rev starts with a status frame."""
        split = split or delta
        if split:
            m = re.fullmatch(r"\d{1,12}\.(\d{1,12})", request.headers.get("last-event-id", "").strip())
            since = int(m.group(1)) if m else since
        await run_in_threadpool(_exists_or_404, store, sid)
        full = await run_in_threadpool(_is_manager, store, is_admin, sid, request)  # positions: managers only
        if streams.get(sid, 0) >= MAX_STREAMS:
            raise HTTPException(429, "too many open streams for this session")
        streams[sid] = streams.get(sid, 0) + 1

        async def counted():
            try:
                async for chunk in _event_stream(store, sid, request, full, split, delta, since):
                    yield chunk
            finally:
                streams[sid] -= 1
                if streams[sid] <= 0:
                    streams.pop(sid, None)

        return StreamingResponse(counted(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})

    return router


def add_session_routes(app: FastAPI, sessions_dir: Path, check_token: Callable[[Request], None],
                       is_admin: IsAdmin = lambda r: False,
                       site_results: Callable[[str], str | None] = lambda site: None) -> SessionStore:
    """site_results(session site) -> the results URL of an uploaded site (None for a built-in placement)."""
    store = SessionStore(sessions_dir)
    app.include_router(_plan_router(store, check_token, is_admin))
    app.include_router(_share_router(store, is_admin, site_results))
    app.include_router(_field_router(store, is_admin))
    return store
