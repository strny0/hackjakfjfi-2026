"""Hotspot detection: local maxima of smoothed H*(10), tagged with the dominant nuclide."""
from __future__ import annotations

import json
import logging
from pathlib import Path

import numpy as np
import rasterio
from scipy import ndimage as ndi

from .config import Config
from .geo import to_wgs84
from .io import Survey
from .l1_isolines import smooth_nan

log = logging.getLogger(__name__)
MIN_NUCLIDE_FRACTION = 0.10  # below this share of a map's maximum the source is "unknown"


def _read_map(cfg: Config, name: str, shape) -> np.ndarray | None:
    """Smoothed per-nuclide map written by L3 as (ny, nx) with row 0 = south."""
    path = Path(cfg.out_dir) / "maps" / f"{name}_cps.tif"
    if not path.exists():
        return None
    with rasterio.open(path) as ds:
        a = np.flipud(ds.read(1).astype(float))
    return a if a.shape == tuple(shape) else None


def find_hotspots(survey: Survey, l3: dict, cfg: Config) -> list[dict]:
    """Local maxima of smoothed H10 >= cfg.hotspot_threshold_uSv_h, strongest first.

    peak_uSv_h is the raw maximum in the 3x3 cells around the peak (peak_smoothed_uSv_h the smoothed value);
    radius_m is that of the connected region >= half the smoothed peak.
    """
    g = survey.grid
    sm = smooth_nan(survey.h10 * 1e6, cfg.smoothing_sigma_cells)
    ok = np.isfinite(sm)
    if not ok.any():
        return []
    filled = np.where(ok, sm, -np.inf)
    size = max(3, int(round(cfg.hotspot_min_separation_m / min(g.dx, g.dy))))
    is_max = (filled == ndi.maximum_filter(filled, size=size, mode="nearest")) \
        & ok & (filled >= cfg.hotspot_threshold_uSv_h)
    # plateaus give several equal cells: keep one per connected group
    lab, n = ndi.label(is_max, structure=np.ones((3, 3)))
    peaks = [tuple(int(v) for v in np.argwhere(lab == k)[0]) for k in range(1, n + 1)]
    peaks.sort(key=lambda p: -sm[p])

    maps = {nm: m for nm in cfg.nuclides
            if l3.get(nm, {}).get("present") and (m := _read_map(cfg, nm, sm.shape)) is not None}
    raw = survey.h10 * 1e6
    out = []
    for rank, (iy, ix) in enumerate(peaks, 1):
        peak = float(sm[iy, ix])
        region, _ = ndi.label(np.where(ok, sm, -np.inf) >= 0.5 * peak)
        area = float((region == region[iy, ix]).sum()) * g.dx * g.dy
        best, net = "unknown", 0.0
        best_frac = MIN_NUCLIDE_FRACTION
        for nm, m in maps.items():
            mx = l3[nm].get("max_cps") or float(np.nanmax(m))
            v = m[iy, ix]
            if mx > 0 and np.isfinite(v) and v / mx > best_frac:
                best, net, best_frac = nm, float(v), float(v / mx)
        e, nn = float(g.xs[ix]), float(g.ys[iy])
        lon, lat = to_wgs84(e, nn)
        win = raw[max(0, iy - 1):iy + 2, max(0, ix - 1):ix + 2]
        out.append({"id": rank, "e": e, "n": nn, "lon": float(lon), "lat": float(lat),
                    "peak_uSv_h": float(np.nanmax(win)), "peak_smoothed_uSv_h": peak,
                    "nuclide": best, "net_cps": net, "radius_m": float(np.sqrt(area / np.pi))})
    return out


def write_hotspots_geojson(hotspots: list[dict], path: Path) -> None:
    feats = [{"type": "Feature",
              "properties": {k: v for k, v in h.items() if k not in ("lon", "lat")},
              "geometry": {"type": "Point", "coordinates": [h["lon"], h["lat"]]}}
             for h in hotspots]
    Path(path).write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
