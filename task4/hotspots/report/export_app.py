"""App export: RGBA overlays (north-up PNG) and manifest.json for the web app."""
from __future__ import annotations

import json
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import rasterio
from matplotlib import colormaps
from matplotlib.colors import to_hex
from PIL import Image

from ..config import Config
from ..geo import convergence_deg, site_transform, to_wgs84
from ..io.survey import Survey
from ..analysis.spectra import CURRIE_K_95

ISO_COLORS = {"1": "#ffd400", "10": "#ff7f00", "100": "#d7191c"}
NUCLIDE_COLORS = ["#e41a1c", "#377eb8", "#4daf4a", "#ff00ff", "#00bcd4", "#ffa500"]
VIRIDIS = colormaps["viridis"]
MDL_HATCH_SCALE = 4  # pixel upsampling per grid cell so diagonal hatch stays sharp in WebGL
_PACK_SKIP_NAMES = {".DS_Store", "Thumbs.db"}


def _png(rgba: np.ndarray, path: Path) -> None:
    """rgba: (ny, nx, 4) uint8, row 0 = south -> written north-up."""
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.ascontiguousarray(np.flipud(rgba)), "RGBA").save(path, optimize=True)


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


# Mirrors web/js/core/overlay-math.js (DOSE_RAMP, DOSE_ALPHA_MAX, rampColor, doseT, doseAlpha, makeDoseSampler) and
# geo.js llToEnu, so dose_textures() writes the images the browser would otherwise build (sim/sim-core.js doseRgba,
# sim/splat-tiles.js doseTexture). tests/test_dose_textures.py checks them against the JS.
DOSE_RAMP = [(0.00, "#1d4e89"), (0.28, "#1fa2a6"), (0.50, "#7ed6a5"), (0.66, "#f5d76e"),
             (0.80, "#f6923a"), (0.92, "#ef3e5c"), (1.00, "#ffe4ec")]
DOSE_ALPHA_MAX = 0.8
SPLAT_TEXTURE_WIDTHS = (512, 256)  # site3d.js (desktop) and sim-splat.js on a phone


def _ramp_rgb(t: np.ndarray) -> np.ndarray:
    """rampColor: (..., 3) float in 0..1, piecewise linear between DOSE_RAMP stops."""
    t = np.clip(t, 0.0, 1.0)
    stops = np.array([s for s, _ in DOSE_RAMP])
    cols = np.array([[int(c[k:k + 2], 16) / 255 for k in (1, 3, 5)] for _, c in DOSE_RAMP])
    i = np.clip(np.searchsorted(stops, t, side="left"), 1, len(stops) - 1)  # first stop >= t, as the JS loop
    t0, t1 = stops[i - 1], stops[i]
    f = np.where(t1 > t0, np.clip((t - t0) / (t1 - t0), 0.0, 1.0), 0.0)
    a, b = cols[i - 1], cols[i]
    return a + (b - a) * f[..., None]


def _dose_alpha(t: np.ndarray) -> np.ndarray:
    s = np.clip((t - 0.15) / (0.85 - 0.15), 0.0, 1.0)
    return DOSE_ALPHA_MAX * (s * s * (3 - 2 * s))


def _dose_t(uSv: np.ndarray, vmin: float, vmax: float) -> np.ndarray:
    if not (vmax > vmin and vmin > 0):
        return np.zeros_like(uSv)
    with np.errstate(invalid="ignore", divide="ignore"):
        t = (np.log10(uSv) - np.log10(vmin)) / (np.log10(vmax) - np.log10(vmin))
    return np.where(uSv > 0, np.clip(t, 0.0, 1.0), 0.0)


def _js_round(x: np.ndarray) -> np.ndarray:
    return np.floor(x + 0.5)


def _ll_to_enu(lat: float, lon: float, olat: float, olon: float) -> tuple[float, float]:
    a, e2, d2r = 6378137.0, 0.00669437999014, np.pi / 180
    s = np.sin(olat * d2r)
    w = np.sqrt(1 - e2 * s * s)
    rm, rn = a * (1 - e2) / (w * w * w), a / w
    return (lon - olon) * d2r * rn * np.cos(olat * d2r), (lat - olat) * d2r * rm


def dose_textures(grid_json: Path, legend: dict, corners_wgs84: list, center_wgs84: list, out: Path) -> dict:
    """The dose images the browser would compute from dose_grid.json, precomputed (north-up PNGs in `out`):
    dose_sim.png = doseRgba(grid, legend.min, legend.max, 4) for the sim ground, dose_splat_<W>.png =
    doseTexture(results, cornersG, W).tex for the splat paint shader. Returns the manifest "textures" entry."""
    grid = json.loads(Path(grid_json).read_text())
    nx, ny = grid["nx"], grid["ny"]
    raw = np.array([np.nan if v is None else v for v in grid["values"]], dtype=float).reshape(ny, nx)[::-1]  # row 0 = south
    mask = np.isfinite(raw)
    lo = float(raw[mask].min()) if mask.any() else -3.0
    value = np.where(mask, raw, lo).astype(np.float32).astype(float)  # decodeDoseGrid keeps a Float32Array
    vmin = legend["min"] if legend.get("min", 0) > 0 else 10 ** lo
    vmax = legend["max"] if legend.get("max", 0) > vmin else 10 ** float(raw[mask].max() if mask.any() else lo)
    out.mkdir(parents=True, exist_ok=True)
    textures = {}

    # doseRgba, up = 4: bilinear in log dose, LUT colour; image row 0 = north.
    up = 4
    lut_t = np.arange(256) / 255
    lut = np.concatenate([_js_round(_ramp_rgb(lut_t) * 255), _js_round(_dose_alpha(lut_t) * 255)[:, None]], axis=1)
    gy = np.clip(ny - (np.arange(ny * up) + 0.5) / up - 0.5, 0, ny - 1)[:, None]
    gx = np.clip((np.arange(nx * up) + 0.5) / up - 0.5, 0, nx - 1)[None, :]
    y0, x0 = np.minimum(ny - 2, np.floor(gy)).astype(int), np.minimum(nx - 2, np.floor(gx)).astype(int)
    fy, fx = gy - y0, gx - x0
    near = mask[_js_round(gy).astype(int), _js_round(gx).astype(int)]
    lg = ((value[y0, x0] * (1 - fx) + value[y0, x0 + 1] * fx) * (1 - fy)
          + (value[y0 + 1, x0] * (1 - fx) + value[y0 + 1, x0 + 1] * fx) * fy)
    k = _js_round(255 * _dose_t(10.0 ** lg, vmin, vmax)).astype(int)
    rgba = np.where(near[..., None], lut[k], 0).astype(np.uint8)
    _png(rgba[::-1], out / "dose_sim.png")  # built north-first; _png flips row 0 = south
    textures["sim"] = "app/dose_sim.png"

    # doseTexture: nearest cell of the rotated grid over its grid-ENU bounding box; row 0 = south (ext.n0).
    clon, clat = center_wgs84
    cg = [_ll_to_enu(la, lo_, clat, clon) for lo_, la in corners_wgs84]
    (sw, se, _, nw) = cg
    ux, uy, vx, vy = se[0] - sw[0], se[1] - sw[1], nw[0] - sw[0], nw[1] - sw[1]
    uu, vv = ux * ux + uy * uy, vx * vx + vy * vy
    e0, e1 = min(p[0] for p in cg), max(p[0] for p in cg)
    n0, n1 = min(p[1] for p in cg), max(p[1] for p in cg)
    tmin = legend["min"] if legend.get("min") is not None else 0.1
    tmax = legend["max"] if legend.get("max") is not None else 100
    for tw in SPLAT_TEXTURE_WIDTHS:
        th = max(16, int(_js_round(tw * (n1 - n0) / (e1 - e0))))
        e = e0 + (np.arange(tw) + 0.5) / tw * (e1 - e0)
        n = (n0 + (np.arange(th) + 0.5) / th * (n1 - n0))[:, None]
        u = ((e - sw[0]) * ux + (n - sw[1]) * uy) / uu
        v = ((e - sw[0]) * vx + (n - sw[1]) * vy) / vv
        inside = (u >= 0) & (u < 1) & (v >= 0) & (v < 1)
        r = np.where(inside, np.floor(v * ny), 0).astype(int)
        c = np.where(inside, np.floor(u * nx), 0).astype(int)
        ok = inside & mask[r, c]
        t = _dose_t(np.where(ok, 10.0 ** value[r, c], 1.0), tmin, tmax)
        px = np.concatenate([_ramp_rgb(t), (_dose_alpha(t) / DOSE_ALPHA_MAX)[..., None]], axis=-1) * 255
        _png(np.where(ok[..., None], np.trunc(px), 0).astype(np.uint8), out / f"dose_splat_{tw}.png")
        textures[f"splat_{tw}"] = f"app/dose_splat_{tw}.png"
    return textures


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


def cell_currie_ld_cps(err_cps: np.ndarray, live_time_s: float, quantum: float = 1.0,
                       gamma: float = 1.0, k: float = CURRIE_K_95) -> np.ndarray:
    """Vectorised symmetric Currie (1968) detection limit L_D [cps] per grid cell.

    Matches `spectra.currie_limits(err_cps * live_time_s, quantum, gamma, live_time_s, k, k)[1]`
    identically (`L_D = (k^2 * q * gamma + 2 * k * sigma0_counts) / live_time_s`).
    """
    lt = float(live_time_s)
    if lt <= 0.0:
        raise ValueError(f"live_time_s must be positive, got {live_time_s!r}")
    s0 = np.maximum(np.asarray(err_cps, dtype=float), 0.0) * lt
    c = max(float(quantum) * float(gamma), 0.0)
    kf = max(float(k), 0.0)
    return (kf**2 * c + 2.0 * kf * s0) / lt


def nuclide_mdl_overlay(cps_tif: Path, err_tif: Path, path: Path,
                        live_time_s: float, quantum: float = 1.0,
                        gamma: float = 1.0,
                        h10_per_net_cps: float | None = None,
                        dose_defensible: str = "no") -> dict:
    """Grey hatch PNG over cells whose net cps is below their own Currie L_D ("not proven clean").

    No dose floor, so the mask is the same for nuclides without an H*(10) conversion; opacity grows with L_D."""
    with rasterio.open(cps_tif) as ds:
        cps = np.flipud(ds.read(1).astype(float))  # row 0 = south
    with rasterio.open(err_tif) as ds:
        err = np.flipud(ds.read(1).astype(float))

    ok = np.isfinite(cps) & np.isfinite(err)
    ld = np.where(ok, cell_currie_ld_cps(np.where(ok, err, 0.0), live_time_s, quantum, gamma), np.nan)
    undet = ok & (np.maximum(np.where(ok, cps, 0.0), 0.0) < ld)

    if undet.any():
        vals = ld[undet]
        ld_min, ld_max = float(vals.min()), float(vals.max())
    elif ok.any():
        vals = ld[ok]
        ld_min, ld_max = float(vals.min()), float(vals.max())
    else:
        ld_min, ld_max = 0.0, 1.0
    if ld_max <= ld_min:
        ld_max = ld_min + max(ld_min * 0.1, 1.0)

    t = np.clip((np.where(ok, ld, ld_min) - ld_min) / (ld_max - ld_min), 0.0, 1.0)
    s = MDL_HATCH_SCALE
    ny, nx = cps.shape
    mask_hi = np.repeat(np.repeat(undet, s, axis=0), s, axis=1)
    t_hi = np.repeat(np.repeat(t, s, axis=0), s, axis=1)
    py, px = np.indices((ny * s, nx * s))
    stripe = ((py + px) % s) < (s // 2)

    grey = np.round(184.0 - 112.0 * t_hi).astype(np.uint8)  # #b8b8b8 -> #484848
    alpha_stripe = np.round(135.0 + 65.0 * t_hi).astype(np.uint8)
    alpha_gap = np.round(30.0 + 25.0 * t_hi).astype(np.uint8)

    rgba = np.zeros((ny * s, nx * s, 4), dtype=np.uint8)
    rgba[..., 0] = np.where(mask_hi, grey, 0)
    rgba[..., 1] = np.where(mask_hi, grey, 0)
    rgba[..., 2] = np.where(mask_hi, grey, 0)
    rgba[..., 3] = np.where(mask_hi, np.where(stripe, alpha_stripe, alpha_gap), 0)
    _png(rgba, path)

    frac = float(undet.sum() / ok.sum()) if ok.any() else 0.0
    desc = (
        f"Hatched grey where net cps < cell Currie L_D (k={CURRIE_K_95:g}, q={quantum:g}, "
        f"live time {live_time_s:g} s): no detection does not prove clean; transparent where detected."
    )
    if dose_defensible in ("yes", "approximate") and h10_per_net_cps is not None and np.isfinite(h10_per_net_cps):
        qual = "unshielded 1 m" if dose_defensible == "yes" else "approx., unshielded 1 m"
        desc += (
            f" Local L_D ~ {ld_min * h10_per_net_cps:.4f}-{ld_max * h10_per_net_cps:.4f} "
            f"µSv/h ({qual})."
        )
    return {
        "min": ld_min,
        "max": ld_max,
        "scale": "linear",
        "stops": [[ld_min, "#b8b8b8"], [ld_max, "#484848"]],
        "description": desc,
        "undetected_fraction": round(frac, 4),
    }


def pack_results(out_dir: str | Path, zip_path: str | Path | None = None) -> Path:
    """Zip an analysis `out_dir` with `manifest.json` at the zip root for `web/js/data.js` Open zip.

    Validates that `manifest.json` and every file it references exist under `out_dir`.
    """
    root = Path(out_dir).resolve()
    if not root.is_dir():
        raise FileNotFoundError(f"results directory not found: {root}")
    manifest_path = root / "manifest.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(f"manifest.json not found in {root}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    required: list[str] = []
    for layer in manifest.get("layers", []):
        if layer.get("file"):
            required.append(str(layer["file"]))
        data = layer.get("data")
        if isinstance(data, dict) and data.get("file"):
            required.append(str(data["file"]))
        required.extend(str(f) for f in (layer.get("textures") or {}).values())
    if manifest.get("hotspots"):
        required.append(str(manifest["hotspots"]))
    if manifest.get("report"):
        required.append(str(manifest["report"]))
    missing = [rel for rel in required if not (root / rel).is_file()]
    if missing:
        raise FileNotFoundError(f"manifest references missing file(s) in {root}: {', '.join(missing)}")

    dest = Path(zip_path).resolve() if zip_path is not None else root.parent / f"{root.name}.zip"
    dest.parent.mkdir(parents=True, exist_ok=True)
    files = sorted(
        p for p in root.rglob("*")
        if p.is_file()
        and p.resolve() != dest
        and p.name not in _PACK_SKIP_NAMES
        and "__pycache__" not in p.parts
        and p.suffix != ".pyc"
    )
    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for p in files:
            zf.write(p, p.relative_to(root).as_posix())
    return dest


def write_manifest(cfg: Config, survey: Survey, l1: dict, l2: dict, l3: dict,
                   hotspots: list[dict]) -> Path:
    out = Path(cfg.out_dir)
    g = survey.grid
    xmin, ymin, xmax, ymax = g.bounds
    cx, cy = g.center
    corners = [list(to_wgs84(x, y)) for x, y in
               ((xmin, ymin), (xmax, ymin), (xmax, ymax), (xmin, ymax))]  # SW, SE, NE, NW
    clon, clat = to_wgs84(cx, cy)

    interp = cfg.isoline_interpolation
    other_interp = "linear" if interp == "log" else "log"
    dose = {"id": "dose", "title": "H*(10) rate", "kind": "raster", "file": "app/dose.png",
            "unit": "µSv/h", "legend": dose_overlay(survey, out / "app" / "dose.png"),
            "data": dose_grid(survey, out / "app" / "dose_grid.json"), "visible": True}
    dose["textures"] = dose_textures(out / dose["data"]["file"], dose["legend"], corners, [clon, clat], out / "app")
    layers = [dose,
              {"id": "isolines", "title": f"Isolines ({interp} interp.)", "kind": "lines",
               "file": "isolines_total.geojson", "property": "level_uSv_h",
               "colors": ISO_COLORS, "visible": True},
              {"id": f"isolines-{other_interp}", "title": f"Isolines ({other_interp} interp.)",
               "kind": "lines", "file": f"isolines_{other_interp}.geojson",
               "property": "level_uSv_h", "colors": ISO_COLORS, "visible": False},
              {"id": "offlimits-band", "title": "Off-limits uncertainty band", "kind": "lines",
               "file": "offlimits_band.geojson", "property": "band",
               "colors": {"inner": "#d7191c", "outer": "#ffae42"}, "visible": False}]
    # No 'dose-err' raster: the survey has no per-cell H*(10) error, and spectrum Poisson noise (~0.9 %) understates
    # the field scatter (~4 %), so the off-limits band uses one field-wide estimate (isolines.h10_field_noise).
    for i, name in enumerate(cfg.nuclides):
        present = bool(l3.get(name, {}).get("present", l2.get(name, {}).get("present", False)))
        color = NUCLIDE_COLORS[i % len(NUCLIDE_COLORS)]
        cps_tif = out / "maps" / f"{name}_cps.tif"
        err_tif = out / "maps" / f"{name}_err.tif"
        legend = nuclide_overlay(cps_tif, color, out / "app" / f"{name}.png")
        layers.append({"id": name, "title": f"{name} net count rate", "kind": "raster",
                       "file": f"app/{name}.png", "unit": "cps", "present": present,
                       "legend": legend, "visible": False})
        layers.append({"id": f"{name}-lines", "title": f"{name} contours", "kind": "lines",
                       "file": f"maps/{name}_cps.geojson", "property": "level_cps",
                       "color": color, "present": present, "visible": False})
        if present and err_tif.exists():
            dl = (l2.get(name) or {}).get("detection_limits") or {}
            dl_cell = dl.get("l3_single_cell") or {}
            quantum = float(dl.get("quantum", l3.get(name, {}).get("count_quantum", 1.0)))
            gamma = float(dl_cell.get("gamma", 1.0))
            mdl_legend = nuclide_mdl_overlay(
                cps_tif, err_tif, out / "app" / f"{name}-mdl.png",
                cfg.live_time_s, quantum=quantum, gamma=gamma,
                h10_per_net_cps=dl_cell.get("h10_per_net_cps_uSv_h"),
                dose_defensible=str(dl_cell.get("dose_conversion_defensible", "no")),
            )
            layers.append({"id": f"{name}-mdl", "title": f"{name} not proven clean",
                           "kind": "raster", "file": f"app/{name}-mdl.png",
                           "unit": "L_D cps", "present": True,
                           "legend": mdl_legend, "visible": False})

    manifest = {
        "version": 1, "name": cfg.name, "crs": "EPSG:3045",
        "grid": {"bounds_3045": [xmin, ymin, xmax, ymax], "center_3045": [cx, cy],
                 "center_wgs84": [clon, clat], "convergence_deg": convergence_deg(cx, cy),
                 "corners_wgs84": corners},
        "layers": layers, "hotspots": "hotspots.geojson", "report": "REPORT.md",
        "off_limits_uSv_h": cfg.off_limits_uSv_h,
        "sites": {sid: site_transform(site, g) for sid, site in (cfg.sites or {"original": {}}).items()},
        "default_site": cfg.default_site, "eye_height_m": cfg.eye_height_m,
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    path = out / "manifest.json"
    path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False))
    return path
