"""Level 3: per-nuclide net count-rate maps with interference handling.

For every candidate nuclide (present or not) the net count rate of its main
line is mapped over the grid:

1. **Net counts.** At every point, the area of a Gaussian of the NaI FWHM
   calibrated by Level 2, at the calibrated line position, is fitted on a
   quadratic continuum (`spectra.joint_line_weights`, a fixed linear
   filter). Unlike a straight line through two side windows, the quadratic
   follows the curved scatter continuum (backscatter peak, multiple-scatter
   hump) of strong higher-energy sources. Lines emitted in (nearly) every
   decay (intensity >= 90 % of the main line: Co-60 1173 + 1332) are fitted
   jointly in one region and their areas summed: fitted one by one, each
   region holds the other line and its down-scatter, which read Co-60
   1.2x (core) to 2x (tails) too high. Natural lines resolved from the
   target (> 1 FWHM) get their own Gaussian, so a non-uniform natural
   background is not mapped as the nuclide.
2. **Stripping.** What is left of another present nuclide P in the target
   map (Compton continuum of a higher line, multiple scatter, or a weak line
   of a lower-energy nuclide) is proportional to P. The ratios k_P are
   fitted per cell, T = sum k_P * P + const, by weighted least squares over
   the cells where some P is >= STRIP_MASK_FRACTION of its maximum; each
   significant k_P (> significance_sigma standard errors) is refitted with
   0 <= k_P <= STRIP_MAX and k_P * map_P subtracted. (A hot-minus-ring
   template, used before, cancels most of the leak itself, as the ring is
   P-dominated too: it saw the Cs-137 leak into Co-57 at 2.9 sigma and
   0.13 % instead of 0.5 %, so nothing was stripped and a weak Co-57 source
   was mapped onto the Cs-137 hotspots.) P is not stripped when T itself
   shows a significant, well-centred, detector-width peak in P's template
   (co-located sources), so a real line is not removed.
3. **Natural contribution.** Natural lines inside the fit region (Bi-214 609
   under Cs-137, K-40 near Co-60 1332, ...) are spatially near-uniform; the
   median net cps over the cold area (H10 <= P`cold_percentile`) is
   subtracted; its error is a correlated offset added to every cell's error.
4. **Map.** Raw map = clip(net, 0); smoothed map = clip(Gaussian(net), 0).
   Contours at 10/25/50/75 % of the smoothed maximum are drawn only for
   nuclides that Level 2 found present, and only through cells significant
   at `significance_sigma` (Poisson error, scaled by the count quantum of
   the data, propagated through filter, stripping and smoothing). An absent
   nuclide therefore gets an empty FeatureCollection; its GeoTIFFs and PNG
   are still written so the residual can be inspected.
"""
from __future__ import annotations

import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import rasterio  # noqa: E402
from scipy.ndimage import binary_dilation, gaussian_filter, label, maximum_filter  # noqa: E402
from scipy.optimize import lsq_linear  # noqa: E402
from scipy.stats import spearmanr  # noqa: E402

from ..config import Config  # noqa: E402
from ..io.survey import Survey  # noqa: E402
from .isolines import contour_polygons, polygon_feature, smooth_nan  # noqa: E402
from .nuclides import LINE_INTENSITY, WIDTH_DCHI2, WIDTH_MAX  # noqa: E402
from ..io.raster import write_geotiff  # noqa: E402
from .spectra import (NATURAL_LINES, count_quantum, fit_peak, fwhm_kev,  # noqa: E402
                      joint_line_weights)

CONTOUR_FRACTIONS = (0.10, 0.25, 0.50, 0.75)
LOW_CONTOUR_FRACTIONS = (0.001, 0.003, 0.01, 0.03)  # added when strong secondary peaks sit < 10 % of max
SUM_LINE_FRACTION = 0.9  # lines this strong relative to the main line are summed
STRIP_MAX = 1.0  # cap on a stripping coefficient (leak per unit net of the source)
STRIP_MASK_FRACTION = 0.1  # stripping ratios are fitted where a source is >= this x its maximum
IDENTITY_ECAL: tuple = ()  # no measured peak shifts: table energies


def map_lines(name: str, cfg: Config) -> list[float]:
    """Main line plus lines emitted in (nearly) every decay, e.g. Co-60 1173 + 1332."""
    lines = cfg.nuclides[name]
    tbl = cfg.line_intensities
    i0 = tbl.get(float(lines[0]), 100.0)
    return [lines[0]] + [e for e in lines[1:]
                         if tbl.get(float(e), 0.0) >= SUM_LINE_FRACTION * i0
                         and abs(e - lines[0]) >= 2 * fwhm_kev(lines[0], cfg.fwhm_rel_662, cfg.fwhm_power)]


def _weights(name: str, cfg: Config, n_ch: int,
             ecal: tuple = IDENTITY_ECAL) -> np.ndarray:
    """Per-channel weights of the (linear) `line_net` filter."""
    nuisance = tuple(NATURAL_LINES.values()) + tuple(cfg.nuclides[name])
    return joint_line_weights(map_lines(name, cfg), cfg, nuisance, ecal)[:n_ch]


def line_net(spec: np.ndarray, name: str, cfg: Config,
             ecal: tuple = IDENTITY_ECAL) -> np.ndarray:
    """Summed jointly fitted Gaussian areas of `map_lines`; vectorised over leading axes."""
    spec = np.asarray(spec, dtype=float)
    return spec @ _weights(name, cfg, spec.shape[-1], ecal)


def _template(spec: np.ndarray, hot: np.ndarray, cold: np.ndarray,
              quantum: float) -> tuple[np.ndarray, np.ndarray]:
    """Mean(hot) - mean(background) spectrum and its variance per channel."""
    nh, nc = int(hot.sum()), int(cold.sum())
    sh, sc = spec[hot].sum(0, dtype=float), spec[cold].sum(0, dtype=float)
    var = quantum * np.maximum(sh / nh**2 + sc / nc**2, 1 / nh**2 + 1 / nc**2)
    return sh / nh - sc / nc, var


def _line_in_template(diff: np.ndarray, var: np.ndarray, e: float, cfg: Config) -> bool:
    """Is there a significant, well-centred photopeak of detector width at e?

    Same width rule as Level 2: a broad scatter hump near e is not a peak.
    """
    fit = fit_peak(diff, var, e, cfg)
    narrow = not (fit.width_ratio > WIDTH_MAX and fit.width_dchi2 > WIDTH_DCHI2)
    return bool(fit.z >= cfg.significance_sigma and narrow
                and abs(fit.centroid_kev - e) <= 0.5 * fwhm_kev(e, cfg.fwhm_rel_662, cfg.fwhm_power))


def _net_var(spec: np.ndarray, name: str, cfg: Config, quantum: float,
             ecal: tuple = IDENTITY_ECAL) -> np.ndarray:
    """Variance of `line_net` for independent channels of variance quantum*counts."""
    w = _weights(name, cfg, spec.shape[-1], ecal)
    return quantum * (np.maximum(spec, 0.0) @ (w**2))


def _smoothed_var(var: np.ndarray, sigma: float) -> np.ndarray:
    """Variance of smooth_nan(x, sigma) for independent cells of variance `var`.

    smooth_nan divides by the kernel mass over valid cells (den < 1 at edges
    and gaps), so var_s = sum(w^2 var) / den^2 with w the raw Gaussian kernel;
    sum(w^2 var) is a Gaussian of sigma/sqrt(2) scaled by sum(w^2).
    """
    if sigma <= 0:
        return var
    delta = np.zeros((2 * int(4 * sigma) + 1,) * 2)
    delta[delta.shape[0] // 2, delta.shape[1] // 2] = 1.0
    sum_w2 = float((gaussian_filter(delta, sigma, mode="constant") ** 2).sum())
    ok = np.isfinite(var)
    num = gaussian_filter(np.where(ok, var, 0.0), sigma / np.sqrt(2), mode="constant") * sum_w2
    den = gaussian_filter(ok.astype(float), sigma, mode="constant")
    out = np.divide(num, den**2, out=np.full(var.shape, np.nan), where=den > 1e-9)
    out[~ok] = np.nan
    return out


def _smooth(a: np.ndarray, sigma: float) -> np.ndarray:
    return smooth_nan(a, sigma) if sigma > 0 else a


def run_l3(survey: Survey, cfg: Config, verdicts: dict,
           ecal: tuple = IDENTITY_ECAL) -> dict[str, dict]:
    """Write maps/<nuclide>_cps{.tif,_raw.tif,.geojson,.png} for every candidate.

    `cfg` should carry Level 2's calibrated FWHM and `ecal` its energy calibration
    (`l2_nuclides.response_calibration`), so both levels use one detector response.
    """
    out = Path(cfg.out_dir) / "maps"
    out.mkdir(parents=True, exist_ok=True)
    grid, h10, lt = survey.grid, survey.h10, cfg.live_time_s
    valid = np.isfinite(h10) & np.isfinite(survey.spectra).all(-1)
    if not valid.any():
        raise ValueError("no valid survey points")
    spec = np.where(valid[..., None], survey.spectra, 0.0).astype(float)
    quantum = count_quantum(survey.spectra)
    cold = valid & (h10 <= np.nanpercentile(np.where(valid, h10, np.nan), cfg.cold_percentile))
    if not cold.any():
        cold = valid
    present = [n for n in cfg.nuclides if verdicts.get(n, {}).get("present")]
    sigma = cfg.l3_smoothing_sigma_cells

    cps = {n: np.where(valid, line_net(spec, n, cfg, ecal) / lt, np.nan) for n in cfg.nuclides}
    var = {n: np.where(valid, _net_var(spec, n, cfg, quantum, ecal) / lt**2, np.nan)
           for n in cfg.nuclides}

    templates = {}
    for p in present:
        sm = _smooth(cps[p], sigma)
        peak = np.nanmax(sm)
        hot = (valid & (sm >= 0.5 * peak)) if peak > 0 else np.zeros_like(valid)
        # local background: a ring one cell outside the hot set, so a smooth
        # tail of another source cancels; global cold set if there is no ring
        ring = valid & binary_dilation(hot, iterations=2) & ~binary_dilation(hot)
        if hot.any():
            templates[p] = _template(spec, hot, ring if ring.any() else cold & ~hot, quantum)

    results: dict[str, dict] = {}
    for t in cfg.nuclides:
        src, k = _strip_coefficients(t, cps, var, valid, templates, present, cfg)
        c, v = cps[t].copy(), var[t].copy()
        for kp, p in zip(k, src):
            c -= kp * cps[p]
            v += kp**2 * var[p]
        med = float(np.nanmedian(c[cold]))
        # The subtracted median is one offset common to every cell: its error (variance of a
        # median ~ pi/2 * var / n) is fully correlated, so it is added after smoothing, not per cell.
        n_cold = int(np.isfinite(v[cold]).sum())
        off_var = float(np.pi / 2 * np.nanmean(v[cold]) / n_cold) if n_cold else 0.0
        results[t] = _write_maps(t, c - med, v, grid, cfg, out, cold, t in present, off_var)
        results[t].update({"cold_median_cps": med, "lines_kev": map_lines(t, cfg),
                           "stripped": {p: float(kp) for p, kp in zip(src, k)},
                           "count_quantum": quantum,
                           "fwhm_rel_662": cfg.fwhm_rel_662, "energy_calibration": [list(p) for p in ecal]})
    return results


def _strip_coefficients(t: str, cps: dict, var: dict, valid: np.ndarray, templates: dict,
                        present: list[str], cfg: Config) -> tuple[list[str], np.ndarray]:
    """Sources P to strip from T's map and their leak ratios k_P >= 0.

    Every present P (higher or lower in energy: lower-energy nuclides have weak
    lines inside higher windows, e.g. Ir-192 588-612 keV under Cs-137) is a
    candidate. P is skipped when T is present and its own photopeak shows in
    P's template (co-located sources), unless P has a known line within
    0.5 FWHM of T's line: then the peak is attributed to P, as NaI cannot
    separate the two. The ratios are fitted per cell, T = sum k_P P + c, by
    weighted least squares over the cells where some P is >= STRIP_MASK_FRACTION
    of its smoothed maximum (the constant takes T's local background). Ratios
    above significance_sigma standard errors (scaled by sqrt(chi2_red) when > 1)
    are refitted jointly with 0 <= k_P <= STRIP_MAX; a negative leak only pulls
    the map down and is left alone.
    """
    e_t = cfg.nuclides[t][0]
    half = 0.5 * fwhm_kev(e_t, cfg.fwhm_rel_662, cfg.fwhm_power)
    src = []
    for p in present:
        if p == t:
            continue
        own_line = any(abs(e - e_t) <= half for e in cfg.nuclides[p])  # P explains a peak at e_t
        if t in present and not own_line and p in templates \
                and _line_in_template(*templates[p], e_t, cfg):
            continue
        src.append(p)
    sigma = cfg.l3_smoothing_sigma_cells
    mask = np.zeros_like(valid)
    for p in src:
        sm = _smooth(cps[p], sigma)
        peak = np.nanmax(sm)
        if peak > 0:
            mask |= valid & (sm >= STRIP_MASK_FRACTION * peak)
    mask &= np.isfinite(cps[t]) & (var[t] > 0)
    if not src or mask.sum() <= len(src) + 1:
        return [], np.zeros(0)
    w = 1.0 / np.sqrt(var[t][mask])
    y = cps[t][mask] * w

    def design(ps):
        return np.column_stack([cps[p][mask] for p in ps] + [np.ones(int(mask.sum()))]) * w[:, None]

    while src:  # drop insignificant ratios until all left are significant
        a = design(src)
        coef, *_ = np.linalg.lstsq(a, y, rcond=None)
        chi2_red = float(((y - a @ coef) ** 2).sum()) / max(len(y) - a.shape[1], 1)
        se = np.sqrt(np.diag(np.linalg.pinv(a.T @ a)) * max(chi2_red, 1.0))
        z = coef[:-1] / se[:-1]
        if z.min() > cfg.significance_sigma:
            break
        src = [p for i, p in enumerate(src) if i != int(np.argmin(z))]
    if not src:
        return [], np.zeros(0)
    lo = [0.0] * len(src) + [-np.inf]
    hi = [STRIP_MAX] * len(src) + [np.inf]
    k = lsq_linear(a, y, bounds=(lo, hi)).x[:-1]
    return src, k


def _contour_fractions(cont: np.ndarray, err: np.ndarray, significant: np.ndarray,
                       max_sig: float, noise_cps: float, grid, cfg: Config) -> tuple[float, ...]:
    """Standard contour fractions, extended downward if prominent secondary peaks sit below 10 %."""
    if max_sig <= 0:
        return ()
    min_std = CONTOUR_FRACTIONS[0]
    size = max(3, int(round(cfg.hotspot_min_separation_m / min(grid.dx, grid.dy))))
    ok = np.isfinite(cont)
    filled = np.where(ok, cont, -np.inf)
    is_pk = (filled == maximum_filter(filled, size=size, mode="nearest")) \
        & significant & (cont < min_std * max_sig)
    if not is_pk.any():
        return CONTOUR_FRACTIONS
    lab, n = label(is_pk, structure=np.ones((3, 3)))
    yy, xx = np.mgrid[:cont.shape[0], :cont.shape[1]]
    low_fracs: list[float] = []
    for k in range(1, n + 1):
        iy, ix = (int(v) for v in np.argwhere(lab == k)[0])
        r = np.hypot(yy - iy, xx - ix)
        ring = ok & (r >= size) & (r <= 2 * size)
        bg = float(np.median(cont[ring])) if ring.any() else 0.0
        val = float(cont[iy, ix])
        prom = val - bg
        e_loc = float(err[iy, ix]) if np.isfinite(err[iy, ix]) else noise_cps
        if prom >= 2.0 * cfg.significance_sigma * e_loc and prom >= 0.5 * val:
            low_fracs.append(val / max_sig)
    if not low_fracs:
        return CONTOUR_FRACTIONS
    target = 0.5 * min(low_fracs)
    floor_frac = (cfg.significance_sigma * noise_cps / max_sig) if noise_cps > 0 else 0.0
    below = [f for f in LOW_CONTOUR_FRACTIONS if f <= target]
    lowest = max(below) if below else LOW_CONTOUR_FRACTIONS[0]
    extra = tuple(f for f in LOW_CONTOUR_FRACTIONS if f >= lowest and f >= floor_frac)
    return extra + CONTOUR_FRACTIONS


def _write_maps(name: str, net: np.ndarray, var: np.ndarray, grid, cfg: Config,
                out: Path, cold: np.ndarray, present: bool, off_var: float = 0.0) -> dict:
    sigma = cfg.l3_smoothing_sigma_cells
    finite = np.isfinite(net)
    raw = np.where(finite, np.maximum(net, 0.0), np.nan)
    sm_signed = _smooth(net, sigma)
    sm = np.where(np.isfinite(sm_signed), np.maximum(sm_signed, 0.0), np.nan)
    err = np.sqrt(np.maximum(_smoothed_var(var, sigma) + off_var, 0.0))
    ok = np.isfinite(sm)
    significant = ok & present & (sm >= cfg.significance_sigma * np.where(ok, err, np.inf))
    cont = np.where(significant, sm, np.where(ok, 0.0, np.nan))

    write_geotiff(out / f"{name}_cps.tif", sm, grid)
    write_geotiff(out / f"{name}_cps_raw.tif", raw, grid)
    write_geotiff(out / f"{name}_err.tif", err, grid)

    max_cps = float(np.nanmax(sm)) if ok.any() else 0.0
    max_sig = float(np.nanmax(cont)) if ok.any() else 0.0
    noise_cps = float(np.nanmedian(err[cold]))
    fractions = _contour_fractions(cont, err, significant, max_sig, noise_cps, grid, cfg)
    features = []
    for f in fractions:
        lvl = f * max_sig
        mp = contour_polygons(cont, grid, lvl)
        if not mp.is_empty:
            features.append(polygon_feature(mp, {"nuclide": name, "level_cps": lvl,
                                                 "fraction_of_max": f,
                                                 "area_m2": round(mp.area, 2)}))
    (out / f"{name}_cps.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": features}))
    levels = [f["properties"]["level_cps"] for f in features]

    iy, ix = np.unravel_index(np.nanargmax(sm), sm.shape) if max_cps > 0 else (0, 0)
    _plot(name, sm, cont, levels, grid, present, max_cps, out / f"{name}_cps.png")
    return {"present": bool(present), "max_cps": max_cps, "levels_cps": levels,
            "noise_cps": noise_cps,
            "max_index": [int(iy), int(ix)],
            "max_xy": [float(grid.xs[ix]), float(grid.ys[iy])]}


def _plot(name, sm, cont, levels, grid, present, max_cps, path: Path) -> None:
    xmin, ymin, xmax, ymax = grid.bounds
    fig, ax = plt.subplots(figsize=(7, 6))
    im = ax.imshow(sm, origin="lower", extent=(xmin, xmax, ymin, ymax), cmap="magma",
                   vmin=0, vmax=max(max_cps, 1e-9))
    fig.colorbar(im, ax=ax, label="net count rate [cps]")
    if levels:
        ax.contour(grid.xs, grid.ys, np.nan_to_num(cont), levels=levels,
                   colors="cyan", linewidths=0.8)
    verdict = "present" if present else "absent"
    note = "" if levels else ("\nno significant region" if present else "\nno contours (absent)")
    ax.set_title(f"{name} net count rate ({verdict}), max {max_cps:.3g} cps{note}")
    ax.set_xlabel("E [m, EPSG:3045]")
    ax.set_ylabel("N [m, EPSG:3045]")
    ax.ticklabel_format(useOffset=False, style="plain")
    fig.tight_layout()
    fig.savefig(path, dpi=110)
    plt.close(fig)


LOW_ENERGY_BAND_KEV = (100.0, 150.0)


def map_low_energy_excess(survey: Survey, l3: dict, cfg: Config) -> dict:
    """Map the 100-150 keV cold-subtracted excess and correlate it with the Cs-137 L3 map.

    Writes `maps/excess_100_150_kev_cps.tif` and returns correlation statistics.
    """
    out = Path(cfg.out_dir) / "maps"
    out.mkdir(parents=True, exist_ok=True)
    grid, h10, lt = survey.grid, survey.h10, cfg.live_time_s
    valid = np.isfinite(h10) & np.isfinite(survey.spectra).all(-1)
    cold = valid & (h10 <= np.nanpercentile(np.where(valid, h10, np.nan), cfg.cold_percentile))
    if not cold.any():
        cold = valid

    lo_e, hi_e = LOW_ENERGY_BAND_KEV
    band = (survey.e_mid >= lo_e) & (survey.e_mid <= hi_e)
    band_cps = np.where(valid, survey.spectra[..., band].sum(-1, dtype=float) / lt, np.nan)
    cold_med = float(np.nanmedian(band_cps[cold])) if cold.any() else 0.0
    excess_raw = band_cps - cold_med
    excess_sm = _smooth(excess_raw, cfg.l3_smoothing_sigma_cells)
    write_geotiff(out / "excess_100_150_kev_cps.tif",
                  np.where(np.isfinite(excess_sm), np.maximum(excess_sm, 0.0), np.nan), grid)

    info: dict = {
        "band_kev": [lo_e, hi_e],
        "cold_median_cps": cold_med,
        "max_excess_cps": float(np.nanmax(excess_sm)) if np.isfinite(excess_sm).any() else 0.0,
        "map_file": "maps/excess_100_150_kev_cps.tif",
        "cs137_present": bool(l3.get("Cs-137", {}).get("present")),
        "pearson_r": None,
        "spearman_rho": None,
        "r_squared": None,
        "max_residual_cps": None,
        "peak_distance_m": None,
    }
    cs_tif = out / "Cs-137_cps.tif"
    if not info["cs137_present"] or not cs_tif.exists():
        return info

    with rasterio.open(cs_tif) as ds:
        cs_sm = np.flipud(ds.read(1).astype(float))
    if cs_sm.shape != excess_sm.shape:
        return info

    m = valid & np.isfinite(excess_sm) & np.isfinite(cs_sm)
    if int(m.sum()) < 3:
        return info
    bx, cx = excess_sm[m], cs_sm[m]
    if float(np.std(bx)) <= 1e-12 or float(np.std(cx)) <= 1e-12:
        return info

    r_p = float(np.corrcoef(bx, cx)[0, 1])
    rho_s = float(spearmanr(bx, cx).statistic)
    slope = float((bx @ cx) / max(float(cx @ cx), 1e-12))
    resid = bx - slope * cx
    r2 = float(1.0 - np.var(resid) / max(float(np.var(bx)), 1e-12))
    ib = np.unravel_index(int(np.nanargmax(np.where(m, excess_sm, -np.inf))), excess_sm.shape)
    ic = np.unravel_index(int(np.nanargmax(np.where(m, cs_sm, -np.inf))), cs_sm.shape)
    dist_m = float(np.hypot((grid.xs[ib[1]] - grid.xs[ic[1]]), (grid.ys[ib[0]] - grid.ys[ic[0]])))

    info.update({
        "pearson_r": r_p,
        "spearman_rho": rho_s,
        "r_squared": r2,
        "cs137_slope": slope,
        "max_residual_cps": float(np.max(resid)),
        "peak_distance_m": dist_m,
    })
    return info


def append_low_energy_report(out_dir: Path, diag: dict) -> None:
    """Append the 100-150 keV spatial scatter diagnostic section to nuclides.md."""
    p = Path(out_dir) / "nuclides.md"
    if not p.exists():
        return
    lo_e, hi_e = diag["band_kev"]
    lines = [f"## Low-energy ({lo_e:g}–{hi_e:g} keV) scatter check", ""]
    lines.append(
        f"The cold-subtracted {lo_e:g}–{hi_e:g} keV count-rate excess is mapped to "
        f"`{diag['map_file']}` (cold median {diag['cold_median_cps']:.1f} cps, "
        f"smoothed max {diag['max_excess_cps']:.1f} cps)."
    )
    if diag.get("pearson_r") is None:
        lines.append("Cs-137 is absent or has zero spatial variance; spatial correlation against "
                     "the Cs-137 L3 map is not applicable.")
    else:
        r = diag["pearson_r"]
        rho = diag["spearman_rho"]
        r2 = diag["r_squared"]
        dist = diag["peak_distance_m"]
        max_res = diag["max_residual_cps"]
        lines += [
            "",
            "| Metric (100–150 keV excess vs Cs-137 L3 map) | Value |",
            "|---|---:|",
            f"| Pearson r | {r:.4f} |",
            f"| Spearman rho | {rho:.4f} |",
            f"| Variance explained (R²) | {r2:.4f} |",
            f"| Peak-to-peak offset | {dist:.2f} m |",
            f"| Max positive residual after linear Cs-137 subtraction | {max_res:.1f} cps |",
            "",
        ]
        if r >= 0.95 and r2 >= 0.90:
            lines.append(
                f"Spatial correlation is very strong (r = {r:.4f}, R² = {r2:.4f}, peak offset "
                f"{dist:.2f} m): the {lo_e:g}–{hi_e:g} keV excess is dominated by multiple-scatter "
                "/ backscatter continuum tracking the Cs-137 footprint, with no spatially resolved "
                f"independent Co-57 source above the residual ({max_res:.1f} cps max positive "
                "residual) and L2 detection power (see `REPORT.md`); a weak co-located Co-57 "
                "component below those limits cannot be ruled out."
            )
        else:
            lines.append(
                f"Spatial correlation with Cs-137 is modest (r = {r:.4f}, R² = {r2:.4f}, peak offset "
                f"{dist:.2f} m, max residual {max_res:.1f} cps): an independent low-energy source "
                "component is spatially distinct from Cs-137."
            )
    section = "\n" + "\n".join(lines) + "\n"
    txt = p.read_text(encoding="utf-8")
    marker = f"\n## Low-energy ({lo_e:g}–{hi_e:g} keV) scatter check\n"
    if marker in txt:
        txt = txt[:txt.index(marker)]
    p.write_text(txt.rstrip() + "\n" + section, encoding="utf-8")
