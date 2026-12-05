"""Uploaded sites that the spectra pipeline cannot run on, and the file recognition behind POST /api/sites.

plan_site(input_dir, kind, crs) looks at every uploaded file (what it is, what it can be used for) and picks
  kind "dataset"  measured data: a survey CSV (X, Y, H10 [+ spectra]) and / or a dose-rate GeoTIFF
  kind "results"  finished layers: GeoJSON / KML / KMZ (isolines, per-nuclide contours, hotspot points,
                  KMZ ground overlays) and GeoTIFF rasters (dose rate, per-nuclide maps)
and the job mode: "pipeline" (CSV with the 1024 spectrum channels: the full pipeline, then fix_crs when the
CRS is not EPSG:3045) or "convert" (everything else, in this module: no nuclide analysis).

`python -m hotspots.io.site_import <site dir>` is the job step (server/sites.py runs it in a subprocess, the output is
the site's job.log): convert writes <site>/results.tmp in the layout the AR viewer reads (manifest.json,
WGS84 GeoJSON, app/*.png, app/dose_grid.json); for a pipeline site it runs fix_crs on the pipeline output.
"""
from __future__ import annotations

import json
import math
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from .readings import DOSE_COLS, norm

N_SPECTRUM = 1024
MAX_HOTSPOT_POINTS = 50       # more points in one file = readings, not hotspots
MAX_GRID_CELLS = 512 * 512    # dose rasters are averaged down to this (dose_grid.json size)
MAX_DOSE_PEAKS = 10
OVERLAY_MAX_PX = 1024
RASTER_SUFFIXES, CSV_SUFFIXES = (".tif", ".tiff"), (".csv", ".txt")
VECTOR_SUFFIXES = (".geojson", ".json", ".kml", ".kmz")
SYMBOLS = "Cs|Co|Ir|Am|Ra|Th|Ba|Eu|Na|Mn|Zn|Se|Tc|Sr|Pu|Cf|Pb|Bi|Ac|I|U|K"
NUCLIDE_RE = re.compile(rf"(?<![A-Za-z])({SYMBOLS})[ _-]?(\d{{2,3}})(m?)(?!\d)", re.I)
VALUE_RE = re.compile(r"([-+]?\d+(?:[.,]\d+)?(?:[eE][-+]?\d+)?)\s*(nSv|µSv|μSv|uSv|mSv|Sv|cps)?", re.I)
# normalised key -> factor to uSv/h (None: a level of unknown unit, read as uSv/h)
LEVEL_KEYS = {"level_usv_h": 1.0, "level_nsv_h": 1e-3, "level_msv_h": 1e3, "level_sv_h": 1e6, **DOSE_COLS,
              "peak_usv_h": 1.0, "level": None, "value": None, "contour": None, "isoline": None, "dose": None,
              "elev": None, "dn": None}
CPS_KEYS = ("level_cps", "cps", "net_cps", "count_rate", "value_cps")
LABEL_KEYS = ("label", "name", "title", "nuclide")
WGS84 = "EPSG:4326"


def say(msg: str) -> None:
    print(msg, flush=True)


# ---- CRS and units

def parse_crs(text):
    """'EPSG:5514', '5514', a WKT or a pyproj / rasterio CRS -> pyproj.CRS (ValueError when unknown)."""
    from pyproj import CRS
    from pyproj.exceptions import CRSError
    if text is None or (isinstance(text, str) and not text.strip()):
        raise ValueError("no CRS")
    if hasattr(text, "to_wkt"):
        text = text.to_wkt()
    s = str(text).strip()
    try:
        return CRS.from_user_input(f"EPSG:{s}" if s.isdigit() else s)
    except CRSError:
        raise ValueError(f"unknown coordinate system {s[:60]!r} (give an EPSG code like 3045 or EPSG:5514)")


def crs_label(crs) -> str:
    epsg = crs.to_epsg()
    return f"EPSG:{epsg}" if epsg else crs.to_wkt()


def is_metric(crs) -> bool:
    return bool(crs.is_projected and crs.axis_info and all(
        (a.unit_name or "").lower() in ("metre", "meter", "m") for a in crs.axis_info[:2]))


def to_wgs84_fn(crs):
    from pyproj import Transformer
    t = Transformer.from_crs(crs, WGS84, always_xy=True)
    return lambda x, y: t.transform(x, y)


def unit_factor(text: str | None) -> float | None:
    """A unit (or a name containing one) -> factor to uSv/h; None when it names no dose unit."""
    s = norm(text or "")
    for key, f in (("nsv", 1e-3), ("usv", 1.0), ("msv", 1e3), ("sv", 1e6)):
        if re.search(rf"(^|_|\d){key}(_|$|h)", s):
            return f
    return None


def find_nuclide(*texts) -> str | None:
    for t in texts:
        m = NUCLIDE_RE.search(str(t or ""))
        if m:
            sym = m.group(1).capitalize() if len(m.group(1)) > 1 else m.group(1).upper()
            return f"{sym}-{m.group(2)}{m.group(3).lower()}"
    return None


# ---- rasters

def read_raster(path: Path, assume_crs=None, notes: list | None = None):
    """Band 1 as a north-up float array (NaN = no data) -> (data, transform, pyproj CRS, meta).
    A missing CRS is assume_crs (default EPSG:3045); south-up or rotated rasters are warped north-up."""
    import rasterio
    from rasterio.vrt import WarpedVRT
    notes = notes if notes is not None else []
    with rasterio.open(path) as ds:
        crs = parse_crs(ds.crs) if ds.crs else parse_crs(assume_crs or "EPSG:3045")
        if not ds.crs:
            notes.append(f"{path.name}: no CRS in the file, using {crs_label(crs)}")
        t = ds.transform
        meta = {"units": (ds.units or (None,))[0], "description": (ds.descriptions or (None,))[0],
                "tags": {k.lower(): v for k, v in ds.tags().items()}, "shape": (ds.height, ds.width),
                "bands": ds.count, "dtype": ds.dtypes[0], "file_crs": bool(ds.crs)}
        if t.b == 0 and t.d == 0 and t.a > 0:
            data = ds.read(1, masked=True).astype(float).filled(np.nan)
            if t.e > 0:  # row 0 = south (the hackathon GeoTIFF): flip to north-up
                data = data[::-1]
                t = rasterio.Affine(t.a, 0, t.c, 0, -t.e, t.f + t.e * ds.height)
        else:
            rcrs = rasterio.crs.CRS.from_wkt(crs.to_wkt())
            with WarpedVRT(ds, src_crs=ds.crs or rcrs, crs=rcrs, nodata=np.nan, dtype="float64") as vrt:
                data, t = vrt.read(1), vrt.transform
            notes.append(f"{path.name}: rotated / flipped grid, resampled north-up")
    data[~np.isfinite(data)] = np.nan
    return data, t, crs, meta


def dose_factor(meta: dict, data: np.ndarray, name: str, default_sv: bool = True) -> tuple[float, str]:
    """Factor to uSv/h for a dose raster or column: the unit metadata, the name, else the magnitude
    (median of positive values < 1e-3 -> Sv/h as in the hackathon data, > 20 -> nSv/h, else uSv/h)."""
    for src in (meta.get("units"), meta.get("tags", {}).get("units"), meta.get("tags", {}).get("unit"),
                meta.get("description"), name):
        f = unit_factor(src)
        if f is not None:
            return f, f"unit from {'the name' if src == name else 'the file'}"
    pos = data[np.isfinite(data) & (data > 0)]
    med = float(np.median(pos)) if pos.size else 0.0
    if med and med < 1e-3 and default_sv:
        return 1e6, "values look like Sv/h"
    if med > 20:
        return 1e-3, "values look like nSv/h"
    return 1.0, "values read as uSv/h"


class RefGrid:
    """The site's raster grid: north-up (transform, width, height) in crs. Every raster layer of a manifest
    shares it (the viewer puts each PNG on grid.corners_wgs84)."""

    def __init__(self, transform, width: int, height: int, crs):
        self.transform, self.width, self.height, self.crs = transform, int(width), int(height), crs
        self.to_wgs = to_wgs84_fn(crs)

    @property
    def bounds(self):
        t = self.transform
        return t.c, t.f + t.e * self.height, t.c + t.a * self.width, t.f  # xmin, ymin, xmax, ymax

    def grid(self):
        """io.Grid of cell centres (ascending, so row 0 = south)."""
        from .survey import Grid
        t = self.transform
        xs = t.c + t.a * (np.arange(self.width) + 0.5)
        ys = (t.f + t.e * (np.arange(self.height) + 0.5))[::-1]
        return Grid(xs=xs, ys=ys, dx=float(t.a), dy=float(-t.e))

    def cell_m(self) -> tuple[float, float]:
        """Cell width and height in metres at the grid centre."""
        from pyproj import Geod
        xmin, ymin, xmax, ymax = self.bounds
        cx, cy = (xmin + xmax) / 2, (ymin + ymax) / 2
        g = Geod(ellps="WGS84")
        lon0, lat0 = self.to_wgs(cx, cy)
        lon1, lat1 = self.to_wgs(cx + self.transform.a, cy)
        lon2, lat2 = self.to_wgs(cx, cy - self.transform.e)
        return abs(g.inv(lon0, lat0, lon1, lat1)[2]), abs(g.inv(lon0, lat0, lon2, lat2)[2])

    def warp(self, data, transform, crs, resampling="bilinear", shape=None, dst_transform=None):
        """Another raster resampled onto this grid (or onto shape / dst_transform with the same bounds)."""
        from rasterio.crs import CRS as RCRS
        from rasterio.warp import Resampling, reproject
        h, w = shape or (self.height, self.width)
        out = np.full((data.shape[0], h, w) if data.ndim == 3 else (h, w), np.nan)
        reproject(data, out, src_transform=transform, src_crs=RCRS.from_wkt(crs.to_wkt()),
                  dst_transform=dst_transform or self.transform, dst_crs=RCRS.from_wkt(self.crs.to_wkt()),
                  resampling=getattr(Resampling, resampling), src_nodata=np.nan, dst_nodata=np.nan)
        return out

    def manifest_grid(self) -> dict:
        xmin, ymin, xmax, ymax = self.bounds
        cx, cy = (xmin + xmax) / 2, (ymin + ymax) / 2
        corners = [list(map(float, self.to_wgs(x, y))) for x, y in
                   ((xmin, ymin), (xmax, ymin), (xmax, ymax), (xmin, ymax))]  # SW, SE, NE, NW
        out = {"crs": crs_label(self.crs), "bounds": [xmin, ymin, xmax, ymax], "center": [cx, cy],
               "center_wgs84": list(map(float, self.to_wgs(cx, cy))), "corners_wgs84": corners,
               "convergence_deg": convergence(self.crs, *self.to_wgs(cx, cy))}
        if self.crs.to_epsg() == 3045:
            out.update(bounds_3045=out["bounds"], center_3045=out["center"])
        return out


def convergence(crs, lon: float, lat: float) -> float:
    if not crs.is_projected:
        return 0.0
    from pyproj import Proj
    try:
        return float(Proj(crs).get_factors(lon, lat).meridian_convergence)
    except Exception:  # some projections have no factors
        return 0.0


def capped_grid(data, transform, crs, notes, name):
    """RefGrid for a raster, averaged down when it has more than MAX_GRID_CELLS cells; (grid, data on it)."""
    from rasterio import Affine
    h, w = data.shape
    k = math.ceil(math.sqrt(h * w / MAX_GRID_CELLS)) if h * w > MAX_GRID_CELLS else 1
    if k == 1:
        return RefGrid(transform, w, h, crs), data
    t = transform * Affine.scale(k)
    ref = RefGrid(t, math.ceil(w / k), math.ceil(h / k), crs)
    notes.append(f"{name}: {w} x {h} cells averaged {k} x {k} to {ref.width} x {ref.height}")
    return ref, ref.warp(data, transform, crs, "average")


# ---- vectors: GeoJSON and KML / KMZ -> GeoJSON features in WGS84

def _strip_ns(root):
    for el in root.iter():
        if isinstance(el.tag, str) and "}" in el.tag:
            el.tag = el.tag.split("}", 1)[1]
    return root


def _kml_coords(el) -> list:
    text = (el.findtext("coordinates") or "").replace("\n", " ")
    out = []
    for tok in text.split():
        p = tok.split(",")
        try:
            out.append([float(p[0]), float(p[1])])
        except (ValueError, IndexError):
            continue
    return out


def _kml_geoms(el) -> list[dict]:
    out = []
    for g in el:
        if g.tag == "Point":
            c = _kml_coords(g)
            if c:
                out.append({"type": "Point", "coordinates": c[0]})
        elif g.tag in ("LineString", "LinearRing"):
            c = _kml_coords(g)
            if len(c) >= 2:
                out.append({"type": "LineString", "coordinates": c})
        elif g.tag == "Polygon":
            rings = [_kml_coords(r) for b in g if b.tag in ("outerBoundaryIs", "innerBoundaryIs")
                     for r in b if r.tag == "LinearRing"]
            rings = [r for r in rings if len(r) >= 3]
            if rings:
                out.append({"type": "Polygon", "coordinates": rings})
        elif g.tag == "MultiGeometry":
            out += _kml_geoms(g)
    return out


def kml_features(data: bytes) -> tuple[list[dict], list[dict]]:
    """KML bytes -> (GeoJSON features of the Placemarks, ground overlays [{name, href, north, south, east, west,
    rotation}]). Properties: name, description and the ExtendedData Data / SimpleData values."""
    try:
        root = _strip_ns(ET.fromstring(data))
    except ET.ParseError as e:
        raise ValueError(f"not valid KML: {e}")
    feats = []
    for pm in root.iter("Placemark"):
        props = {k: (pm.findtext(k) or "").strip() for k in ("name", "description") if pm.find(k) is not None}
        for d in pm.iter("Data"):
            props[d.get("name", "")] = (d.findtext("value") or "").strip()
        for d in pm.iter("SimpleData"):
            props[d.get("name", "")] = (d.text or "").strip()
        for k, v in list(props.items()):
            try:
                props[k] = float(v) if k not in ("name", "description") and v else v
            except ValueError:
                pass
        for g in _kml_geoms(pm):
            feats.append({"type": "Feature", "properties": props, "geometry": g})
    overlays = []
    for go in root.iter("GroundOverlay"):
        box = go.find("LatLonBox")
        href = go.findtext("Icon/href") or ""
        if box is None or not href:
            continue
        try:
            b = {k: float(box.findtext(k)) for k in ("north", "south", "east", "west")}
        except (TypeError, ValueError):
            continue
        overlays.append({"name": (go.findtext("name") or "").strip(), "href": href.strip(), **b,
                         "rotation": float(box.findtext("rotation") or 0)})
    return feats, overlays


def read_kmz(data: bytes) -> tuple[bytes, zipfile.ZipFile]:
    """KMZ bytes -> (the main .kml, the open zip for the overlay images)."""
    import io
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise ValueError("the KMZ is damaged or not a zip")
    kmls = sorted((i for i in z.infolist() if i.filename.lower().endswith(".kml")),
                  key=lambda i: (i.filename.lower() != "doc.kml", i.filename))
    if not kmls:
        raise ValueError("the KMZ holds no .kml")
    if kmls[0].file_size > 200 * 1024 * 1024:
        raise ValueError("the KML in the KMZ is too large")
    return z.read(kmls[0]), z


def _walk_coords(c, fn):
    if isinstance(c, list) and c and isinstance(c[0], (int, float)):
        x, y = fn(c[0], c[1])
        return [float(x), float(y)]
    return [_walk_coords(x, fn) for x in c] if isinstance(c, list) else c


def transform_geometry(g: dict, fn) -> dict:
    if g.get("type") == "GeometryCollection":
        return {**g, "geometries": [transform_geometry(x, fn) for x in g.get("geometries", [])]}
    return {**g, "coordinates": _walk_coords(g.get("coordinates"), fn)}


def geojson_features(data: bytes, name: str, assume_crs=None, notes: list | None = None) -> list[dict]:
    """GeoJSON bytes -> features in WGS84 lon/lat: an old-style "crs" member is honoured; coordinates that
    cannot be lon/lat are read in assume_crs (default EPSG:3045)."""
    notes = notes if notes is not None else []
    try:
        obj = json.loads(data.decode("utf-8-sig"))
    except (ValueError, RecursionError):
        raise ValueError(f"{name}: not valid JSON")
    if isinstance(obj, dict) and obj.get("type") == "FeatureCollection":
        feats = obj.get("features")
    elif isinstance(obj, dict) and obj.get("type") == "Feature":
        feats = [obj]
    elif isinstance(obj, dict) and "coordinates" in obj:
        feats = [{"type": "Feature", "properties": {}, "geometry": obj}]
    else:
        feats = None
    if not isinstance(feats, list):
        raise ValueError(f"{name}: not a GeoJSON FeatureCollection")
    out = []
    for f in feats:  # GeometryCollections split into one feature per part
        if not isinstance(f, dict) or not isinstance(f.get("geometry"), dict):
            continue
        props = f.get("properties") if isinstance(f.get("properties"), dict) else {}
        g = f["geometry"]
        for part in g.get("geometries", []) if g.get("type") == "GeometryCollection" else [g]:
            if isinstance(part, dict) and part.get("type") and part.get("coordinates") is not None:
                out.append({"type": "Feature", "properties": props, "geometry": part})
    crs_name = ((obj.get("crs") or {}).get("properties") or {}).get("name") if isinstance(obj.get("crs"), dict) else None
    src = None
    if crs_name and not re.search(r"CRS84|EPSG:?:?4326$", crs_name):
        src = parse_crs(re.sub(r"^urn:ogc:def:crs:EPSG:[^:]*:", "EPSG:", crs_name))
        notes.append(f"{name}: coordinates in {crs_label(src)} (the file's crs member)")
    elif not crs_name:
        xy = np.array([c for f in out for c in _flat(f["geometry"]["coordinates"])] or [[0.0, 0.0]], float)
        if (np.abs(xy[:, 0]) > 180).any() or (np.abs(xy[:, 1]) > 90).any():
            src = parse_crs(assume_crs) if assume_crs else None
            src = src if src is not None and is_metric(src) else parse_crs("EPSG:3045")
            notes.append(f"{name}: coordinates are not lon/lat, read as {crs_label(src)}")
    if src is not None:
        fn = to_wgs84_fn(src)
        out = [{**f, "geometry": transform_geometry(f["geometry"], fn)} for f in out]
    return out


def _flat(c):
    if isinstance(c, list) and c and isinstance(c[0], (int, float)):
        yield c[:2]
    elif isinstance(c, list):
        for x in c:
            yield from _flat(x)


def read_vectors(path: Path, assume_crs=None, notes: list | None = None) -> tuple[list[dict], list[dict], object]:
    """(features in WGS84, KMZ ground overlays, the KMZ zip or None) of a .geojson / .json / .kml / .kmz."""
    data = path.read_bytes()
    suf = path.suffix.lower()
    if suf == ".kmz" or data[:4] == b"PK\x03\x04":
        kml, z = read_kmz(data)
        feats, overlays = kml_features(kml)
        return feats, overlays, z
    if suf == ".kml" or data.lstrip()[:5] in (b"<?xml", b"<kml ", b"<kml>"):
        feats, overlays = kml_features(data)
        if overlays:
            (notes if notes is not None else []).append(
                f"{path.name}: {len(overlays)} ground overlay(s) skipped (the image is outside the KML; upload a KMZ)")
        return feats, [], None
    return geojson_features(data, path.name, assume_crs, notes), [], None


def _num(v) -> float | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v) if math.isfinite(v) else None
    if isinstance(v, str):
        try:
            x = float(v.strip().replace(",", "."))
            return x if math.isfinite(x) else None
        except ValueError:
            return None
    return None


def text_value(*texts) -> tuple[float, str] | None:
    """'10 µSv/h' / '250 cps' in a name or description -> (value in uSv/h or cps, 'dose' | 'cps')."""
    for t in texts:
        if not isinstance(t, str):
            continue
        for m in VALUE_RE.finditer(t):
            unit = (m.group(2) or "").lower()
            v = _num(m.group(1))
            if v is None or not unit:
                continue
            if unit == "cps":
                return v, "cps"
            return v * unit_factor(unit), "dose"
    return None


def feature_level(props: dict, hint: str = "") -> tuple[float, str] | None:
    """Best-effort level of a contour feature -> (value, 'dose' (uSv/h) | 'cps'). hint: the file name, whose
    unit (cps, nSv...) applies to unit-less keys like level / value."""
    keys = {}
    for k in props:
        keys.setdefault(norm(k), k)
    for k in CPS_KEYS:
        if k in keys and _num(props[keys[k]]) is not None:
            return _num(props[keys[k]]), "cps"
    for k, f in LEVEL_KEYS.items():
        if k in keys and _num(props[keys[k]]) is not None:
            v = _num(props[keys[k]])
            if f is None:
                if "cps" in norm(hint).split("_"):
                    return v, "cps"
                f = unit_factor(hint) or 1.0
            return v * f, "dose"
    tv = text_value(props.get("name"), props.get("description"))
    if tv:
        return tv
    name = props.get("name")
    v = _num(name) if isinstance(name, str) else None
    return (v * (unit_factor(hint) or 1.0), "dose") if v is not None else None


def _sig(v: float):
    v = float(f"{v:.6g}")
    return int(v) if v.is_integer() else v


def classify_vectors(feats: list[dict], fname: str) -> dict:
    """Features -> {isolines, nuclide_lines {nuclide: [...]}, outlines, hotspots, readings_points, summary}."""
    out = {"isolines": [], "nuclide_lines": {}, "outlines": [], "points": []}
    file_nuc = find_nuclide(Path(fname).stem)
    for f in feats:
        t = f["geometry"].get("type")
        props = f.get("properties") or {}
        if t in ("Point", "MultiPoint"):
            pts = [f["geometry"]["coordinates"]] if t == "Point" else f["geometry"]["coordinates"]
            out["points"] += [{"coordinates": p[:2], "properties": props} for p in pts if len(p) >= 2]
            continue
        if t not in ("LineString", "MultiLineString", "Polygon", "MultiPolygon"):
            continue
        lvl = feature_level(props, fname)
        nuc = props.get("nuclide") if isinstance(props.get("nuclide"), str) else None
        nuc = find_nuclide(nuc) or file_nuc or (find_nuclide(props.get("name")) if lvl and lvl[1] == "cps" else None)
        geom = f["geometry"]
        if nuc and (lvl is None or lvl[1] == "cps" or file_nuc):
            p = {"nuclide": nuc}
            if lvl:
                p["level_cps" if lvl[1] == "cps" else "level"] = _sig(lvl[0])
            out["nuclide_lines"].setdefault(nuc, []).append({"type": "Feature", "properties": p, "geometry": geom})
        elif lvl and lvl[1] == "dose":
            out["isolines"].append({"type": "Feature", "geometry": geom, "properties": {
                "level_uSv_h": _sig(lvl[0]), "smoothed": False, "source": fname}})
        else:
            p = {"name": str(props.get("name") or "")[:80]}
            out["outlines"].append({"type": "Feature", "properties": p, "geometry": geom})
    return out


def describe_vectors(c: dict, n_overlays: int = 0) -> list[str]:
    parts = []
    if c["isolines"]:
        lv = sorted({f["properties"]["level_uSv_h"] for f in c["isolines"]})
        parts.append(f"{len(c['isolines'])} isoline(s) at {', '.join(map(str, lv))} uSv/h")
    for n, fs in c["nuclide_lines"].items():
        parts.append(f"{len(fs)} {n} contour(s)")
    if c["outlines"]:
        parts.append(f"{len(c['outlines'])} line / polygon feature(s) without a level (drawn as outlines)")
    if c["points"]:
        k = len(c["points"])
        parts.append(f"{k} point(s): hotspots" if k <= MAX_HOTSPOT_POINTS else
                     f"{k} points: too many for hotspots, looks like readings (import them in a session) - skipped")
    if n_overlays:
        parts.append(f"{n_overlays} ground overlay image(s)")
    return parts


# ---- recognition and planning (at upload time, in the server)

def _csv_header(path: Path) -> tuple[list[str], str]:
    with path.open("rb") as f:
        first = f.readline(256 * 1024).decode("utf-8-sig", "replace").rstrip("\r\n")
    sep = max((",", ";", "\t"), key=first.count)
    return [c.strip().strip('"') for c in first.split(sep)], sep


def inspect_file(path: Path, assume_crs=None) -> dict:
    """{name, format, roles, recognised, ...} of one uploaded file (ValueError when it cannot be used)."""
    name, suf = path.name, path.suffix.lower()
    if suf in CSV_SUFFIXES:
        cols, _ = _csv_header(path)
        low = {c.lower() for c in cols}
        if {"x", "y", "h10"} <= low:
            nch = sum(1 for c in cols if re.fullmatch(r"ch_\d+", c))
            exact = {"X", "Y", "H10"} <= set(cols)
            spectra = nch == N_SPECTRUM and exact
            return {"name": name, "format": "CSV", "roles": ["survey"], "spectra": spectra,
                    "recognised": f"survey CSV (X, Y, H10{', 1024 spectrum channels' if spectra else ''})"
                    + ("" if spectra else f"; no full spectra ({nch} ch_ columns): dose rate only")}
        if suf == ".txt":
            return {"name": name, "format": "text", "roles": [], "recognised": "text file, not used"}
        if {"lat", "lon"} <= low or {"latitude", "longitude"} <= low:
            raise ValueError(f"{name}: lat/lon dose readings, not a site dataset; import them in a session")
        missing = [c for c in ("X", "Y", "H10") if c.lower() not in low]
        raise ValueError(f"{name}: column(s) {', '.join(missing)} missing (expected the hackathon CSV layout: "
                         "X, Y, Z, H10, ch_0..ch_1023)")
    if suf in RASTER_SUFFIXES:
        try:
            notes: list = []
            data, _t, crs, meta = read_raster(path, assume_crs, notes)
        except Exception as e:
            raise ValueError(f"{name}: not a readable GeoTIFF ({str(e)[:120]})")
        nuc = find_nuclide(path.stem, meta.get("description"))
        h, w = data.shape
        fin = np.isfinite(data)
        rng = f"{np.nanmin(data):.3g}..{np.nanmax(data):.3g}" if fin.any() else "no data"
        what = f"{nuc} map" if nuc else "dose-rate raster"
        return {"name": name, "format": "GeoTIFF", "roles": [f"nuclide:{nuc}" if nuc else "dose"],
                "crs": crs_label(crs), "file_crs": bool(meta.get("file_crs", True)),
                "recognised": f"{what}, {w} x {h} cells, {crs_label(crs)[:40]}, values {rng}"
                + (f" ({meta['bands']} bands, band 1 used)" if meta["bands"] > 1 else "")
                + "".join(f"; {n.split(': ', 1)[-1]}" for n in notes)}
    if suf in VECTOR_SUFFIXES:
        notes = []
        feats, overlays, z = read_vectors(path, assume_crs, notes)
        if z is not None:
            z.close()
        c = classify_vectors(feats, name)
        parts = describe_vectors(c, len(overlays))
        roles = [r for r, ok in (("isolines", c["isolines"]), ("nuclide-lines", c["nuclide_lines"]),
                                 ("outlines", c["outlines"]),
                                 ("hotspots", 0 < len(c["points"]) <= MAX_HOTSPOT_POINTS),
                                 ("overlay", overlays)) if ok]
        if not roles:
            raise ValueError(f"{name}: nothing usable (no lines, polygons, hotspot points or overlays)")
        fmt = {".kmz": "KMZ", ".kml": "KML"}.get(path.suffix.lower(), "GeoJSON")
        return {"name": name, "format": fmt, "roles": roles,
                "recognised": "; ".join(parts + [n.split(": ", 1)[-1] for n in notes])}
    raise ValueError(f"{name}: unsupported file type")


def plan_site(inp: Path, kind: str | None, crs_field: str | None) -> dict:
    """Recognise the uploaded files and pick the kind and job mode -> {kind, mode, crs, files}."""
    kind = (kind or "").strip().lower() or None
    if kind not in (None, "auto", "dataset", "results"):
        raise ValueError("kind must be dataset or results (or empty: detected from the files)")
    field_crs = parse_crs(crs_field) if (crs_field or "").strip() else None
    files = [inspect_file(p, field_crs) for p in sorted(inp.iterdir())]
    by = lambda pred: [f for f in files if any(pred(r) for r in f["roles"])]  # noqa: E731
    surveys, rasters = by(lambda r: r == "survey"), by(lambda r: r == "dose" or r.startswith("nuclide:"))
    vectors = [f for f in files if f["format"] in ("GeoJSON", "KML", "KMZ")]
    if kind in (None, "auto"):
        kind = "results" if vectors or (len(rasters) > 1 and not surveys) else "dataset"
    if kind == "dataset":
        if vectors:
            raise ValueError(f"{vectors[0]['name']}: GeoJSON / KML / KMZ are results; use kind results "
                             "(without the CSV)")
        if len(surveys) > 1:
            raise ValueError(f"the dataset needs one survey CSV, found {len(surveys)}")
        if len(rasters) > 1:
            raise ValueError(f"the dataset may have one GeoTIFF (dose map), found {len(rasters)}; "
                             "several rasters are a results site (kind results)")
        if not surveys and not rasters:
            raise ValueError("the dataset needs a survey CSV (X, Y, H10 [+ spectra]) and / or a dose GeoTIFF")
        tif_crs = rasters[0]["crs"] if rasters and rasters[0].get("file_crs") else None
        crs = parse_crs(tif_crs) if tif_crs else (field_crs or parse_crs("EPSG:3045"))
        if tif_crs and field_crs and field_crs != crs:
            rasters[0]["recognised"] += f"; its CRS is used, not the form's {crs_label(field_crs)[:40]}"
        if surveys and not is_metric(crs):
            raise ValueError(f"the survey CSV needs a projected CRS in metres, not {crs_label(crs)[:60]}")
        mode = "pipeline" if surveys and surveys[0]["spectra"] else "convert"
        for f in rasters:  # a dataset GeoTIFF is the dose map, whatever its name
            if f["roles"][0].startswith("nuclide:"):
                f["recognised"] = f["recognised"].replace(f"{f['roles'][0][8:]} map", "dose-rate raster", 1)
            f["roles"] = ["dose"]
        if surveys and rasters:
            rasters[0]["recognised"] += ("; cross-check only (the CSV is the data)" if mode == "pipeline"
                                         else "; not used (the CSV dose rates are the data)")
    else:
        if surveys:
            raise ValueError(f"{surveys[0]['name']}: a survey CSV is a dataset; upload it without the results files")
        if not rasters and not vectors:
            raise ValueError("no results files (GeoJSON, KML, KMZ or GeoTIFF)")
        if len(by(lambda r: r == "dose")) > 1:
            names = [f["name"] for f in by(lambda r: r == "dose")]
            raise ValueError(f"several dose rasters ({', '.join(names)}): name per-nuclide maps after the nuclide "
                             "(e.g. Cs-137.tif)")
        grid_tif = next((f for f in rasters if f["roles"] == ["dose"]), rasters[0] if rasters else None)
        crs = parse_crs(grid_tif["crs"]) if grid_tif else (field_crs or parse_crs(WGS84))
        mode = "convert"
    for f in files:
        f.pop("spectra", None), f.pop("file_crs", None)
    return {"kind": kind, "mode": mode, "crs": crs_label(crs), "files": files}


# ---- writing results

def _geo_feature(geom, props: dict, to_wgs) -> dict:
    """A shapely (Multi)Polygon in grid coordinates -> GeoJSON Feature in WGS84 (RFC 7946 winding), area_m2."""
    import shapely
    from pyproj import Geod
    from shapely.geometry import MultiPolygon, mapping
    from shapely.geometry.polygon import orient
    wgs = shapely.transform(geom, lambda xy: np.column_stack(to_wgs(xy[:, 0], xy[:, 1])))
    wgs = MultiPolygon([orient(p) for p in getattr(wgs, "geoms", [wgs])])
    area = abs(Geod(ellps="WGS84").geometry_area_perimeter(wgs)[0])
    return {"type": "Feature", "properties": {**props, "area_m2": round(area, 2)}, "geometry": mapping(wgs)}


def iso_colors(levels) -> dict:
    from matplotlib import colormaps
    from matplotlib.colors import to_hex
    from ..report.export_app import ISO_COLORS
    levels = sorted(set(levels))
    ramp = colormaps["YlOrRd"]
    return {str(lv): ISO_COLORS.get(str(lv)) or to_hex(ramp(0.35 + 0.6 * i / max(1, len(levels) - 1)))
            for i, lv in enumerate(levels)}


def dose_isolines(uSv, grid, to_wgs, cfg) -> list[dict]:
    from ..analysis.isolines import contour_polygons
    out = []
    for level in sorted(set(cfg.isoline_levels_uSv_h)):
        mp = contour_polygons(uSv, grid, level, cfg.isoline_interpolation)
        if not mp.is_empty:
            out.append(_geo_feature(mp, {"level_uSv_h": _sig(level), "smoothed": False,
                                         "interpolation": cfg.isoline_interpolation}, to_wgs))
    return out


def dose_peaks(uSv, ref: RefGrid, cfg) -> list[dict]:
    """Local maxima of the (1-cell smoothed) dose map above max(3 x median, the lowest isoline level); radius =
    the half-maximum area as a disc. No spectra: the nuclide is unknown."""
    from scipy.ndimage import label, maximum_filter
    from ..analysis.isolines import smooth_nan
    pos = uSv[np.isfinite(uSv) & (uSv > 0)]
    if not pos.size:
        return []
    bg = float(np.median(pos))
    thr = max(3 * bg, min(cfg.isoline_levels_uSv_h or [1.0]))
    sm = smooth_nan(uSv, 1.0)
    filled = np.where(np.isfinite(sm), sm, -np.inf)
    cand = np.argwhere((filled == maximum_filter(filled, size=5, mode="nearest")) & (filled >= thr))
    cand = sorted(cand.tolist(), key=lambda ij: -filled[ij[0], ij[1]])
    grid, (cw, ch) = ref.grid(), ref.cell_m()
    claimed = np.zeros(uSv.shape, bool)
    out = []
    for j, i in cand:
        if claimed[j, i] or len(out) >= MAX_DOSE_PEAKS:
            continue
        lab, _ = label(filled >= max(filled[j, i] / 2, 1.5 * bg))
        region = lab == lab[j, i]
        claimed |= region
        win = uSv[max(0, j - 2):j + 3, max(0, i - 2):i + 3]
        x, y = float(grid.xs[i]), float(grid.ys[j])
        lon, lat = ref.to_wgs(x, y)
        out.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [float(lon), float(lat)]},
                    "properties": {"id": len(out) + 1, "e": round(x, 3), "n": round(y, 3),
                                   "peak_uSv_h": float(np.nanmax(win)), "peak_smoothed_uSv_h": float(filled[j, i]),
                                   "nuclide": None, "label": "Dose peak",
                                   "radius_m": float(math.sqrt(region.sum() * cw * ch / math.pi)),
                                   "depth_m": None, "note": "From the dose map; no spectra, nuclide not identified."}})
    return out


def point_hotspots(points: list[dict], fname: str, dose_at=None) -> list[dict]:
    out = []
    for p in points:
        props = p["properties"] or {}
        keys = {}
        for k in props:
            keys.setdefault(norm(k), k)
        peak = None
        for k, f in LEVEL_KEYS.items():
            if k in keys and _num(props[keys[k]]) is not None:
                peak = _num(props[keys[k]]) * (f or unit_factor(fname) or 1.0)
                break
        if peak is None:
            tv = text_value(props.get("name"), props.get("description"), props.get("label"))
            peak = tv[0] if tv and tv[1] == "dose" else None
        if peak is None and dose_at is not None:
            peak = dose_at(*p["coordinates"])
        label = next((str(props[keys[k]]) for k in LABEL_KEYS if k in keys and str(props[keys[k]]).strip()), "")
        nuc = find_nuclide(props.get("nuclide"), label, props.get("description"), Path(fname).stem)
        r = next((_num(props[keys[k]]) for k in ("radius_m", "radius", "r_m") if k in keys), None)
        depth = _num(props[keys["depth_m"]]) if "depth_m" in keys else None
        out.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [float(v) for v in p["coordinates"]]},
                    "properties": {"peak_uSv_h": peak, "nuclide": nuc, "label": label[:60] or nuc or "Hotspot",
                                   "radius_m": r if r and r > 0 else 1.0, "depth_m": depth,
                                   **({"spectrum_consistent": props["spectrum_consistent"]}
                                      if isinstance(props.get("spectrum_consistent"), bool) else {}),
                                   "note": f"Imported from {fname}."}})
    out.sort(key=lambda f: -(f["properties"]["peak_uSv_h"] or 0))
    for i, f in enumerate(out, 1):
        f["properties"] = {"id": i, **f["properties"]}
    return out


def _write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def _fc(feats) -> dict:
    return {"type": "FeatureCollection", "features": feats}


def site_sites(cfg, center_wgs84) -> tuple[dict, str]:
    clon, clat = center_wgs84
    out = {}
    for sid, s in (cfg.sites or {"original": {}}).items():
        out[sid] = {"center_lat": s.get("lat", clat), "center_lon": s.get("lon", clon),
                    "rotation_deg": s.get("rotation_deg", 0)}
        if s.get("calibration_points"):  # landmarks the upload gave (sites.py landmarks field)
            out[sid]["calibration_points"] = s["calibration_points"]
    return out, cfg.default_site if cfg.default_site in out else next(iter(out))


def write_dose_layers(out: Path, ref: RefGrid, uSv: np.ndarray, layers: list, cfg, isolines=None,
                      hotspots=None) -> tuple[list, list]:
    """Dose raster (PNG + dose grid) and, unless given, isolines and dose-peak hotspots. uSv: north-up."""
    from ..report.export_app import dose_grid, dose_overlay
    from .survey import Survey
    grid = ref.grid()
    south = uSv[::-1]
    survey = Survey(grid=grid, h10=south * 1e-6, spectra=np.zeros((0,), np.float32), e_lo=np.zeros(0))
    layers.append({"id": "dose", "title": "H*(10) rate", "kind": "raster", "file": "app/dose.png", "unit": "µSv/h",
                   "legend": dose_overlay(survey, out / "app" / "dose.png"),
                   "data": dose_grid(survey, out / "app" / "dose_grid.json"), "visible": True})
    if isolines is None:
        isolines = dose_isolines(south, grid, ref.to_wgs, cfg)
    if hotspots is None:
        hotspots = dose_peaks(south, ref, cfg)
    return isolines, hotspots


def write_raster_layer(out: Path, ref: RefGrid, name: str, data: np.ndarray, idx: int, layers: list, unit: str):
    """A per-nuclide raster on the site grid: maps/<name>_cps.tif, its PNG and contours at 10/25/50/75 % of max."""
    import rasterio
    from ..report.export_app import NUCLIDE_COLORS, nuclide_overlay
    from ..analysis.isolines import contour_polygons
    color = NUCLIDE_COLORS[idx % len(NUCLIDE_COLORS)]
    tif = out / "maps" / f"{name}_cps.tif"
    tif.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(tif, "w", driver="GTiff", width=ref.width, height=ref.height, count=1, dtype="float32",
                       crs=rasterio.crs.CRS.from_wkt(ref.crs.to_wkt()), transform=ref.transform, nodata=np.nan) as ds:
        ds.write(data.astype("float32"), 1)
    legend = nuclide_overlay(tif, color, out / "app" / f"{name}.png")
    south = data[::-1]
    mx = float(np.nanmax(south)) if np.isfinite(south).any() else 0.0
    feats = []
    for frac in (0.1, 0.25, 0.5, 0.75):
        if mx > 0:
            mp = contour_polygons(south, ref.grid(), mx * frac, "linear")
            if not mp.is_empty:
                feats.append(_geo_feature(mp, {"nuclide": name, "level_cps": mx * frac, "fraction_of_max": frac},
                                          ref.to_wgs))
    _write_json(out / "maps" / f"{name}_cps.geojson", _fc(feats))
    layers.append({"id": name, "title": f"{name} map", "kind": "raster", "file": f"app/{name}.png", "unit": unit,
                   "present": mx > 0, "legend": legend, "visible": False})
    layers.append({"id": f"{name}-lines", "title": f"{name} contours", "kind": "lines",
                   "file": f"maps/{name}_cps.geojson", "property": "level_cps", "color": color,
                   "present": bool(feats), "visible": False})


def write_overlay_layer(out: Path, ref: RefGrid, ov: dict, z: zipfile.ZipFile, k: int, layers: list, notes: list):
    """A KMZ GroundOverlay image resampled onto the site grid bounds (finer pixels, same corners)."""
    import io
    from PIL import Image
    from rasterio.transform import from_bounds
    href = ov["href"].lstrip("./")
    try:
        img = np.asarray(Image.open(io.BytesIO(z.read(href))).convert("RGBA"), float)
    except (KeyError, OSError) as e:
        notes.append(f"ground overlay {ov['name'] or href}: image not readable ({e})")
        return
    if ov["rotation"]:
        notes.append(f"ground overlay {ov['name'] or href}: rotation {ov['rotation']:g}° ignored")
    h, w = img.shape[:2]
    src_t = from_bounds(ov["west"], ov["south"], ov["east"], ov["north"], w, h)
    s = max(1, min(8, OVERLAY_MAX_PX // max(ref.width, ref.height)))
    from rasterio import Affine
    rgba = ref.warp(np.moveaxis(img, 2, 0), src_t, parse_crs(WGS84), "nearest",
                    shape=(ref.height * s, ref.width * s), dst_transform=ref.transform * Affine.scale(1 / s))
    rgba = np.nan_to_num(np.moveaxis(rgba, 0, 2)).clip(0, 255).astype(np.uint8)
    nuc = find_nuclide(ov["name"], href)
    lid = nuc or f"overlay-{k}"
    path = out / "app" / f"{lid}.png"
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(rgba, "RGBA").save(path, optimize=True)
    layers.append({"id": lid, "title": ov["name"] or (f"{nuc} map" if nuc else f"Overlay {k}"), "kind": "raster",
                   "file": f"app/{lid}.png", "unit": "", "visible": not any(l["kind"] == "raster" for l in layers)})


def write_manifest(out: Path, cfg, ref: RefGrid, layers: list, isolines: list, hotspots: list, meta: dict,
                   notes: list) -> Path:
    if isolines:
        _write_json(out / "isolines_total.geojson", _fc(isolines))
        layers.insert(1 if layers and layers[0]["id"] == "dose" else 0, {
            "id": "isolines", "title": "Isolines", "kind": "lines", "file": "isolines_total.geojson",
            "property": "level_uSv_h", "colors": iso_colors(f["properties"]["level_uSv_h"] for f in isolines),
            "visible": True})
    _write_json(out / "hotspots.geojson", _fc(hotspots))
    g = ref.manifest_grid()
    sites, default = site_sites(cfg, g["center_wgs84"])
    manifest = {"version": 1, "name": meta.get("name") or cfg.name, "crs": g.pop("crs"), "grid": g,
                "layers": layers, "hotspots": "hotspots.geojson", "report": "REPORT.md",
                "off_limits_uSv_h": cfg.off_limits_uSv_h, "sites": sites, "default_site": default,
                "eye_height_m": cfg.eye_height_m,
                "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "import": {"kind": meta.get("kind"), "files": meta.get("files", []), "notes": notes}}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    lines = [f"# {manifest['name']}", "", f"Imported site ({meta.get('kind')}), {manifest['generated']}.",
             f"Coordinate system: {manifest['crs'][:80]}.", "", "## Files", ""]
    lines += [f"- `{f['name']}` ({f['format']}): {f['recognised']}" for f in meta.get("files", [])]
    lines += ["", "## Layers", ""] + [f"- {l.get('title', l['id'])} (`{l['file']}`)" for l in layers]
    lines += [f"- Hotspots: {len(hotspots)}"]
    if notes:
        lines += ["", "## Notes", ""] + [f"- {n}" for n in notes]
    (out / "REPORT.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return out / "manifest.json"


# ---- the job

def convert(cfg, inp: Path, out: Path, meta: dict) -> Path:
    """Dataset without spectra (dose CSV or dose GeoTIFF) or a results site -> results layout in out."""
    out.mkdir(parents=True, exist_ok=True)
    notes: list[str] = []
    crs = parse_crs(meta.get("crs") or "EPSG:3045")
    roles = {f["name"]: f["roles"] for f in meta.get("files", [])}
    layers: list[dict] = []
    files = sorted(inp.iterdir())
    if meta.get("kind") == "dataset":
        csvs = [p for p in files if "survey" in roles.get(p.name, [])]
        if csvs:
            import pandas as pd
            from .survey import detect_grid
            from rasterio.transform import from_origin
            cols, sep = _csv_header(csvs[0])
            pick = {c.lower(): c for c in cols}
            df = pd.read_csv(csvs[0], sep=sep, usecols=[pick["x"], pick["y"], pick["h10"]])
            x, y, h = (pd.to_numeric(df[pick[k]], errors="coerce").to_numpy(float) for k in ("x", "y", "h10"))
            ok = np.isfinite(x) & np.isfinite(y)
            g = detect_grid(x[ok], y[ok])
            arr = np.full((len(g.ys), len(g.xs)), np.nan)
            arr[np.rint((y[ok] - g.ys[0]) / g.dy).astype(int), np.rint((x[ok] - g.xs[0]) / g.dx).astype(int)] = h[ok]
            f, why = dose_factor({}, arr, pick["h10"])
            say(f"{csvs[0].name}: {ok.sum()} points on a {len(g.xs)} x {len(g.ys)} grid, {g.dx:g} m step; H10 x {f:g} "
                f"to uSv/h ({why}); no spectra: nuclide analysis skipped")
            notes.append(f"{csvs[0].name}: dose rate only (no spectra): isolines and dose peaks; nuclides not analysed")
            t = from_origin(g.xs[0] - g.dx / 2, g.ys[-1] + g.dy / 2, g.dx, g.dy)
            ref, uSv = capped_grid(arr[::-1] * f, t, crs, notes, csvs[0].name)
        else:
            tif = next(p for p in files if roles.get(p.name) == ["dose"])
            data, t, rcrs, rmeta = read_raster(tif, crs, notes)
            f, why = dose_factor(rmeta, data, tif.name)
            say(f"{tif.name}: dose raster {data.shape[1]} x {data.shape[0]}, {crs_label(rcrs)[:60]}, x {f:g} to uSv/h "
                f"({why}); no spectra: nuclide analysis skipped")
            notes.append(f"{tif.name}: dose map only (no spectra): isolines and dose peaks; nuclides not analysed")
            ref, uSv = capped_grid(data * f, t, rcrs, notes, tif.name)
        isolines, hotspots = write_dose_layers(out, ref, uSv, layers, cfg)
        say(f"isolines: {len(isolines)} level(s) reached; dose peaks: {len(hotspots)}")
        return write_manifest(out, cfg, ref, layers, isolines, hotspots, meta, notes)

    # results
    rasters = [p for p in files if any(r == "dose" or r.startswith("nuclide:") for r in roles.get(p.name, []))]
    vec = {"isolines": [], "nuclide_lines": {}, "outlines": [], "points": []}
    overlays, zips, point_files = [], [], []
    for p in files:
        if p.suffix.lower() not in VECTOR_SUFFIXES:
            continue
        feats, ovs, z = read_vectors(p, crs, notes)
        c = classify_vectors(feats, p.name)
        say(f"{p.name}: " + ("; ".join(describe_vectors(c, len(ovs))) or "nothing usable"))
        vec["isolines"] += c["isolines"]
        vec["outlines"] += c["outlines"]
        for n, fs in c["nuclide_lines"].items():
            vec["nuclide_lines"].setdefault(n, []).extend(fs)
        if 0 < len(c["points"]) <= MAX_HOTSPOT_POINTS:
            point_files.append((p.name, c["points"]))
        elif c["points"]:
            notes.append(f"{p.name}: {len(c['points'])} points skipped (readings: import them in a session)")
        overlays += [(ov, z) for ov in ovs]
        if z is not None:
            zips.append(z)
    ref, dose = None, None
    loaded = []
    for p in sorted(rasters, key=lambda p: roles[p.name] != ["dose"]):  # the dose raster first: it sets the grid
        data, t, rcrs, rmeta = read_raster(p, crs, notes)
        role = roles[p.name][0]
        if ref is None:
            ref, data = capped_grid(data, t, rcrs, notes, p.name)
        else:
            data = ref.warp(data, t, rcrs)
        loaded.append((p, role, data, rmeta))
    if ref is None and overlays:
        ov = overlays[0][0]
        from rasterio.transform import from_bounds
        ref = RefGrid(from_bounds(ov["west"], ov["south"], ov["east"], ov["north"], 256, 256), 256, 256,
                      parse_crs(WGS84))
    if ref is None:  # vectors only: the grid is their bounding box (+5 %)
        from rasterio.transform import from_bounds
        pts = np.array([c for fs in (vec["isolines"], vec["outlines"], *vec["nuclide_lines"].values())
                        for f in fs for c in _flat(f["geometry"]["coordinates"])]
                       + [p["coordinates"][:2] for _, ps in point_files for p in ps], float)
        if not len(pts):
            raise ValueError("nothing to show: no rasters, lines or hotspot points")
        w, s, e, n = pts[:, 0].min(), pts[:, 1].min(), pts[:, 0].max(), pts[:, 1].max()
        pad = max(0.05 * max(e - w, n - s), 1e-4)
        ref = RefGrid(from_bounds(w - pad, s - pad, e + pad, n + pad, 2, 2), 2, 2, parse_crs(WGS84))
    dose_at = None
    for i, (p, role, data, rmeta) in enumerate(loaded):
        if role == "dose":
            f, why = dose_factor(rmeta, data, p.name)
            dose = data * f
            say(f"{p.name}: dose raster on a {ref.width} x {ref.height} grid, x {f:g} to uSv/h ({why})")
        else:
            nuc = role.split(":", 1)[1]
            unit = rmeta.get("units") or ("cps" if "cps" in norm(p.stem) else "")
            write_raster_layer(out, ref, nuc, data, i, layers, unit or "cps")
            say(f"{p.name}: {nuc} map ({unit or 'unit not given, shown as cps'})")
    if dose is not None:
        dose_ref = ref

        def dose_at(lon, lat):
            from pyproj import Transformer
            x, y = Transformer.from_crs(WGS84, dose_ref.crs, always_xy=True).transform(lon, lat)
            c, r = ~dose_ref.transform * (x, y)
            r, c = int(math.floor(r)), int(math.floor(c))
            ok = 0 <= r < dose.shape[0] and 0 <= c < dose.shape[1] and np.isfinite(dose[r, c])
            return float(dose[r, c]) if ok else None
    hotspots = [h for name, pts in point_files for h in point_hotspots(pts, name, dose_at)]
    for i, h in enumerate(sorted(hotspots, key=lambda f: -(f["properties"]["peak_uSv_h"] or 0)), 1):
        h["properties"]["id"] = i
    isolines = vec["isolines"] or None
    if dose is not None:
        dose_layers: list = []
        isolines, peaks = write_dose_layers(out, ref, dose, dose_layers, cfg, isolines,
                                            hotspots if point_files else None)
        layers[:0] = dose_layers
        hotspots = peaks
        if not vec["isolines"]:
            notes.append("isolines computed from the dose raster")
        if not point_files:
            notes.append("hotspots = dose peaks of the dose raster (nuclide not identified)")
    else:
        for f in vec["isolines"]:  # area for the report / viewer, as the pipeline writes it
            f["properties"].setdefault("area_m2", None)
    for k, (ov, z) in enumerate(overlays, 1):
        write_overlay_layer(out, ref, ov, z, k, layers, notes)
    for z in zips:
        z.close()
    from ..report.export_app import NUCLIDE_COLORS
    for i, (nuc, fs) in enumerate(vec["nuclide_lines"].items()):
        if any(l["id"] == f"{nuc}-lines" for l in layers):
            notes.append(f"{nuc}: contours from the vector file replace the ones computed from its raster")
            layers[:] = [l for l in layers if l["id"] != f"{nuc}-lines"]
        _write_json(out / "maps" / f"{nuc}_cps.geojson", _fc(fs))
        prop = "level_cps" if any("level_cps" in f["properties"] for f in fs) else "level"
        layers.append({"id": f"{nuc}-lines", "title": f"{nuc} contours", "kind": "lines",
                       "file": f"maps/{nuc}_cps.geojson", "property": prop,
                       "color": NUCLIDE_COLORS[i % len(NUCLIDE_COLORS)],
                       "present": True, "visible": True})
    if vec["outlines"]:
        _write_json(out / "outlines.geojson", _fc(vec["outlines"]))
        layers.append({"id": "outlines", "title": "Outlines", "kind": "lines", "file": "outlines.geojson",
                       "property": "name", "color": "#00bcd4", "visible": True})
    say(f"layers: {', '.join(l['id'] for l in layers) or 'none'}; isolines: {len(isolines or [])}; "
        f"hotspots: {len(hotspots)}")
    return write_manifest(out, cfg, ref, layers, isolines or [], hotspots, meta, notes)


def fix_crs(out: Path, src) -> None:
    """Pipeline output for a survey in a CRS other than EPSG:3045 (the pipeline reads X / Y as EPSG:3045): every
    WGS84 coordinate goes back to the survey's numbers (exact inverse) and then from the real CRS to WGS84; the
    GeoTIFFs get the real CRS."""
    import rasterio
    from pyproj import Transformer
    src = parse_crs(src)
    inv = Transformer.from_crs(WGS84, "EPSG:3045", always_xy=True)
    fwd = Transformer.from_crs(src, WGS84, always_xy=True)

    def fn(lon, lat):
        return fwd.transform(*inv.transform(lon, lat))
    for p in out.rglob("*.geojson"):
        gj = json.loads(p.read_text(encoding="utf-8"))
        for f in gj.get("features", []):
            if isinstance(f.get("geometry"), dict):
                f["geometry"] = transform_geometry(f["geometry"], fn)
        p.write_text(json.dumps(gj, ensure_ascii=False), encoding="utf-8")
    rcrs = rasterio.crs.CRS.from_wkt(src.to_wkt())
    for p in [*out.rglob("*.tif"), *out.rglob("*.tiff")]:
        with rasterio.open(p, "r+") as ds:
            ds.crs = rcrs
    mp = out / "manifest.json"
    m = json.loads(mp.read_text(encoding="utf-8"))
    g = m["grid"]
    old_center = g["center_wgs84"]
    g["center_wgs84"] = list(fn(*old_center))
    g["corners_wgs84"] = [list(fn(*c)) for c in g["corners_wgs84"]]
    g["convergence_deg"] = convergence(src, *g["center_wgs84"])
    g["bounds"], g["center"] = g.get("bounds_3045"), g.get("center_3045")
    for s in m.get("sites", {}).values():  # sites at the data centre move with it; placed ones stay
        if abs(s["center_lat"] - old_center[1]) < 1e-9 and abs(s["center_lon"] - old_center[0]) < 1e-9:
            s["center_lon"], s["center_lat"] = g["center_wgs84"]
    m["crs"] = crs_label(src)
    m.setdefault("import", {})["notes"] = [f"survey coordinates in {crs_label(src)[:80]}"]
    mp.write_text(json.dumps(m, indent=2, ensure_ascii=False), encoding="utf-8")
    say(f"coordinates moved from EPSG:3045 to {crs_label(src)[:80]} (manifest, GeoJSON, GeoTIFF)")


def main(argv: list[str]) -> int:
    from ..config import load_config
    if len(argv) != 1:
        print("usage: python -m hotspots.io.site_import <site dir>", file=sys.stderr)
        return 2
    d = Path(argv[0])
    meta = json.loads((d / "site.json").read_text(encoding="utf-8"))
    cfg = load_config(d / "config.yaml")
    try:
        if meta.get("mode") == "pipeline":
            fix_crs(Path(cfg.out_dir), meta["crs"])
        else:
            for f in meta.get("files", []):
                say(f"{f['name']} ({f['format']}): {f['recognised']}")
            convert(cfg, Path(cfg.input), Path(cfg.out_dir), meta)  # <site>/input (an export run: its site's)
    except ValueError as e:
        print(f"error: {e}", flush=True)
        return 1
    say("import done")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
