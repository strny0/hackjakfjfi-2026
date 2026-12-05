"""Dig sessions: the survey team plans an ordered list of hotspots, hands it to the excavator crew's phone
(QR code) and a supervisor watches live status (heartbeats, Server-Sent Events).

Storage: one JSON file per session in sessions_dir (gitignored). The session id is a random capability:
anyone holding it may read the session and post status; creating and listing needs X-Log-Token when
HOTSPOTS_LOG_TOKEN is set (same as /api/logs).
"""
from __future__ import annotations

import asyncio
import ipaddress
import json
import math
import re
import secrets
import threading
import time
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response, StreamingResponse
from starlette.concurrency import run_in_threadpool

MAX_CREATE_BYTES = 64 * 1024
MAX_STATUS_BYTES = 128 * 1024
MAX_HOTSPOTS = 200
MAX_LANDMARKS = 50
MAX_DEVICES = 20
DEVICE_STALE_S = 600.0  # a full session frees the slot of a device silent this long
MAX_SESSIONS = 500
MAX_STREAMS = 20        # open SSE streams per session
MAX_READINGS = 300      # per device
MAX_EVENTS = 500        # per session (oldest dropped)
MAX_EVENTS_PER_POST = 100
HS_STATES = ("pending", "arrived", "digging", "done", "skipped")
EVENT_TYPES = {"select", "arrive", "dig", "done", "skip", "reopen", "reading", "join"}
SSE_POLL_S = 0.5        # store revision check interval
SSE_PING_S = 15.0       # comment line keeps proxies from closing an idle stream
SSE_MAX_S = 300.0       # the stream ends after this; EventSource reconnects on its own

ID_RE = re.compile(r"[A-Za-z0-9_-]{16,64}")
HS_ID_RE = re.compile(r"[A-Za-z0-9_.-]{1,32}")
SITE_RE = re.compile(r"[A-Za-z0-9_-]{1,40}")
ORIGIN_RE = re.compile(r"https?://[A-Za-z0-9.\-]+(:\d{1,5})?|https?://\[[0-9A-Fa-f:]+\](:\d{1,5})?")
_CTRL = re.compile(r"[\x00-\x1f\x7f]")


def _text(v, n: int, multiline: bool = False) -> str:
    s = "" if v is None else str(v)
    if multiline:
        s = s.replace("\r\n", "\n")
        s = re.sub(r"[\x00-\x09\x0b-\x1f\x7f]", "", s)
    else:
        s = _CTRL.sub(" ", s)
    return s.strip()[:n]


def _num(v, lo: float = -math.inf, hi: float = math.inf) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if math.isfinite(f) and lo <= f <= hi else None


def _hs_id(v) -> str | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)) and math.isfinite(v) and float(v).is_integer():
        v = int(v)
    s = str(v)
    return s if HS_ID_RE.fullmatch(s) else None


def device_slug(label) -> str:
    return re.sub(r"[^a-z0-9-]+", "-", str(label or "").lower()).strip("-")[:40].strip("-")


def _latlon(d) -> dict | None:
    if not isinstance(d, dict):
        return None
    lat, lon = _num(d.get("lat"), -90, 90), _num(d.get("lon"), -180, 180)
    return {"lat": lat, "lon": lon} if lat is not None and lon is not None else None


def clean_create(raw) -> dict:
    """Validated session fields from a POST /api/sessions body (HTTPException 400 when malformed)."""
    if not isinstance(raw, dict):
        raise HTTPException(400, "body must be a JSON object")
    site = _text(raw.get("site"), 40)
    if site and not SITE_RE.fullmatch(site):
        raise HTTPException(400, "site must match [A-Za-z0-9_-]{1,40}")
    hs_raw = raw.get("hotspots") or []
    if not isinstance(hs_raw, list) or len(hs_raw) > MAX_HOTSPOTS:
        raise HTTPException(400, f"hotspots must be a list of at most {MAX_HOTSPOTS} ids")
    hotspots: list[str] = []
    for v in hs_raw:
        h = _hs_id(v)
        if h is None:
            raise HTTPException(400, f"bad hotspot id {str(v)[:40]!r}")
        if h not in hotspots:
            hotspots.append(h)
    notes_raw = raw.get("notes") or {}
    if not isinstance(notes_raw, dict):
        raise HTTPException(400, "notes must be an object {hotspot id: text}")
    notes = {}
    for k, v in list(notes_raw.items())[:MAX_HOTSPOTS]:
        h, t = _hs_id(k), _text(v, 500, multiline=True)
        if h is not None and t:
            notes[h] = t
    lms_raw = raw.get("landmarks") or []
    if not isinstance(lms_raw, list) or len(lms_raw) > MAX_LANDMARKS:
        raise HTTPException(400, f"landmarks must be a list of at most {MAX_LANDMARKS} points")
    landmarks = []
    for lm in lms_raw:
        ll = _latlon(lm)
        if ll is None:
            raise HTTPException(400, "each landmark needs numeric lat and lon")
        landmarks.append({**ll, "label": _text(lm.get("label"), 80), "note": _text(lm.get("note"), 200)})
    return {"site": site, "title": _text(raw.get("title"), 120) or "Dig session",
            "created_by": _text(raw.get("created_by"), 60), "hotspots": hotspots,
            "notes": notes, "landmarks": landmarks}


def clean_status(raw, allowed_hotspots: list[str]) -> tuple[dict, list[dict]]:
    """A phone heartbeat -> (stored device status, new events). Unknown keys are dropped."""
    if not isinstance(raw, dict):
        raise HTTPException(400, "body must be a JSON object")
    device = device_slug(raw.get("device"))
    if not device:
        raise HTTPException(400, "device label required")
    allowed = set(allowed_hotspots) if allowed_hotspots else None
    ok_hs = lambda h: h is not None and (allowed is None or h in allowed)  # noqa: E731
    st: dict = {"device": device, "name": _text(raw.get("device"), 60)}
    cal = raw.get("calib") if isinstance(raw.get("calib"), dict) else {}
    st["calib"] = {"acc_m": _num(cal.get("acc_m"), 0, 1e6), "acc_deg": _num(cal.get("acc_deg"), 0, 360),
                   "source": _text(cal.get("source"), 24) or None, "quality": _text(cal.get("quality"), 16) or None}
    pos = raw.get("pos") if isinstance(raw.get("pos"), dict) else None
    ll = _latlon(pos)
    st["pos"] = None if ll is None else {
        **ll, "e": _num(pos.get("e"), -1e6, 1e6), "n": _num(pos.get("n"), -1e6, 1e6),
        "acc_m": _num(pos.get("acc_m"), 0, 1e6)}
    st["data_pos"] = _latlon(raw.get("data_pos"))
    st["heading"] = _num(raw.get("heading"), -720, 720)
    st["data_heading"] = _num(raw.get("data_heading"), -720, 720)
    st["site"] = _text(raw.get("site"), 40) or None
    cur = _hs_id(raw.get("current")) if raw.get("current") is not None else None
    st["current"] = cur if ok_hs(cur) else None
    hs_raw = raw.get("hotspots") if isinstance(raw.get("hotspots"), dict) else {}
    st["hotspots"] = {}
    for k, v in list(hs_raw.items())[:MAX_HOTSPOTS]:
        h = _hs_id(k)
        if ok_hs(h) and v in HS_STATES:
            st["hotspots"][h] = v
    rd_raw = raw.get("readings") if isinstance(raw.get("readings"), list) else []
    readings = []
    for r in rd_raw[-MAX_READINGS:]:
        if not isinstance(r, dict):
            continue
        val = _num(r.get("uSv_h"), 0, 1e7)
        if val is None:
            continue
        rd = {"uSv_h": val, "t": _num(r.get("t"), 0, 1e14), "note": _text(r.get("note"), 200)}
        ll = _latlon(r)
        if ll:
            rd.update(ll)
        dll = _latlon({"lat": r.get("dlat"), "lon": r.get("dlon")})
        if dll:
            rd.update(dlat=dll["lat"], dlon=dll["lon"])
        h = _hs_id(r.get("hotspot")) if r.get("hotspot") is not None else None
        if ok_hs(h):
            rd["hotspot"] = h
        readings.append(rd)
    st["readings"] = readings
    st["t_client"] = _num(raw.get("t"), 0, 1e14)
    events = []
    ev_raw = raw.get("events") if isinstance(raw.get("events"), list) else []
    for e in ev_raw[:MAX_EVENTS_PER_POST]:
        if not isinstance(e, dict) or not isinstance(e.get("type"), str) or e["type"] not in EVENT_TYPES:
            continue
        ev = {"type": e["type"], "eid": _text(e.get("eid"), 40) or None, "t_client": _num(e.get("t"), 0, 1e14)}
        h = _hs_id(e.get("hotspot")) if e.get("hotspot") is not None else None
        if ok_hs(h):
            ev["hotspot"] = h
        if e["type"] == "reading":
            ev["uSv_h"] = _num(e.get("uSv_h"), 0, 1e7)
            ev["note"] = _text(e.get("note"), 200)
        events.append(ev)
    return st, events


class SessionStore:
    """Sessions in memory, written through to sessions_dir/<id>.json. Thread-safe."""

    def __init__(self, directory: Path):
        self.dir = Path(directory)
        self.dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._cache: dict[str, dict] = {}

    def _path(self, sid: str) -> Path:
        return self.dir / f"{sid}.json"

    def _write(self, s: dict) -> None:
        p = self._path(s["id"])
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(s, separators=(",", ":")))
        tmp.replace(p)

    def _load(self, sid: str) -> dict | None:
        if not ID_RE.fullmatch(sid or ""):
            return None
        s = self._cache.get(sid)
        if s is None and self._path(sid).is_file():
            try:
                s = json.loads(self._path(sid).read_text())
            except ValueError:
                return None
            self._cache[sid] = s
        return s

    def create(self, fields: dict) -> dict:
        with self._lock:
            if sum(1 for _ in self.dir.glob("*.json")) >= MAX_SESSIONS:
                raise HTTPException(507, "session store full")
            sid = secrets.token_urlsafe(16)  # 22 chars, 128 bits
            now = time.time()
            s = {"id": sid, "rev": 1, "created": now, "updated": now, **fields, "devices": {}, "events": []}
            self._cache[sid] = s
            self._write(s)
            return json.loads(json.dumps(s))

    def get(self, sid: str) -> dict | None:
        with self._lock:
            s = self._load(sid)
            return json.loads(json.dumps(s)) if s else None

    def rev(self, sid: str) -> int | None:
        s = self._cache.get(sid)  # lock-free fast path for the SSE poll
        if s is not None:
            return s["rev"]
        with self._lock:
            s = self._load(sid)
            return s["rev"] if s else None

    def post_status(self, sid: str, status: dict, events: list[dict]) -> dict | None:
        with self._lock:
            s = self._load(sid)
            if s is None:
                return None
            dev = status["device"]
            now = time.time()
            if dev not in s["devices"] and len(s["devices"]) >= MAX_DEVICES:
                stale = min(s["devices"], key=lambda d: s["devices"][d].get("seen", 0))
                if now - s["devices"][stale].get("seen", 0) < DEVICE_STALE_S:
                    raise HTTPException(429, "too many devices in this session")
                del s["devices"][stale]
            first = dev not in s["devices"]
            s["devices"][dev] = {**status, "seen": now}
            seen_ids = {(e.get("device"), e.get("eid")) for e in s["events"] if e.get("eid")}
            if first:
                s["events"].append({"type": "join", "device": dev, "t": now})
            n_new = 0
            for e in events:
                if e.get("eid") and (dev, e["eid"]) in seen_ids:
                    continue  # re-sent after a lost response
                s["events"].append({**e, "device": dev, "t": now})
                n_new += 1
            del s["events"][:-MAX_EVENTS]
            s["rev"] += 1
            s["updated"] = now
            self._write(s)
            return {"rev": s["rev"], "accepted": n_new}

    def list(self) -> list[dict]:
        with self._lock:
            for p in self.dir.glob("*.json"):
                self._load(p.stem)
            items = [{k: v for k, v in s.items() if k != "events"} for s in self._cache.values()]
        return sorted(json.loads(json.dumps(items)), key=lambda s: s.get("updated", 0), reverse=True)


async def _read_json(request: Request, limit: int):
    try:
        declared = int(request.headers.get("content-length") or 0)
    except ValueError:
        raise HTTPException(400, "bad Content-Length")
    if declared > limit:
        raise HTTPException(413, "body too large")
    body = b""
    async for chunk in request.stream():
        body += chunk
        if len(body) > limit:
            raise HTTPException(413, "body too large")
    try:
        return json.loads(body)
    except (ValueError, RecursionError):
        raise HTTPException(400, "body must be JSON")


def _origin(request: Request, override: str | None) -> str:
    if override:
        if not ORIGIN_RE.fullmatch(override):
            raise HTTPException(400, "origin must be like https://host[:port]")
        if not _origin_ok(override, request):
            raise HTTPException(400, "origin must be this server or a LAN address")
        return override
    return str(request.base_url).rstrip("/")


def _origin_ok(origin: str, request: Request) -> bool:
    """The QR may point at this server's own host or at a private/loopback IP (localhost -> LAN), nowhere else."""
    host = re.sub(r":\d{1,5}$", "", origin.split("://", 1)[1]).strip("[]")
    if host.lower() == (request.url.hostname or "").lower():
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return host.lower().endswith(".local")
    return ip.is_private or ip.is_loopback or ip.is_link_local


def session_url(origin: str, sid: str) -> str:
    return f"{origin}/web/?session={sid}"


def add_session_routes(app: FastAPI, sessions_dir: Path, check_token: Callable[[Request], None]) -> SessionStore:
    store = SessionStore(sessions_dir)
    streams: dict[str, int] = {}

    def get_or_404(sid: str) -> dict:
        s = store.get(sid)
        if s is None:
            raise HTTPException(404, "no such session")
        return s

    @app.post("/api/sessions")
    async def sessions_create(request: Request):
        check_token(request)
        fields = clean_create(await _read_json(request, MAX_CREATE_BYTES))
        s = await run_in_threadpool(store.create, fields)
        return {"id": s["id"], "url": session_url(_origin(request, None), s["id"])}

    @app.get("/api/sessions")
    def sessions_list(request: Request):
        check_token(request)
        return store.list()

    @app.get("/api/sessions/{sid}")
    def sessions_get(sid: str):
        return get_or_404(sid)

    @app.post("/api/sessions/{sid}/status")
    async def sessions_status(sid: str, request: Request):
        s = await run_in_threadpool(get_or_404, sid)
        status, events = clean_status(await _read_json(request, MAX_STATUS_BYTES), s["hotspots"])
        return await run_in_threadpool(store.post_status, sid, status, events)

    @app.get("/api/sessions/{sid}/qr.svg")
    def sessions_qr(sid: str, request: Request, origin: str | None = None):
        get_or_404(sid)
        import qrcode
        import qrcode.image.svg
        img = qrcode.make(session_url(_origin(request, origin), sid),
                          image_factory=qrcode.image.svg.SvgPathImage, border=2)
        return Response(img.to_string(encoding="unicode"), media_type="image/svg+xml",
                        headers={"Cache-Control": "no-store"})

    @app.get("/api/sessions/{sid}/events")
    async def sessions_events(sid: str, request: Request):
        """Server-Sent Events: `event: session` with the full session JSON whenever it changes."""
        await run_in_threadpool(get_or_404, sid)
        if streams.get(sid, 0) >= MAX_STREAMS:
            raise HTTPException(429, "too many open streams for this session")
        streams[sid] = streams.get(sid, 0) + 1

        async def stream():
            try:
                yield "retry: 3000\n\n"
                last_rev, start = None, time.monotonic()
                last_out = start
                while True:
                    now = time.monotonic()
                    rev = store.rev(sid)
                    if rev is None:
                        break
                    if rev != last_rev:
                        s = await run_in_threadpool(store.get, sid)
                        if s is None:
                            break
                        last_rev = s["rev"]
                        last_out = now
                        yield f"id: {last_rev}\nevent: session\ndata: {json.dumps(s, separators=(',', ':'))}\n\n"
                    elif now - last_out > SSE_PING_S:
                        last_out = now
                        yield ": ping\n\n"
                    if now - start > SSE_MAX_S or await request.is_disconnected():
                        break
                    await asyncio.sleep(SSE_POLL_S)
            finally:
                streams[sid] -= 1
                if streams[sid] <= 0:
                    streams.pop(sid, None)

        return StreamingResponse(stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})

    return store
