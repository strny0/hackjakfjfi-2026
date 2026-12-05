"""Dig sessions: the survey team plans an ordered list of hotspots, hands it to the excavator crew's phone
(QR code) and a supervisor watches live status (heartbeats, Server-Sent Events).

Storage: one JSON file per session in sessions_dir (gitignored). The session id is a random capability:
anyone holding it may read the plan (the operator view). Anyone may create a session; the creator gets a secret
edit_key (only its sha256 is stored) that PATCH / DELETE need, and the session records owner = the creator's
anonymous uid (X-Hotspots-User header or hs_uid cookie). The operators' phones post status with the session's
operator key (X-Operator-Key; the QR link carries it as &op=, see operator_key): HMAC of the session id under a
per-server secret (sessions_dir/.operator-secret), so nothing per session is stored and any manager can re-issue it.
Where the phones are (device pos / heading / readings) is shown only to a manager: the edit key (X-Edit-Key, or
?key= for an EventSource), the owner uid or the admin. GET /api/sessions/all (every session's summary) and the full
records of all sessions (GET /api/sessions) need X-Log-Token (HOTSPOTS_LOG_TOKEN); the token also edits any.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import ipaddress
import json
import math
import os
import re
import secrets
import threading
import time
from collections import deque
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import Response, StreamingResponse
from starlette.concurrency import run_in_threadpool

from ..io.readings import readings_csv, readings_geojson

MAX_CREATE_BYTES = 8 * 1024 * 1024  # a duplicate or an imported session file carries a full survey grid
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
MAX_SPOTS = 300
MAX_MEASUREMENTS = 20000  # an imported survey grid (the hackathon CSV has 10 201 points)
MAX_PATCH_BYTES = 6 * 1024 * 1024
CREATE_RATE = (30, 3600.0)  # sessions per client address per window (anyone may create one)
SPOT_KINDS = ("source", "pit", "note")
ADDED_VIA = ("map", "sim", "ar", "import")
HS_STATES = ("pending", "arrived", "digging", "done", "skipped")
EVENT_TYPES = {"select", "arrive", "dig", "done", "skip", "reopen", "reading", "join"}
SSE_POLL_S = 0.5        # store revision check interval
SSE_PING_S = 15.0       # comment line keeps proxies from closing an idle stream
SSE_MAX_S = 300.0       # the stream ends after this; EventSource reconnects on its own
DELTA_LOG = 64          # recent PATCH deltas kept per session for ?delta=1 streams
DELTA_LOG_BYTES = 8 * 1024 * 1024  # ... and at most this much of their JSON (the newest is always kept)

ID_RE = re.compile(r"[A-Za-z0-9_-]{16,64}")
HS_ID_RE = re.compile(r"[A-Za-z0-9_.-]{1,32}")
SITE_RE = re.compile(r"[A-Za-z0-9_-]{1,40}")
UID_RE = re.compile(r"[A-Za-z0-9-]{8,64}")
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
    now = time.time()
    spots = _clean_items(raw.get("spots"), clean_spot, MAX_SPOTS, "spots", now)
    measurements = _clean_items(raw.get("measurements"), clean_measurement, MAX_MEASUREMENTS, "measurements", now)
    return {"site": site, "title": _text(raw.get("title"), 120) or "Dig session",
            "created_by": _text(raw.get("created_by"), 60), "description": _text(raw.get("description"), 2000, True),
            "hotspots": hotspots, "notes": notes, "landmarks": landmarks,
            "spots": spots, "measurements": measurements}


def _item_base(d, what: str, now: float) -> dict:
    if not isinstance(d, dict):
        raise HTTPException(400, f"each {what} must be an object")
    iid = _hs_id(d.get("id")) if d.get("id") is not None else None
    if iid is None:
        raise HTTPException(400, f"{what} id must match [A-Za-z0-9_.-]{{1,32}}")
    ll = _latlon(d)
    if ll is None:
        raise HTTPException(400, f"{what} {iid} needs numeric lat and lon")
    via = d.get("added_via")
    return {"id": iid, **ll, "note": _text(d.get("note"), 500, multiline=True),
            "added_via": via if via in ADDED_VIA else "map", "by": _text(d.get("by"), 60),
            "t": _num(d.get("t"), 0, 1e14) or now}


def clean_spot(d, now: float) -> dict:
    """A manager's custom spot: a suspected source, a pit to dig, or a note."""
    out = _item_base(d, "spot", now)
    kind = d.get("kind")
    out["kind"] = kind if kind in SPOT_KINDS else "pit"
    out["label"] = _text(d.get("label"), 80)
    v, r = _num(d.get("uSv_h"), 0, 1e7), _num(d.get("radius_m"), 0.1, 50)
    if v is not None:
        out["uSv_h"] = v
    if r is not None:
        out["radius_m"] = r
    return out


def clean_measurement(d, now: float) -> dict:
    out = _item_base(d, "measurement", now)
    v = _num(d.get("uSv_h"), 0, 1e7)
    if v is None:
        raise HTTPException(400, f"measurement {out['id']} needs uSv_h between 0 and 1e7")
    out["uSv_h"] = v
    return out


def _clean_items(raw, fn, cap: int, what: str, now: float) -> list[dict]:
    raw = raw or []
    if not isinstance(raw, list) or len(raw) > cap:
        raise HTTPException(400, f"{what} must be a list of at most {cap}")
    out: dict[str, dict] = {}
    for d in raw:
        it = fn(d, now)
        out[it["id"]] = it  # a repeated id: the last one wins
    return list(out.values())


PATCH_FIELDS = ("site", "title", "created_by", "description", "hotspots", "notes", "landmarks")


def apply_patch(s: dict, raw) -> dict:
    """Apply a PATCH body to session s in place. Scalar fields and hotspots/notes/landmarks replace;
    `spots` / `measurements` are upserts by id; `delete` lists spot / measurement ids to drop.
    Returns the change: {set: {field: value}, delete: [ids], upsert: {spots: [...], measurements: [...]}}
    (deletes apply before upserts; upserted items as stored, with the creation time and author they keep)."""
    if not isinstance(raw, dict):
        raise HTTPException(400, "body must be a JSON object")
    c = clean_create(raw)
    for k in PATCH_FIELDS:
        if k in raw:
            s[k] = c[k]
    dels = raw.get("delete") or []
    if not isinstance(dels, list) or len(dels) > MAX_SPOTS + MAX_MEASUREMENTS:
        raise HTTPException(400, "delete must be a list of ids")
    drop = {h for h in (_hs_id(v) for v in dels) if h is not None}
    delta = {"set": {k: s[k] for k in PATCH_FIELDS if k in raw}, "delete": sorted(drop), "upsert": {}}
    for key, cap in (("spots", MAX_SPOTS), ("measurements", MAX_MEASUREMENTS)):
        items = {it["id"]: it for it in s.get(key) or [] if it["id"] not in drop}
        for it in c[key]:
            old = items.get(it["id"])
            if old:
                it["t"] = old.get("t", it["t"])  # creation time and author stay with the item
                it["by"] = old.get("by") or it["by"]
            items[it["id"]] = it
        if len(items) > cap:
            raise HTTPException(400, f"at most {cap} {key} per session")
        s[key] = list(items.values())
        delta["upsert"][key] = c[key]
    return delta


def key_hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


SECRET_KEYS = ("edit_key_hash", "owner")
DEVICE_PRIVATE = ("pos", "data_pos", "heading", "data_heading", "readings")  # where a phone is: managers only


def without_positions(devices: dict | None) -> dict:
    """The devices as anyone holding the session id sees them: name, progress, calibration; no positions."""
    return {d: {k: v for k, v in st.items() if k not in DEVICE_PRIVATE} for d, st in (devices or {}).items()}


def public(s: dict, full: bool = True) -> dict:
    """What anyone holding the session id may see: no edit key hash, no owner uid; full=False (not a manager):
    no device positions either."""
    out = {k: v for k, v in s.items() if k not in SECRET_KEYS}
    if not full and "devices" in out:
        out["devices"] = without_positions(out["devices"])
    return out


def uid_of(request: Request) -> str | None:
    """The caller's anonymous id: X-Hotspots-User header, else the hs_uid cookie; None when absent or malformed."""
    v = request.headers.get("X-Hotspots-User") or request.cookies.get("hs_uid") or ""
    return v if UID_RE.fullmatch(v) else None


def client_addr(request: Request) -> str:
    return request.client.host if request.client else "?"


class RateLimiter:
    """At most n hits per key in a sliding window of w seconds (in memory, per process)."""

    def __init__(self, n: int, w: float, max_keys: int = 10000):
        self.n, self.w, self.max_keys = n, w, max_keys
        self._hits: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        with self._lock:
            if len(self._hits) > self.max_keys:  # drop idle keys
                self._hits = {k: v for k, v in self._hits.items() if v and now - v[-1] < self.w}
            hits = [t for t in self._hits.get(key, []) if now - t < self.w]
            ok = len(hits) < self.n
            if ok:
                hits.append(now)
            self._hits[key] = hits
            return ok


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
        self._meas_json: dict[str, tuple[list, str]] = {}  # sid -> (measurements list, its JSON)
        self._frames: dict[str, dict[bool, tuple[int, int, str]]] = {}  # sid -> {full: (rev, plan_rev, JSON)}
        self._deltas: dict[str, deque] = {}  # sid -> recent (rev, plan_rev, delta JSON) of PATCHes, oldest first
        self._op_secret = self._operator_secret()

    def _operator_secret(self) -> bytes:
        """The per-server secret operator keys derive from, created once (mode 0600) beside the session files."""
        p = self.dir / ".operator-secret"
        try:
            fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            return p.read_bytes()
        with os.fdopen(fd, "wb") as f:
            f.write(secrets.token_bytes(32))
        return p.read_bytes()

    def operator_key(self, sid: str) -> str:
        """The session's operator key: what the crew's phones present to post status (the QR link's &op=)."""
        mac = hmac.new(self._op_secret, sid.encode(), hashlib.sha256).digest()
        return base64.urlsafe_b64encode(mac).decode().rstrip("=")[:32]

    def is_operator(self, sid: str, key: str | None) -> bool:
        return bool(key) and hmac.compare_digest(key.encode(), self.operator_key(sid).encode())

    def is_owner(self, sid: str, uid: str | None) -> bool:
        with self._lock:
            s = self._load(sid)
            owner = s.get("owner") if s else None
        return bool(uid and isinstance(owner, str)) and hmac.compare_digest(owner.encode(), uid.encode())

    def _path(self, sid: str) -> Path:
        return self.dir / f"{sid}.json"

    def _dumps(self, s: dict, skip: tuple[str, ...] = ()) -> str:
        """s as compact JSON without the keys in skip. The measurements list (up to MAX_MEASUREMENTS; only
        PATCH replaces it, never mutates it) is encoded once per list object and spliced in, so heartbeats
        and SSE frames of a session holding an imported grid do not re-encode it."""
        light = {k: v for k, v in s.items() if k != "measurements" and k not in skip}
        out = json.dumps(light, separators=(",", ":"))
        meas = s.get("measurements")
        if meas is None:
            return out
        hit = self._meas_json.get(s["id"])
        if hit is None or hit[0] is not meas:
            hit = (meas, json.dumps(meas, separators=(",", ":")))
            self._meas_json[s["id"]] = hit
        return f'{out[:-1]},"measurements":{hit[1]}}}'

    def _write(self, s: dict) -> None:
        p = self._path(s["id"])
        tmp = p.with_suffix(".tmp")
        tmp.write_text(self._dumps(s))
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

    def create(self, fields: dict, owner: str | None = None, edit_key_hash: str | None = None) -> dict:
        with self._lock:
            if sum(1 for _ in self.dir.glob("*.json")) >= MAX_SESSIONS:
                raise HTTPException(507, "session store full")
            sid = secrets.token_urlsafe(16)  # 22 chars, 128 bits
            now = time.time()
            s = {"id": sid, "rev": 1, "plan_rev": 1, "created": now, "updated": now, **fields,
                 "owner": owner, "edit_key_hash": edit_key_hash, "devices": {}, "events": []}
            self._cache[sid] = s
            self._write(s)
            return json.loads(json.dumps(s))

    def can_edit(self, sid: str, key: str | None) -> bool:
        with self._lock:
            s = self._load(sid)
            h = s.get("edit_key_hash") if s else None
        return bool(h and key) and hmac.compare_digest(key_hash(key), h)

    def patch(self, sid: str, raw) -> dict | None:
        """Apply a PATCH body; summary() of the result plus its rev, or None when there is no such session.
        The change is logged as a delta frame for ?delta=1 streams."""
        with self._lock:
            s = self._load(sid)
            if s is None:
                return None
            draft = dict(s)  # apply_patch replaces fields and lists, never mutates them: a shallow copy is enough
            delta = apply_patch(draft, raw)  # raises before anything is stored
            draft["rev"] += 1
            draft["plan_rev"] = draft.get("plan_rev", 1) + 1
            draft["updated"] = time.time()
            self._write(draft)
            self._cache[sid] = draft
            frame = json.dumps({"id": sid, "rev": draft["rev"], "plan_rev": draft["plan_rev"],
                                "base": s.get("plan_rev", 1), "updated": draft["updated"], **delta},
                               separators=(",", ":"))
            log = self._deltas.setdefault(sid, deque())
            log.append((draft["rev"], draft["plan_rev"], frame))
            size = sum(len(e[2]) for e in log)
            while len(log) > 1 and (len(log) > DELTA_LOG or size > DELTA_LOG_BYTES):
                size -= len(log.popleft()[2])
            return {**summary(draft), "rev": draft["rev"]}

    def delete(self, sid: str) -> bool:
        with self._lock:
            if self._load(sid) is None:
                return False
            for c in (self._cache, self._meas_json, self._frames, self._deltas):
                c.pop(sid, None)
            self._path(sid).unlink(missing_ok=True)
            return True

    def frame(self, sid: str, full: bool = True) -> tuple[int, int, str] | None:
        """(rev, plan_rev, public session JSON), encoded once per revision, shared by every reader and stream.
        full=False (not a manager): the devices without their positions (public(s, full=False))."""
        with self._lock:
            s = self._load(sid)
            if s is None:
                return None
            frames = self._frames.setdefault(sid, {})
            hit = frames.get(full)
            if hit is None or hit[0] != s["rev"]:
                src = s if full else {**s, "devices": without_positions(s.get("devices"))}
                hit = (s["rev"], s.get("plan_rev", 1), self._dumps(src, skip=SECRET_KEYS))
                frames[full] = hit
            return hit

    def status_frame(self, sid: str, full: bool = True) -> str | None:
        """The live part of a session (devices, events) as JSON: what a heartbeat changes."""
        with self._lock:
            s = self._load(sid)
            if s is None:
                return None
            out = {k: s.get(k) for k in ("id", "rev", "plan_rev", "updated", "devices", "events")}
            if not full:
                out["devices"] = without_positions(out["devices"])
            return json.dumps(out, separators=(",", ":"))

    def deltas_since(self, sid: str, base: int) -> list[tuple[int, int, str]] | None:
        """The logged PATCH deltas that take plan_rev base to the current one, oldest first ([] when base is
        current); None when the log does not cover that (a restart, an old base): send a full frame then."""
        with self._lock:
            s = self._load(sid)
            if s is None:
                return None
            cur = s.get("plan_rev", 1)
            out = [e for e in self._deltas.get(sid, ()) if e[1] > base]
            return out if base <= cur and len(out) == cur - base and (not out or out[0][1] == base + 1) else None

    def revs(self, sid: str) -> tuple[int, int] | None:
        """(rev, plan_rev), lock-free for a cached session (the SSE poll)."""
        s = self._cache.get(sid)
        if s is None:
            with self._lock:
                s = self._load(sid)
        return (s["rev"], s.get("plan_rev", 1)) if s else None

    def dig_ids(self, sid: str) -> list[str] | None:
        with self._lock:
            s = self._load(sid)
            return dig_ids(s) if s else None

    def summaries(self, owner: str | None = None) -> list[dict]:
        """summary() of every session (of owner's when given), newest updated first; no session copies."""
        with self._lock:
            for p in self.dir.glob("*.json"):
                self._load(p.stem)
            items = [summary(s) for s in self._cache.values() if owner is None or s.get("owner") == owner]
        return sorted(items, key=lambda s: s.get("updated") or 0, reverse=True)

    def all(self) -> list[dict]:
        """Every session (deep copies), newest first; callers strip secrets."""
        with self._lock:
            for p in self.dir.glob("*.json"):
                self._load(p.stem)
            items = json.loads(json.dumps(list(self._cache.values())))
        return sorted(items, key=lambda s: s.get("updated", 0), reverse=True)

    def get(self, sid: str) -> dict | None:
        with self._lock:
            s = self._load(sid)
            return json.loads(json.dumps(s)) if s else None

    def site(self, sid: str) -> str | None:
        """The session's site ("" when unset), None when there is no such session; no copy of the session."""
        with self._lock:
            s = self._load(sid)
            return (s.get("site") or "") if s else None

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
        return [{k: v for k, v in s.items() if k not in ("events", "edit_key_hash")} for s in self.all()]

    def mine(self, uid: str) -> list[dict]:
        return self.summaries(owner=uid) if uid else []

    def sizes(self) -> dict[str, int]:
        """Bytes on disk of each session file (an imported survey grid lives in its session's file)."""
        out = {}
        for p in self.dir.glob("*.json"):
            try:
                out[p.stem] = p.stat().st_size
            except OSError:
                pass
        return out


def summary(s: dict) -> dict:
    return {"id": s["id"], "title": s.get("title"), "site": s.get("site"), "created": s.get("created"),
            "updated": s.get("updated"), "created_by": s.get("created_by"), "plan_rev": s.get("plan_rev", 1),
            "n_hotspots": len(s.get("hotspots") or []), "n_spots": len(s.get("spots") or []),
            "n_measurements": len(s.get("measurements") or []), "n_devices": len(s.get("devices") or {})}


def dig_ids(s: dict) -> list[str]:
    """Ids the operator may report on: the planned pipeline hotspots, then custom pit / source spots."""
    return list(s.get("hotspots") or []) + [p["id"] for p in s.get("spots") or [] if p.get("kind") in ("pit", "source")]


async def read_body(request: Request, limit: int) -> bytes:
    """The request body; 413 beyond limit bytes (checked before and while reading)."""
    try:
        declared = int(request.headers.get("content-length") or 0)
    except ValueError:
        raise HTTPException(400, "bad Content-Length")
    if declared > limit:
        raise HTTPException(413, "body too large")
    body = bytearray()  # += on bytes would copy the whole body per chunk
    async for chunk in request.stream():
        body += chunk
        if len(body) > limit:
            raise HTTPException(413, "body too large")
    return bytes(body)


async def _read_json(request: Request, limit: int):
    body = await read_body(request, limit)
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


def chooser_url(start_url: str) -> str:
    """A share QR's link: the landing chooser (web/open.html: AR on site, tabletop, cancel) with the start page's
    query. Its "Open AR on site" goes on to the start page with the same query, so old /web/?... links keep working."""
    return start_url.replace("/web/?", "/web/open.html?", 1)


def add_session_routes(app: FastAPI, sessions_dir: Path, check_token: Callable[[Request], None],
                       is_admin: Callable[[Request], bool] = lambda r: False,
                       site_results: Callable[[str], str | None] = lambda site: None) -> SessionStore:
    """site_results(session site) -> the results URL of an uploaded site (None for a built-in placement)."""
    store = SessionStore(sessions_dir)
    streams: dict[str, int] = {}
    create_limit = RateLimiter(*CREATE_RATE)

    def get_or_404(sid: str) -> dict:
        s = store.get(sid)
        if s is None:
            raise HTTPException(404, "no such session")
        return s

    def exists_or_404(sid: str) -> None:
        if store.revs(sid) is None:  # no deep copy of a session holding thousands of measurements
            raise HTTPException(404, "no such session")

    def frame_response(sid: str, full: bool = True) -> Response:
        f = store.frame(sid, full)
        if f is None:
            raise HTTPException(404, "no such session")
        return Response(f[2], media_type="application/json")

    def is_manager(sid: str, request: Request) -> bool:
        """The admin, the owner device, or the edit key (X-Edit-Key, or ?key= where headers cannot be set)."""
        return (is_admin(request) or store.is_owner(sid, uid_of(request))
                or store.can_edit(sid, request.headers.get("X-Edit-Key") or request.query_params.get("key")))

    def require_edit(sid: str, request: Request) -> None:
        exists_or_404(sid)
        if is_admin(request):
            return
        if not store.can_edit(sid, request.headers.get("X-Edit-Key")):
            raise HTTPException(403, "bad or missing X-Edit-Key")

    @app.post("/api/sessions")
    async def sessions_create(request: Request):
        if not is_admin(request) and not create_limit.allow(client_addr(request)):
            raise HTTPException(429, "too many new sessions, try again later")
        fields = clean_create(await _read_json(request, MAX_CREATE_BYTES))
        key = secrets.token_urlsafe(24)
        s = await run_in_threadpool(store.create, fields, uid_of(request), key_hash(key))
        return {"id": s["id"], "url": session_url(_origin(request, None), s["id"]), "edit_key": key,
                "operator_key": store.operator_key(s["id"])}

    @app.get("/api/sessions")
    def sessions_list(request: Request):
        check_token(request)
        return store.list()

    @app.get("/api/my/sessions")
    def sessions_mine(request: Request):
        uid = uid_of(request)
        if uid is None:
            raise HTTPException(400, "X-Hotspots-User header required")
        return store.mine(uid)

    @app.get("/api/sessions/all")  # before /api/sessions/{sid}, which would take "all" for an id
    def sessions_all(request: Request):
        """Every session's summary, newest updated first (no edit keys, owners or contents); the admin only:
        the ids are capabilities. A device lists its own with GET /api/my/sessions."""
        if not is_admin(request):
            raise HTTPException(403, "the list of all sessions needs the admin token")
        return store.summaries()

    @app.get("/api/sessions/{sid}")
    def sessions_get(sid: str, request: Request):
        """The session; device positions only for a manager (is_manager)."""
        exists_or_404(sid)
        return frame_response(sid, is_manager(sid, request))

    @app.get("/api/sessions/{sid}/operator")
    def sessions_operator(sid: str, request: Request):
        """The operator key and the crew's link carrying it (what the QR encodes); managers only."""
        exists_or_404(sid)
        if not is_manager(sid, request):
            raise HTTPException(403, "bad or missing X-Edit-Key")
        op = store.operator_key(sid)
        return {"operator_key": op,
                "url": chooser_url(session_url(_origin(request, None), sid) + f"&role=operator&op={op}")}

    @app.patch("/api/sessions/{sid}")
    async def sessions_patch(sid: str, request: Request, slim: int = 0):
        """The updated session; with ?slim=1 only its summary and rev (an import in chunks does not download
        the whole grid after every chunk)."""
        await run_in_threadpool(require_edit, sid, request)
        raw = await _read_json(request, MAX_PATCH_BYTES)
        out = await run_in_threadpool(store.patch, sid, raw)
        if out is None:
            raise HTTPException(404, "no such session")
        return out if slim else await run_in_threadpool(frame_response, sid)

    @app.get("/api/sessions/{sid}/export")
    def sessions_export(request: Request, sid: str, what: str = "session",
                        fmt: str | None = Query(None, alias="format")):
        """A download: what=session (format=json, re-importable via POST /api/sessions) or what=readings
        (the measurements, format=csv or geojson; POST /api/readings/parse reads both back)."""
        if what not in ("session", "readings"):
            raise HTTPException(400, "what must be session or readings")
        fmt = fmt or ("json" if what == "session" else "csv")
        s = get_or_404(sid)
        if what == "session":
            if fmt != "json":
                raise HTTPException(400, "a session exports as format=json")
            body, media = json.dumps({"format": "hotspots-session", "version": 1,
                                      **public(s, is_manager(sid, request))},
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

    @app.delete("/api/sessions/{sid}")
    def sessions_delete(sid: str, request: Request):
        require_edit(sid, request)
        return {"deleted": store.delete(sid)}

    @app.post("/api/sessions/{sid}/status")
    async def sessions_status(sid: str, request: Request):
        """A phone's heartbeat: the operator key (X-Operator-Key, from the QR link), or a manager."""
        ids = await run_in_threadpool(store.dig_ids, sid)
        if ids is None:
            raise HTTPException(404, "no such session")
        if not (store.is_operator(sid, request.headers.get("X-Operator-Key"))
                or await run_in_threadpool(is_manager, sid, request)):
            raise HTTPException(403, "bad or missing X-Operator-Key: scan the session's QR code again")
        status, events = clean_status(await _read_json(request, MAX_STATUS_BYTES), ids)
        return await run_in_threadpool(store.post_status, sid, status, events)

    @app.get("/api/sessions/{sid}/qr.svg")
    def sessions_qr(sid: str, request: Request, origin: str | None = None):
        """The crew's QR code. For a manager (is_manager: the owner's cookie, ?key=<edit key>) it carries the
        operator key (&op=), so the phones that scan it may post status; otherwise it is a view-only link."""
        site = store.site(sid)
        if site is None:
            raise HTTPException(404, "no such session")
        import qrcode
        import qrcode.image.svg
        results = site_results(site)  # an uploaded site: the field app loads its results
        op = f"&op={store.operator_key(sid)}" if is_manager(sid, request) else ""
        img = qrcode.make(chooser_url(session_url(_origin(request, origin), sid) + "&role=operator" + op
                                      + (f"&results={results}" if results else "")),
                          image_factory=qrcode.image.svg.SvgPathImage, border=2)
        return Response(img.to_string(encoding="unicode"), media_type="image/svg+xml",
                        headers={"Cache-Control": "no-store"})

    @app.get("/api/sessions/{sid}/events")
    async def sessions_events(sid: str, request: Request, split: int = 0, delta: int = 0,
                              since: int | None = None):
        """Server-Sent Events: `event: session` with the full session JSON whenever it changes.

        ?split=1: a heartbeat (no plan change) sends only `event: status` {id, rev, plan_rev, updated, devices,
        events}, so a session holding an imported grid is not re-sent on every heartbeat; full frames follow
        plan_rev. Event ids are "<rev>.<plan_rev>": a reconnect (Last-Event-ID) or ?since=<plan_rev> naming the
        current plan_rev starts with a status frame instead of the full session.
        ?delta=1 (implies split): a plan change made by PATCH is sent as `event: delta` {id, rev, plan_rev,
        base, updated, set, delete, upsert} (see apply_patch), one per PATCH, to apply on top of plan_rev base
        (refetch the session when base is not the plan_rev held). A full frame is sent when the deltas are not
        at hand (no since, a server restart, a long gap)."""
        split = split or delta
        if split:
            m = re.fullmatch(r"\d{1,12}\.(\d{1,12})", request.headers.get("last-event-id", "").strip())
            since = int(m.group(1)) if m else since
        await run_in_threadpool(exists_or_404, sid)
        full = await run_in_threadpool(is_manager, sid, request)  # device positions for managers only
        if streams.get(sid, 0) >= MAX_STREAMS:
            raise HTTPException(429, "too many open streams for this session")
        streams[sid] = streams.get(sid, 0) + 1

        async def stream():
            try:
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
            finally:
                streams[sid] -= 1
                if streams[sid] <= 0:
                    streams.pop(sid, None)

        return StreamingResponse(stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})

    return store
