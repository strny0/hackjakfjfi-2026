"""Level 2: which candidate nuclides are present (hot-minus-cold spectra + peak tests)."""
from __future__ import annotations

from dataclasses import replace
import json
import logging
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
from matplotlib.transforms import blended_transform_factory  # noqa: E402
from scipy import ndimage as ndi  # noqa: E402
from scipy.optimize import nnls  # noqa: E402

from .config import Config, DEFAULT_LINE_INTENSITY  # noqa: E402
from .io import Survey  # noqa: E402
from .io import N_CH, CH_WIDTH_KEV  # noqa: E402
from .spectra import (CURRIE_K_95, E_MID, FIT_HALF_FWHM, NATURAL_LINES, _fit_design,  # noqa: E402
                      _gauss_col, _wls_solve, calibrate_fwhm, compton_features, count_quantum,
                      currie_limits, fit_peak, fwhm_kev, joint_line_weights, net_counts,
                      peak_amplitude,
                      peak_amplitude_and_var, peak_window, resolved_neighbours, side_windows,
                      unresolved_neighbours)

log = logging.getLogger(__name__)

# Re-exported NNDC defaults for backward compatibility; runtime lookups use cfg.line_intensities.
LINE_INTENSITY: dict[float, float] = DEFAULT_LINE_INTENSITY
NULL_CALIBRATION_TRIALS = 100  # Null-injected spatial scans per candidate energy (>= 100)
NULL_SEED_OFFSET = 20261204
INJECTION_TRIALS = 30          # Trials per amplitude for absent-candidate injection-recovery
INJECTION_SEED_OFFSET = 777
INJECTION_GRID_FACTORS = (0.0, 0.35, 0.6, 0.9, 1.3, 1.9, 2.8, 4.2)
# Largest accepted apparent width of a photopeak, x expected FWHM. Measured on
# the provided data: Cs-137 0.97, Co-60 1.02-1.06; blends (Ir-192 296/308/316,
# Co-57 122/136) are ~1.1-1.2. A scattered hump or edge fits as >= 2. Only
# "too broad" is rejected: continuum shapes never look narrower than a peak.
WIDTH_MAX = 1.5
WIDTH_DCHI2 = 9.0  # ... and only if that broad width is preferred by > 3 sigma
# The side-band window test is less efficient than the fit; it is kept as an
# independent confirmation at this level, the 5-sigma decision is the fit.
SIDEBAND_CONFIRM_SIGMA = 3.0
NATURAL_CHECK = {"K-40 1461": 1460.8, "Tl-208 2614": 2614.5}
CONTROL_EXCLUDE_FWHM = 1.5  # controls keep this far from any known line or feature
CONTROL_MIN_KEV = 20.0      # below this the spectrum has its electronic threshold
ECAL_MIN_Z = 10.0               # peaks used for the energy calibration
ECAL_MIN_SPAN_KEV = 300.0       # fit a gain only when the peaks span this much
ECAL_GAIN_BOUNDS = (0.95, 1.05)
L3_SUM_LINE_FRACTION = 0.9  # mirrors l3_unmix.SUM_LINE_FRACTION (avoid circular import)
# Approximate field 2" NaI(Tl) photopeak-to-total fraction vs gamma energy [keV]
# (empirically anchored to ~0.25 at 662 keV on unshielded Cs-137 hotspots).
_NAI_PEAK_TO_TOTAL_KEV = np.array([122.1, 316.5, 661.7, 1250.0])
_NAI_PEAK_TO_TOTAL_VAL = np.array([0.75, 0.48, 0.25, 0.20])


def control_energies(cfg: Config) -> np.ndarray:
    """Energies where no peak is expected, used to calibrate the peak-fit test.

    Excluded: every candidate line by `FIT_HALF_FWHM * f(e) + f(x)` (so a strong
    candidate photopeak tail cannot enter the control's ±2.5 FWHM fit window),
    and every natural line and candidate backscatter/Compton feature by
    `CONTROL_EXCLUDE_FWHM * f(x)`. Steps of 0.5 FWHM from 60 keV to the top.

    With the default candidates no position below ~1570 keV is free of lines and
    features, so the controls sit at high energy only, and the low-energy candidates
    (Co-57, Ir-192) rest on the other criteria: the width test (a scatter hump or an
    edge fits >= 2x the detector FWHM), sqrt(chi2_red) error inflation and the
    per-candidate null calibration at their own energy. Checked on the provided data
    with the Cs-137 sources made 3x and 10x stronger: Co-57 and Ir-192 stay absent
    at <= 1.0 sigma.
    """
    cand = [e for lines in cfg.nuclides.values() for e in lines]
    other = list(NATURAL_LINES.values()) + [x for e in cand for x in compton_features(e)]
    top = N_CH * CH_WIDTH_KEV
    out, e = [], 60.0
    while True:
        f = fwhm_kev(e, cfg.fwhm_rel_662, cfg.fwhm_power)
        if e + FIT_HALF_FWHM * f > top:
            break
        far_cand = all(abs(e - x) > FIT_HALF_FWHM * f + fwhm_kev(x, cfg.fwhm_rel_662, cfg.fwhm_power)
                       for x in cand)
        far_other = all(abs(e - x) > CONTROL_EXCLUDE_FWHM * fwhm_kev(x, cfg.fwhm_rel_662, cfg.fwhm_power)
                        for x in other)
        if far_cand and far_other and e - FIT_HALF_FWHM * f > CONTROL_MIN_KEV:
            out.append(e)
        e += 0.5 * f
    return np.array(out)


def _control_threshold(diff, var, controls: np.ndarray, cfg: Config
                       ) -> tuple[float, float, float]:
    """(threshold, largest control z, its energy); threshold = max(significance_sigma, that z)."""
    if controls.size == 0:
        return cfg.significance_sigma, float("nan"), float("nan")
    z = np.array([fit_peak(diff, var, e, cfg).z for e in controls])
    i = int(np.argmax(z))
    return max(cfg.significance_sigma, float(z[i])), float(z[i]), float(controls[i])


def _diff(spec: np.ndarray, hot: np.ndarray, cold: np.ndarray,
          quantum: float) -> tuple[np.ndarray, np.ndarray]:
    """Mean(hot) - mean(cold) per point, and its variance per channel.

    Each detected event is recorded as `quantum` counts, so var = quantum x counts.
    """
    nh, nc = int(hot.sum()), int(cold.sum())
    sh, sc = spec[hot].sum(0, dtype=float), spec[cold].sum(0, dtype=float)
    var = quantum * np.maximum(sh / nh**2 + sc / nc**2,  # floor: one event = quantum counts
                               quantum * (1 / nh**2 + 1 / nc**2))
    return sh / nh - sc / nc, var


def _second_line(lines: list[float], intensities: dict[float, float] | None = None) -> float | None:
    """Strongest non-main line with >= 5 % intensity, if any."""
    tbl = intensities if intensities is not None else LINE_INTENSITY
    others = [e for e in lines[1:] if tbl.get(float(e), 100.0) >= 5.0]
    return max(others, key=lambda e: tbl.get(float(e), 100.0)) if others else None


def _neighbours(e_kev: float, lines: list[float], cfg: Config
                ) -> tuple[tuple[float, ...], tuple[tuple[float, float], ...]]:
    """(resolved_neighbours, unresolved_neighbours) for `e_kev` among `lines`."""
    rest = [o for o in lines if o != e_kev]
    return (resolved_neighbours(e_kev, rest, cfg),
            unresolved_neighbours(e_kev, rest, cfg, cfg.line_intensities))


def _evaluate(diff: np.ndarray, var: np.ndarray, lines: list[float], cfg: Config,
              controls: np.ndarray,
              spatial_control: tuple[float, float, float] | None = None) -> dict:
    """Apply the presence criteria to one difference spectrum."""
    threshold, ctrl_z, ctrl_e = _control_threshold(diff, var, controls, cfg)
    if spatial_control is not None:
        s_thr, s_z, s_e = spatial_control
        if np.isfinite(s_z) and (not np.isfinite(ctrl_z) or s_z > ctrl_z):
            threshold, ctrl_z, ctrl_e = max(threshold, s_thr), s_z, s_e
    main = lines[0]
    others, mult = _neighbours(main, lines, cfg)
    out_lines = []
    for e in lines:
        net, sig = net_counts(diff, e, cfg, var=var, exclude=tuple(o for o in lines if o != e))
        out_lines.append({"e": e, "net": float(net), "sigma": float(sig)})
    fit = fit_peak(diff, var, main, cfg, others, mult)
    half_fwhm = 0.5 * fwhm_kev(main, cfg.fwhm_rel_662, cfg.fwhm_power)
    sb_z = out_lines[0]["net"] / out_lines[0]["sigma"]
    second = _second_line(lines, cfg.line_intensities)
    if second is None:
        second_ok = True
    else:
        s_others, s_mult = _neighbours(second, lines, cfg)
        second_ok = fit_peak(diff, var, second, cfg, s_others, s_mult).amp > 0
    checks = {
        "sideband": bool(sb_z >= SIDEBAND_CONFIRM_SIGMA),
        "fit": bool(fit.z >= threshold),
        "centroid": bool(abs(fit.centroid_kev - main) <= half_fwhm),
        "width": bool(not fit.width_ratio > WIDTH_MAX or fit.width_dchi2 <= WIDTH_DCHI2),
        "second_line": bool(second_ok),
    }
    return {"passes": all(checks.values()), "checks": checks, "significance": fit.z,
            "sideband_sigma": float(sb_z), "fit_amp": fit.amp, "chi2_red": fit.chi2_red,
            "centroid_offset_kev": fit.centroid_kev - main, "width_ratio": fit.width_ratio,
            "lines": out_lines,
            "second_line": second, "threshold": threshold, "control_max_z": ctrl_z,
            "control_max_kev": ctrl_e}


def _smooth_snr(amp: np.ndarray, var: np.ndarray, valid: np.ndarray,
                sigma_cells: tuple[float, float]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """NaN-aware Gaussian smoothing of `amp` and exact propagated variance -> (sm_amp, sm_err, snr)."""
    sy, sx = sigma_cells
    ok = valid & np.isfinite(amp) & np.isfinite(var)
    num_a = ndi.gaussian_filter(np.where(ok, amp, 0.0), (sy, sx), mode="constant")
    den = ndi.gaussian_filter(ok.astype(float), (sy, sx), mode="constant")
    sm_a = np.divide(num_a, den, out=np.full(amp.shape, np.nan), where=den > 1e-9)
    sm_a[~ok] = np.nan
    r = max(int(4 * max(sy, sx)), 1)
    delta = np.zeros((2 * r + 1, 2 * r + 1))
    delta[r, r] = 1.0
    sw2 = float((ndi.gaussian_filter(delta, (sy, sx), mode="constant") ** 2).sum())
    num_v = ndi.gaussian_filter(np.where(ok, var, 0.0),
                                (sy / np.sqrt(2), sx / np.sqrt(2)), mode="constant") * sw2
    sm_v = np.divide(num_v, den**2, out=np.full(var.shape, np.nan), where=den > 1e-9)
    sm_v[~ok] = np.nan
    err = np.sqrt(np.maximum(sm_v, 0.0))
    snr = np.where(ok & (sm_v > 0), sm_a / np.sqrt(np.maximum(sm_v, 1e-30)), -np.inf)
    return sm_a, err, snr


def _local_hot(snr_map: np.ndarray, valid: np.ndarray, grid, radius_m: float) -> np.ndarray:
    """Symmetric disk of radius `radius_m` centred on the peak of the smoothed SNR map."""
    if not (valid & np.isfinite(snr_map)).any():
        return np.zeros_like(valid, dtype=bool)
    iy, ix = np.unravel_index(int(np.argmax(np.where(valid, snr_map, -np.inf))), snr_map.shape)
    yy, xx = np.mgrid[:grid.ys.size, :grid.xs.size]
    r_m = np.hypot((yy - iy) * grid.dy, (xx - ix) * grid.dx)
    return valid & (r_m <= radius_m)


def _p_amp(d: np.ndarray, nm: str, cfg: Config) -> float:
    """Main-line multiplet amplitude of nuclide `nm` in spectrum `d`."""
    o, m = _neighbours(cfg.nuclides[nm][0], cfg.nuclides[nm], cfg)
    return float(peak_amplitude(d, cfg.nuclides[nm][0], cfg, o, m))


def _leaking_sources(t_name: str | None, t_e: float, t_others: tuple[float, ...],
                     t_mult: tuple[tuple[float, float], ...], templates: dict,
                     cfg: Config) -> list[str]:
    """Confirmed nuclides P != t_name whose template significantly leaks (pos or neg) at `t_e`."""
    if not templates:
        return []
    half = 0.5 * fwhm_kev(t_e, cfg.fwhm_rel_662, cfg.fwhm_power)
    sl, X = _fit_design(t_e, t_e, cfg, 1.0, t_others, t_mult)
    w = np.linalg.pinv(X)[0]
    src: list[str] = []
    for p, (td, tv) in templates.items():
        if p == t_name:
            continue
        own_line = any(abs(e - t_e) <= half for e in cfg.nuclides[p])
        if t_name is not None and not own_line:
            pf = fit_peak(td, tv, t_e, cfg, t_others, t_mult)
            narrow = not (pf.width_ratio > WIDTH_MAX and pf.width_dchi2 > WIDTH_DCHI2)
            if pf.z >= cfg.significance_sigma and narrow and abs(pf.centroid_kev - t_e) <= half:
                continue  # co-located source of t_name on top of P; do not strip
        leak = float(td[sl] @ w)
        lerr = float(np.sqrt(tv[sl] @ (w**2)))
        if abs(leak) > cfg.significance_sigma * lerr:
            src.append(p)
    return src


def _strip_map(t_e: float, t_others: tuple[float, ...],
               t_mult: tuple[tuple[float, float], ...], t_amp: np.ndarray,
               t_var: np.ndarray, t_med: float, src: list[str], templates: dict,
               amp_maps: dict, var_maps: dict, meds: dict, cfg: Config
               ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Strip positively leaking confirmed nuclides `src` (`k >= 0`) from target map `t_amp - t_med`."""
    net = t_amp - t_med
    nvar = t_var.copy()
    if not src:
        return net, nvar, np.zeros(0)
    M = np.array([[_p_amp(templates[q][0], p, cfg) for q in src] for p in src])
    b = np.array([float(peak_amplitude(templates[p][0], t_e, cfg, t_others, t_mult)) for p in src])
    k = np.clip(nnls(M.T, b)[0], 0.0, 1.0)
    for kp, p in zip(k, src):
        if kp > 0.0:
            net = net - kp * (amp_maps[p] - meds[p])
            nvar = nvar + (kp**2) * var_maps[p]
    return net, nvar, k


def _strip_diff(l_diff: np.ndarray, l_var: np.ndarray, src: list[str],
                templates: dict, cfg: Config) -> tuple[np.ndarray, np.ndarray]:
    """Strip leaking confirmed nuclides `src` (`alpha >= 0`) from 1-D difference spectrum `l_diff`."""
    if not src:
        return l_diff, l_var
    M = np.array([[_p_amp(templates[q][0], p, cfg) for q in src] for p in src])
    b = np.array([_p_amp(l_diff, p, cfg) for p in src])
    alpha = np.clip(nnls(M, b)[0], 0.0, 10.0)
    sd, sv = l_diff.copy(), l_var.copy()
    for a, p in zip(alpha, src):
        if a > 0.0:
            sd = sd - a * templates[p][0]
            sv = sv + (a**2) * templates[p][1]
    return sd, sv


def _build_null_slice(spec: np.ndarray, sl: slice, t_e: float,
                      t_others: tuple[float, ...], src: list[str], templates: dict,
                      amp_maps: dict, meds: dict, cold: np.ndarray, valid: np.ndarray,
                      cfg: Config) -> tuple[np.ndarray, np.ndarray | None]:
    """Expected null-hypothesis spectrum on channel slice `sl` (zero candidate photopeak).

    Preserves each cell's cold baseline (with natural lines), slope-bounded linear continuum
    excess estimated from side channels outside ±1.25 FWHM, and the exact leak templates of `src`.
    """
    e_sl = E_MID[sl]
    f = fwhm_kev(t_e, cfg.fwhm_rel_662, cfg.fwhm_power)
    obs_sl = spec[..., sl].astype(float)
    cold_mean_sl = obs_sl[cold].mean(0)
    leak_sl = np.zeros_like(obs_sl)
    M_s = None
    if src:
        M_s = np.array([[_p_amp(templates[q][0], p, cfg) for q in src] for p in src])
        M_inv = np.linalg.pinv(M_s)
        A_src = np.stack([amp_maps[p] - meds[p] for p in src], axis=-1)
        scales = np.maximum(np.einsum("ij,...j->...i", M_inv, A_src), 0.0)
        td_sl = np.stack([templates[p][0][sl] for p in src], axis=0)
        leak_sl = np.einsum("...i,ic->...c", scales, td_sl)
    excess_sl = (obs_sl - cold_mean_sl) - leak_sl
    # Estimate smooth linear excess continuum from outer side channels so a real candidate
    # photopeak cannot distort the null continuum model, and bound the slope so
    # `cold_mean_sl + c0 + c1*x` stays non-negative across `sl` without a zero-clip kink.
    outer = np.abs(e_sl - t_e) > 1.25 * f
    for o in t_others:
        outer &= np.abs(e_sl - o) > 1.25 * fwhm_kev(o, cfg.fwhm_rel_662, cfg.fwhm_power)
    x_sl = (e_sl - t_e) / f
    B_all = np.column_stack([np.ones_like(x_sl), x_sl])
    if outer.sum() >= 2:
        ab = np.einsum("kc,...c->...k", np.linalg.pinv(B_all[outer]), excess_sl[..., outer])
        c0 = np.maximum(ab[..., 0], -float(cold_mean_sl.min()))
        c1 = ab[..., 1]
        base = cold_mean_sl + c0[..., None]
        slope_term = c1[..., None] * x_sl
        neg = (base + slope_term) < 0.0
        with np.errstate(divide="ignore", invalid="ignore"):
            ratio = np.where(neg, -base / np.where(neg, slope_term, 1.0), 1.0)
        scale = np.clip(np.min(ratio, axis=-1), 0.0, 1.0)
        lin_excess_sl = c0[..., None] + (scale * c1)[..., None] * x_sl
    else:
        lin_excess_sl = np.zeros_like(obs_sl)
    lam_sl = np.maximum(cold_mean_sl + lin_excess_sl + leak_sl, 0.0)
    lam_sl[~valid] = 0.0
    return lam_sl, M_s


def _null_candidate_stats(spec: np.ndarray, cold: np.ndarray, valid: np.ndarray, grid,
                          sigma_cells: tuple[float, float], radius_m: float, quantum: float,
                          t_e: float, t_others: tuple[float, ...],
                          t_mult: tuple[tuple[float, float], ...], src: list[str],
                          k_strip: np.ndarray, templates: dict, amp_maps: dict,
                          var_maps: dict, meds: dict, cfg: Config,
                          n_trials: int = NULL_CALIBRATION_TRIALS) -> dict:
    """Calibrate local spatial-scan look-elsewhere null distribution at candidate energy `t_e`.

    Runs `n_trials` (>= 100) null-injected spatial scans whose expected spectrum preserves
    each cell's cold baseline (with natural lines), smooth linear continuum excess estimated
    from side channels outside ±1.25 FWHM (slope-bounded so no zero-clip kink is introduced),
    and the exact non-quadratic leak templates of `src` — with zero candidate photopeak.

    To keep >= 100 trials fast (< 1 s per nuclide on a 101x101 grid) while preserving the
    exact channel covariance and look-elsewhere selection correlation, each trial draws the
    grid-wide matched-filter amplitude map with exact mean/variance (`mu_a`, `var_a`), finds
    the spatial peak disk `loc_n`, and draws the spectrum on `loc_n` conditionally on the
    selected amplitudes `da[loc_n]` via the exact Sigma-orthogonal projection, plus an exact
    Poisson draw for the cold sum `lc_n`.
    """
    sl, X0 = _fit_design(t_e, t_e, cfg, 1.0, t_others, t_mult)
    w_filt = np.linalg.pinv(X0)[0]
    lam_sl, M_s = _build_null_slice(spec, sl, t_e, t_others, src, templates,
                                    amp_maps, meds, cold, valid, cfg)

    # Precompute spatial map moments, stripping offsets, and Gaussian smoothing weights once.
    mu_a = lam_sl @ w_filt
    var_a = quantum * (lam_sl @ (w_filt**2))
    sd_a = np.sqrt(np.maximum(var_a, 0.0))
    strip_a = np.zeros_like(mu_a)
    strip_v = np.zeros_like(var_a)
    for kp, p in zip(k_strip, src):
        if kp > 0.0:
            strip_a = strip_a + kp * (amp_maps[p] - meds[p])
            strip_v = strip_v + (kp**2) * var_maps[p]
    tot_v = var_a + strip_v
    ok = valid & np.isfinite(mu_a) & np.isfinite(tot_v)
    sy, sx = sigma_cells
    den = ndi.gaussian_filter(ok.astype(float), (sy, sx), mode="constant")
    r_k = max(int(4 * max(sy, sx)), 1)
    delta = np.zeros((2 * r_k + 1, 2 * r_k + 1))
    delta[r_k, r_k] = 1.0
    sw2 = float((ndi.gaussian_filter(delta, (sy, sx), mode="constant") ** 2).sum())
    num_v = ndi.gaussian_filter(np.where(ok, tot_v, 0.0),
                                (sy / np.sqrt(2), sx / np.sqrt(2)), mode="constant") * sw2
    sm_v = np.divide(num_v, den**2, out=np.full(tot_v.shape, np.nan), where=den > 1e-9)
    sm_err = np.sqrt(np.maximum(sm_v, 0.0))
    lam_cold_sum = lam_sl[cold].sum(0)

    rng = np.random.default_rng(int(round(t_e * 100)) + NULL_SEED_OFFSET)
    zs: list[float] = []
    full_d = np.zeros(spec.shape[-1])
    full_v = np.ones(spec.shape[-1])
    for _ in range(n_trials):
        da = sd_a * rng.standard_normal(mu_a.shape)
        a_null = mu_a + da
        net_n = (a_null - float(np.nanmedian(a_null[cold]))) - strip_a
        num_a = ndi.gaussian_filter(np.where(ok, net_n, 0.0), (sy, sx), mode="constant")
        sm_a = np.divide(num_a, den, out=np.full(net_n.shape, np.nan), where=den > 1e-9)
        snr_n = np.where(ok & (sm_err > 0), sm_a / np.maximum(sm_err, 1e-30), -np.inf)
        loc_n = _local_hot(snr_n, valid, grid, radius_m)
        lc_n = cold & ~loc_n
        if not (loc_n.any() and lc_n.any()):
            continue
        nh, nc = int(loc_n.sum()), int(lc_n.sum())
        # Conditional spectrum draw on loc_n matching the selected spatial amplitudes da[loc_n]
        lam_h = lam_sl[loc_n]
        e_ind = quantum * rng.poisson(lam_h / quantum).astype(float) - lam_h
        corr = (da[loc_n] - (e_ind @ w_filt)) / np.maximum(var_a[loc_n], 1e-30)
        sig_w = quantum * lam_h * w_filt[None, :]
        null_h = np.maximum(lam_h + e_ind + corr[:, None] * sig_w, 0.0)
        sh = null_h.sum(0)
        lam_c = np.maximum(lam_cold_sum - lam_sl[cold & loc_n].sum(0), 0.0)
        sc = quantum * rng.poisson(lam_c / quantum).astype(float)
        ld_sl = sh / nh - sc / nc
        lv_sl = quantum * np.maximum(sh / nh**2 + sc / nc**2, quantum * (1 / nh**2 + 1 / nc**2))
        if src:
            # _p_amp is linear in spec, so mean(amp[loc_n]) - mean(amp[lc_n]) equals _p_amp(ld_full)
            b_d = np.array([float(amp_maps[p][loc_n].mean() - amp_maps[p][lc_n].mean()) for p in src])
            alpha_d = np.clip(nnls(M_s, b_d)[0], 0.0, 10.0)
            for ad, p in zip(alpha_d, src):
                if ad > 0.0:
                    ld_sl = ld_sl - ad * templates[p][0][sl]
                    lv_sl = lv_sl + (ad**2) * templates[p][1][sl]
        full_d.fill(0.0)
        full_v.fill(1.0)
        full_d[sl], full_v[sl] = ld_sl, lv_sl
        zs.append(float(fit_peak(full_d, full_v, t_e, cfg, t_others, t_mult).z))

    arr = np.asarray(zs, dtype=float)
    if arr.size == 0:
        return {"n_trials": 0, "median_z": 0.0, "p95_z": 0.0, "p99_z": 0.0, "max_z": 0.0,
                "fp_count_nominal": 0, "fp_rate_nominal": 0.0, "zs": arr}
    fp_nom = int(np.sum(arr >= cfg.significance_sigma))
    return {
        "n_trials": int(arr.size),
        "median_z": float(np.median(arr)),
        "p95_z": float(np.percentile(arr, 95)),
        "p99_z": float(np.percentile(arr, 99)),
        "max_z": float(np.max(arr)),
        "fp_count_nominal": fp_nom,
        "fp_rate_nominal": float(fp_nom / arr.size),
        "zs": arr,
    }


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


def estimate_injection_recovery(
    survey: Survey,
    l2_results: dict[str, dict],
    cfg: Config,
    *,
    n_trials: int = INJECTION_TRIALS,
    amplitudes_by_nuclide: dict[str, list[float]] | None = None,
    nuclides: list[str] | None = None,
) -> dict[str, dict]:
    """Injection-recovery detection power for absent candidate nuclides.

    Reuses the L2 null-calibration background model and conditional-Poisson spatial scan:
    injects a synthetic point source of the candidate's photopeak lines (NNDC branching ratios,
    Lorentzian spatial profile `h^2 / (r^2 + h^2)` with `h = detector height`) at random
    surveyed cells across an amplitude grid `S` (net main-line peak cps at the source cell),
    and evaluates the full L2 local detection decision at each candidate's calibrated threshold.
    """
    targets = (list(nuclides) if nuclides is not None
               else [nm for nm in cfg.nuclides if not (l2_results.get(nm) or {}).get("present", False)])
    if not targets or n_trials <= 0:
        return {}

    h10 = survey.h10
    spec = survey.spectra
    valid = np.isfinite(h10) & np.isfinite(spec).all(-1)
    if int(valid.sum()) < 2:
        return {}
    hot = valid & (h10 >= np.nanpercentile(h10[valid], cfg.hot_percentile))
    cold = valid & (h10 <= np.nanpercentile(h10[valid], cfg.cold_percentile)) & ~hot
    if not hot.any() or not cold.any():
        hot, cold = valid.copy(), valid.copy()
    quantum = count_quantum(spec[valid])
    g_diff, g_var = _diff(spec, hot, cold, quantum)
    nc = int(cold.sum())
    c_sum = spec[cold].sum(0, dtype=float)
    c_spec = c_sum / nc
    c_var = quantum * np.maximum(c_sum / nc**2, quantum / nc**2)
    cal_rel, cal_pow = calibrate_fwhm(c_spec, c_var, g_diff, g_var, cfg)
    cfg_cal = replace(cfg, fwhm_rel_662=cal_rel, fwhm_power=cal_pow)

    g = survey.grid
    sigma_cells = (cfg_cal.local_smoothing_m / g.dy, cfg_cal.local_smoothing_m / g.dx)
    radius_m = max(2.0 * cfg_cal.local_smoothing_m, 1.5 * max(g.dx, g.dy))
    h_raw = survey.detector_height_m if survey.detector_height_m else getattr(cfg_cal, "detector_height_m", None)
    h_det = float(h_raw) if (h_raw is not None and np.isfinite(float(h_raw)) and float(h_raw) > 0.0) else 1.0
    lt = float(cfg_cal.live_time_s)

    amp_maps, var_maps, meds = {}, {}, {}
    for name, lines in cfg_cal.nuclides.items():
        others, mult = _neighbours(lines[0], lines, cfg_cal)
        a, v = peak_amplitude_and_var(spec, lines[0], cfg_cal, quantum, others, mult)
        amp_maps[name], var_maps[name], meds[name] = a, v, float(np.nanmedian(a[cold]))

    g_present = [nm for nm, r in l2_results.items()
                 if nm in cfg_cal.nuclides
                 and bool(((r.get("by_hot_set") or {}).get("global") or {}).get("passes"))]
    templates: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for p in g_present:
        tmpl = _make_template(spec, amp_maps[p], var_maps[p], meds[p], valid, cold, sigma_cells, quantum)
        if tmpl is not None:
            templates[p] = tmpl

    yy, xx = np.mgrid[:len(g.ys), :len(g.xs)]
    X_grid, Y_grid = g.xs[xx], g.ys[yy]
    valid_idx = np.argwhere(valid)
    sy, sx = sigma_cells
    r_k = max(int(4 * max(sy, sx)), 1)
    delta = np.zeros((2 * r_k + 1, 2 * r_k + 1))
    delta[r_k, r_k] = 1.0
    sw2 = float((ndi.gaussian_filter(delta, (sy, sx), mode="constant") ** 2).sum())
    rr2_k = ((np.arange(-r_k, r_k + 1) * g.dy)[:, None] ** 2
             + (np.arange(-r_k, r_k + 1) * g.dx)[None, :] ** 2)
    w_sm0 = float(ndi.gaussian_filter(h_det**2 / (rr2_k + h_det**2), (sy, sx), mode="constant")[r_k, r_k])

    out: dict[str, dict] = {}
    full_d = np.zeros(spec.shape[-1], dtype=float)
    full_v = np.ones(spec.shape[-1], dtype=float)

    for name in targets:
        if name not in cfg_cal.nuclides:
            continue
        r_l2 = l2_results.get(name) or {}
        lines = cfg_cal.nuclides[name]
        t_e = float(lines[0])
        others, mult = _neighbours(t_e, lines, cfg_cal)
        src = _leaking_sources(name, t_e, others, mult, templates, cfg_cal)
        _, _, k_strip = _strip_map(t_e, others, mult, amp_maps[name], var_maps[name], meds[name],
                                   src, templates, amp_maps, var_maps, meds, cfg_cal)
        sl, X0 = _fit_design(t_e, t_e, cfg_cal, 1.0, others, mult)
        w_filt = np.linalg.pinv(X0)[0]
        lam_sl, M_s = _build_null_slice(spec, sl, t_e, others, src, templates,
                                        amp_maps, meds, cold, valid, cfg_cal)

        second = _second_line(lines, cfg_cal.line_intensities)
        sl2 = None
        lam_sl2 = None
        s_others: tuple[float, ...] = ()
        s_mult: tuple[tuple[float, float], ...] = ()
        need_sl2 = False
        if second is not None:
            s_others, s_mult = _neighbours(second, lines, cfg_cal)
            sl2, _ = _fit_design(second, second, cfg_cal, 1.0, s_others, s_mult)
            need_sl2 = (sl2.start < sl.start) or (sl2.stop > sl.stop)
            if need_sl2:
                lam_sl2, _ = _build_null_slice(spec, sl2, second, s_others, src, templates,
                                               amp_maps, meds, cold, valid, cfg_cal)

        # Unit-injection photopeak template [counts/ch per 1 cps of main line at r = 0]
        i0 = float(cfg_cal.line_intensities.get(t_e, 100.0))
        g_full = np.zeros(spec.shape[-1], dtype=float)
        for ek in lines:
            ef = float(ek)
            ik = float(cfg_cal.line_intensities.get(ef, 100.0))
            g_full += (ik / i0) * _gauss_col(E_MID, ef, fwhm_kev(ef, cfg_cal.fwhm_rel_662, cfg_cal.fwhm_power))
        g_full *= lt
        g_sl = g_full[sl]
        a_unit = float(g_sl @ w_filt)
        v_unit = float(quantum * (g_sl @ (w_filt**2)))

        mu_a = lam_sl @ w_filt
        var_a = quantum * (lam_sl @ (w_filt**2))
        strip_a = np.zeros_like(mu_a)
        strip_v = np.zeros_like(var_a)
        for kp, p in zip(k_strip, src):
            if kp > 0.0:
                strip_a = strip_a + kp * (amp_maps[p] - meds[p])
                strip_v = strip_v + (kp**2) * var_maps[p]
        tot_v = var_a + strip_v
        ok = valid & np.isfinite(mu_a) & np.isfinite(tot_v)
        den = ndi.gaussian_filter(ok.astype(float), (sy, sx), mode="constant")
        num_v_base = ndi.gaussian_filter(np.where(ok, tot_v, 0.0),
                                         (sy / np.sqrt(2), sx / np.sqrt(2)), mode="constant") * sw2
        lam_cold_sum = lam_sl[cold].sum(0)
        lam_cold_sum2 = lam_sl2[cold].sum(0) if lam_sl2 is not None else None

        loc_entry = (r_l2.get("by_hot_set") or {}).get("local") or {}
        thr = float(loc_entry.get("threshold", r_l2.get("threshold", cfg_cal.significance_sigma)))
        half_fwhm = 0.5 * fwhm_kev(t_e, cfg_cal.fwhm_rel_662, cfg_cal.fwhm_power)

        # Adaptive amplitude grid anchored to typical smoothed noise (unless caller supplies one)
        custom_grid = amplitudes_by_nuclide is not None and name in amplitudes_by_nuclide
        if custom_grid:
            s_list = [max(0.0, float(s)) for s in amplitudes_by_nuclide[name]]
        else:
            sm_err0 = np.sqrt(np.maximum(
                np.divide(num_v_base, den**2, out=np.full(tot_v.shape, np.nan), where=den > 1e-9),
                0.0,
            ))
            med_err = float(np.nanmedian(sm_err0[valid])) if np.isfinite(sm_err0[valid]).any() else 1.0
            med_err_cps = med_err / max(a_unit, 1e-12)
            s_est = max(thr * med_err_cps / max(w_sm0, 0.1), 1e-3)
            s_list = [float(s_est * f) for f in INJECTION_GRID_FACTORS]

        rng = np.random.default_rng(int(round(t_e * 100)) + NULL_SEED_OFFSET + INJECTION_SEED_OFFSET)
        # Common random source locations across amplitudes for unbiased, low-variance power curves
        loc_indices = rng.integers(0, len(valid_idx), size=n_trials)
        w_profiles = [
            (h_det * h_det) / ((X_grid - g.xs[int(valid_idx[idx, 1])])**2
                               + (Y_grid - g.ys[int(valid_idx[idx, 0])])**2
                               + h_det * h_det)
            for idx in loc_indices
        ]
        w_v_smooth = [
            ndi.gaussian_filter(np.where(ok, W, 0.0),
                                (sy / np.sqrt(2), sx / np.sqrt(2)), mode="constant") * sw2
            for W in w_profiles
        ]

        def _run_amplitude(S: float) -> float:
            det = 0
            for ti in range(n_trials):
                if S > 0.0:
                    W = w_profiles[ti]
                    mu_cur = mu_a + (S * a_unit) * W
                    var_cur = var_a + (S * v_unit) * W
                    num_v_cur = num_v_base + (S * v_unit) * w_v_smooth[ti]
                else:
                    W = None
                    mu_cur = mu_a
                    var_cur = var_a
                    num_v_cur = num_v_base
                da = np.sqrt(np.maximum(var_cur, 0.0)) * rng.standard_normal(mu_cur.shape)
                a_sim = mu_cur + da
                net_n = (a_sim - float(np.nanmedian(a_sim[cold]))) - strip_a
                num_a = ndi.gaussian_filter(np.where(ok, net_n, 0.0), (sy, sx), mode="constant")
                sm_a = np.divide(num_a, den, out=np.full(net_n.shape, np.nan), where=den > 1e-9)
                sm_v = np.divide(num_v_cur, den**2, out=np.full(tot_v.shape, np.nan), where=den > 1e-9)
                sm_err = np.sqrt(np.maximum(sm_v, 0.0))
                snr_n = np.where(ok & (sm_err > 0), sm_a / np.maximum(sm_err, 1e-30), -np.inf)
                loc_n = _local_hot(snr_n, valid, g, radius_m)
                lc_n = cold & ~loc_n
                if not (loc_n.any() and lc_n.any()):
                    continue
                nh, nc_l = int(loc_n.sum()), int(lc_n.sum())
                lam_h = lam_sl[loc_n] + ((S * W[loc_n])[:, None] * g_sl[None, :] if W is not None else 0.0)
                e_ind = quantum * rng.poisson(lam_h / quantum).astype(float) - lam_h
                corr = (da[loc_n] - (e_ind @ w_filt)) / np.maximum(var_cur[loc_n], 1e-30)
                sig_w = quantum * lam_h * w_filt[None, :]
                sim_h = np.maximum(lam_h + e_ind + corr[:, None] * sig_w, 0.0)
                sh = sim_h.sum(0)
                lam_c = np.maximum(
                    lam_cold_sum - lam_sl[cold & loc_n].sum(0)
                    + ((S * float(W[lc_n].sum())) * g_sl if W is not None else 0.0),
                    0.0,
                )
                sc = quantum * rng.poisson(lam_c / quantum).astype(float)
                ld_sl = sh / nh - sc / nc_l
                lv_sl = quantum * np.maximum(
                    sh / nh**2 + sc / nc_l**2, quantum * (1.0 / nh**2 + 1.0 / nc_l**2)
                )
                alpha_d = None
                if src:
                    b_d = np.array([float(amp_maps[p][loc_n].mean() - amp_maps[p][lc_n].mean()) for p in src])
                    alpha_d = np.clip(nnls(M_s, b_d)[0], 0.0, 10.0)
                    for ad, p in zip(alpha_d, src):
                        if ad > 0.0:
                            ld_sl = ld_sl - ad * templates[p][0][sl]
                            lv_sl = lv_sl + (ad**2) * templates[p][1][sl]
                full_d.fill(0.0)
                full_v.fill(1.0)
                full_d[sl], full_v[sl] = ld_sl, lv_sl
                fit = fit_peak(full_d, full_v, t_e, cfg_cal, others, mult)
                if fit.z < thr:
                    continue
                if abs(fit.centroid_kev - t_e) > half_fwhm:
                    continue
                if fit.width_ratio > WIDTH_MAX and fit.width_dchi2 > WIDTH_DCHI2:
                    continue
                sb_net, sb_sig = net_counts(full_d, t_e, cfg_cal, var=full_v,
                                            exclude=tuple(others) + tuple(o for o, _ in mult))
                if not (sb_sig > 0.0 and (sb_net / sb_sig) >= SIDEBAND_CONFIRM_SIGMA):
                    continue
                if second is not None:
                    if need_sl2 and sl2 is not None and lam_sl2 is not None and lam_cold_sum2 is not None:
                        lam_h2 = lam_sl2[loc_n] + ((S * W[loc_n])[:, None] * g_full[sl2][None, :]
                                                   if W is not None else 0.0)
                        sh2 = (quantum * rng.poisson(lam_h2 / quantum).astype(float)).sum(0)
                        lam_c2 = np.maximum(
                            lam_cold_sum2 - lam_sl2[cold & loc_n].sum(0)
                            + ((S * float(W[lc_n].sum())) * g_full[sl2] if W is not None else 0.0),
                            0.0,
                        )
                        sc2 = quantum * rng.poisson(lam_c2 / quantum).astype(float)
                        ld2 = sh2 / nh - sc2 / nc_l
                        lv2 = quantum * np.maximum(
                            sh2 / nh**2 + sc2 / nc_l**2, quantum * (1.0 / nh**2 + 1.0 / nc_l**2)
                        )
                        if alpha_d is not None:
                            for ad, p in zip(alpha_d, src):
                                if ad > 0.0:
                                    ld2 = ld2 - ad * templates[p][0][sl2]
                                    lv2 = lv2 + (ad**2) * templates[p][1][sl2]
                        idx2 = np.arange(sl2.start, sl2.stop)
                        out_sl = (idx2 < sl.start) | (idx2 >= sl.stop)
                        full_d[idx2[out_sl]] = ld2[out_sl]
                        full_v[idx2[out_sl]] = lv2[out_sl]
                    if fit_peak(full_d, full_v, second, cfg_cal, s_others, s_mult).amp <= 0.0:
                        continue
                det += 1
            return det / n_trials

        s_evaluated = list(s_list)
        p_evaluated = [_run_amplitude(S) for S in s_evaluated]
        # Expand upward at most twice if default grid did not yet reach 95 % detection power
        if not custom_grid:
            for _ in range(2):
                if p_evaluated and p_evaluated[-1] < 0.95 and s_evaluated[-1] > 0.0:
                    s_next = float(s_evaluated[-1] * 1.6)
                    s_evaluated.append(s_next)
                    p_evaluated.append(_run_amplitude(s_next))

        s_arr = np.asarray(s_evaluated, dtype=float)
        p_arr = np.asarray(p_evaluated, dtype=float)
        s50 = _interpolate_power_amplitude(s_arr, p_arr, 0.50)
        s95 = _interpolate_power_amplitude(s_arr, p_arr, 0.95)

        dl = r_l2.get("detection_limits") or {}
        dl_cell = dl.get("l3_single_cell") or {}
        dose_def = str(dl_cell.get("dose_conversion_defensible", "no"))
        r_site = dl.get("site_h10_per_total_cps_median")
        s95_h10 = None
        if (dose_def in ("yes", "approximate") and s95 is not None
                and r_site is not None and np.isfinite(float(r_site)) and float(r_site) > 0.0):
            f_peak_main = _nominal_peak_to_total(name, [t_e], cfg_cal)
            s95_h10 = float(s95 * float(r_site) / f_peak_main)

        out[name] = {
            "nuclide": name,
            "main_line_kev": t_e,
            "threshold_sigma": thr,
            "detector_height_m": h_det,
            "n_trials": int(n_trials),
            "s50_cps": s50,
            "s95_cps": s95,
            "s95_h10_uSv_h": s95_h10,
            "dose_conversion_defensible": dose_def,
            "zero_amp_fp_rate": float(p_arr[0]) if (s_arr.size and s_arr[0] == 0.0) else None,
            "curve": [{"s_cps": float(s), "p_det": float(p)} for s, p in zip(s_arr, p_arr)],
        }
    return out


def _make_template(spec: np.ndarray, amp: np.ndarray, var: np.ndarray, med: float,
                   valid: np.ndarray, cold: np.ndarray, sigma_cells: tuple[float, float],
                   quantum: float) -> tuple[np.ndarray, np.ndarray] | None:
    """Hot-minus-ring template for a confirmed nuclide."""
    sm_a, _, _ = _smooth_snr(amp - med, var, valid, sigma_cells)
    pk = float(np.nanmax(sm_a)) if np.isfinite(sm_a).any() else 0.0
    ph = (valid & (sm_a >= 0.5 * pk)) if pk > 0 else np.zeros_like(valid)
    ring = valid & ndi.binary_dilation(ph, iterations=2) & ~ndi.binary_dilation(ph)
    bg = ring if ring.any() else (cold & ~ph)
    return _diff(spec, ph, bg, quantum) if (ph.any() and bg.any()) else None


def _l3_map_lines(name: str, cfg: Config) -> list[float]:
    """Lines summed by the L3 map filter (matches l3_unmix.map_lines)."""
    lines = cfg.nuclides[name]
    tbl = cfg.line_intensities
    i0 = tbl.get(float(lines[0]), 100.0)
    return [float(lines[0])] + [
        float(e) for e in lines[1:]
        if tbl.get(float(e), 0.0) >= L3_SUM_LINE_FRACTION * i0
        and abs(e - lines[0]) >= 2 * fwhm_kev(lines[0], cfg.fwhm_rel_662, cfg.fwhm_power)
    ]


def _nominal_peak_to_total(name: str, map_lines: list[float], cfg: Config) -> float:
    """Approximate 2\" NaI field photopeak-to-total fraction for `map_lines` of `name`."""
    tbl = cfg.line_intensities
    all_lines = [float(e) for e in cfg.nuclides[name]]
    tot_i = sum(tbl.get(e, 100.0) for e in all_lines)
    map_i = sum(tbl.get(e, 100.0) for e in map_lines)
    share = (map_i / tot_i) if tot_i > 0.0 else 1.0
    e_eff = float(np.mean(map_lines))
    p2t = float(np.exp(np.interp(
        np.log(np.clip(e_eff, _NAI_PEAK_TO_TOTAL_KEV[0], _NAI_PEAK_TO_TOTAL_KEV[-1])),
        np.log(_NAI_PEAK_TO_TOTAL_KEV),
        np.log(_NAI_PEAK_TO_TOTAL_VAL),
    )))
    return max(p2t * share, 1e-3)


def _compute_detection_limits(survey: Survey, valid: np.ndarray, hot: np.ndarray, cold: np.ndarray,
                              g_diff: np.ndarray, g_var: np.ndarray, c_mean: np.ndarray,
                              quantum: float, cfg_raw: Config, cfg_cal: Config) -> dict[str, dict]:
    """Currie (1968) L_C and L_D in net cps for global hot-minus-cold and single-cell L3 maps.

    Uses real count-quantum variances (`Var(N) = quantum * N`) and converts single-cell L_D
    to an approximate 1 m / surface H*(10) contribution via the site H*(10)/total_cps median
    only where physically defensible.
    """
    spec = survey.spectra
    nh, nc = int(hot.sum()), int(cold.sum())
    lt = float(cfg_cal.live_time_s)
    k_sig = float(cfg_cal.significance_sigma)
    n_ch = spec.shape[-1]

    h_uSv = survey.h10 * 1e6
    total_cps = spec.sum(-1, dtype=float) / lt
    ok_r = valid & np.isfinite(h_uSv) & np.isfinite(total_cps) & (h_uSv > 0.0) & (total_cps > 0.0)
    r_site = float(10.0 ** np.median(np.log10(h_uSv[ok_r] / total_cps[ok_r]))) if ok_r.any() else None

    out: dict[str, dict] = {}
    for name, lines in cfg_cal.nuclides.items():
        e0 = float(lines[0])
        others, mult = _neighbours(e0, lines, cfg_cal)

        # (a) Global hot-minus-cold WLS peak-fit test (H0 variance strips candidate photopeak
        # while preserving real elevated scatter continuum in hot cells).
        sl, X = _fit_design(e0, e0, cfg_cal, 1.0, others, mult)
        cf_g, _, _, _ = _wls_solve(X, g_diff[sl], 1.0 / np.maximum(g_var[sl], 1e-30))
        cont_diff = X[:, -3:] @ cf_g[-3:]
        h_null = np.maximum(c_mean[sl] + cont_diff, 0.0)
        v_null = quantum * np.maximum(h_null / nh + c_mean[sl] / nc,
                                      quantum * (1.0 / nh**2 + 1.0 / nc**2))
        w_inv = 1.0 / np.maximum(v_null, 1e-30)
        xtw = X.T * w_inv
        cov_null = np.linalg.pinv(xtw @ X)
        w_g = (cov_null @ xtw)[0]
        sigma0_g_cnt = float(np.sqrt(max(float((w_g**2) @ v_null), 0.0)))
        gamma_g = float(max(float((w_g**2) @ X[:, 0]), 0.0))
        lc_g95, ld_g95 = currie_limits(sigma0_g_cnt, quantum / nh, gamma_g, lt,
                                       CURRIE_K_95, CURRIE_K_95)
        lc_g5, ld_g5_95 = currie_limits(sigma0_g_cnt, quantum / nh, gamma_g, lt,
                                        k_sig, CURRIE_K_95)
        _, ld_g5_sym = currie_limits(sigma0_g_cnt, quantum / nh, gamma_g, lt, k_sig, k_sig)

        # (b) Single grid cell of the L3 map (median cold-background cell variance, matching
        # l3_unmix.line_net / _net_var: lines fitted jointly at the calibrated FWHM).
        ml = _l3_map_lines(name, cfg_cal)
        w_l3 = joint_line_weights(ml, cfg_cal, tuple(NATURAL_LINES.values())
                                  + tuple(cfg_cal.nuclides[name]))[:n_ch]
        cold_vars = quantum * (np.maximum(spec[cold], 0.0) @ (w_l3**2))
        var_cell = float(np.nanmedian(cold_vars)) if cold_vars.size else 0.0
        sigma0_c_cnt = float(np.sqrt(max(var_cell, 0.0)))
        g_sum = np.zeros(n_ch, dtype=float)
        for e in ml:
            g_e = _gauss_col(E_MID, e, fwhm_kev(e, cfg_cal.fwhm_rel_662, cfg_cal.fwhm_power))
            g_sum += cfg_cal.line_intensities.get(e, 100.0) * g_e
        resp = float(w_l3 @ g_sum)
        g_unit = (g_sum / resp) if resp > 0.0 else np.zeros(n_ch, dtype=float)
        gamma_c = float(max(float((w_l3**2) @ g_unit), 0.0))
        lc_c95, ld_c95 = currie_limits(sigma0_c_cnt, quantum, gamma_c, lt,
                                       CURRIE_K_95, CURRIE_K_95)
        lc_c5, ld_c5_95 = currie_limits(sigma0_c_cnt, quantum, gamma_c, lt,
                                        k_sig, CURRIE_K_95)
        _, ld_c5_sym = currie_limits(sigma0_c_cnt, quantum, gamma_c, lt, k_sig, k_sig)

        # Dose-rate conversion for single-cell L3 L_D (at 1 m / unshielded surface).
        if r_site is None or not np.isfinite(r_site) or r_site <= 0.0:
            defensible = "no"
            f_peak = None
            h10_per_net = None
            mda_c95 = mda_c5_95 = mda_c5_sym = None
            dose_note = "No positive site H*(10)/total_cps cells available for dose conversion."
        elif e0 < 250.0 or e0 > 2000.0:
            defensible = "no"
            f_peak = None
            h10_per_net = None
            mda_c95 = mda_c5_95 = mda_c5_sym = None
            if e0 < 250.0:
                dose_note = (
                    f"Not defensible at {e0:g} keV: NaI H*(10)/total_cps is ~7-8x lower than the "
                    "~662 keV/natural site median, soil/container attenuation is severe, and "
                    "100-150 keV sits inside the higher-energy Compton scatter hump."
                )
            else:
                dose_note = (
                    f"Not defensible at {e0:g} keV: far above the ~662 keV/natural site "
                    "H*(10)/total_cps calibration regime."
                )
        else:
            f_peak = _nominal_peak_to_total(name, ml, cfg_raw)
            h10_per_net = r_site / f_peak
            mda_c95 = ld_c95 * h10_per_net
            mda_c5_95 = ld_c5_95 * h10_per_net
            mda_c5_sym = ld_c5_sym * h10_per_net
            if 500.0 <= e0 <= 800.0:
                defensible = "yes"
                dose_note = (
                    f"Defensible for an unshielded surface/1 m source (~25 %): {e0:g} keV matches "
                    f"the site H*(10)/total_cps energy regime with field f_peak = {f_peak:.2f}; "
                    "not valid for buried or heavily shielded sources."
                )
            else:
                defensible = "approximate"
                direction = "lower" if e0 < 500.0 else "higher"
                dose_note = (
                    f"Order-of-magnitude only (factor ~2-3): site median H*(10)/total_cps reflects "
                    f"~662 keV/natural radiation whereas true H*(10)/total_cps at {e0:g} keV is "
                    f"~2x {direction}; assumes an unshielded surface/1 m source with field "
                    f"f_peak = {f_peak:.2f} (not valid if buried, shielded, or dose/spectrum-anomalous)."
                )

        out[name] = {
            "quantum": float(quantum),
            "live_time_s": lt,
            "site_h10_per_total_cps_median": r_site,
            "global_hot_minus_cold": {
                "line_kev": e0,
                "n_hot": nh,
                "n_cold": nc,
                "sigma0_cps": sigma0_g_cnt / lt,
                "gamma": gamma_g,
                "currie_95": {
                    "k_alpha": CURRIE_K_95,
                    "k_beta": CURRIE_K_95,
                    "lc_cps": lc_g95,
                    "ld_cps": ld_g95,
                },
                "pipeline_sigma": {
                    "k_alpha": k_sig,
                    "k_beta_95": CURRIE_K_95,
                    "k_beta_sym": k_sig,
                    "lc_cps": lc_g5,
                    "ld_cps_95": ld_g5_95,
                    "ld_cps_sym": ld_g5_sym,
                },
                "dose_conversion_defensible": "no",
                "mda_h10_uSv_h_currie_95": None,
                "mda_h10_uSv_h_pipeline_95": None,
                "mda_h10_uSv_h_pipeline_sym": None,
                "dose_conversion_note": (
                    f"Not defensible for a 1 m point source: global L_D is a mean net cps "
                    f"averaged over n_hot = {nh} cells, so a localised source is diluted by its "
                    "spatial footprint / n_hot."
                ),
            },
            "l3_single_cell": {
                "map_lines_kev": ml,
                "sigma0_cps": sigma0_c_cnt / lt,
                "gamma": gamma_c,
                "currie_95": {
                    "k_alpha": CURRIE_K_95,
                    "k_beta": CURRIE_K_95,
                    "lc_cps": lc_c95,
                    "ld_cps": ld_c95,
                },
                "pipeline_sigma": {
                    "k_alpha": k_sig,
                    "k_beta_95": CURRIE_K_95,
                    "k_beta_sym": k_sig,
                    "lc_cps": lc_c5,
                    "ld_cps_95": ld_c5_95,
                    "ld_cps_sym": ld_c5_sym,
                },
                "assumed_peak_to_total": f_peak,
                "h10_per_net_cps_uSv_h": h10_per_net,
                "dose_conversion_defensible": defensible,
                "mda_h10_uSv_h_currie_95": mda_c95,
                "mda_h10_uSv_h_pipeline_95": mda_c5_95,
                "mda_h10_uSv_h_pipeline_sym": mda_c5_sym,
                "dose_conversion_note": dose_note,
            },
        }
    return out


def _global_sets(survey: Survey, cfg: Config) -> dict:
    """Global hot/cold sets, hot-minus-cold and cold-mean spectra, and the calibrated config."""
    h10 = survey.h10
    spec = survey.spectra
    valid = np.isfinite(h10) & np.isfinite(spec).all(-1)
    hot = valid & (h10 >= np.nanpercentile(h10[valid], cfg.hot_percentile))
    cold = valid & (h10 <= np.nanpercentile(h10[valid], cfg.cold_percentile)) & ~hot
    if not hot.any() or not cold.any():
        # No H10 spread (e.g. constant dose rate): the global comparison is void
        # (difference = 0); the per-nuclide local sets still run.
        log.warning("H10 has no spread; global hot set = cold set = all points")
        hot, cold = valid.copy(), valid.copy()
    quantum = count_quantum(spec[valid])
    g_diff, g_var = _diff(spec, hot, cold, quantum)
    # Calibrate NaI resolution (rel_662, power) from strong natural and survey peaks.
    nc = int(cold.sum())
    c_sum = spec[cold].sum(0, dtype=float)
    c_spec = c_sum / nc
    c_var = quantum * np.maximum(c_sum / nc**2, quantum / nc**2)
    cal_rel, cal_pow = calibrate_fwhm(c_spec, c_var, g_diff, g_var, cfg)
    return {"valid": valid, "hot": hot, "cold": cold, "quantum": quantum, "g_diff": g_diff,
            "g_var": g_var, "c_spec": c_spec,
            "cfg_cal": replace(cfg, fwhm_rel_662=cal_rel, fwhm_power=cal_pow)}


def calibrate_energy(diff: np.ndarray, var: np.ndarray, lines, cfg: Config) -> tuple[float, float]:
    """(offset_keV, gain) of the observed peak positions, e_obs = offset + gain * e.

    From the centroids of strong (z >= ECAL_MIN_Z), well-centred, single photopeaks
    of `lines` in the hot-minus-cold spectrum; a straight line when the peaks span
    more than ECAL_MIN_SPAN_KEV, a constant offset otherwise; identity without any.
    """
    lines = sorted({float(e) for e in lines})
    pts = []
    for e in lines:
        rest = [o for o in lines if o != e]
        if unresolved_neighbours(e, rest, cfg, cfg.line_intensities):
            continue
        pf = fit_peak(diff, var, e, cfg, resolved_neighbours(e, rest, cfg))
        if pf.z >= ECAL_MIN_Z and abs(pf.centroid_kev - e) <= 0.5 * fwhm_kev(e, cfg.fwhm_rel_662,
                                                                              cfg.fwhm_power):
            pts.append((e, pf.centroid_kev))
    if not pts:
        return 0.0, 1.0
    es, cs = np.array(pts).T
    if np.ptp(es) > ECAL_MIN_SPAN_KEV:
        gain, off = np.polyfit(es, cs, 1)
        gain = float(np.clip(gain, *ECAL_GAIN_BOUNDS))
        return float(np.mean(cs - gain * es)), gain
    return float(np.mean(cs - es)), 1.0


def response_calibration(survey: Survey, cfg: Config, verdicts: dict
                         ) -> tuple[Config, tuple[float, float]]:
    """Config with the calibrated FWHM and the energy calibration from present nuclides' lines.

    Level 3 builds its map filters from these, so both levels use the same detector response.
    """
    gs = _global_sets(survey, cfg)
    cfg_cal = gs["cfg_cal"]
    lines = [e for n, ls in cfg_cal.nuclides.items() if verdicts.get(n, {}).get("present")
             for e in ls]
    return cfg_cal, calibrate_energy(gs["g_diff"], gs["g_var"], lines, cfg_cal)


def run_l2(survey: Survey, cfg: Config) -> dict[str, dict]:
    """Decide presence of each candidate nuclide; write PNG, Markdown and JSON."""
    spec = survey.spectra
    gs = _global_sets(survey, cfg)
    valid, hot, cold, quantum = gs["valid"], gs["hot"], gs["cold"], gs["quantum"]
    g_diff, g_var, c_spec, cfg_cal = gs["g_diff"], gs["g_var"], gs["c_spec"], gs["cfg_cal"]
    if quantum != 1.0:
        log.info("counts are multiples of %g: variance = %g x counts", quantum, quantum)
    cal_rel, cal_pow = cfg_cal.fwhm_rel_662, cfg_cal.fwhm_power
    if abs(cal_rel - cfg.fwhm_rel_662) > 1e-4 or abs(cal_pow - cfg.fwhm_power) > 1e-4:
        log.info("calibrated FWHM rel_662 = %.4f, power = %.3f (nominal %.4f, %.3f)",
                 cal_rel, cal_pow, cfg.fwhm_rel_662, cfg.fwhm_power)
    controls = control_energies(cfg_cal)
    g = survey.grid
    sigma_cells = (cfg_cal.local_smoothing_m / g.dy, cfg_cal.local_smoothing_m / g.dx)
    radius_m = max(2.0 * cfg_cal.local_smoothing_m, 1.5 * max(g.dx, g.dy))

    # Pass 1: global H10 hot-vs-cold evaluation for every candidate nuclide.
    global_eval = {name: _evaluate(g_diff, g_var, lines, cfg_cal, controls)
                   for name, lines in cfg_cal.nuclides.items()}
    g_present = [name for name, ev in global_eval.items() if ev["passes"]]

    # Per-nuclide quadratic-continuum-subtracted amplitude & variance maps on the full survey.
    amp_maps, var_maps, meds = {}, {}, {}
    for name, lines in cfg_cal.nuclides.items():
        others, mult = _neighbours(lines[0], lines, cfg_cal)
        a, v = peak_amplitude_and_var(spec, lines[0], cfg_cal, quantum, others, mult)
        amp_maps[name] = a
        var_maps[name] = v
        meds[name] = float(np.nanmedian(a[cold]))

    # Hot-minus-ring templates for global-present nuclides, used to strip their scatter/backscatter
    # leaks from both spatial SNR maps and local difference spectra.
    templates: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for p in g_present:
        tmpl = _make_template(spec, amp_maps[p], var_maps[p], meds[p], valid, cold, sigma_cells, quantum)
        if tmpl is not None:
            templates[p] = tmpl

    # Spatial-calibrated control threshold across peak-free control energies.
    spatial_ctrl: tuple[float, float, float] | None = None
    if controls.size > 0:
        czs = []
        for ec in controls:
            ca, cv = peak_amplitude_and_var(spec, float(ec), cfg_cal, quantum)
            cm = float(np.nanmedian(ca[cold]))
            csrc = _leaking_sources(None, float(ec), (), (), templates, cfg_cal)
            cnet, cvar, _ = _strip_map(float(ec), (), (), ca, cv, cm, csrc,
                                       templates, amp_maps, var_maps, meds, cfg_cal)
            _, _, csnr = _smooth_snr(cnet, cvar, valid, sigma_cells)
            cloc = _local_hot(csnr, valid, g, radius_m)
            cloc_cold = cold & ~cloc
            if cloc.any() and cloc_cold.any():
                cd, cvr = _diff(spec, cloc, cloc_cold, quantum)
                cd, cvr = _strip_diff(cd, cvr, csrc, templates, cfg_cal)
                czs.append(fit_peak(cd, cvr, float(ec), cfg_cal).z)
            else:
                czs.append(0.0)
        ci = int(np.argmax(czs))
        spatial_ctrl = (max(cfg_cal.significance_sigma, float(czs[ci])),
                        float(czs[ci]), float(controls[ci]))

    # Pass 2: evaluate per-nuclide local hot sets, stripping only globally confirmed
    # templates (`templates`) so weak local-only confirmations never cascade into later nuclides.
    det_limits = _compute_detection_limits(survey, valid, hot, cold, g_diff, g_var, c_spec,
                                           quantum, cfg, cfg_cal)
    results: dict[str, dict] = {}
    for name, lines in cfg_cal.nuclides.items():
        sets = {"global": (global_eval[name], int(hot.sum()))}
        others, mult = _neighbours(lines[0], lines, cfg_cal)
        src = _leaking_sources(name, lines[0], others, mult, templates, cfg_cal)
        net, nvar, k_strip = _strip_map(lines[0], others, mult,
                                        amp_maps[name], var_maps[name], meds[name],
                                        src, templates, amp_maps, var_maps, meds, cfg_cal)
        _, _, snr = _smooth_snr(net, nvar, valid, sigma_cells)
        loc = _local_hot(snr, valid, g, radius_m)
        loc_cold = cold & ~loc
        null_info: dict | None = None
        if loc.any() and loc_cold.any():
            l_diff, l_var = _diff(spec, loc, loc_cold, quantum)
            l_diff, l_var = _strip_diff(l_diff, l_var, src, templates, cfg_cal)
            ns = _null_candidate_stats(spec, cold, valid, g, sigma_cells, radius_m, quantum,
                                       lines[0], others, mult, src, k_strip, templates,
                                       amp_maps, var_maps, meds, cfg_cal)
            null_z = ns["max_z"]
            cand_ctrl = spatial_ctrl
            if cand_ctrl is None or null_z > cand_ctrl[1]:
                cand_ctrl = (max(cfg_cal.significance_sigma, null_z), null_z, float(lines[0]))
            loc_ev = _evaluate(l_diff, l_var, lines, cfg_cal, controls, spatial_control=cand_ctrl)
            sets["local"] = (loc_ev, int(loc.sum()))
            zs_arr = ns["zs"]
            fp_cal = int(np.sum(zs_arr >= loc_ev["threshold"])) if zs_arr.size else 0
            null_info = {
                "n_trials": ns["n_trials"],
                "median_z": ns["median_z"],
                "p95_z": ns["p95_z"],
                "p99_z": ns["p99_z"],
                "max_z": ns["max_z"],
                "fp_count_nominal": ns["fp_count_nominal"],
                "fp_rate_nominal": ns["fp_rate_nominal"],
                "calibrated_threshold": float(loc_ev["threshold"]),
                "fp_count_calibrated": fp_cal,
                "fp_rate_calibrated": float(fp_cal / ns["n_trials"]) if ns["n_trials"] else 0.0,
            }
        passing = [k for k, (ev, _) in sets.items() if ev["passes"]]
        best = max(passing, key=lambda k: sets[k][0]["significance"]) if passing else "global"
        ev = sets[best][0]
        forced = name in cfg_cal.force
        present = bool(cfg_cal.force[name]) if forced else bool(passing)
        results[name] = {
            "present": present,
            "significance": float(ev["significance"]),
            "lines": ev["lines"],
            "forced": forced,
            "hot_set": best,
            "sideband_sigma": float(ev["sideband_sigma"]),
            "centroid_offset_kev": float(ev["centroid_offset_kev"]),
            "chi2_red": float(ev["chi2_red"]),
            "checks": ev["checks"],
            "second_line": ev["second_line"],
            "threshold": float(ev["threshold"]),
            "null_calibration": null_info,
            "detection_limits": det_limits[name],
            "by_hot_set": {k: {"n_points": n, "significance": float(e["significance"]),
                               "threshold": float(e["threshold"]),
                               "control_max_z": float(e["control_max_z"]),
                               "control_max_kev": float(e["control_max_kev"]),
                               "sideband_sigma": float(e["sideband_sigma"]),
                               "centroid_offset_kev": float(e["centroid_offset_kev"]),
                               "width_ratio": float(e["width_ratio"]),
                               "checks": e["checks"],
                               "passes": bool(e["passes"])} for k, (e, n) in sets.items()},
        }

    natural = {}
    for label, e in NATURAL_CHECK.items():
        net, sig = net_counts(g_diff, e, cfg_cal, var=g_var)
        natural[label] = {"e": e, "sideband_sigma": float(net / sig),
                          "fit_sigma": float(fit_peak(g_diff, g_var, e, cfg_cal).z)}

    out = Path(cfg.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    (out / "nuclides.json").write_text(json.dumps(results, indent=2))
    (out / "nuclides.md").write_text(
        _markdown(results, natural, cfg_cal, int(hot.sum()), int(cold.sum()), controls, quantum))
    _plot(spec[valid].sum(0, dtype=float), spec[hot].mean(0), spec[cold].mean(0),
          g_diff, results, cfg_cal, out / "summary_spectrum.png")
    return results


def _plot(total, hot_mean, cold_mean, diff, results, cfg: Config, path: Path) -> None:
    """Summed spectrum, hot/cold means and their difference, lines labelled."""
    fig, axs = plt.subplots(3, 1, figsize=(12, 13), sharex=True,
                            gridspec_kw={"height_ratios": [3, 2, 2]})
    colors = plt.get_cmap("tab10").colors
    axs[0].semilogy(E_MID, np.maximum(total, 0.5), color="k", lw=0.8)
    axs[0].set_ylabel("counts / 3 keV channel (all points)")
    axs[0].set_title("Summary spectrum (sum of all points)")
    axs[1].semilogy(E_MID, np.maximum(hot_mean, 1e-3), color="tab:red", lw=0.8,
                    label=f"hot: H10 ≥ P{cfg.hot_percentile:g}")
    axs[1].semilogy(E_MID, np.maximum(cold_mean, 1e-3), color="tab:blue", lw=0.8,
                    label=f"cold: H10 ≤ P{cfg.cold_percentile:g}")
    axs[1].set_ylabel("mean counts / channel / point")
    axs[1].legend(loc="upper right")
    axs[2].plot(E_MID, diff, color="k", lw=0.8)
    axs[2].set_yscale("symlog", linthresh=1.0)
    axs[2].axhline(0, color="grey", lw=0.5)
    axs[2].set_ylabel("hot − cold [counts / channel]")
    axs[2].set_xlabel("energy [keV]")
    for ax, arr in ((axs[0], total), (axs[1], cold_mean)):
        pos = arr[arr > 0]
        if pos.size:  # many high-energy channels are empty; don't let them set the scale
            ax.set_ylim(bottom=np.percentile(pos, 5) / 3)
    for ax in axs:
        tr = blended_transform_factory(ax.transData, ax.transAxes)
        for label, e in NATURAL_LINES.items():
            ax.axvline(e, color="0.6", ls=":", lw=0.8)
            if ax is axs[0]:
                ax.text(e, 0.02, label, transform=tr, rotation=90, fontsize=7,
                        color="0.4", ha="right", va="bottom")
        for i, (name, res) in enumerate(results.items()):
            c = colors[i % len(colors)]
            lines = cfg.nuclides[name]
            f_main = fwhm_kev(lines[0], cfg.fwhm_rel_662, cfg.fwhm_power)
            for j, e in enumerate(lines):
                ax.axvline(e, color=c, lw=1.2 if res["present"] else 0.8,
                           ls="-" if res["present"] else "--", alpha=0.9)
                # label the main line; other lines only if resolved from it
                if ax is axs[0] and (j == 0 or abs(e - lines[0]) > f_main):
                    txt = f"{name} {e:g}" + (" (present)" if res["present"] else " (absent)") * (j == 0)
                    ax.text(e, 0.98, txt, transform=tr, rotation=90, fontsize=8,
                            color=c, ha="right", va="top",
                            fontweight="bold" if res["present"] else "normal")
            if ax is axs[2]:
                w = peak_window(lines[0], cfg)
                verdict = "present" if res["present"] else "absent"
                ax.axvspan(w.lo_kev, w.hi_kev, color=c, alpha=0.12,
                           label=f"{name} main-line window ({verdict})")
    axs[2].legend(loc="upper right", fontsize=8)
    axs[0].set_xlim(0, 3000)
    fig.tight_layout()
    fig.savefig(path, dpi=130)
    plt.close(fig)


def _markdown(results: dict, natural: dict, cfg: Config, n_hot: int, n_cold: int,
              controls: np.ndarray, quantum: float) -> str:
    """Verdict table and method description."""
    s = cfg.significance_sigma
    rows = ["| Nuclide | Verdict | Main line [keV] | Peak-fit significance | Threshold "
            "| Side-band significance | Centroid offset [keV] | Hot set | Second line net [counts/cell] |",
            "|---|---|---|---|---|---|---|---|---|"]
    for name, r in results.items():
        verdict = ("**present**" if r["present"] else "not detected") + (" (forced)" if r["forced"] else "")
        sec = r["second_line"]
        sec_txt = "–"
        if sec is not None:
            ln = next(x for x in r["lines"] if x["e"] == sec)
            sec_txt = f"{sec:g} keV: {ln['net']:.4g} ± {ln['sigma']:.2g}"
        rows.append(f"| {name} | {verdict} | {cfg.nuclides[name][0]:g} | {r['significance']:.1f} σ "
                    f"| {r['threshold']:.1f} σ | {r['sideband_sigma']:.1f} σ | {r['centroid_offset_kev']:+.1f} "
                    f"| {r['hot_set']} | {sec_txt} |")
    win = ["| Nuclide | Line [keV] | FWHM [keV] | Peak window [keV] | Side windows [keV] |",
           "|---|---|---|---|---|"]
    for name, lines in cfg.nuclides.items():
        for e in lines:
            w = peak_window(e, cfg)
            lft, rgt = side_windows(e, cfg)
            win.append(f"| {name} | {e:g} | {fwhm_kev(e, cfg.fwhm_rel_662, cfg.fwhm_power):.1f} "
                       f"| {w.lo_kev:.0f}–{w.hi_kev:.0f} "
                       f"| {lft.lo_kev:.0f}–{lft.hi_kev:.0f}, {rgt.lo_kev:.0f}–{rgt.hi_kev:.0f} |")
    sets = ["| Nuclide | Hot set | Points | Peak-fit σ | Threshold (max null/control z @ energy) "
            "| Side-band σ | Centroid offset [keV] | Width [× FWHM] | Passes |",
            "|---|---|---|---|---|---|---|---|---|"]
    for name, r in results.items():
        for k, b in r["by_hot_set"].items():
            sets.append(f"| {name} | {k} | {b['n_points']} | {b['significance']:.1f} "
                        f"| {b['threshold']:.1f} ({b['control_max_z']:.1f} @ {b['control_max_kev']:.0f} keV) "
                        f"| {b['sideband_sigma']:.1f} | {b['centroid_offset_kev']:+.1f} "
                        f"| {b['width_ratio']:.2f} | {'yes' if b['passes'] else 'no'} |")
    null_tbl = [
        "| Nuclide | Null trials | Median σ | p95 σ | p99 σ | Max σ "
        f"| Empirical FP @ {s:g} σ | Calibrated threshold σ | Empirical FP @ threshold |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for name, r in results.items():
        nc_ = r.get("null_calibration")
        if nc_ and nc_.get("n_trials", 0) > 0:
            nt = nc_["n_trials"]
            fp_nom = f"{nc_['fp_count_nominal']}/{nt} ({100 * nc_['fp_rate_nominal']:.1f} %)"
            fp_cal = f"{nc_['fp_count_calibrated']}/{nt} ({100 * nc_['fp_rate_calibrated']:.1f} %)"
            null_tbl.append(
                f"| {name} | {nt} | {nc_['median_z']:.2f} | {nc_['p95_z']:.2f} "
                f"| {nc_['p99_z']:.2f} | {nc_['max_z']:.2f} | {fp_nom} "
                f"| {nc_['calibrated_threshold']:.2f} | {fp_cal} |"
            )
    nat = ["| Natural line | Side-band σ | Peak-fit σ |", "|---|---|---|"]
    nat += [f"| {k} | {v['sideband_sigma']:.1f} | {v['fit_sigma']:.1f} |" for k, v in natural.items()]
    dl_global = [
        f"| Nuclide | Main line [keV] | σ₀ [cps] | Currie 95% L_C [cps] | Currie 95% L_D [cps] "
        f"| {s:g}σ L_C [cps] | {s:g}σ L_D (β=0.05) [cps] | {s:g}σ L_D (sym) [cps] |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    dl_cell = [
        f"| Nuclide | L3 lines [keV] | σ₀ [cps] | Currie 95% L_C [cps] | Currie 95% L_D [cps] "
        f"| {s:g}σ L_C [cps] | {s:g}σ L_D (β=0.05) [cps] | {s:g}σ L_D (sym) [cps] "
        f"| MDA H*(10) rate 95% / {s:g}σ (β=0.05) [µSv/h] | Dose conv. |",
        "|---|---|---:|---:|---:|---:|---:|---:|---|---|",
    ]
    r_site_val: float | None = None
    for name, r in results.items():
        dl = r.get("detection_limits")
        if not dl:
            continue
        if r_site_val is None:
            r_site_val = dl.get("site_h10_per_total_cps_median")
        dg = dl["global_hot_minus_cold"]
        dc = dl["l3_single_cell"]
        dl_global.append(
            f"| {name} | {dg['line_kev']:g} | {dg['sigma0_cps']:.4f} "
            f"| {dg['currie_95']['lc_cps']:.4f} | {dg['currie_95']['ld_cps']:.4f} "
            f"| {dg['pipeline_sigma']['lc_cps']:.4f} | {dg['pipeline_sigma']['ld_cps_95']:.4f} "
            f"| {dg['pipeline_sigma']['ld_cps_sym']:.4f} |"
        )
        ml_txt = "+".join(f"{e:g}" for e in dc["map_lines_kev"])
        if dc["mda_h10_uSv_h_currie_95"] is not None:
            mda_txt = f"{dc['mda_h10_uSv_h_currie_95']:.4f} / {dc['mda_h10_uSv_h_pipeline_95']:.4f}"
        else:
            mda_txt = "–"
        dl_cell.append(
            f"| {name} | {ml_txt} | {dc['sigma0_cps']:.3f} "
            f"| {dc['currie_95']['lc_cps']:.3f} | {dc['currie_95']['ld_cps']:.3f} "
            f"| {dc['pipeline_sigma']['lc_cps']:.3f} | {dc['pipeline_sigma']['ld_cps_95']:.3f} "
            f"| {dc['pipeline_sigma']['ld_cps_sym']:.3f} | {mda_txt} "
            f"| {dc['dose_conversion_defensible']} |"
        )
    r_site_txt = (f"{r_site_val:.3e} (µSv/h)/cps"
                  if r_site_val is not None and np.isfinite(r_site_val)
                  else "unavailable")
    return "\n".join([
        f"# Level 2 — nuclide identification ({cfg.name})", "",
        "## Verdict", "", *rows, "",
        f"A nuclide is **present** when, in at least one hot-minus-cold difference spectrum, "
        f"its main line passes all of: (a) peak-fit significance ≥ the calibrated threshold "
        f"(max of {s:g} σ, the largest value at peak-free control energies, and — for local hot "
        f"sets — the largest null-injected spatial-scan z at the candidate energy) — this is "
        f"the decision statistic shown in the table; (b) side-band window net ≥ {SIDEBAND_CONFIRM_SIGMA:g} σ "
        "(independent confirmation by the window method); (c) fitted centroid within ±0.5 FWHM "
        f"of the line energy; (d) peak not significantly broader than {WIDTH_MAX:g}× the "
        "detector FWHM; (e) where the nuclide has another line with ≥ 5 % emission "
        "probability, positive net counts in that second line. "
        "Verdicts of *not detected* mean no photopeak passed these criteria, not guaranteed "
        "absence; see the Currie detection limits below and the injection-recovery detection "
        "power in `REPORT.md`. "
        "*Second line net [counts/cell]* is the linear side-band net count per cell in the "
        "reported hot set: a positive value on a *not detected* nuclide (e.g. Ir-192 468.1 keV "
        "sitting on the 477.3 keV Cs-137 Compton edge) can reflect continuum-edge interference "
        "rather than a photopeak, which is rejected by the main-line Gaussian peak-fit and "
        "width tests (Method §5). "
        "Verdicts marked *forced* come from the `force` entry of the config.", "",
        "## Method", "",
        "1. **Summary spectrum.** All valid points are summed (top panel of `summary_spectrum.png`). "
        "Natural lines (K-40, U-238 and Th-232 series) dominate it, so presence is decided on "
        "difference spectra, not on the sum.",
        f"2. **Global hot vs cold.** Hot = points with H*(10) rate ≥ P{cfg.hot_percentile:g} "
        f"({n_hot} points); cold = H*(10) rate ≤ P{cfg.cold_percentile:g} ({n_cold} points). "
        "Difference = mean hot spectrum − mean cold spectrum per point, which removes the "
        "natural background common to both.",
        "3. **Per-nuclide local hot set** (finds weak, localised sources that the H*(10) rate "
        "selection dilutes). For each nuclide, the quadratic-continuum-subtracted multiplet "
        "peak amplitude and its Poisson variance are mapped at every point, cold-median "
        "subtracted, and stripped (non-negatively via NNLS) of any globally confirmed nuclides "
        "whose hot-minus-ring template leaks significantly into the target window (skipping "
        "co-located photopeaks). Both map and variance are smoothed with a Gaussian of "
        f"σ = {cfg.local_smoothing_m:g} m to form the net peak significance (SNR) map, and a "
        "symmetric disk around the SNR maximum becomes that nuclide's local hot set; the same "
        "globally confirmed leaking templates are stripped (non-negatively, with propagated "
        "variance) from the local difference spectrum itself. Look-elsewhere bias is calibrated "
        "both across peak-free control energies and via null-injected Poisson spatial scans "
        "directly at each candidate energy (preserving per-cell continua and confirmed-source leaks).",
        f"4. **Windows.** FWHM(E) = {cfg.fwhm_rel_662:.4g}·662·(E/662)^{cfg.fwhm_power:g} keV "
        "(NaI, calibrated from strong natural and survey peaks). Peak window "
        f"= E ± {cfg.window_k:g}·FWHM; one-FWHM side windows on both sides; the continuum "
        "under the peak is the straight line through the side-window means. "
        "σ is Poisson-propagated from the hot and cold sums. "
        f"Count quantum: every count value in this dataset is a multiple of {quantum:g} "
        "(detected as the greatest common divisor of all counts), i.e. one detected event "
        f"is recorded as {quantum:g} counts, so all variances are {quantum:g} × counts "
        "(side-band, peak-fit and control significances alike).",
        "5. **Peak-shape test.** A linear side-band continuum fails where the continuum is "
        "curved: the multiply-scattered hump around 100–150 keV, the backscatter peak near "
        "200 keV and Compton edges (e.g. Cs-137 edge at 477 keV under Ir-192 468 keV). With "
        "millions of counts these shape errors are worth hundreds of σ. Therefore the main "
        "line is also fitted over E ± 2.5 FWHM with a Gaussian of the known width on a "
        "quadratic continuum (linear least squares); a quadratic absorbs a broad hump, a "
        "narrow photopeak does not. The amplitude error is multiplied by √χ²_red when the "
        "fit is poor, so an un-modelled continuum shape inflates the error instead of making "
        "a peak (for a weak peak on a smooth continuum χ²_red ≈ 1 and nothing is inflated). "
        "The decision amplitude is taken at the best Gaussian position within ±0.15 FWHM of "
        "the line (≈ ±7 keV at 662 keV: tolerates the few-keV calibration offsets seen in the "
        "data, about three independent positions). A separate scan over ±1 FWHM gives the "
        "centroid, which must lie within ±0.5 FWHM: a continuum or edge excess is broad or "
        "off-centre and fails. Lines of the same nuclide that fall inside the fit region "
        "but are resolved from the main line (> 1 FWHM away, e.g. Co-60 1332 keV in the "
        "1173 keV fit) get their own Gaussian, so they are not mistaken for continuum.",
        "5b. **Width test.** At the fitted centroid the Gaussian width is scanned from 0.5× to "
        f"4× the expected FWHM. If the best χ² is at a width > {WIDTH_MAX:g}× and is better "
        f"than the expected width by Δχ² > {WIDTH_DCHI2:g} (3σ), the excess is a broad "
        "continuum structure (scattered-photon hump, backscatter peak) and not a photopeak. "
        "This catches a hump centred exactly on a candidate line, which the centroid test "
        "cannot. Measured widths on the provided data: Cs-137 1.0×, Co-60 1.0×; the "
        "Co-57 and Ir-192 windows give 4× (the scattered hump).",
        "6. **Calibrated threshold (null distribution).** The same peak-fit statistic (same "
        "centroid freedom, so the same look-elsewhere effect) is evaluated in the same "
        f"difference spectrum at {controls.size} control energies where no peak is expected: "
        "0.5-FWHM steps over the whole spectrum, excluding ±1.5 FWHM around every natural "
        "and candidate line and around the backscatter peak and Compton edge of every "
        "candidate line. A candidate needs a peak-fit significance above both "
        f"{s:g} σ and the largest control value (and, for local hot sets, the largest "
        "null-injected spatial-scan z at its own energy); when continuum systematics or "
        "spatial look-elsewhere make the statistic run high, the bar rises with it. Control energies: "
        + ", ".join(f"{e:.0f}" for e in controls) + " keV.",
        "7. **Interferences.** Cs-137 662 vs Bi-214 609 / Tl-208 583, Co-60 1173 vs Bi-214 "
        "1120/1238, Co-60 1332 vs K-40 1461 and Ir-192 vs Pb-214 295/352 are natural lines "
        "and cancel in the difference spectrum; the residual natural content is checked below.", "",
        "## Windows", "", *win, "",
        "## Results per hot set", "", *sets, "",
        "## Empirical false-positive rate (null calibration)", "",
        f"Each candidate energy is calibrated with {NULL_CALIBRATION_TRIALS} null-injected "
        "spatial scans (preserving per-cell natural background, linear continuum excess, and "
        "confirmed-source leak templates, with zero candidate photopeak). The table reports the "
        f"null spatial-scan peak-fit σ distribution and the empirical false-positive rate at both "
        f"the nominal {s:g} σ cut and the calibrated local threshold.", "", *null_tbl, "",
        "## Detection limits (Currie)", "",
        "Decision thresholds $L_C$ and detection limits $L_D$ (Currie 1968 / ISO 11929) in net "
        f"cps for live time {cfg.live_time_s:g} s, propagating the real count-quantum variance "
        f"($\\mathrm{{Var}}(N) = {quantum:g}\\,N$) through the linear peak-fit / L3 filter "
        "($L_C = k_\\alpha \\sigma_0$, "
        "$L_D = L_C + \\tfrac{1}{2}k_\\beta^2 c + k_\\beta\\sqrt{\\sigma_0^2 + c L_C + \\tfrac{1}{4}k_\\beta^2 c^2}$ "
        "with $c = q_{\\text{eff}} \\sum w_i^2 g_i$). Both the standard Currie 95% convention "
        f"($k_\\alpha = k_\\beta = {CURRIE_K_95:g}$, $\\alpha = \\beta = 0.05$) and the pipeline's "
        f"{s:g} σ cut ($k_\\alpha = {s:g}$ with 95% detection power $k_\\beta = {CURRIE_K_95:g}$ "
        f"and symmetric $k_\\beta = {s:g}$) are reported.", "",
        f"**(a) Global hot-minus-cold test** (mean net cps over {n_hot} hot vs {n_cold} cold "
        "points; $H_0$ variance keeps the hot continuum excess while removing the candidate's own "
        "photopeak):", "", *dl_global, "",
        "**(b) Single grid cell of the L3 map** (median cold-background cell, before spatial "
        "smoothing; `MDA H*(10) rate` converts $L_D$ via the site median "
        f"$H^*(10)\\text{{ rate}}/\\text{{total cps}} =$ {r_site_txt} divided by a field 2\" NaI peak-to-total "
        "fraction $f_{\\text{peak}}$):", "", *dl_cell, "",
        "**When H*(10) rate conversion is defensible:**",
        "- *Global hot-minus-cold (`no`):* global $L_D$ is a mean over all "
        f"{n_hot} hot points; a localised 1 m source is diluted by its footprint / {n_hot}, so "
        "converting global mean cps to a 1 m source dose rate is not defensible without assuming "
        "source extent.",
        "- *Single-cell L3, 500–800 keV (`yes`, e.g. Cs-137):* matches the site median "
        "$H^*(10)\\text{ rate}/\\text{total cps}$ energy regime (within ~25% for an unshielded surface/1 m "
        "source); invalid for buried or heavily shielded sources.",
        "- *Single-cell L3, 250–500 or 800–2000 keV (`approximate`, e.g. Ir-192, Co-60):* "
        "order-of-magnitude only (factor ~2–3) because true NaI $H^*(10)\\text{ rate}/\\text{total cps}$ "
        "varies strongly with photon energy (~0.4× site median at 316 keV, ~1.8× at 1.25 MeV); "
        "invalid for buried/shielded sources or dose/spectrum anomalies.",
        "- *Single-cell L3, < 250 keV (`no`, e.g. Co-57 at 122 keV):* omitted because NaI "
        "$H^*(10)\\text{ rate}/\\text{total cps}$ is ~7–8× lower than the site median, soil/container "
        "attenuation is severe, and 100–150 keV sits in the higher-energy Compton scatter hump.", "",
        "## Sanity check: natural lines in the global difference spectrum", "",
        "Natural-only lines should give no peak in hot − cold. A clear positive peak here "
        "would mean hot and cold points differ in natural content (soil), and residual natural "
        "lines could leak into candidate windows. Large side-band values with a small peak-fit "
        "value come from the continuum of strong man-made lines (e.g. Co-60 under K-40), "
        "not from a natural peak.", "", *nat, "",
    ])
