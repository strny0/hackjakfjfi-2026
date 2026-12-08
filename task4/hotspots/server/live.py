"""Live link (recorder.js startLiveLink): the phone appends recorder events to <live>/<name>.jsonl so a developer
can follow a field test. Appending needs no token (MAX_LIVE_* cap the disk); listing and reading need the log token."""
from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path
from typing import Callable

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import PlainTextResponse

from .logs import read_body

MAX_LIVE_CHUNK = 512 * 1024        # one live-link POST
MAX_LIVE_FILE = 64 * 1024 * 1024   # one live stream file
MAX_LIVE_TOTAL = 512 * 1024 * 1024  # all live streams (appends are open: this bounds the disk they can use)
MAX_LIVE_STREAMS = 300
LIVE_RETENTION_S = 7 * 24 * 3600    # live streams (phone positions) older than this are deleted


def _prune(live_dir: Path) -> None:
    """Delete streams older than LIVE_RETENTION_S (call under the live lock)."""
    cutoff = time.time() - LIVE_RETENTION_S
    for f in live_dir.glob("*.jsonl") if live_dir.exists() else ():
        try:
            if f.stat().st_mtime < cutoff:
                f.unlink(missing_ok=True)
        except OSError:
            pass  # removed by a concurrent request


def _stream_path(live_dir: Path, name: str) -> Path:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", name):
        raise HTTPException(400, "bad stream name")
    return live_dir / f"{name}.jsonl"


def _make_room(live_dir: Path, path: Path, n_bytes: int) -> None:
    """Drop the oldest other streams until n_bytes more fit (with HOTSPOTS_LIVE=auto every AR run streams)."""
    if path.exists() and path.stat().st_size + n_bytes > MAX_LIVE_FILE:
        raise HTTPException(413, "stream full")
    files = sorted((f for f in live_dir.glob("*.jsonl") if f != path), key=lambda f: f.stat().st_mtime)
    total = sum(f.stat().st_size for f in files) + (path.stat().st_size if path.exists() else 0)
    while files and (len(files) + 1 > MAX_LIVE_STREAMS or total + n_bytes > MAX_LIVE_TOTAL):
        old = files.pop(0)
        total -= old.stat().st_size
        old.unlink(missing_ok=True)
    if total + n_bytes > MAX_LIVE_TOTAL:
        raise HTTPException(507, "live storage full")


def live_router(live_dir: Path, mode: Callable[[], str], check_token: Callable[[Request], None]) -> APIRouter:
    """mode() is the HOTSPOTS_LIVE setting (app.live_mode); "off" refuses appends."""
    router = APIRouter()
    lock = threading.Lock()
    with lock:
        _prune(live_dir)

    @router.post("/api/live/{name}")
    async def api_live_append(name: str, request: Request):
        path = _stream_path(live_dir, name)
        if mode() == "off":
            raise HTTPException(403, "the live link is disabled on this server")
        body = await read_body(request, MAX_LIVE_CHUNK, "chunk too large")
        try:
            events = json.loads(body).get("events")
        except (ValueError, AttributeError):
            raise HTTPException(400, "body must be {events: [...]}")
        if not isinstance(events, list) or not all(isinstance(e, dict) for e in events):
            raise HTTPException(400, "events must be a list of objects")
        lines = "".join(json.dumps(e, separators=(",", ":")) + "\n" for e in events)
        with lock:
            live_dir.mkdir(parents=True, exist_ok=True)
            _prune(live_dir)
            _make_room(live_dir, path, len(lines))
            with path.open("a", encoding="utf-8") as f:
                f.write(lines)
        return {"n": len(events)}

    @router.get("/api/live")
    def api_live_list(request: Request):
        check_token(request)
        with lock:
            _prune(live_dir)
        items = [{"name": f.stem, "size": f.stat().st_size, "mtime": f.stat().st_mtime}
                 for f in live_dir.glob("*.jsonl")] if live_dir.exists() else []
        return sorted(items, key=lambda i: i["mtime"], reverse=True)

    @router.get("/api/live/{name}")
    def api_live_read(name: str, request: Request, offset: int = 0):
        """Whole lines from byte offset on; X-Next-Offset is where the next poll starts."""
        check_token(request)
        path = _stream_path(live_dir, name)
        if not path.exists():
            raise HTTPException(404, "no such stream")
        with path.open("rb") as f:
            f.seek(max(0, offset))
            data = f.read(MAX_LIVE_CHUNK * 4)
        end = data.rfind(b"\n") + 1
        return PlainTextResponse(data[:end].decode("utf-8"), headers={"X-Next-Offset": str(max(0, offset) + end)})

    return router
