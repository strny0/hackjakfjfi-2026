"""App export: RGBA overlays (north-up PNG) and manifest.json for the web app."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import rasterio
from matplotlib import colormaps
from matplotlib.colors import to_hex
from PIL import Image

from .config import Config
from .geo import convergence_deg, site_transform, to_wgs84
from .io import Survey

ISO_COLORS = {"1": "#ffd400", "10": "#ff7f00", "100": "#d7191c"}
NUCLIDE_COLORS = ["#e41a1c", "#377eb8", "#4daf4a", "#ff00ff", "#00bcd4", "#ffa500"]
VIRIDIS = colormaps["viridis"]


def _png(rgba: np.ndarray, path: Path) -> None:
    """rgba: (ny, nx, 4) uint8, row 0 = south -> written north-up."""
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.ascontiguousarray(np.flipud(rgba)), "RGBA").save(path, optimize=True)


def _fmt_level(v: float) -> str:
    return f"{v:g}"


def dose_overlay(survey: Survey, path: Path) -> dict:
    """Viridis on log10 H10 between background p5 and max; returns the legend."""
    uSv = survey.h10 * 1e6
    pos = uSv[np.isfinite(uSv) & (uSv > 0)]
    if pos.size == 0:
        vmin, vmax = 0.1, 1.0
    else:
        vmin, vmax = float(np.percentile(pos, 5)), float(pos.max())
    if vmax <= vmin:
        vmax = vmin * 10
    with np.errstate(invalid="ignore", divide="ignore"):
        t = (np.log10(uSv) - np.log10(vmin)) / (np.log10(vmax) - np.log10(vmin))
    rgba = (VIRIDIS(np.clip(np.nan_to_num(t), 0, 1)) * 255).astype(np.uint8)
    show = np.isfinite(uSv) & (uSv > 0) & (uSv >= vmin * 1.2)
    rgba[..., 3] = np.where(show, 255, 0)
    _png(rgba, path)
    stops = [[float(10 ** (np.log10(vmin) + f * (np.log10(vmax) - np.log10(vmin)))),
              to_hex(VIRIDIS(f))] for f in np.linspace(0, 1, 5)]
    return {"min": vmin, "max": vmax, "scale": "log", "stops": stops}


def dose_grid(survey: Survey, path: Path) -> dict:
    """Raw H*(10) rate as a north-up JSON grid of log10(uSv/h) (null = no data), for GPU rendering
    in the app (smooth interpolation and contours in the shader). Returns the manifest "data" entry."""
    with np.errstate(invalid="ignore", divide="ignore"):
        lg = np.log10(np.flipud(survey.h10) * 1e6)
    ny, nx = lg.shape
    vals = [None if not np.isfinite(v) else round(float(v), 4) for v in lg.ravel()]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"nx": nx, "ny": ny, "row0": "north", "unit": "log10 uSv/h",
                                "values": vals}, separators=(",", ":")))
    return {"file": f"app/{path.name}", "encoding": "log10-json"}


def nuclide_overlay(tif: Path, color: str, path: Path) -> dict:
    """Constant colour, alpha proportional to the smoothed net cps (0 -> transparent)."""
    with rasterio.open(tif) as ds:
        v = np.flipud(ds.read(1).astype(float))  # row 0 = south
    v = np.where(np.isfinite(v), np.maximum(v, 0), 0)
    mx = float(v.max())
    leg_max = mx if mx > 0 else 1.0  # nominal, so the app never sees min == max
    rgb = [int(color[i:i + 2], 16) for i in (1, 3, 5)]
    rgba = np.zeros(v.shape + (4,), np.uint8)
    rgba[..., :3] = rgb
    if mx > 0:
        rgba[..., 3] = np.round(255 * v / mx).astype(np.uint8)
    _png(rgba, path)
    return {"min": 0.0, "max": leg_max, "scale": "linear",
            "stops": [[0.0, "#000000"], [leg_max, color]]}


def write_manifest(cfg: Config, survey: Survey, l1: dict, l2: dict, l3: dict,
                   hotspots: list[dict]) -> Path:
    out = Path(cfg.out_dir)
    g = survey.grid
    xmin, ymin, xmax, ymax = g.bounds
    cx, cy = g.center
    corners = [list(to_wgs84(x, y)) for x, y in
               ((xmin, ymin), (xmax, ymin), (xmax, ymax), (xmin, ymax))]  # SW, SE, NE, NW
    clon, clat = to_wgs84(cx, cy)

    layers = [{"id": "dose", "title": "H*(10) rate", "kind": "raster", "file": "app/dose.png",
               "unit": "µSv/h", "legend": dose_overlay(survey, out / "app" / "dose.png"),
               "data": dose_grid(survey, out / "app" / "dose_grid.json"), "visible": True},
              {"id": "isolines", "title": "Isolines", "kind": "lines",
               "file": "isolines_total.geojson", "property": "level_uSv_h",
               "colors": ISO_COLORS, "visible": True}]
    for i, name in enumerate(cfg.nuclides):
        present = bool(l3.get(name, {}).get("present", l2.get(name, {}).get("present", False)))
        color = NUCLIDE_COLORS[i % len(NUCLIDE_COLORS)]
        legend = nuclide_overlay(out / "maps" / f"{name}_cps.tif", color, out / "app" / f"{name}.png")
        layers.append({"id": name, "title": f"{name} net count rate", "kind": "raster",
                       "file": f"app/{name}.png", "unit": "cps", "present": present,
                       "legend": legend, "visible": False})
        layers.append({"id": f"{name}-lines", "title": f"{name} contours", "kind": "lines",
                       "file": f"maps/{name}_cps.geojson", "property": "level_cps",
                       "color": color, "present": present, "visible": False})

    manifest = {
        "version": 1, "name": cfg.name, "crs": "EPSG:3045",
        "grid": {"bounds_3045": [xmin, ymin, xmax, ymax], "center_3045": [cx, cy],
                 "center_wgs84": [clon, clat], "convergence_deg": convergence_deg(cx, cy),
                 "corners_wgs84": corners},
        "layers": layers, "hotspots": "hotspots.geojson",
        "off_limits_uSv_h": cfg.off_limits_uSv_h,
        "sites": {sid: site_transform(site, g) for sid, site in (cfg.sites or {"original": {}}).items()},
        "default_site": cfg.default_site, "eye_height_m": cfg.eye_height_m,
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    path = out / "manifest.json"
    path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False))
    return path
