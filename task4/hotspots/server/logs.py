"""AR run logs: POST /api/logs stores a recorder upload, GET lists and serves them (log token only)."""
from __future__ import annotations

import json
import re
import zlib
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse

MAX_LOG_BYTES = 25 * 1024 * 1024


async def read_body(request: Request, limit: int, too_large: str) -> bytes:
    """At most limit bytes; Content-Encoding: gzip (recorder.js encodeBody) is inflated under the same limit,
    so a small bomb cannot get past it."""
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


def _log_name(logs_dir: Path, label) -> str:
    slug = re.sub(r"[^a-z0-9-]+", "-", str(label or "").lower()).strip("-")[:40].strip("-")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    name = f"{stamp}-{slug}.json" if slug else f"{stamp}.json"
    n = 1
    while (logs_dir / name).exists():  # same-second uploads
        n += 1
        name = f"{stamp}-{slug}-{n}.json" if slug else f"{stamp}-{n}.json"
    return name


def logs_router(logs_dir: Path, check_token: Callable[[Request], None]) -> APIRouter:
    router = APIRouter()

    @router.post("/api/logs")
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
        name = _log_name(logs_dir, label)
        (logs_dir / name).write_bytes(body)
        return {"name": name, "url": f"/logs/{name}"}

    @router.get("/api/logs")
    def api_logs_list(request: Request):
        check_token(request)
        items = [{"name": f.name, "size": f.stat().st_size, "mtime": f.stat().st_mtime}
                 for f in logs_dir.glob("*.json")]
        return sorted(items, key=lambda i: i["mtime"], reverse=True)

    @router.get("/logs/{name}")
    def logs_file(name: str, request: Request):
        """Field traces with positions, so token only."""
        check_token(request)
        path = logs_dir / name
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json", name) or not path.is_file():
            raise HTTPException(404, "no such log")
        return FileResponse(path, media_type="application/json", headers={"Cache-Control": "no-store"})

    return router
