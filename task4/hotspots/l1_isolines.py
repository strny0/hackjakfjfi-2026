"""Level 1: total dose-rate isolines (polygons of H10 >= level).

Same method as the manual notebook (`task4-manual-levels1-3/task4_analysis.ipynb`):

* **No smoothing.** A point source seen from the 1.05 m detector height falls to 22 % of its
  peak 2 m away (1/r^2), so a hotspot is only a few grid points wide and even 1 m Gaussian
  smoothing cuts the maximum by ~40 % and shrinks the >= 10 uSv/h zone. For a safety map that
  is the wrong direction to err; the smoothing is only reported as a check (isolines.md).
* **Bilinear interpolation** of the raw grid onto a fine step (`isoline_fine_step_m`, 0.25 m),
  thresholded at the level and traced into polygons. Bilinear interpolation passes through the
  measured values and never overshoots them, so it neither lowers nor invents maxima; the fine
  step only makes the outline smooth, it adds no information.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

from affine import Affine
import numpy as np
from rasterio import features
from scipy import ndimage as ndi
from scipy.interpolate import RegularGridInterpolator
from scipy.ndimage import gaussian_filter
import shapely
from shapely.geometry import MultiPolygon, Polygon, mapping, shape
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

from .config import Config
from .geo import to_wgs84
from .io import Grid, Survey
from .spectra import count_quantum

# Stands in for -inf in the morphological filters of the off-limits band.
_LOW = -1e30

# Per-cell off-limits uncertainty class codes
CELL_INVALID = -1
CELL_BELOW = 0
CELL_POSSIBLY_ABOVE = 1
CELL_CERTAINLY_ABOVE = 2

METHODS = {"linear": "bilinear interpolation of raw H10 grid, no smoothing",
           "log": "bilinear interpolation of log10(H10) of the raw grid, no smoothing"}


def _disk_footprint(radius_cells: int) -> np.ndarray:
    """Isotropic binary disk of Euclidean radius `radius_cells` (1 -> 4-connected cross)."""
    r = np.arange(-radius_cells, radius_cells + 1)
    return (r[:, None] ** 2 + r[None, :] ** 2) <= radius_cells ** 2


def fine_field(arr: np.ndarray, grid: Grid, step: float) -> tuple[np.ndarray, Affine]:
    """Bilinear resampling of a (ny, nx) grid (row 0 = south) onto `step`; NaN spreads to its cells.

    Returns the fine array (row 0 = south) and the affine transform of its pixels, each pixel
    centred on a fine node.
    """
    def axis(v: np.ndarray) -> np.ndarray:
        # v0 + k step up to the last node; clipped so rounding never leaves the grid
        n = int(math.floor((v[-1] - v[0]) / step + 1e-9))
        return np.minimum(v[0] + step * np.arange(n + 1), v[-1])

    fx, fy = axis(grid.xs), axis(grid.ys)
    interp = RegularGridInterpolator((grid.ys, grid.xs), np.asarray(arr, float), method="linear")
    fyy, fxx = np.meshgrid(fy, fx, indexing="ij")
    fine = interp(np.column_stack([fyy.ravel(), fxx.ravel()])).reshape(fyy.shape)
    return fine, Affine(step, 0, fx[0] - step / 2, 0, step, fy[0] - step / 2)


def mask_polygons(field: np.ndarray, tr: Affine, level: float) -> MultiPolygon:
    """Pixels of `field` >= level (NaN = below) traced into polygons, simplified by half a pixel."""
    with np.errstate(invalid="ignore"):
        mask = (field >= level).astype(np.uint8)
    polys = [shape(g) for g, v in features.shapes(mask, mask=mask.astype(bool), transform=tr) if v == 1]
    if not polys:
        return MultiPolygon()
    geom = unary_union(polys).simplify(abs(tr.a) / 2)
    return MultiPolygon([g for g in getattr(geom, "geoms", [geom])
                         if isinstance(g, Polygon) and not g.is_empty])


INTERPOLATIONS = ("log", "linear")
_LOG_FLOOR = 1e-6  # uSv/h; non-positive values are clamped here before log10


def _check_interpolation(interpolation: str) -> None:
    if interpolation not in INTERPOLATIONS:
        raise ValueError(f"interpolation must be one of {INTERPOLATIONS}, got {interpolation!r}")


def crossing_fraction(v0: float, v1: float, level: float, interpolation: str) -> float:
    """Where the level crosses between neighbours v0 -> v1, as a fraction of the way from v0.

    linear: (L - v0) / (v1 - v0); log: the same in log10, e.g. 0.5 -> 1.5 at L = 1
    gives ln 2 / ln 3 = 0.63 instead of 0.5.
    """
    _check_interpolation(interpolation)
    if interpolation == "log":
        v0, v1, level = (math.log10(max(v, _LOG_FLOOR)) for v in (v0, v1, level))
    return (level - v0) / (v1 - v0)


def level_polygons(arr: np.ndarray, grid: Grid, level: float, step: float,
                   interpolation: str = "linear") -> MultiPolygon:
    """Region arr >= level as EPSG:3045 polygons, from the bilinear field on `step` (NaN = below).

    "linear" interpolates the values, "log" interpolates log10 of the values (and compares with
    log10 of the level). Both pass through the measured values and never overshoot them.
    """
    _check_interpolation(interpolation)
    a = np.asarray(arr, float)
    if interpolation == "log":
        with np.errstate(invalid="ignore"):
            a = np.where(np.isfinite(a), np.log10(np.clip(a, _LOG_FLOOR, None)), np.nan)
        level = math.log10(level)
    fine, tr = fine_field(a, grid, step)
    return mask_polygons(fine, tr, level)


def cell_polygons(arr: np.ndarray, grid: Grid, level: float) -> MultiPolygon:
    """Region arr >= level as EPSG:3045 polygons of whole grid cells (no interpolation)."""
    tr = Affine(grid.dx, 0, grid.xs[0] - grid.dx / 2, 0, grid.dy, grid.ys[0] - grid.dy / 2)
    return mask_polygons(np.asarray(arr, float), tr, level)


def polygon_feature(mp: MultiPolygon, properties: dict) -> dict:
    """GeoJSON Feature of an EPSG:3045 MultiPolygon in WGS84 lon/lat (RFC 7946 winding, 7 decimals)."""
    wgs = shapely.transform(mp, lambda xy: np.column_stack(to_wgs84(xy[:, 0], xy[:, 1])))
    wgs = MultiPolygon([orient(p) for p in wgs.geoms])
    geom = json.loads(json.dumps(mapping(wgs)), parse_float=lambda s: round(float(s), 7))
    return {"type": "Feature", "properties": properties, "geometry": geom}


def smooth_nan(arr: np.ndarray, sigma: float) -> np.ndarray:
    """Gaussian smoothing that ignores NaN (normalised convolution); NaN stays NaN."""
    ok = np.isfinite(arr)
    num = gaussian_filter(np.where(ok, arr, 0.0), sigma, mode="constant")
    den = gaussian_filter(ok.astype(float), sigma, mode="constant")
    out = np.divide(num, den, out=np.full(arr.shape, np.nan), where=den > 1e-9)
    out[~ok] = np.nan
    return out


def smooth_check(arr: np.ndarray, sigma: float) -> np.ndarray:
    """Gaussian smoothing for the smoothing check: edge-replicated on a complete grid, NaN-aware otherwise."""
    if sigma <= 0:
        return arr
    if np.isfinite(arr).all():
        return gaussian_filter(arr, sigma, mode="nearest")
    return smooth_nan(arr, sigma)


def classify_off_limits_cells(survey: Survey, cfg: Config) -> dict:
    """Classify each grid cell against `cfg.off_limits_uSv_h` with dose + positional uncertainty.

    Per-cell relative uncertainty combines:
      - Poisson counting statistics from total spectrum counts (using detected count quantum `q`,
        so rel_stat = sqrt(q / N_tot) where N_tot > 0), and
      - `cfg.dose_cal_rel_uncertainty` (1-sigma dosimeter calibration/response uncertainty)
    in quadrature, expanded by `cfg.off_limits_band_k` (default k = 2).
    Positional uncertainty is applied via 1-cell morphological erosion (`minimum_filter` on the
    lower bound) for the inner "certainly above" zone and dilation (`maximum_filter` on the
    upper bound) for the outer "possibly above" zone.
    """
    raw = survey.h10 * 1e6  # uSv/h
    valid = np.isfinite(raw)
    q = float(count_quantum(survey.spectra))

    spec_ok = np.isfinite(survey.spectra).all(-1)
    tot_counts = np.where(spec_ok, survey.spectra.sum(axis=-1, dtype=float), np.nan)
    has_counts = spec_ok & np.isfinite(tot_counts) & (tot_counts > 0)
    rel_stat = np.zeros_like(raw, dtype=float)
    rel_stat[has_counts] = np.sqrt(q / tot_counts[has_counts])

    cal = float(cfg.dose_cal_rel_uncertainty)
    k = float(cfg.off_limits_band_k)
    rel_tot = np.hypot(rel_stat, cal)

    lo = np.where(valid, np.maximum(0.0, raw * (1.0 - k * rel_tot)), np.nan)
    hi = np.where(valid, raw * (1.0 + k * rel_tot), np.nan)

    lo_f = np.where(valid, lo, _LOW)
    hi_f = np.where(valid, hi, _LOW)
    pos_cells = int(cfg.off_limits_pos_cells)
    if pos_cells > 0:
        fp = _disk_footprint(pos_cells)
        lo_pos = ndi.minimum_filter(lo_f, footprint=fp, mode="constant", cval=_LOW)
        hi_pos = ndi.maximum_filter(hi_f, footprint=fp, mode="constant", cval=_LOW)
    else:
        lo_pos = lo_f
        hi_pos = hi_f

    lvl = float(cfg.off_limits_uSv_h)
    certainly = valid & (lo_pos > lvl)
    possibly = valid & (hi_pos >= lvl) & ~certainly
    below = valid & ~certainly & ~possibly

    cls_map = np.full(raw.shape, CELL_INVALID, dtype=np.int8)
    cls_map[below] = CELL_BELOW
    cls_map[possibly] = CELL_POSSIBLY_ABOVE
    cls_map[certainly] = CELL_CERTAINLY_ABOVE

    stat_valid = rel_stat[valid & has_counts]
    med_rel_stat = float(np.median(stat_valid)) if stat_valid.size else 0.0
    return {
        "class_map": cls_map,
        "lo_field": lo_pos,
        "hi_field": hi_pos,
        "rel_stat": rel_stat,
        "rel_tot": rel_tot,
        "count_quantum": q,
        "median_rel_stat": med_rel_stat,
        "cal_rel_uncertainty": cal,
        "k_sigma": k,
        "pos_cells": pos_cells,
        "n_certainly_above": int(certainly.sum()),
        "n_possibly_above": int(possibly.sum()),
        "n_below": int(below.sum()),
    }


def compute_off_limits_band(survey: Survey, cfg: Config) -> dict:
    """Compute inner (certainly off-limits) and outer (possibly off-limits) polygons and stats."""
    info = classify_off_limits_cells(survey, cfg)
    grid = survey.grid
    lvl = float(cfg.off_limits_uSv_h)
    raw = survey.h10 * 1e6
    step = cfg.isoline_fine_step_m

    def field(a: np.ndarray) -> np.ndarray:
        return np.where(a > _LOW / 2, a, np.nan)

    m = cfg.isoline_interpolation
    p_inner = level_polygons(field(info["lo_field"]), grid, lvl, step, m)
    p_nom = level_polygons(raw, grid, lvl, step, m)
    p_outer = level_polygons(field(info["hi_field"]), grid, lvl, step, m)

    return {
        "level_uSv_h": lvl,
        "inner_poly": p_inner,
        "nominal_poly": p_nom,
        "outer_poly": p_outer,
        "inner_area_m2": float(p_inner.area),
        "nominal_area_m2": float(p_nom.area),
        "outer_area_m2": float(p_outer.area),
        "n_certainly_above": info["n_certainly_above"],
        "n_possibly_above": info["n_possibly_above"],
        "n_below": info["n_below"],
        "count_quantum": info["count_quantum"],
        "median_rel_stat": info["median_rel_stat"],
        "cal_rel_uncertainty": info["cal_rel_uncertainty"],
        "k_sigma": info["k_sigma"],
        "pos_cells": info["pos_cells"],
        "pos_m": float(info["pos_cells"] * max(grid.dx, grid.dy)),
    }


def _fmt(v: float) -> str:
    return f"{v:g}"


def _node_check(mp: MultiPolygon, survey: Survey, level: float) -> tuple[int, int]:
    """(measured nodes >= level outside the polygons, polygons without any measured node >= level)."""
    g = survey.grid
    xx, yy = np.meshgrid(g.xs, g.ys)
    raw = survey.h10 * 1e6
    ok = np.isfinite(raw)
    pts = shapely.points(xx[ok], yy[ok])
    above = raw[ok] >= level
    inside = shapely.covers(mp.buffer(1e-6), pts) if not mp.is_empty else np.zeros(above.shape, bool)
    empty = sum(1 for p in mp.geoms if not np.any(above & shapely.covers(p.buffer(1e-6), pts)))
    return int((above & ~inside).sum()), empty


def _isoline_features(survey: Survey, cfg: Config, method: str) -> tuple[list, list, list, list]:
    """Features, (level, reached, area) rows, polygon checks and polygons per level for one method."""
    raw = survey.h10 * 1e6
    finite = np.isfinite(raw)
    feats, rows, checks, polys = [], [], [], []
    for lvl in cfg.isoline_levels_uSv_h:
        pr = level_polygons(raw, survey.grid, lvl, cfg.isoline_fine_step_m, method)
        rows.append((lvl, not pr.is_empty, pr.area))
        polys.append(pr)
        if not pr.is_empty:
            n_nodes = int((raw[finite] >= lvl).sum())
            checks.append((lvl, *_node_check(pr, survey, lvl)))
            feats.append(polygon_feature(pr, {"level_uSv_h": lvl, "area_m2": round(pr.area, 1),
                                              "measured_nodes_above": n_nodes, "interpolation": method,
                                              "method": METHODS[method]}))
    return feats, rows, checks, polys


def _collection(name: str, feats: list, not_reached: list, max_raw: float, method: str) -> str:
    return json.dumps({"type": "FeatureCollection", "name": name,
                       "properties": {"interpolation": method, "levels_not_reached_uSv_h": not_reached,
                                      "max_uSv_h": round(max_raw, 3)},
                       "features": feats})


def run_l1(survey: Survey, cfg: Config) -> dict:
    """Write isolines_total.geojson (configured method), isolines_<other>.geojson,
    offlimits_band.geojson and isolines.md; return a summary."""
    out = Path(cfg.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    grid = survey.grid
    step = cfg.isoline_fine_step_m
    method = cfg.isoline_interpolation
    other = "linear" if method == "log" else "log"
    raw = survey.h10 * 1e6  # uSv/h
    max_raw = float(np.nanmax(raw)) if np.isfinite(raw).any() else float("nan")
    smooth = smooth_check(raw, cfg.smoothing_sigma_cells)
    max_sm = float(np.nanmax(smooth)) if np.isfinite(smooth).any() else float("nan")

    feats, rows_m, checks, polys = _isoline_features(survey, cfg, method)
    feats_o, rows_o, _, _ = _isoline_features(survey, cfg, other)
    reached = [lvl for lvl, has, _ in rows_m if has]
    not_reached = [lvl for lvl, has, _ in rows_m if not has]
    rows, off_limits_polys = [], []
    for (lvl, has_r, ar), pr in zip(rows_m, polys):
        ps = level_polygons(smooth, grid, lvl, step, method)
        rows.append((lvl, has_r, not ps.is_empty, ar, ps.area))
        if math.isclose(lvl, cfg.off_limits_uSv_h, rel_tol=1e-9, abs_tol=1e-12):
            off_limits_polys = list(pr.geoms)
    comparison_file = f"isolines_{other}.geojson"
    (out / "isolines_total.geojson").write_text(
        _collection("isolines_total", feats, not_reached, max_raw, method))
    (out / comparison_file).write_text(
        _collection(f"isolines_{other}", feats_o, [lvl for lvl, h, _ in rows_o if not h], max_raw, other))

    band = compute_off_limits_band(survey, cfg)
    k_lbl = f"{band['k_sigma']:g}"
    band_features = []
    for key, label, poly in (
        ("inner", f"high-confidence off-limits (k = {k_lbl})", band["inner_poly"]),
        ("outer", f"possibly off-limits (k = {k_lbl})", band["outer_poly"]),
    ):
        if not poly.is_empty:
            band_features.append(polygon_feature(poly, {
                "band": key,
                "label": label,
                "level_uSv_h": band["level_uSv_h"],
                "area_m2": round(poly.area, 2),
                "k_sigma": band["k_sigma"],
                "cal_rel_uncertainty": band["cal_rel_uncertainty"],
                "pos_cells": band["pos_cells"],
            }))
    (out / "offlimits_band.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": band_features}),
        encoding="utf-8",
        newline="\n",
    )

    method_rows = [(lvl, am, ao) for (lvl, _, am), (_, _, ao) in zip(rows_m, rows_o)]
    (out / "isolines.md").write_text(_markdown(survey, cfg, rows, checks, max_raw, method_rows))
    return {"reached": reached, "not_reached": not_reached,
            "max_raw_uSv_h": max_raw, "max_smoothed_uSv_h": max_sm,
            "areas": {r[0]: {"raw": r[3], "smoothed": r[4]} for r in rows},
            "off_limits_polys": off_limits_polys,
            "interpolation": method, "comparison_file": comparison_file,
            "off_limits_band": band}


def _markdown(survey: Survey, cfg: Config, rows: list, checks: list, max_raw: float,
              method_rows: list) -> str:
    raw = survey.h10 * 1e6
    h = float(survey.detector_height_m or cfg.detector_height_m)
    method = cfg.isoline_interpolation
    other = "linear" if method == "log" else "log"
    md = ["# Total H*(10) rate isolines", "",
          f"Method (`isoline_interpolation: {method}`): {METHODS[method]}, drawn on a "
          f"{cfg.isoline_fine_step_m:g} m step. Bilinear interpolation (of the values or of their "
          "log10) passes through the measured values and never overshoots them, so the maximum stays "
          "the measured maximum and no hotspot is invented.", "",
          "| H*(10) rate level [uSv/h] | reached | area [m2] | measured nodes above |",
          "|---|---|---|---|"]
    for lvl, has_r, _, ar, _ in rows:
        md.append(f"| {_fmt(lvl)} | {'yes' if has_r else '**no**'} | {ar:.1f} "
                  f"| {int((raw[np.isfinite(raw)] >= lvl).sum())} |")
    not_reached = [_fmt(r[0]) for r in rows if not r[1]]
    md += ["", f"Maximum: {max_raw:.3f} uSv/h. Levels not reached: "
           f"{', '.join(not_reached) + ' uSv/h' if not_reached else 'none'}.", "",
           "## Why no smoothing", "",
           "| smoothing sigma [m] | max [uSv/h] | "
           + " | ".join(f"nodes >= {_fmt(lv)}" for lv in cfg.isoline_levels_uSv_h) + " |",
           "|---|---|" + "---|" * len(cfg.isoline_levels_uSv_h)]
    for s in (0, 1, 2):
        g = smooth_check(raw, s)
        md.append(f"| {s * survey.grid.dx:g} | {np.nanmax(g):.2f} | "
                  + " | ".join(str(int((g[np.isfinite(g)] >= lv).sum())) for lv in cfg.isoline_levels_uSv_h)
                  + " |")
    falloff = ", ".join(f"{d} m: {h ** 2 / (d ** 2 + h ** 2):.3f}" for d in (1, 2, 3))
    md += ["", f"A point source seen from the detector height h = {h:g} m falls off as "
           f"h^2 / (d^2 + h^2) with the horizontal distance d ({falloff} of the peak), so a hotspot "
           "is only a few grid points wide and smoothing lowers its maximum (table above). Smoothing "
           "would make the closed area smaller, the wrong direction for a safety map, so the raw grid "
           "is used. A hotspot smaller than the grid step between two points cannot be recovered by "
           "any method.", "",
           "## Check of the polygons", "",
           "| level [uSv/h] | measured nodes above but outside | polygons without a measured node above |",
           "|---|---|---|"]
    md += [f"| {_fmt(lvl)} | {out_} | {empty} |" for lvl, out_, empty in checks]
    t_log = crossing_fraction(0.5, 1.5, 1.0, "log")
    md += ["", "## Linear or logarithmic interpolation", "",
           "Dose rate around a source falls off steeply (1/r^2), so the value between two grid points is "
           "closer to a straight line in log10(H*(10)) than in H*(10). Between 0.5 and 1.5 uSv/h the "
           f"1 uSv/h crossing sits {t_log * 100:.0f} % of the way from the 0.5 uSv/h point with log "
           "interpolation (ln 2 / ln 3) and 50 % with linear: log interpolation draws the zones a little "
           f"tighter. The {other} version is written to `isolines_{other}.geojson` for comparison.", "",
           "| level [uSv/h] | area log [m2] | area linear [m2] |", "|---|---|---|"]
    for lvl, a_main, a_other in method_rows:
        a = {method: a_main, other: a_other}
        md.append(f"| {_fmt(lvl)} | {a['log']:.1f} | {a['linear']:.1f} |")
    md.append("")
    return "\n".join(md)
