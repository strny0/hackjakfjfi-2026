"""Anonymous usage events and the admin overview.

POST /api/analytics appends one JSON line per event to analytics_dir/events.jsonl (gitignored) with the
server time. The uid is the random per-browser id (js/share/identity.js); nothing else identifies a person.
Bodies are size-capped and rate-limited per uid and per client address. GET /api/admin/stats (log token)
summarises users, sessions, spots, measurements and recent events; it never returns edit keys or hashes.
"""
from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from .sessions import ID_RE, UID_RE, RateLimiter, SessionStore, _read_json, _text, client_addr, summary

MAX_EVENT_BYTES = 4 * 1024
MAX_FILE_BYTES = 20 * 1024 * 1024    # events.jsonl rolls over to events.1.jsonl beyond this
UID_RATE = (60, 60.0)                # events per uid per minute
ADDR_RATE = (300, 60.0)              # events per client address per minute
MAX_PROPS = 10
EVENT_TYPES = {"page_view", "mode_start", "session_create", "session_edit", "spot_add",
               "measurement_add", "share_open", "calib_done"}
RECENT_EVENTS = 100
MAX_MAP_ITEMS = 5000


def clean_event(raw) -> dict:
    if not isinstance(raw, dict):
        raise HTTPException(400, "body must be a JSON object")
    uid = raw.get("uid")
    if not isinstance(uid, str) or not UID_RE.fullmatch(uid):
        raise HTTPException(400, "uid must match [A-Za-z0-9-]{8,64}")
    if raw.get("type") not in EVENT_TYPES:
        raise HTTPException(400, "unknown event type")
    ev = {"uid": uid, "type": raw["type"], "page": _text(raw.get("page"), 40)}
    sid = raw.get("session")
    if isinstance(sid, str) and ID_RE.fullmatch(sid):
        ev["session"] = sid
    props = raw.get("props")
    if isinstance(props, dict):
        clean = {}
        for k, v in list(props.items())[:MAX_PROPS]:
            k = _text(k, 24)
            if not k:
                continue
            if isinstance(v, bool) or v is None:
                clean[k] = v
            elif isinstance(v, (int, float)):
                clean[k] = v if v == v and abs(v) < 1e15 else None
            else:
                clean[k] = _text(v, 80)
        if clean:
            ev["props"] = clean
    return ev


class EventLog:
    def __init__(self, directory: Path):
        self.dir = Path(directory)
        self.path = self.dir / "events.jsonl"
        self._lock = threading.Lock()

    def append(self, ev: dict) -> None:
        line = json.dumps({"t": time.time(), **ev}, separators=(",", ":")) + "\n"
        with self._lock:
            self.dir.mkdir(parents=True, exist_ok=True)
            if self.path.is_file() and self.path.stat().st_size + len(line) > MAX_FILE_BYTES:
                self.path.replace(self.dir / "events.1.jsonl")
            with self.path.open("a", encoding="utf-8") as f:
                f.write(line)

    def read(self) -> list[dict]:
        out = []
        with self._lock:
            if not self.path.is_file():
                return out
            text = self.path.read_text(encoding="utf-8", errors="replace")
        for line in text.splitlines():
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if isinstance(ev, dict):
                out.append(ev)
        return out


def admin_stats(events: list[dict], sessions: list[dict], now: float | None = None) -> dict:
    """The admin overview: totals, per-user rows, per-session rows, recent events and all spots."""
    now = time.time() if now is None else now
    users: dict[str, dict] = {}

    def user(uid: str) -> dict:
        return users.setdefault(uid, {"uid": uid, "name": "", "first": None, "last": None, "events": 0,
                                      "sessions": 0, "spots": 0, "measurements": 0, "pages": {}})

    types: dict[str, int] = {}
    for ev in events:
        uid = ev.get("uid")
        if not isinstance(uid, str):
            continue
        u, t = user(uid), ev.get("t") or 0
        u["events"] += 1
        u["first"] = t if u["first"] is None else min(u["first"], t)
        u["last"] = t if u["last"] is None else max(u["last"], t)
        page = ev.get("page") or "?"
        u["pages"][page] = u["pages"].get(page, 0) + 1
        types[ev.get("type", "?")] = types.get(ev.get("type", "?"), 0) + 1
    rows, spots, meas = [], [], []
    for s in sessions:
        row = {**summary(s), "owner": s.get("owner")}
        rows.append(row)
        owner = s.get("owner")
        if owner:
            u = user(owner)
            u["sessions"] += 1
            u["name"] = u["name"] or s.get("created_by") or ""
            for t in (s.get("created"), s.get("updated")):
                if t:
                    u["first"] = t if u["first"] is None else min(u["first"], t)
                    u["last"] = t if u["last"] is None else max(u["last"], t)
            u["spots"] += len(s.get("spots") or [])
            u["measurements"] += len(s.get("measurements") or [])
        for p in s.get("spots") or []:
            spots.append({"session": s["id"], "title": s.get("title"), **{k: p.get(k) for k in (
                "id", "lat", "lon", "kind", "label", "uSv_h", "added_via", "by", "t")}})
        for m in s.get("measurements") or []:
            meas.append({"session": s["id"], **{k: m.get(k) for k in (
                "id", "lat", "lon", "uSv_h", "note", "added_via", "by", "t")}})
    user_rows = sorted(users.values(), key=lambda u: u["last"] or 0, reverse=True)
    day = now - 86400
    return {
        "now": now,
        "totals": {"users": len(users), "users_24h": sum(1 for u in users.values() if (u["last"] or 0) >= day),
                   "sessions": len(sessions), "spots": len(spots), "measurements": len(meas),
                   "events": len(events)},
        "event_types": types,
        "users": user_rows[:500],
        "sessions": rows,
        "events": [{k: ev.get(k) for k in ("t", "uid", "type", "page", "session", "props") if k in ev}
                   for ev in reversed(events[-RECENT_EVENTS:])],
        "spots": spots[:MAX_MAP_ITEMS],
        "measurements": meas[:MAX_MAP_ITEMS],
    }


def add_analytics_routes(app: FastAPI, analytics_dir: Path, check_token: Callable[[Request], None],
                         store: SessionStore) -> EventLog:
    log = EventLog(analytics_dir)
    per_uid, per_addr = RateLimiter(*UID_RATE), RateLimiter(*ADDR_RATE)

    @app.post("/api/analytics", status_code=204)
    async def analytics_post(request: Request):
        ev = clean_event(await _read_json(request, MAX_EVENT_BYTES))
        if not per_addr.allow(client_addr(request)) or not per_uid.allow(ev["uid"]):
            raise HTTPException(429, "too many events")
        await run_in_threadpool(log.append, ev)
        return Response(status_code=204)

    @app.get("/api/admin/stats")
    def analytics_admin(request: Request):
        check_token(request)
        return admin_stats(log.read(), store.all())

    return log
