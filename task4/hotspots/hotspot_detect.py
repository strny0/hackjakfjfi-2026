"""Hotspot detection: local maxima of smoothed H*(10), tagged with the dominant nuclide."""
from __future__ import annotations

import json
import logging
from pathlib import Path

import numpy as np
import rasterio
from scipy import ndimage as ndi

from .config import Config
from .depth import estimate_hotspot_depths
from .geo import to_wgs84
from .io import Survey
from .l1_isolines import smooth_nan

log = logging.getLogger(__name__)
MIN_NUCLIDE_FRACTION = 0.10  # fallback share when no L3 error map or noise estimate exists


def _read_tif(path: Path, shape) -> np.ndarray | None:
    if not path.exists():
        return None
    with rasterio.open(path) as ds:
        a = np.flipud(ds.read(1).astype(float))
    return a if a.shape == tuple(shape) else None


def _read_map(cfg: Config, name: str, shape) -> np.ndarray | None:
    """Smoothed per-nuclide map written by L3 as (ny, nx) with row 0 = south."""
    return _read_tif(Path(cfg.out_dir) / "maps" / f"{name}_cps.tif", shape)


def _read_err(cfg: Config, name: str, shape) -> np.ndarray | None:
    """Propagated smoothed 1-sigma error map written by L3 as (ny, nx), row 0 = south."""
    return _read_tif(Path(cfg.out_dir) / "maps" / f"{name}_err.tif", shape)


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
    errs = {nm: _read_err(cfg, nm, sm.shape) for nm in maps}
    yy, xx = np.mgrid[:sm.shape[0], :sm.shape[1]]
    raw = survey.h10 * 1e6
    out = []
    for rank, (iy, ix) in enumerate(peaks, 1):
        peak = float(sm[iy, ix])
        region, _ = ndi.label(np.where(ok, sm, -np.inf) >= 0.5 * peak)
        mask = region == region[iy, ix]
        area = float(mask.sum()) * g.dx * g.dy
        radius_m = float(np.sqrt(area / np.pi))
        # Concentric local background ring around the peak, capped to stay within
        # half a separation distance even if the 50% dose plateau merges into a
        # much stronger distant source. By the subharmonic mean-value property of
        # 1/r^2 tails, v - mean(ring) <= 0 on smooth tails and > 0 at real peaks.
        step = max(g.dx, g.dy)
        r_m = np.hypot((yy - iy) * g.dy, (xx - ix) * g.dx)
        r_cap = max(2.0 * step, 0.4 * cfg.hotspot_min_separation_m)
        r_in = min(max(1.5 * radius_m, 2.0 * step), r_cap)
        r_out = r_in + 2.0 * step
        ring = ok & (r_m >= r_in) & (r_m <= r_out)
        if not ring.any():
            ring = ok & ~mask

        best, net = "unknown", 0.0
        best_score = 0.0
        for nm, m in maps.items():
            v = m[iy, ix]
            if not np.isfinite(v) or v <= 0:
                continue
            rvals = m[ring & np.isfinite(m)]
            bg = float(np.mean(rvals)) if rvals.size else 0.0
            prom = float(v - bg)
            e_map = errs.get(nm)
            err = (float(e_map[iy, ix])
                   if e_map is not None and np.isfinite(e_map[iy, ix])
                   else float(l3[nm].get("noise_cps", 0.0)))
            if err > 0:
                if v >= cfg.significance_sigma * err and prom >= cfg.significance_sigma * err:
                    score = prom / err
                    if score > best_score:
                        best, net, best_score = nm, float(v), score
            else:
                mx = l3[nm].get("max_cps") or float(np.nanmax(m))
                if mx > 0 and prom > 0 and v / mx > MIN_NUCLIDE_FRACTION:
                    score = prom / mx
                    if score > best_score:
                        best, net, best_score = nm, float(v), score
        e, nn = float(g.xs[ix]), float(g.ys[iy])
        lon, lat = to_wgs84(e, nn)
        win = raw[max(0, iy - 1):iy + 2, max(0, ix - 1):ix + 2]
        out.append({"id": rank, "e": e, "n": nn, "lon": float(lon), "lat": float(lat),
                    "peak_uSv_h": float(np.nanmax(win)), "peak_smoothed_uSv_h": peak,
                    "nuclide": best, "net_cps": net, "radius_m": radius_m})
    for hs, est in zip(out, estimate_hotspot_depths(survey, l3, out, cfg)):
        hs.update(est.as_properties())
    return out


def write_hotspots_geojson(hotspots: list[dict], path: Path) -> None:
    feats = [{"type": "Feature",
              "properties": {k: v for k, v in h.items() if k not in ("lon", "lat")},
              "geometry": {"type": "Point", "coordinates": [h["lon"], h["lat"]]}}
             for h in hotspots]
    Path(path).write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
