"""Currie detection limits per candidate nuclide (global hot-minus-cold and one L3 map cell), with dose notes."""
from __future__ import annotations

import numpy as np

from ..config import Config
from ..io.survey import Survey
from .peak_test import neighbours
from .spectra import (CURRIE_K_95, E_MID, NATURAL_LINES, _fit_design, _gauss_col, _wls_solve, currie_limits,
                      fwhm_kev, joint_line_weights)

L3_SUM_LINE_FRACTION = 0.9  # mirrors unmix.SUM_LINE_FRACTION (unmix imports this package)
# Approximate field 2" NaI(Tl) photopeak-to-total fraction vs energy, anchored to ~0.25 at 662 keV (Cs-137).
_NAI_PEAK_TO_TOTAL_KEV = np.array([122.1, 316.5, 661.7, 1250.0])
_NAI_PEAK_TO_TOTAL_VAL = np.array([0.75, 0.48, 0.25, 0.20])


def l3_map_lines(name: str, cfg: Config) -> list[float]:
    """Lines summed by the L3 map filter (matches unmix.map_lines)."""
    lines = cfg.nuclides[name]
    tbl = cfg.line_intensities
    i0 = tbl.get(float(lines[0]), 100.0)
    return [float(lines[0])] + [
        float(e) for e in lines[1:]
        if tbl.get(float(e), 0.0) >= L3_SUM_LINE_FRACTION * i0
        and abs(e - lines[0]) >= 2 * fwhm_kev(lines[0], cfg.fwhm_rel_662, cfg.fwhm_power)
    ]


def nominal_peak_to_total(name: str, map_lines: list[float], cfg: Config) -> float:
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


def _limits(sigma0: float, quantum: float, gamma: float, lt: float, k_sig: float) -> dict:
    """Currie L_C / L_D at 95 %/95 % and at the pipeline sigma."""
    lc95, ld95 = currie_limits(sigma0, quantum, gamma, lt, CURRIE_K_95, CURRIE_K_95)
    lc5, ld5_95 = currie_limits(sigma0, quantum, gamma, lt, k_sig, CURRIE_K_95)
    _, ld5_sym = currie_limits(sigma0, quantum, gamma, lt, k_sig, k_sig)
    return {
        "currie_95": {"k_alpha": CURRIE_K_95, "k_beta": CURRIE_K_95, "lc_cps": lc95, "ld_cps": ld95},
        "pipeline_sigma": {"k_alpha": k_sig, "k_beta_95": CURRIE_K_95, "k_beta_sym": k_sig,
                           "lc_cps": lc5, "ld_cps_95": ld5_95, "ld_cps_sym": ld5_sym},
    }


def _global_limits(e0: float, others, mult, g_diff: np.ndarray, g_var: np.ndarray, c_mean: np.ndarray,
                   nh: int, nc: int, quantum: float, lt: float, k_sig: float, cfg: Config) -> dict:
    """WLS peak-fit limits on the global hot-minus-cold spectrum.

    The H0 variance drops the candidate photopeak but keeps the real scatter continuum of the hot cells.
    """
    sl, X = _fit_design(e0, e0, cfg, 1.0, others, mult)
    cf_g, _, _, _ = _wls_solve(X, g_diff[sl], 1.0 / np.maximum(g_var[sl], 1e-30))
    cont_diff = X[:, -3:] @ cf_g[-3:]
    h_null = np.maximum(c_mean[sl] + cont_diff, 0.0)
    v_null = quantum * np.maximum(h_null / nh + c_mean[sl] / nc,
                                  quantum * (1.0 / nh**2 + 1.0 / nc**2))
    w_inv = 1.0 / np.maximum(v_null, 1e-30)
    xtw = X.T * w_inv
    cov_null = np.linalg.pinv(xtw @ X)
    w_g = (cov_null @ xtw)[0]
    sigma0 = float(np.sqrt(max(float((w_g**2) @ v_null), 0.0)))
    gamma = float(max(float((w_g**2) @ X[:, 0]), 0.0))
    return {"line_kev": e0, "n_hot": nh, "n_cold": nc, "sigma0_cps": sigma0 / lt, "gamma": gamma,
            **_limits(sigma0, quantum / nh, gamma, lt, k_sig),
            "dose_conversion_defensible": "no",
            "mda_h10_uSv_h_currie_95": None,
            "mda_h10_uSv_h_pipeline_95": None,
            "mda_h10_uSv_h_pipeline_sym": None,
            "dose_conversion_note": (
                f"Not defensible for a 1 m point source: global L_D is a mean net cps "
                f"averaged over n_hot = {nh} cells, so a localised source is diluted by its "
                "spatial footprint / n_hot."
            )}


def _cell_limits(name: str, ml: list[float], spec: np.ndarray, cold: np.ndarray, quantum: float,
                 lt: float, k_sig: float, cfg: Config) -> dict:
    """Limits of one L3 map cell (median cold-cell variance of the joint line filter at the calibrated FWHM)."""
    n_ch = spec.shape[-1]
    w_l3 = joint_line_weights(ml, cfg, tuple(NATURAL_LINES.values()) + tuple(cfg.nuclides[name]))[:n_ch]
    cold_vars = quantum * (np.maximum(spec[cold], 0.0) @ (w_l3**2))
    var_cell = float(np.nanmedian(cold_vars)) if cold_vars.size else 0.0
    sigma0 = float(np.sqrt(max(var_cell, 0.0)))
    g_sum = np.zeros(n_ch, dtype=float)
    for e in ml:
        g_e = _gauss_col(E_MID, e, fwhm_kev(e, cfg.fwhm_rel_662, cfg.fwhm_power))
        g_sum += cfg.line_intensities.get(e, 100.0) * g_e
    resp = float(w_l3 @ g_sum)
    g_unit = (g_sum / resp) if resp > 0.0 else np.zeros(n_ch, dtype=float)
    gamma = float(max(float((w_l3**2) @ g_unit), 0.0))
    return {"map_lines_kev": ml, "sigma0_cps": sigma0 / lt, "gamma": gamma,
            **_limits(sigma0, quantum, gamma, lt, k_sig)}


def _dose(name: str, e0: float, ml: list[float], r_site: float | None, cell: dict, cfg: Config) -> dict:
    """Single-cell L_D as H*(10) at 1 m / unshielded surface, where the site calibration supports it."""
    none = {"assumed_peak_to_total": None, "h10_per_net_cps_uSv_h": None, "dose_conversion_defensible": "no",
            "mda_h10_uSv_h_currie_95": None, "mda_h10_uSv_h_pipeline_95": None,
            "mda_h10_uSv_h_pipeline_sym": None}
    if r_site is None or not np.isfinite(r_site) or r_site <= 0.0:
        return {**none, "dose_conversion_note": "No positive site H*(10)/total_cps cells available for dose conversion."}
    if e0 < 250.0:
        return {**none, "dose_conversion_note": (
            f"Not defensible at {e0:g} keV: NaI H*(10)/total_cps is ~7-8x lower than the "
            "~662 keV/natural site median, soil/container attenuation is severe, and "
            "100-150 keV sits inside the higher-energy Compton scatter hump.")}
    if e0 > 2000.0:
        return {**none, "dose_conversion_note": (
            f"Not defensible at {e0:g} keV: far above the ~662 keV/natural site "
            "H*(10)/total_cps calibration regime.")}
    f_peak = nominal_peak_to_total(name, ml, cfg)
    h10_per_net = r_site / f_peak
    if 500.0 <= e0 <= 800.0:
        defensible = "yes"
        note = (f"Defensible for an unshielded surface/1 m source (~25 %): {e0:g} keV matches "
                f"the site H*(10)/total_cps energy regime with field f_peak = {f_peak:.2f}; "
                "not valid for buried or heavily shielded sources.")
    else:
        defensible = "approximate"
        direction = "lower" if e0 < 500.0 else "higher"
        note = (f"Order-of-magnitude only (factor ~2-3): site median H*(10)/total_cps reflects "
                f"~662 keV/natural radiation whereas true H*(10)/total_cps at {e0:g} keV is "
                f"~2x {direction}; assumes an unshielded surface/1 m source with field "
                f"f_peak = {f_peak:.2f} (not valid if buried, shielded, or dose/spectrum-anomalous).")
    ps = cell["pipeline_sigma"]
    return {"assumed_peak_to_total": f_peak, "h10_per_net_cps_uSv_h": h10_per_net,
            "dose_conversion_defensible": defensible,
            "mda_h10_uSv_h_currie_95": cell["currie_95"]["ld_cps"] * h10_per_net,
            "mda_h10_uSv_h_pipeline_95": ps["ld_cps_95"] * h10_per_net,
            "mda_h10_uSv_h_pipeline_sym": ps["ld_cps_sym"] * h10_per_net,
            "dose_conversion_note": note}


def site_h10_per_cps(survey: Survey, valid: np.ndarray, lt: float) -> float | None:
    """Geometric median of H*(10) [uSv/h] per total cps over the valid cells with both positive."""
    h_uSv = survey.h10 * 1e6
    total_cps = survey.spectra.sum(-1, dtype=float) / lt
    ok_r = valid & np.isfinite(h_uSv) & np.isfinite(total_cps) & (h_uSv > 0.0) & (total_cps > 0.0)
    return float(10.0 ** np.median(np.log10(h_uSv[ok_r] / total_cps[ok_r]))) if ok_r.any() else None


def detection_limits(survey: Survey, valid: np.ndarray, hot: np.ndarray, cold: np.ndarray,
                     g_diff: np.ndarray, g_var: np.ndarray, c_mean: np.ndarray,
                     quantum: float, cfg_raw: Config, cfg_cal: Config) -> dict[str, dict]:
    """Currie (1968) L_C and L_D in net cps (Var(N) = quantum * N) for every candidate nuclide."""
    nh, nc = int(hot.sum()), int(cold.sum())
    lt = float(cfg_cal.live_time_s)
    k_sig = float(cfg_cal.significance_sigma)
    r_site = site_h10_per_cps(survey, valid, lt)
    out: dict[str, dict] = {}
    for name, lines in cfg_cal.nuclides.items():
        e0 = float(lines[0])
        others, mult = neighbours(e0, lines, cfg_cal)
        ml = l3_map_lines(name, cfg_cal)
        cell = _cell_limits(name, ml, survey.spectra, cold, quantum, lt, k_sig, cfg_cal)
        out[name] = {
            "quantum": float(quantum),
            "live_time_s": lt,
            "site_h10_per_total_cps_median": r_site,
            "global_hot_minus_cold": _global_limits(e0, others, mult, g_diff, g_var, c_mean, nh, nc,
                                                    quantum, lt, k_sig, cfg_cal),
            "l3_single_cell": {**cell, **_dose(name, e0, ml, r_site, cell, cfg_raw)},
        }
    return out
