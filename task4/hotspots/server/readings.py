"""POST /api/readings/parse: an uploaded file to dose-rate readings (the parsers are in hotspots.io.readings)."""
from __future__ import annotations

import threading
from typing import Callable

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from ..io.readings import MAX_READINGS, parse_multipart, parse_readings

MAX_UPLOAD_BYTES = 80 * 1024 * 1024
PARSE_CONCURRENCY = 2      # files parsed at once (each may hold ~3x its size in memory)
PARSE_RATE = (60, 3600.0)  # parses per client address per window


def _int_field(v, default: int, what: str) -> int:
    if v is None or v == "":
        return default
    try:
        n = int(v)
    except ValueError:
        raise HTTPException(400, f"{what} must be a whole number")
    if n < 1:
        raise HTTPException(400, f"{what} must be >= 1")
    return n


def add_readings_routes(app: FastAPI, is_admin: Callable[[Request], bool] = lambda r: False) -> None:
    from .sessions import RateLimiter, client_addr, read_body
    busy = threading.BoundedSemaphore(PARSE_CONCURRENCY)
    limit = RateLimiter(*PARSE_RATE)

    @app.post("/api/readings/parse")
    async def readings_parse(request: Request):
        """multipart/form-data: file, optional every (keep every n-th row) and max (readings, <= 20000).
        A raw body (e.g. text/csv) works too, with ?name=&every=&max= in the query."""
        if not is_admin(request) and not limit.allow(client_addr(request)):
            raise HTTPException(429, "too many files parsed, try again later")
        if not busy.acquire(blocking=False):
            raise HTTPException(429, "the server is parsing other files, try again in a moment")
        try:
            body = await read_body(request, MAX_UPLOAD_BYTES + 64 * 1024)
            ctype = request.headers.get("content-type") or ""
            q = request.query_params
            if ctype.lower().startswith("multipart/form-data"):
                try:
                    parts = parse_multipart(body, ctype)
                except ValueError as e:
                    raise HTTPException(400, str(e))
                del body
                if "file" not in parts:
                    raise HTTPException(400, "multipart field 'file' missing")
                filename, data = parts.pop("file")
                fields = {k: v.decode("utf-8", "replace").strip() for k, (_, v) in parts.items()}
            else:
                filename, data, fields = q.get("name"), body, {}
            if len(data) > MAX_UPLOAD_BYTES:
                raise HTTPException(413, f"file larger than {MAX_UPLOAD_BYTES // (1024 * 1024)} MB")
            every = _int_field(fields.get("every", q.get("every")), 1, "every")
            max_n = min(_int_field(fields.get("max", q.get("max")), MAX_READINGS, "max"), MAX_READINGS)
            try:
                out = await run_in_threadpool(parse_readings, data, filename or "", every, max_n)
            except ValueError as e:
                raise HTTPException(400, str(e))
            return JSONResponse(out)
        finally:
            busy.release()
