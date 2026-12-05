"""Dose-rate readings from uploaded files (POST /api/readings/parse) and the readings exports of a session.

Formats read: the hackathon survey CSV (X, Y = EPSG:3045 metres, H10 = Sv/h), a CSV with X/Y in EPSG:3045 and
any dose column, a CSV with lat/lon and a dose column (the readings CSV this server exports is one), a
GeoJSON FeatureCollection of Points with a dose property, KML / KMZ Placemark points (a dose in ExtendedData, or
a value with its unit in the name or description, e.g. "0.35 uSv/h") and a GeoTIFF dose map (one reading per
cell centre, thinned on a regular 2-D step to the limit; no CRS in the file = EPSG:3045). Parsing stores
nothing; the web app adds the readings to a session as measurements.
"""
from __future__ import annotations

import csv
import io
import json
import math
import re
import threading
from typing import Callable

import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

MAX_UPLOAD_BYTES = 80 * 1024 * 1024
MAX_READINGS = 20000       # = sessions.MAX_MEASUREMENTS: one parse fills at most one session
MAX_PARTS = 20             # multipart fields
PARSE_CONCURRENCY = 2      # files parsed at once (each may hold ~3x its size in memory)
PARSE_RATE = (60, 3600.0)  # parses per client address per window
READINGS_CSV_COLS = ("id", "lat", "lon", "uSv_h", "t", "note", "by")

# normalised column / property name -> factor to uSv/h, in order of preference
DOSE_COLS = {"usv_h": 1.0, "dose_usv_h": 1.0, "dose_rate_usv_h": 1.0, "dose_rate": 1.0,
             "nsv_h": 1e-3, "dose_nsv_h": 1e-3, "dose_rate_nsv_h": 1e-3,
             "sv_h": 1e6, "dose_sv_h": 1e6, "dose_rate_sv_h": 1e6, "h10": 1e6}
LAT_COLS, LON_COLS = ("lat", "latitude"), ("lon", "lng", "longitude")
X_COLS, Y_COLS = ("x", "easting"), ("y", "northing")
TIME_COLS, NOTE_COLS = ("t", "time", "timestamp"), ("note",)
DOSE_HELP = "uSv_h, dose_uSv_h, dose_rate, nSv_h, Sv_h or H10"


def norm(name) -> str:
    """Column name -> lookup key: 'Dose [µSv/h]' -> 'dose_usv_h'."""
    s = str(name).strip().replace("µ", "u").replace("μ", "u").lower()
    return re.sub(r"[^a-z0-9]+", "_", s).strip("_")


def _pick(cols: dict[str, str], names) -> str | None:
    return next((cols[n] for n in names if n in cols), None)


def _dose(cols: dict[str, str]) -> tuple[str, float] | None:
    return next(((cols[n], f) for n, f in DOSE_COLS.items() if n in cols), None)


def _epoch_s(values) -> np.ndarray:
    """Times -> unix seconds (NaN when unknown): numbers in s or ms, or ISO 8601 strings."""
    s = pd.Series(values, dtype=object)
    num = pd.to_numeric(s, errors="coerce").to_numpy(float)
    num = np.where(num >= 1e11, num / 1000, num)  # epoch milliseconds
    num[~((num >= 1e8) & (num < 1e11))] = np.nan  # relative times (0..180 s) are not instants
    text = s[np.isnan(num) & s.map(lambda v: isinstance(v, str) and bool(v.strip())).to_numpy(bool)]
    if len(text):
        dt = pd.to_datetime(text.str.strip(), errors="coerce", utc=True, format="ISO8601")
        ok = dt.notna().to_numpy()
        num[text.index[ok]] = (dt[ok] - pd.Timestamp(0, tz="UTC")).dt.total_seconds().to_numpy(float)
    return num


def _numeric(col: pd.Series) -> np.ndarray:
    if not pd.api.types.is_numeric_dtype(col):
        col = col.astype(str).str.strip().str.replace(",", ".", regex=False)  # decimal commas
    return pd.to_numeric(col, errors="coerce").to_numpy(float)


def _build(fmt: str, lat, lon, dose, t=None, note=None, every: int = 1, max_n: int = MAX_READINGS) -> dict:
    """Readings from parallel arrays, one entry per data row (a CSV record after the header, a GeoJSON feature).
    Thinning is by row index: rows 0, step, 2*step... are kept and invalid ones among them counted as skipped.
    step = every, grown to a multiple of every when more than max_n readings would remain, so an oversized grid
    thins evenly instead of being cut off. Each reading carries its row; the response carries the step."""
    lat, lon, dose = (np.asarray(a, float) for a in (lat, lon, dose))
    total = len(lat)
    with np.errstate(invalid="ignore"):
        valid = (np.isfinite(lat) & np.isfinite(lon) & np.isfinite(dose) & (np.abs(lat) <= 90)
                 & (np.abs(lon) <= 180) & (dose >= 0) & (dose <= 1e7))
    step = every
    n = int(valid[::step].sum())
    if not n:
        raise ValueError(f"no valid readings in {total} rows (each needs a position and a dose rate >= 0)")
    if n > max_n:
        step = every * math.ceil(n / max_n)
        while int(valid[::step].sum()) > max_n:  # ends: at step >= total only row 0 is left
            step += every
    idx = np.arange(0, total, step)
    keep = idx[valid[idx]]
    out = []
    for i in keep:
        r = {"row": int(i), "lat": round(float(lat[i]), 7), "lon": round(float(lon[i]), 7),
             "uSv_h": float(f"{dose[i]:.6g}")}
        if t is not None and math.isfinite(t[i]):
            r["t"] = round(float(t[i]), 3)
        if note is not None and isinstance(note[i], str) and note[i].strip():
            r["note"] = note[i].strip()[:500]
        out.append(r)
    la, lo = lat[keep], lon[keep]
    return {"format": fmt, "count": len(out), "total_rows": total, "every": step, "every_requested": every,
            "skipped": int(len(idx) - len(keep)), "truncated": step != every,
            "bounds": {"south": float(la.min()), "west": float(lo.min()), "north": float(la.max()),
                       "east": float(lo.max())},
            "readings": out}


def _parse_csv(data: bytes, every: int, max_n: int) -> dict:
    first = data[:64 * 1024].split(b"\n", 1)[0].decode("utf-8-sig", "replace").rstrip("\r")
    sep = max((",", ";", "\t"), key=first.count)
    header = next(csv.reader([first], delimiter=sep), [])
    cols: dict[str, str] = {}
    for h in header:
        cols.setdefault(norm(h), h)  # the first of duplicate names wins
    dose = _dose(cols)
    if dose is None:
        raise ValueError(f"no dose column found (expected one of {DOSE_HELP})")
    lat_c, lon_c = _pick(cols, LAT_COLS), _pick(cols, LON_COLS)
    x_c, y_c = _pick(cols, X_COLS), _pick(cols, Y_COLS)
    projected = not (lat_c and lon_c)
    if projected and not (x_c and y_c):
        raise ValueError("no coordinate columns found (expected lat/lon, or X/Y in EPSG:3045 metres)")
    t_c, note_c = _pick(cols, TIME_COLS), _pick(cols, NOTE_COLS)
    text_cols = [c for c in (t_c, note_c) if c]
    use = [*((x_c, y_c) if projected else (lat_c, lon_c)), dose[0], *text_cols]
    try:  # only the needed columns: the hackathon CSV has 1028
        df = pd.read_csv(io.BytesIO(data), sep=sep, usecols=use, dtype={c: str for c in text_cols},
                         encoding="utf-8-sig", keep_default_na=False, na_values=[""])
    except (ValueError, pd.errors.ParserError) as e:
        raise ValueError(f"could not read the CSV: {str(e)[:200]}")
    a, b = _numeric(df[use[0]]), _numeric(df[use[1]])
    v = _numeric(df[dose[0]]) * dose[1]
    if projected:
        fin = np.isfinite(a) & np.isfinite(b)
        if not fin.any() or not (1e5 < np.median(a[fin]) < 9e5 and 0 < np.median(b[fin]) < 1e7):
            raise ValueError("X/Y do not look like EPSG:3045 (ETRS89 / UTM 33N) metres")
        from .geo import to_wgs84  # pyproj, loaded on first use
        lon, lat = to_wgs84(a, b)
        fmt = "hackathon-csv" if norm(dose[0]) == "h10" else "epsg3045-csv"
    else:
        lat, lon = a, b
        ours = [norm(h) for h in header] == [norm(h) for h in READINGS_CSV_COLS]
        fmt = "hotspots-readings-csv" if ours else "csv"
    t = _epoch_s(df[t_c].to_numpy(object)) if t_c else None
    note = df[note_c].to_numpy(object) if note_c else None
    if note is not None and fmt == "hotspots-readings-csv":
        note = np.array([_unguard(x) for x in note], dtype=object)
    return _build(fmt, lat, lon, v, t, note, every, max_n)


def _parse_geojson(data: bytes, every: int, max_n: int) -> dict:
    try:
        obj = json.loads(data.decode("utf-8-sig"))
    except (ValueError, RecursionError):
        raise ValueError("the file is not valid JSON")
    feats = obj.get("features") if isinstance(obj, dict) and obj.get("type") == "FeatureCollection" else (
        [obj] if isinstance(obj, dict) and obj.get("type") == "Feature" else None)
    if not isinstance(feats, list):
        raise ValueError("JSON must be a GeoJSON FeatureCollection of Points")
    return _parse_points("geojson", feats, every, max_n)


def _parse_kml(data: bytes, fmt: str, every: int, max_n: int) -> dict:
    from .site_import import kml_features, read_kmz
    if fmt == "kmz":
        data, z = read_kmz(data)
        z.close()
    feats, _ = kml_features(data)
    feats = [f for f in feats if f["geometry"]["type"] == "Point"]
    if not feats:
        raise ValueError("no Placemark points in the KML")
    return _parse_points(fmt, feats, every, max_n, text_dose=True)


def _parse_geotiff(data: bytes, filename: str, every: int, max_n: int) -> dict:
    import tempfile
    from pathlib import Path
    from .site_import import dose_factor, read_raster, to_wgs84_fn
    notes: list[str] = []
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / "upload.tif"
        p.write_bytes(data)
        try:
            arr, t, crs, meta = read_raster(p, "EPSG:3045", notes)
        except Exception as e:
            raise ValueError(f"not a readable GeoTIFF ({str(e)[:120]})")
    factor, _ = dose_factor(meta, arr, filename)
    valid = np.isfinite(arr) & (arr >= 0)
    nvalid = int(valid.sum())
    if not nvalid:
        raise ValueError("the GeoTIFF has no valid cells")
    step = max(1, math.ceil(math.sqrt(nvalid / max(1, max_n))))  # a regular 2-D thinning, not every n-th row
    rows, cols = np.nonzero(valid[::step, ::step])
    rows, cols = rows * step, cols * step
    x = t.c + t.a * (cols + 0.5)
    y = t.f + t.e * (rows + 0.5)
    lon, lat = to_wgs84_fn(crs)(x, y)
    out = _build("geotiff", lat, lon, arr[rows, cols] * factor, None, None, every, max_n)
    out.update(total_rows=int(arr.size), cell_step=step, truncated=out["truncated"] or step > 1)
    if notes:
        out["notes"] = [n.split(": ", 1)[-1] for n in notes]
    return out


def _parse_points(fmt: str, feats: list, every: int, max_n: int, text_dose: bool = False) -> dict:
    """GeoJSON-like Point features -> readings; text_dose: a dose with its unit in the name / description."""
    n = len(feats)
    lat, lon, dose = (np.full(n, np.nan) for _ in range(3))
    t_raw, note = np.full(n, None, dtype=object), np.full(n, None, dtype=object)
    any_dose = False
    for i, f in enumerate(feats):
        if not isinstance(f, dict):
            continue
        g = f.get("geometry") if isinstance(f.get("geometry"), dict) else {}
        c = g.get("coordinates")
        if g.get("type") == "Point" and isinstance(c, list) and len(c) >= 2 and all(
                isinstance(x, (int, float)) and not isinstance(x, bool) for x in c[:2]):
            lon[i], lat[i] = c[0], c[1]
        props = f.get("properties") if isinstance(f.get("properties"), dict) else {}
        keys = {}
        for k in props:
            keys.setdefault(norm(k), k)
        d = _dose(keys)
        if d is not None:
            val = props[d[0]]
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                dose[i], any_dose = val * d[1], True
        elif text_dose:
            from .site_import import text_value
            tv = text_value(props.get("name"), props.get("description"))
            if tv and tv[1] == "dose":
                dose[i], any_dose = tv[0], True
        tk, nk = _pick(keys, TIME_COLS), _pick(keys, NOTE_COLS)
        if tk is not None:
            t_raw[i] = props[tk]
        if nk is not None and isinstance(props[nk], str):
            note[i] = props[nk]
    if n and not any_dose:
        raise ValueError(f"no dose property found (expected one of {DOSE_HELP}"
                         + (", or a value with its unit in the name / description, e.g. 0.35 uSv/h)" if text_dose else ")"))
    return _build(fmt, lat, lon, dose, _epoch_s(t_raw), note, every, max_n)


def parse_readings(data: bytes, filename: str = "", every: int = 1, max_n: int = MAX_READINGS) -> dict:
    """{format, count, total_rows, every, every_requested, skipped, truncated, bounds,
    readings: [{row, lat, lon, uSv_h, t?, note?}]} (see _build for the thinning);
    ValueError with a user-facing message when the file cannot be used."""
    head = data[:4096].lstrip(b"\xef\xbb\xbf \t\r\n")
    if not head:
        raise ValueError("the file is empty")
    name = (filename or "").lower()
    if data[:4] in (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+") or name.endswith((".tif", ".tiff")):
        return _parse_geotiff(data, filename or "", every, max_n)
    if head.startswith(b"PK\x03\x04"):
        if name.endswith(".kmz") or b".kml" in data[-65536:].lower():  # the zip directory lists the members
            return _parse_kml(data, "kmz", every, max_n)
        raise ValueError("zip / Excel files are not supported: export the sheet as CSV")
    if name.endswith(".kml") or head.startswith((b"<?xml", b"<kml")):
        return _parse_kml(data, "kml", every, max_n)
    if name.endswith((".json", ".geojson")) or head[:1] in (b"{", b"["):
        return _parse_geojson(data, every, max_n)
    return _parse_csv(data, every, max_n)


def parse_multipart(body: bytes, content_type: str) -> dict[str, tuple[str | None, bytes]]:
    """multipart/form-data -> {field name: (filename or None, content)}; the first of repeated names wins."""
    m = re.search(r'boundary=(?:"([^"]{1,200})"|([^;\s]{1,200}))', content_type)
    if not m:
        raise ValueError("multipart boundary missing")
    delim = b"--" + (m.group(1) or m.group(2)).encode("latin-1")
    out: dict[str, tuple[str | None, bytes]] = {}
    pos = body.find(delim)
    if pos < 0:
        raise ValueError("malformed multipart body")
    for _ in range(MAX_PARTS):
        pos += len(delim)
        if body[pos:pos + 2] == b"--":
            return out
        hdr_end = body.find(b"\r\n\r\n", pos)
        end = body.find(b"\r\n" + delim, hdr_end + 4) if hdr_end >= 0 else -1
        if end < 0:
            raise ValueError("malformed multipart body")
        headers = body[pos:hdr_end].decode("utf-8", "replace")
        disp = next((ln for ln in headers.split("\r\n") if ln.lower().startswith("content-disposition:")), "")
        name = re.search(r';\s*name="([^"]*)"', disp)
        fname = re.search(r';\s*filename="([^"]*)"', disp)
        if name and name.group(1) not in out:
            out[name.group(1)] = (fname.group(1) if fname else None, body[hdr_end + 4:end])
        pos = end + 2
    raise ValueError(f"at most {MAX_PARTS} multipart fields")


FORMULA_START = ("=", "+", "-", "@", "\t", "\r")  # a spreadsheet would run such a cell as a formula


def _guard(v):
    """A text cell that a spreadsheet would read as a formula, prefixed with ' (OWASP CSV injection)."""
    return "'" + v if isinstance(v, str) and v.startswith(FORMULA_START) else v


def _unguard(v):
    """_guard undone when this server's readings CSV is read back."""
    return v[1:] if isinstance(v, str) and v.startswith("'") and v[1:].startswith(FORMULA_START) else v


def readings_csv(measurements: list[dict]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(READINGS_CSV_COLS)
    for m in measurements:
        w.writerow(["" if m.get(k) is None else _guard(m.get(k)) for k in READINGS_CSV_COLS])
    return buf.getvalue()


def readings_geojson(measurements: list[dict]) -> dict:
    return {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [m["lon"], m["lat"]]},
         "properties": {k: m.get(k) for k in ("id", "uSv_h", "t", "note", "by")}} for m in measurements]}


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
