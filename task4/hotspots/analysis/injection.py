"""Injection-recovery detection power of the Level 2 local test for the candidate nuclides found absent."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy import ndimage as ndi

from ..config import Config
from ..io.survey import Grid, Survey
from .detection_limits import nominal_peak_to_total
from .local_scan import (NULL_SEED_OFFSET, LineMap, NullScan, Templates, _sum_w2, apply_alpha,
                         conditional_diff, confirmed_templates, leaking_sources, line_maps, null_scan, null_slice,
                         simulate_scan, smoothed_err, strip_map, strip_slice)
from .peak_test import (SIDEBAND_CONFIRM_SIGMA, WIDTH_DCHI2, WIDTH_MAX, diff_var, global_sets, neighbours,
                        second_line)
from .spectra import E_MID, _fit_design, _gauss_col, fit_peak, fwhm_kev, net_counts

INJECTION_TRIALS = 30  # trials per amplitude
INJECTION_SEED_OFFSET = 777
INJECTION_GRID_FACTORS = (0.0, 0.35, 0.6, 0.9, 1.3, 1.9, 2.8, 4.2)


def _pava_nondecreasing(ys: np.ndarray) -> np.ndarray:
    """Pool Adjacent Violators isotonic non-decreasing regression (uniform weights)."""
    blocks: list[list[float]] = []  # [sum, count]
    for y in ys:
        blocks.append([float(y), 1.0])
        while len(blocks) >= 2 and (blocks[-2][0] / blocks[-2][1]) > (blocks[-1][0] / blocks[-1][1]):
            b = blocks.pop()
            blocks[-1][0] += b[0]
            blocks[-1][1] += b[1]
    out = np.empty(len(ys), dtype=float)
    idx = 0
    for s_val, cnt in blocks:
        c = int(cnt)
        out[idx:idx + c] = s_val / cnt
        idx += c
    return out


def _interpolate_power_amplitude(s_vals: np.ndarray, p_vals: np.ndarray,
                                 target: float) -> float | None:
    """Return amplitude `S` where monotonised detection probability crosses `target`."""
    if s_vals.size == 0 or p_vals.size == 0:
        return None
    order = np.argsort(s_vals)
    sv = s_vals[order]
    pm = _pava_nondecreasing(p_vals[order])
    if pm[0] >= target:
        return float(sv[0])
    if pm[-1] < target:
        return None
    hi = int(np.searchsorted(pm, target, side="left"))
    lo = max(hi - 1, 0)
    if pm[hi] <= pm[lo]:
        return float(sv[hi])
    frac = float((target - pm[lo]) / (pm[hi] - pm[lo]))
    if sv[lo] > 0.0 and sv[hi] > 0.0:
        return float(np.exp(np.log(sv[lo]) + frac * (np.log(sv[hi]) - np.log(sv[lo]))))
    return float(sv[lo] + frac * (sv[hi] - sv[lo]))


@dataclass
class _Site:
    """Survey-wide inputs shared by every injected nuclide."""
    spec: np.ndarray
    valid: np.ndarray
    cold: np.ndarray
    quantum: float
    cfg: Config
    grid: Grid
    sigma_cells: tuple[float, float]
    radius_m: float
    h_det: float
    w_sm0: float  # smoothed source profile at its own cell
    maps: dict[str, LineMap]
    templates: Templates


@dataclass
class _SecondLine:
    """Second line checked by the L2 decision; `lam_sl` is set when its fit window leaves the main one."""
    e: float
    others: tuple[float, ...]
    mult: tuple[tuple[float, float], ...]
    sl: slice
    lam_sl: np.ndarray | None
    lam_cold_sum: np.ndarray | None


def _detector_height(survey: Survey, cfg: Config) -> float:
    h_raw = survey.detector_height_m if survey.detector_height_m else getattr(cfg, "detector_height_m", None)
    return float(h_raw) if (h_raw is not None and np.isfinite(float(h_raw)) and float(h_raw) > 0.0) else 1.0


def _site(survey: Survey, l2_results: dict, cfg: Config) -> _Site | None:
    valid = np.isfinite(survey.h10) & np.isfinite(survey.spectra).all(-1)
    if int(valid.sum()) < 2:
        return None
    gs = global_sets(survey, cfg)
    cfg_cal, cold, quantum = gs["cfg_cal"], gs["cold"], gs["quantum"]
    g = survey.grid
    sigma_cells = (cfg_cal.local_smoothing_m / g.dy, cfg_cal.local_smoothing_m / g.dx)
    radius_m = max(2.0 * cfg_cal.local_smoothing_m, 1.5 * max(g.dx, g.dy))
    h_det = _detector_height(survey, cfg_cal)
    sy, sx = sigma_cells
    r_k = max(int(4 * max(sy, sx)), 1)
    rr2_k = ((np.arange(-r_k, r_k + 1) * g.dy)[:, None] ** 2
             + (np.arange(-r_k, r_k + 1) * g.dx)[None, :] ** 2)
    w_sm0 = float(ndi.gaussian_filter(h_det**2 / (rr2_k + h_det**2), (sy, sx), mode="constant")[r_k, r_k])
    maps = line_maps(survey.spectra, cold, quantum, cfg_cal)
    g_present = [nm for nm, r in l2_results.items()
                 if nm in cfg_cal.nuclides
                 and bool(((r.get("by_hot_set") or {}).get("global") or {}).get("passes"))]
    templates = confirmed_templates(survey.spectra, maps, g_present, valid, cold, sigma_cells, quantum)
    return _Site(survey.spectra, valid, cold, quantum, cfg_cal, g, sigma_cells, radius_m, h_det, w_sm0,
                 maps, templates)


def _unit_template(lines, t_e: float, cfg: Config, n_ch: int) -> np.ndarray:
    """Photopeak counts per channel from 1 cps of the main line at r = 0 (other lines by intensity)."""
    i0 = float(cfg.line_intensities.get(t_e, 100.0))
    g_full = np.zeros(n_ch, dtype=float)
    for ek in lines:
        ef = float(ek)
        ik = float(cfg.line_intensities.get(ef, 100.0))
        g_full += (ik / i0) * _gauss_col(E_MID, ef, fwhm_kev(ef, cfg.fwhm_rel_662, cfg.fwhm_power))
    return g_full * float(cfg.live_time_s)


def _second(lines, ns: NullScan, src: list[str], st: _Site) -> _SecondLine | None:
    second = second_line(lines, st.cfg.line_intensities)
    if second is None:
        return None
    s_others, s_mult = neighbours(second, lines, st.cfg)
    sl2, _ = _fit_design(second, second, st.cfg, 1.0, s_others, s_mult)
    lam_sl2 = lam_cold2 = None
    if sl2.start < ns.sl.start or sl2.stop > ns.sl.stop:
        lam_sl2, _ = null_slice(st.spec, sl2, second, s_others, src, st.templates, st.maps, st.cold, st.valid,
                                st.cfg)
        lam_cold2 = lam_sl2[st.cold].sum(0)
    return _SecondLine(second, s_others, s_mult, sl2, lam_sl2, lam_cold2)


def _amplitude_grid(ns: NullScan, a_unit: float, thr: float, st: _Site) -> list[float]:
    """Default amplitudes [cps], scaled to the typical smoothed noise at the threshold."""
    sm_err0 = smoothed_err(ns.num_v, ns.den)
    med_err = float(np.nanmedian(sm_err0[st.valid])) if np.isfinite(sm_err0[st.valid]).any() else 1.0
    med_err_cps = med_err / max(a_unit, 1e-12)
    s_est = max(thr * med_err_cps / max(st.w_sm0, 0.1), 1e-3)
    return [float(s_est * f) for f in INJECTION_GRID_FACTORS]


def _profiles(rng, n_trials: int, ok: np.ndarray, st: _Site) -> tuple[list, list]:
    """Spatial profiles h^2 / (r^2 + h^2) of sources at random surveyed cells, and their smoothed variances."""
    g = st.grid
    yy, xx = np.mgrid[:len(g.ys), :len(g.xs)]
    X_grid, Y_grid = g.xs[xx], g.ys[yy]
    valid_idx = np.argwhere(st.valid)
    h2 = st.h_det * st.h_det
    loc_indices = rng.integers(0, len(valid_idx), size=n_trials)
    w_profiles = [h2 / ((X_grid - g.xs[int(valid_idx[idx, 1])])**2
                        + (Y_grid - g.ys[int(valid_idx[idx, 0])])**2 + h2)
                  for idx in loc_indices]
    sy, sx = st.sigma_cells
    sw2 = _sum_w2(sy, sx)
    w_v_smooth = [ndi.gaussian_filter(np.where(ok, W, 0.0), (sy / np.sqrt(2), sx / np.sqrt(2)), mode="constant")
                  * sw2 for W in w_profiles]
    return w_profiles, w_v_smooth


def _second_line_ok(rng, full_d, full_v, sec: _SecondLine, ns: NullScan, W, S: float, g_full, alpha,
                    loc, lc, nh: int, nc: int, st: _Site) -> bool:
    """Fill the second line's channels outside the main slice with a fresh draw, then require a positive fit."""
    if sec.lam_sl is not None:
        sl2 = sec.sl
        lam_h2 = sec.lam_sl[loc] + ((S * W[loc])[:, None] * g_full[sl2][None, :] if W is not None else 0.0)
        sh2 = (st.quantum * rng.poisson(lam_h2 / st.quantum).astype(float)).sum(0)
        lam_c2 = np.maximum(
            sec.lam_cold_sum - sec.lam_sl[st.cold & loc].sum(0)
            + ((S * float(W[lc].sum())) * g_full[sl2] if W is not None else 0.0),
            0.0,
        )
        sc2 = st.quantum * rng.poisson(lam_c2 / st.quantum).astype(float)
        ld2, lv2 = sh2 / nh - sc2 / nc, diff_var(sh2, sc2, nh, nc, st.quantum)
        if alpha is not None:
            ld2, lv2 = apply_alpha(ld2, lv2, sl2, alpha, ns.src, st.templates)
        idx2 = np.arange(sl2.start, sl2.stop)
        out_sl = (idx2 < ns.sl.start) | (idx2 >= ns.sl.stop)
        full_d[idx2[out_sl]] = ld2[out_sl]
        full_v[idx2[out_sl]] = lv2[out_sl]
    return not fit_peak(full_d, full_v, sec.e, st.cfg, sec.others, sec.mult).amp <= 0.0


def _detection_power(rng, S: float, ns: NullScan, sec: _SecondLine | None, g_full: np.ndarray, a_unit: float,
                     v_unit: float, w_profiles, w_v_smooth, thr: float, n_trials: int, st: _Site) -> float:
    """Fraction of `n_trials` injected sources of main-line amplitude `S` cps that pass the full L2 local test."""
    cfg = st.cfg
    g_sl = g_full[ns.sl]
    half_fwhm = 0.5 * fwhm_kev(ns.t_e, cfg.fwhm_rel_662, cfg.fwhm_power)
    full_d = np.zeros(st.spec.shape[-1], dtype=float)
    full_v = np.ones(st.spec.shape[-1], dtype=float)
    det = 0
    for ti in range(n_trials):
        if S > 0.0:
            W = w_profiles[ti]
            mu_cur = ns.mu_a + (S * a_unit) * W
            var_cur = ns.var_a + (S * v_unit) * W
            num_v_cur = ns.num_v + (S * v_unit) * w_v_smooth[ti]
        else:
            W, mu_cur, var_cur, num_v_cur = None, ns.mu_a, ns.var_a, ns.num_v
        drawn = simulate_scan(rng, ns, mu_cur, var_cur, smoothed_err(num_v_cur, ns.den), st.cold, st.valid,
                              st.grid, st.sigma_cells, st.radius_m)
        if drawn is None:
            continue
        da, loc, lc = drawn
        nh, nc = int(loc.sum()), int(lc.sum())
        lam_h = ns.lam_sl[loc] + ((S * W[loc])[:, None] * g_sl[None, :] if W is not None else 0.0)
        lam_c = np.maximum(
            ns.lam_cold_sum - ns.lam_sl[st.cold & loc].sum(0)
            + ((S * float(W[lc].sum())) * g_sl if W is not None else 0.0),
            0.0,
        )
        ld, lv = conditional_diff(rng, lam_h, da[loc], var_cur[loc], ns.w_filt, lam_c, nh, nc, st.quantum)
        ld, lv, alpha = strip_slice(ld, lv, ns.sl, ns, st.maps, st.templates, loc, lc)
        full_d.fill(0.0)
        full_v.fill(1.0)
        full_d[ns.sl], full_v[ns.sl] = ld, lv
        fit = fit_peak(full_d, full_v, ns.t_e, cfg, ns.others, ns.mult)
        if fit.z < thr or abs(fit.centroid_kev - ns.t_e) > half_fwhm:
            continue
        if fit.width_ratio > WIDTH_MAX and fit.width_dchi2 > WIDTH_DCHI2:
            continue
        sb_net, sb_sig = net_counts(full_d, ns.t_e, cfg, var=full_v,
                                    exclude=tuple(ns.others) + tuple(o for o, _ in ns.mult))
        if not (sb_sig > 0.0 and (sb_net / sb_sig) >= SIDEBAND_CONFIRM_SIGMA):
            continue
        if sec is not None and not _second_line_ok(rng, full_d, full_v, sec, ns, W, S, g_full, alpha,
                                                   loc, lc, nh, nc, st):
            continue
        det += 1
    return det / n_trials


def _s95_dose(name: str, t_e: float, s95: float | None, r_l2: dict, cfg: Config) -> tuple[str, float | None]:
    """(dose_conversion_defensible, H*(10) of the 95 % detectable source) from the L2 detection limits."""
    dl = r_l2.get("detection_limits") or {}
    dose_def = str((dl.get("l3_single_cell") or {}).get("dose_conversion_defensible", "no"))
    r_site = dl.get("site_h10_per_total_cps_median")
    if (dose_def in ("yes", "approximate") and s95 is not None
            and r_site is not None and np.isfinite(float(r_site)) and float(r_site) > 0.0):
        return dose_def, float(s95 * float(r_site) / nominal_peak_to_total(name, [t_e], cfg))
    return dose_def, None


def _recovery(name: str, r_l2: dict, n_trials: int, custom: list[float] | None, st: _Site) -> dict:
    """Detection-power curve of one nuclide over the amplitude grid, and its s50 / s95 amplitudes."""
    cfg = st.cfg
    lines = cfg.nuclides[name]
    t_e = float(lines[0])
    others, mult = neighbours(t_e, lines, cfg)
    src = leaking_sources(name, t_e, others, mult, st.templates, cfg)
    _, _, k_strip = strip_map(t_e, others, mult, st.maps[name], src, st.templates, st.maps, cfg)
    ns = null_scan(st.spec, t_e, others, mult, src, k_strip, st.templates, st.maps, st.cold, st.valid,
                   st.sigma_cells, st.quantum, cfg)
    sec = _second(lines, ns, src, st)
    g_full = _unit_template(lines, t_e, cfg, st.spec.shape[-1])
    g_sl = g_full[ns.sl]
    a_unit = float(g_sl @ ns.w_filt)
    v_unit = float(st.quantum * (g_sl @ (ns.w_filt**2)))
    loc_entry = (r_l2.get("by_hot_set") or {}).get("local") or {}
    thr = float(loc_entry.get("threshold", r_l2.get("threshold", cfg.significance_sigma)))
    s_list = [max(0.0, float(s)) for s in custom] if custom is not None else _amplitude_grid(ns, a_unit, thr, st)

    rng = np.random.default_rng(int(round(t_e * 100)) + NULL_SEED_OFFSET + INJECTION_SEED_OFFSET)
    # Common source locations across amplitudes give low-variance power curves.
    w_profiles, w_v_smooth = _profiles(rng, n_trials, ns.ok, st)

    def power(S: float) -> float:
        return _detection_power(rng, S, ns, sec, g_full, a_unit, v_unit, w_profiles, w_v_smooth, thr,
                                n_trials, st)

    s_evaluated = list(s_list)
    p_evaluated = [power(S) for S in s_evaluated]
    if custom is None:  # extend the default grid upward at most twice until it reaches 95 % power
        for _ in range(2):
            if p_evaluated and p_evaluated[-1] < 0.95 and s_evaluated[-1] > 0.0:
                s_evaluated.append(float(s_evaluated[-1] * 1.6))
                p_evaluated.append(power(s_evaluated[-1]))

    s_arr = np.asarray(s_evaluated, dtype=float)
    p_arr = np.asarray(p_evaluated, dtype=float)
    s95 = _interpolate_power_amplitude(s_arr, p_arr, 0.95)
    dose_def, s95_h10 = _s95_dose(name, t_e, s95, r_l2, cfg)
    return {
        "nuclide": name,
        "main_line_kev": t_e,
        "threshold_sigma": thr,
        "detector_height_m": st.h_det,
        "n_trials": int(n_trials),
        "s50_cps": _interpolate_power_amplitude(s_arr, p_arr, 0.50),
        "s95_cps": s95,
        "s95_h10_uSv_h": s95_h10,
        "dose_conversion_defensible": dose_def,
        "zero_amp_fp_rate": float(p_arr[0]) if (s_arr.size and s_arr[0] == 0.0) else None,
        "curve": [{"s_cps": float(s), "p_det": float(p)} for s, p in zip(s_arr, p_arr)],
    }


def estimate_injection_recovery(
    survey: Survey,
    l2_results: dict[str, dict],
    cfg: Config,
    *,
    n_trials: int = INJECTION_TRIALS,
    amplitudes_by_nuclide: dict[str, list[float]] | None = None,
    nuclides: list[str] | None = None,
) -> dict[str, dict]:
    """Detection power for absent candidates: inject point sources and rerun the L2 local decision.

    A source is the candidate's lines (NNDC intensities) with spatial profile h^2 / (r^2 + h^2), h = detector
    height, at random surveyed cells; amplitude S = net main-line peak cps at the source cell.
    """
    targets = (list(nuclides) if nuclides is not None
               else [nm for nm in cfg.nuclides if not (l2_results.get(nm) or {}).get("present", False)])
    if not targets or n_trials <= 0:
        return {}
    st = _site(survey, l2_results, cfg)
    if st is None:
        return {}
    out: dict[str, dict] = {}
    for name in targets:
        if name not in st.cfg.nuclides:
            continue
        custom = amplitudes_by_nuclide.get(name) if amplitudes_by_nuclide is not None else None
        out[name] = _recovery(name, l2_results.get(name) or {}, n_trials, custom, st)
    return out
