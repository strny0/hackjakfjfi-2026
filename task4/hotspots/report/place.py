"""Move an export run's results to the site's placement (the manifest's default_site), in place:

  python -m hotspots.report.place <results dir> [config.yaml]

The survey is moved rigidly (shift + rotation, no scaling) the way the AR app places a site (web/js/core/geo.js
siteMapper): local east/north about the grid centre, rotated clockwise by rotation_deg, put at the site's centre.
Every *.geojson (WGS 84) and *.tif (any CRS: a new, rotated geotransform) is rewritten; rough.png is drawn again over
the placed site's basemap (needs config.yaml, the run's input). A site at "original" is left as it is. manifest.json
gets "placed_files": true (what README.txt says); the rest of it (grid, layers) is not moved.
"""
from __future__ import annotations

import json
import logging
import math
import sys
from pathlib import Path

import numpy as np

log = logging.getLogger(__name__)

A, E2, D2R = 6378137.0, 0.00669437999014, math.pi / 180  # WGS 84, as geo.js


def _radii(lat: float) -> tuple[float, float]:
    s = math.sin(lat * D2R)
    w = math.sqrt(1 - E2 * s * s)
    return A * (1 - E2) / w ** 3, A / w  # meridional, prime vertical


def mapper(manifest: dict):
    """(lon, lat) -> (lon, lat) at the manifest's default site (arrays work), None for the original place."""
    sid = manifest.get("default_site")
    site = (manifest.get("sites") or {}).get(sid)
    center = (manifest.get("grid") or {}).get("center_wgs84")
    if sid in (None, "original") or not isinstance(site, dict) or not center:
        return None
    clon, clat = float(center[0]), float(center[1])
    olat, olon = float(site["center_lat"]), float(site["center_lon"])
    th = float(site.get("rotation_deg") or 0) * D2R
    c, s = math.cos(th), math.sin(th)
    (ms, ns), (mt, nt) = _radii(clat), _radii(olat)

    def f(lon, lat):
        e = (np.asarray(lon, float) - clon) * D2R * ns * math.cos(clat * D2R)
        n = (np.asarray(lat, float) - clat) * D2R * ms
        e, n = e * c + n * s, -e * s + n * c
        return olon + e / (nt * math.cos(olat * D2R)) / D2R, olat + n / mt / D2R
    return f


def _coords(x, f):
    if isinstance(x, list) and len(x) >= 2 and all(isinstance(v, (int, float)) for v in x[:2]):
        lon, lat = f(x[0], x[1])
        return [round(float(lon), 9), round(float(lat), 9), *x[2:]]
    return [_coords(v, f) for v in x] if isinstance(x, list) else x


def place_geojson(path: Path, f) -> None:
    from ..geo import from_wgs84
    g = json.loads(path.read_text(encoding="utf-8"))
    g.pop("bbox", None)
    for feat in g.get("features") or []:
        geom = feat.get("geometry") or {}
        if "coordinates" in geom:
            geom["coordinates"] = _coords(geom["coordinates"], f)
        feat.pop("bbox", None)
        p = feat.get("properties") or {}
        if geom.get("type") == "Point" and isinstance(p.get("e"), (int, float)) and isinstance(p.get("n"), (int, float)):
            e, n = from_wgs84(*geom["coordinates"][:2])  # a hotspot's EPSG:3045 position
            p["e"], p["n"] = round(float(e), 3), round(float(n), 3)
    path.write_text(json.dumps(g), encoding="utf-8")


def place_tif(path: Path, f) -> None:
    """A new geotransform (rotated) mapping the raster's corners where f puts them, in the raster's own CRS."""
    import rasterio
    from affine import Affine
    from pyproj import Transformer
    with rasterio.open(path, "r+") as ds:
        if ds.crs is None:
            return
        to_ll = Transformer.from_crs(ds.crs, "EPSG:4326", always_xy=True)
        from_ll = Transformer.from_crs("EPSG:4326", ds.crs, always_xy=True)
        w, h, t = ds.width, ds.height, ds.transform
        px = [t @ (0, 0), t @ (w, 0), t @ (0, h)]
        (x0, x1, x2), (y0, y1, y2) = from_ll.transform(*f(*to_ll.transform([p[0] for p in px], [p[1] for p in px])))
        ds.transform = Affine((x1 - x0) / w, (x2 - x0) / h, x0, (y1 - y0) / w, (y2 - y0) / h, y0)


def place_results(out: Path, config: Path | None = None) -> bool:
    """Move the results in out to the manifest's default site. -> False when there is nothing to move."""
    mpath = out / "manifest.json"
    manifest = json.loads(mpath.read_text(encoding="utf-8"))
    f = mapper(manifest)
    if f is None or manifest.get("placed_files"):
        return False
    for p in sorted(out.rglob("*.geojson")):
        place_geojson(p, f)
    for p in sorted(out.rglob("*.tif")):
        place_tif(p, f)
    if config is not None and (out / "rough.png").is_file() and manifest.get("crs", "EPSG:3045") == "EPSG:3045":
        from ..analysis.dose import render_rough
        from ..config import load_config
        from ..io.survey import load_survey, resolve_input
        csv, _ = resolve_input(load_config(config))
        render_rough(load_survey(csv), out / "rough.png", place=f)
    manifest["placed_files"] = True
    mpath.write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    return True


def main(argv: list[str]) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    out = Path(argv[0])
    moved = place_results(out, Path(argv[1]) if len(argv) > 1 else None)
    log.info("%s -> %s", out, "moved to the site's placement" if moved else "original coordinates, nothing to move")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
