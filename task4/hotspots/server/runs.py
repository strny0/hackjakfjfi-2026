"""AR run summaries for the admin console (web/console.html).

An AR run is a recorder log (web/js/ar/recorder.js, format {v, meta, events}) that reached the server either as an
upload (POST /api/logs -> <logs>/<name>.json) or as a live-link stream (POST /api/live/<name> -> <live>/<name>.jsonl,
one event a line, starting with {k: 'meta'} and {k: 'sync', wall}). summarise_run turns one into a table row plus a
downsampled GPS track and a timeline of key events; RunIndex caches the summaries by file mtime and size.

GET /api/admin/runs (admin only: is_admin, the log token) lists every run without tracks plus the phones live right
now (fresh live streams and dig-session devices); GET /api/admin/runs/<source>/<name> is one run with its track,
timeline and its site's hotspots placed where the site is in the real world (null when the site is unknown). Nothing here identifies a person: the device is the browser's user agent shortened to OS and browser.
"""
from __future__ import annotations

import json
import math
import re
import threading
import time
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, HTTPException, Request

LIVE_NOW_S = 60          # a stream or session device updated this recently counts as live
MAX_TRACK_POINTS = 600   # per run in the detail view
MAX_TIMELINE = 300       # key events per run
MAX_RUNS = 500           # rows in the list
MIN_STEP_M = 3.0         # GPS jitter below this does not count as walking
MAX_ACC_M = 50.0         # fixes less accurate than this are left out of the distance
REACH_MIN_M = 3.0        # a hotspot counts as reached within max(its radius, this)

_A, _E2, _D2R = 6378137.0, 0.00669437999014, math.pi / 180


def _en(lat: float, lon: float, olat: float, olon: float) -> tuple[float, float]:
    """WGS84 local tangent plane, the same as web/js/core/geo.js llToEnu."""
    s = math.sin(olat * _D2R)
    w = math.sqrt(1 - _E2 * s * s)
    rm, rn = _A * (1 - _E2) / (w * w * w), _A / w
    return (lon - olon) * _D2R * rn * math.cos(olat * _D2R), (lat - olat) * _D2R * rm


def _ll(e: float, n: float, olat: float, olon: float) -> tuple[float, float]:
    """Inverse of _en: metres east/north of (olat, olon) -> (lat, lon), the same as web/js/core/geo.js enuToLl."""
    s = math.sin(olat * _D2R)
    w = math.sqrt(1 - _E2 * s * s)
    rm, rn = _A * (1 - _E2) / (w * w * w), _A / w
    return olat + n / rm / _D2R, olon + e / (rn * math.cos(olat * _D2R)) / _D2R


def dist_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    e, n = _en(b[0], b[1], a[0], a[1])
    return math.hypot(e, n)


def walked_m(fixes: list[tuple[float, float, float | None]]) -> float:
    """Distance walked along GPS fixes (lat, lon, acc): fixes with acc > MAX_ACC_M are skipped, and a step only
    counts once the phone is MIN_STEP_M from the last counted point, so standing still adds nothing."""
    total, anchor = 0.0, None
    for lat, lon, acc in fixes:
        if acc is not None and acc > MAX_ACC_M:
            continue
        if anchor is None:
            anchor = (lat, lon)
            continue
        d = dist_m(anchor, (lat, lon))
        if d >= MIN_STEP_M:
            total += d
            anchor = (lat, lon)
    return total


def short_device(ua: str) -> str:
    """'Android 14 · Chrome 131' from a user agent: OS and browser only."""
    ua = ua or ""
    os_ = ("Android " + m.group(1) if (m := re.search(r"Android (\d+)", ua))
           else "iOS " + m.group(1).replace("_", ".") if (m := re.search(r"(?:iPhone|CPU) OS (\d+(?:_\d+)?)", ua))
           else "iPad" if "iPad" in ua else "Windows" if "Windows" in ua
           else "macOS" if "Mac OS X" in ua else "Linux" if "Linux" in ua else "")
    br = ("Samsung " + m.group(1) if (m := re.search(r"SamsungBrowser/(\d+)", ua))
          else "Edge " + m.group(1) if (m := re.search(r"Edg[A-Za-z]*/(\d+)", ua))
          else "Firefox " + m.group(1) if (m := re.search(r"(?:Firefox|FxiOS)/(\d+)", ua))
          else "Chrome " + m.group(1) if (m := re.search(r"(?:Chrome|CriOS)/(\d+)", ua))
          else "Safari " + m.group(1) if (m := re.search(r"Version/(\d+).*Safari", ua))
          else "")
    out = " · ".join(x for x in (os_, br) if x)
    return out or (ua[:40] if ua else "unknown")


def _num(v) -> float | None:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _r(v, nd=1):
    return None if v is None else round(v, nd)


# Recorder 'event' names on the timeline (the rest, e.g. perf / minimap / device-tier, are diagnostics).
_EVENT_KINDS = {"start": "start", "final": "end", "recalibrate": "recal", "anchor": "anchor", "skyline": "skyline",
                "live-start": "live", "hold": "hold", "release": "release",
                "landmark-gps-conflict": "error"}


def _timeline_item(ev: dict) -> dict | None:
    """A key event as {kind, text} (text: short data detail, not translated), or None for diagnostics."""
    k = ev.get("k")
    if k == "event":
        name = str(ev.get("name") or "")
        if ev.get("error"):
            return {"kind": "error", "text": f"{name}: {str(ev['error'])[:80]}"}
        kind = _EVENT_KINDS.get(name)
        if not kind:
            return None
        if kind == "start":
            return {"kind": kind, "text": str(ev.get("provider") or "")}
        if kind == "anchor":
            return {"kind": kind, "text": f"{ev.get('from') or ''} -> {ev.get('to') or ''}".strip()}
        if kind == "skyline":
            s = _num(ev.get("sigmaDeg"))
            return {"kind": kind, "text": f"{ev.get('how') or ''}{f' ±{s:.1f}°' if s is not None else ''}".strip()}
        if kind == "error":
            return {"kind": kind, "text": name}
        return {"kind": kind, "text": ""}
    if k == "landmark":
        return {"kind": "point", "text": str(ev.get("label") or ev.get("id") or "")[:60]}
    if k == "tracking" and ev.get("reset"):
        return {"kind": "error", "text": f"tracking reset{': ' + str(ev['reason']) if ev.get('reason') else ''}"}
    if k == "flag":
        return {"kind": "flag", "text": ""}
    if k == "gap":
        return {"kind": "gap", "text": str(ev.get("dropped") or "")}
    return None


def summarise_run(meta: dict, events: list[dict], *, source: str, name: str, mtime: float,
                  hotspots: Callable[[str], list[dict] | None] | None = None, now: float | None = None) -> dict:
    """One AR run -> its summary. meta: recorder meta (startedAt epoch ms); events: recorder events (t = ms since
    start), for a live stream with its 'sync' events (wall = epoch ms at t). hotspots(site) -> [{id, e, n, radius_m}]
    in the data frame plus a function mapping (lat, lon) into it, or None (then nothing is reached).
    Times in the result are epoch seconds (started, last) or seconds since the start (t of track / timeline)."""
    now = time.time() if now is None else now
    meta = meta if isinstance(meta, dict) else {}
    offset = _num(meta.get("startedAt"))  # wall ms at t = 0; else from the first live 'sync' event
    t_max = 0.0
    fixes, track, timeline, last_heading = [], [], [], None
    calib_q, n_calib, n_points, n_flags, n_errors = None, 0, 0, 0, 0
    for ev in events:
        if not isinstance(ev, dict):
            continue
        t = _num(ev.get("t")) or 0.0
        k = ev.get("k")
        if k == "sync" and offset is None and _num(ev.get("wall")) is not None:
            offset = ev["wall"] - t
        if k in ("meta", "sync"):
            continue
        t_max = max(t_max, t)
        if k == "gps":
            lat, lon = _num(ev.get("lat")), _num(ev.get("lon"))
            if lat is not None and lon is not None and abs(lat) <= 90 and abs(lon) <= 180:
                acc = _num(ev.get("acc"))
                fixes.append((lat, lon, acc))
                track.append([round(lat, 7), round(lon, 7), round(t / 1000, 1), _r(acc)])
            continue
        if k == "heading":
            last_heading = _num(ev.get("deg"))
            continue
        if k == "calib":
            n_calib += 1
            q = ev.get("quality")
            if q != calib_q:
                sp, sd = _num(ev.get("sigmaPosM")), _num(ev.get("sigmaThetaDeg"))
                bits = [str(q or "")] + ([f"±{sp:.1f} m"] if sp is not None else []) + ([f"±{sd:.1f}°"] if sd is not None else [])
                timeline.append({"t": round(t / 1000, 1), "kind": "calib", "text": " ".join(b for b in bits if b)})
                calib_q = q
            continue
        item = _timeline_item(ev)
        if item:
            n_points += item["kind"] == "point"
            n_flags += item["kind"] == "flag"
            n_errors += item["kind"] == "error"
            timeline.append({"t": round(t / 1000, 1), **item})
    site = str(meta.get("site") or "")
    reached = []
    hs = hotspots(site) if hotspots and fixes else None
    if hs:
        spots, to_data = hs
        for h in spots:
            reach = max(REACH_MIN_M, _num(h.get("radius_m")) or 0)
            for (lat, lon, acc), pt in zip(fixes, track):
                if acc is not None and acc > MAX_ACC_M:
                    continue
                e, n = to_data(lat, lon)
                if math.hypot(e - h["e"], n - h["n"]) <= reach:
                    reached.append(str(h["id"]))
                    timeline.append({"t": pt[2], "kind": "reached", "text": f"#{h['id']}"})
                    break
    timeline.sort(key=lambda x: x["t"])
    if len(track) > MAX_TRACK_POINTS:  # keep the last fix
        step = len(track) / MAX_TRACK_POINTS
        track = [track[int(i * step)] for i in range(MAX_TRACK_POINTS - 1)] + [track[-1]]
    started_s = offset / 1000 if offset is not None else mtime - t_max / 1000
    last_s = started_s + t_max / 1000
    if source == "live":  # the stream's last append (also when its newest events are diagnostics only)
        last_s = max(last_s, mtime)
    last_fix = fixes[-1] if fixes else None
    return {
        "id": f"{source}/{name}", "source": source, "name": name,
        "label": str(meta.get("label") or "")[:80] or None, "site": site or None, "mode": str(meta.get("mode") or "") or None,
        "device": short_device(str(meta.get("ua") or "")),
        "started": round(started_s, 3), "last": round(last_s, 3), "duration_s": round(t_max / 1000, 1),
        "distance_m": round(walked_m(fixes), 1), "n_gps": len(fixes),
        "n_calib": n_calib, "calib_quality": calib_q, "n_points": n_points, "n_flags": n_flags, "n_errors": n_errors,
        "reached": reached, "live": source == "live" and now - mtime <= LIVE_NOW_S,
        "pos": ({"lat": last_fix[0], "lon": last_fix[1], "acc_m": _r(last_fix[2]), "heading": _r(last_heading)}
                if last_fix else None),
        "track": track, "timeline": timeline[:MAX_TIMELINE],
    }


def read_log(path: Path) -> tuple[dict, list[dict]]:
    """An uploaded log -> (meta, events); anything unreadable -> ({}, [])."""
    try:
        data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        return {}, []
    if not isinstance(data, dict):
        return {}, []
    ev = data.get("events")
    return (data.get("meta") if isinstance(data.get("meta"), dict) else {}), (ev if isinstance(ev, list) else [])


def read_stream(path: Path) -> tuple[dict, list[dict]]:
    """A live stream (.jsonl) -> (meta from its first {k: 'meta'} line, the other events)."""
    meta, events = {}, []
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return meta, events
    for line in text.splitlines():
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if not isinstance(ev, dict):
            continue
        if ev.get("k") == "meta" and not meta and isinstance(ev.get("meta"), dict):
            meta = ev["meta"]
        else:
            events.append(ev)
    return meta, events


class SiteHotspots:
    """Hotspots of the built-in results by manifest site (the AR run's meta.site), with the site -> data frame
    mapping of web/js/share/session.js siteToData. Re-read when manifest.json changes."""

    def __init__(self, results_dir: Path):
        self.results_dir = Path(results_dir)
        self._key, self._manifest, self._spots = None, None, []

    def _load(self) -> None:
        p = self.results_dir / "manifest.json"
        try:
            key = p.stat().st_mtime_ns
        except OSError:
            self._key, self._manifest, self._spots = None, None, []
            return
        if key == self._key:
            return
        self._key, self._manifest, self._spots = key, None, []
        try:
            m = json.loads(p.read_text(encoding="utf-8"))
            gj = json.loads((self.results_dir / m["hotspots"]).read_text(encoding="utf-8"))
            clon, clat = m["grid"]["center_wgs84"]
            ce, cn = m["grid"].get("center_3045") or (0.0, 0.0)
            spots = []
            for f in gj.get("features", []):
                p, g = f["properties"], f.get("geometry") or {}
                # Metres east/north of the data centre, the frame to_data maps into: from the WGS84 point, else
                # the EPSG:3045 offset (grid convergence < 1 deg, well inside a reach radius on a 100 m grid).
                if g.get("type") == "Point":
                    e, n = _en(float(g["coordinates"][1]), float(g["coordinates"][0]), clat, clon)
                else:
                    e, n = float(p["e"]) - ce, float(p["n"]) - cn
                spots.append({"id": p["id"], "e": e, "n": n, "radius_m": p.get("radius_m")})
            self._spots = spots
            self._manifest = m
        except (OSError, ValueError, KeyError, TypeError):
            self._spots = []

    def _site(self, site: str) -> dict | None:
        self._load()
        m = self._manifest
        s = (m or {}).get("sites", {}).get(site) if site else None
        return s if m and self._spots and isinstance(s, dict) else None

    @staticmethod
    def _frame(s: dict):
        """The site's similarity transform: (to_data(lat, lon) -> (e, n) in the data frame, from_data(e, n) ->
        (lat, lon) on the site, scale k: metres in the data -> metres on the site)."""
        th = (s.get("rotation_deg") or 0) * _D2R
        k = s["scale"] if isinstance(s.get("scale"), (int, float)) and s["scale"] > 0 else 1
        c, sn = math.cos(th), math.sin(th)
        clat, clon = s["center_lat"], s["center_lon"]

        def to_data(lat: float, lon: float) -> tuple[float, float]:
            e, n = _en(lat, lon, clat, clon)
            return (e * c - n * sn) / k, (e * sn + n * c) / k

        def from_data(e: float, n: float) -> tuple[float, float]:
            return _ll(k * (e * c + n * sn), k * (n * c - e * sn), clat, clon)

        return to_data, from_data, k

    def __call__(self, site: str):
        s = self._site(site)
        return (self._spots, self._frame(s)[0]) if s else None

    def placed(self, site: str, reached=()) -> list[dict] | None:
        """The hotspots where the site puts them in the real world: [{id, lat, lon, radius_m, reach_m, reached}]
        (radius_m: the hotspot's radius on the site or None; reach_m: how close counts as reached, both scaled with
        the site), or None when the site is not in the built-in results."""
        s = self._site(site)
        if not s:
            return None
        _, from_data, k = self._frame(s)
        got = {str(x) for x in reached}
        out = []
        for h in self._spots:
            lat, lon = from_data(h["e"], h["n"])
            r = _num(h.get("radius_m"))
            out.append({"id": h["id"], "lat": round(lat, 7), "lon": round(lon, 7),
                        "radius_m": _r(r * k if r is not None else None, 2),
                        "reach_m": round(max(REACH_MIN_M, r or 0) * k, 2), "reached": str(h["id"]) in got})
        return out


class RunIndex:
    """Summaries of the uploaded logs and live streams, re-parsed only when a file's mtime or size changes."""

    def __init__(self, logs_dir: Path, live_dir: Path, hotspots: Callable | None = None):
        self.logs_dir, self.live_dir, self.hotspots = Path(logs_dir), Path(live_dir), hotspots
        self._cache: dict[Path, tuple[tuple[int, int], dict]] = {}
        self._lock = threading.Lock()

    def _files(self):
        for source, d, pat in (("log", self.logs_dir, "*.json"), ("live", self.live_dir, "*.jsonl")):
            if d.is_dir():
                for f in d.glob(pat):
                    yield source, f

    def _summary(self, source: str, f: Path, now: float) -> dict | None:
        try:
            st = f.stat()
        except OSError:
            return None
        key = (st.st_mtime_ns, st.st_size)
        hit = self._cache.get(f)
        if hit and hit[0] == key:
            s = hit[1]
        else:
            meta, events = (read_log if source == "log" else read_stream)(f)
            s = summarise_run(meta, events, source=source, name=f.stem, mtime=st.st_mtime, hotspots=self.hotspots, now=now)
            self._cache[f] = (key, s)
        return {**s, "live": source == "live" and now - st.st_mtime <= LIVE_NOW_S}

    def runs(self, now: float | None = None) -> list[dict]:
        """Every run, newest first; a live stream that was also uploaded (same start and device) shows once,
        as the upload, with live_name set."""
        now = time.time() if now is None else now
        with self._lock:
            files = list(self._files())
            seen = {f for _, f in files}
            for gone in [p for p in self._cache if p not in seen]:
                del self._cache[gone]
            items = [s for src, f in files if (s := self._summary(src, f, now))]
        by_key: dict[tuple, dict] = {}
        out = []
        for s in sorted(items, key=lambda s: s["source"] != "log"):  # uploads first
            key = (s["started"], s["device"], s["site"], s["mode"])
            twin = by_key.get(key)
            if twin is not None and s["source"] == "live":
                twin["live_name"] = s["name"]
                twin["live"] = twin["live"] or s["live"]
                continue
            by_key.setdefault(key, s)
            out.append(s)
        return sorted(out, key=lambda s: s["last"], reverse=True)

    def get(self, source: str, name: str, now: float | None = None) -> dict | None:
        now = time.time() if now is None else now
        if source == "log":
            f = self.logs_dir / f"{name}.json"
        elif source == "live":
            f = self.live_dir / f"{name}.jsonl"
        else:
            return None
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", name) or not f.is_file():
            return None
        with self._lock:
            return self._summary(source, f, now)


def live_devices(sessions: list[dict], now: float) -> list[dict]:
    """Dig-session phones heard from within LIVE_NOW_S: device label as the phone set it, session, site, position."""
    out = []
    for s in sessions:
        for dev, d in (s.get("devices") or {}).items():
            seen = d.get("seen") or 0
            if now - seen > LIVE_NOW_S:
                continue
            pos = d.get("pos") or {}
            out.append({"kind": "session", "session": s.get("id"), "title": s.get("title"),
                        "device": d.get("name") or dev, "site": d.get("site") or s.get("site"),
                        "last": seen, "current": d.get("current"), "data_pos": d.get("data_pos"),
                        "pos": ({"lat": pos["lat"], "lon": pos["lon"], "acc_m": pos.get("acc_m"),
                                 "heading": d.get("heading")} if "lat" in pos and "lon" in pos else None)})
    return sorted(out, key=lambda x: x["last"], reverse=True)


def add_runs_routes(app: FastAPI, index: RunIndex, is_admin: Callable[[Request], bool],
                    sessions: Callable[[], list[dict]], live_mode: Callable[[], str]) -> None:
    def need_admin(request: Request) -> None:
        if not is_admin(request):
            raise HTTPException(403, "not available")

    @app.get("/api/admin/runs")
    def admin_runs(request: Request):
        need_admin(request)
        now = time.time()
        runs = index.runs(now)
        live = [{"kind": "run", "id": r["id"], "device": r["device"], "label": r["label"], "site": r["site"],
                 "mode": r["mode"], "last": r["last"], "pos": r["pos"]} for r in runs if r["live"]]
        rows = [{k: v for k, v in r.items() if k not in ("track", "timeline")} for r in runs[:MAX_RUNS]]
        return {"now": now, "live_mode": live_mode(), "live_now_s": LIVE_NOW_S, "total": len(runs),
                "runs": rows, "live": live + live_devices(sessions(), now)}

    @app.get("/api/admin/runs/{source}/{name}")
    def admin_run(source: str, name: str, request: Request):
        need_admin(request)
        r = index.get(source, name)
        if r is None:
            raise HTTPException(404, "no such run")
        placed = getattr(index.hotspots, "placed", None)
        return {**r, "hotspots": placed(r["site"], r["reached"]) if placed and r["site"] else None}
