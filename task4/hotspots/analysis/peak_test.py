"""Level 2 presence test on one difference spectrum: hot/cold sets, peak-fit criteria, control energies."""
from __future__ import annotations

from dataclasses import replace
import logging

import numpy as np

from ..config import Config
from ..io.survey import CH_WIDTH_KEV, N_CH, Survey
from .spectra import (FIT_HALF_FWHM, NATURAL_LINES, calibrate_fwhm, compton_features, count_quantum, fit_peak,
                      fwhm_kev, net_counts, resolved_neighbours, unresolved_neighbours)

log = logging.getLogger(__name__)

# Largest accepted apparent width of a photopeak, x expected FWHM. Measured on the provided data: Cs-137 0.97,
# Co-60 1.02-1.06; blends (Ir-192, Co-57) ~1.1-1.2; a scattered hump or an edge fits as >= 2.
WIDTH_MAX = 1.5
WIDTH_DCHI2 = 9.0  # ... and only if that broad width is preferred by > 3 sigma
SIDEBAND_CONFIRM_SIGMA = 3.0  # the window test only confirms; the decision is the fit
CONTROL_EXCLUDE_FWHM = 1.5  # controls keep this far from any known line or feature
CONTROL_MIN_KEV = 20.0      # below this the spectrum has its electronic threshold
ECAL_MIN_Z = 10.0           # peaks used for the energy calibration


def diff_var(sh: np.ndarray, sc: np.ndarray, nh: int, nc: int, quantum: float) -> np.ndarray:
    """Variance of mean(hot) - mean(cold) from the hot and cold sums; one event = `quantum` counts."""
    return quantum * np.maximum(sh / nh**2 + sc / nc**2, quantum * (1 / nh**2 + 1 / nc**2))


def hot_minus_cold(spec: np.ndarray, hot: np.ndarray, cold: np.ndarray,
                   quantum: float) -> tuple[np.ndarray, np.ndarray]:
    """Mean(hot) - mean(cold) per point, and its variance per channel."""
    nh, nc = int(hot.sum()), int(cold.sum())
    sh, sc = spec[hot].sum(0, dtype=float), spec[cold].sum(0, dtype=float)
    return sh / nh - sc / nc, diff_var(sh, sc, nh, nc, quantum)


def global_sets(survey: Survey, cfg: Config) -> dict:
    """Global hot/cold sets, hot-minus-cold and cold-mean spectra, and the FWHM-calibrated config."""
    h10 = survey.h10
    spec = survey.spectra
    valid = np.isfinite(h10) & np.isfinite(spec).all(-1)
    hot = valid & (h10 >= np.nanpercentile(h10[valid], cfg.hot_percentile))
    cold = valid & (h10 <= np.nanpercentile(h10[valid], cfg.cold_percentile)) & ~hot
    if not hot.any() or not cold.any():
        # No H10 spread: the global comparison is void, the per-nuclide local sets still run.
        log.warning("H10 has no spread; global hot set = cold set = all points")
        hot, cold = valid.copy(), valid.copy()
    quantum = count_quantum(spec[valid])
    g_diff, g_var = hot_minus_cold(spec, hot, cold, quantum)
    nc = int(cold.sum())
    c_sum = spec[cold].sum(0, dtype=float)
    c_spec = c_sum / nc
    c_var = quantum * np.maximum(c_sum / nc**2, quantum / nc**2)
    cal_rel, cal_pow = calibrate_fwhm(c_spec, c_var, g_diff, g_var, cfg)
    return {"valid": valid, "hot": hot, "cold": cold, "quantum": quantum, "g_diff": g_diff,
            "g_var": g_var, "c_spec": c_spec,
            "cfg_cal": replace(cfg, fwhm_rel_662=cal_rel, fwhm_power=cal_pow)}


def control_energies(cfg: Config) -> np.ndarray:
    """Energies where no peak is expected (0.5 FWHM steps from 60 keV), used to calibrate the peak-fit test.

    With the default candidates nothing below ~1570 keV is free of lines and features, so the low-energy
    candidates rest on the width test, chi2 inflation and their own null calibration instead.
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


def _control_threshold(diff, var, controls: np.ndarray, cfg: Config) -> tuple[float, float, float]:
    """(threshold, largest control z, its energy); threshold = max(significance_sigma, that z)."""
    if controls.size == 0:
        return cfg.significance_sigma, float("nan"), float("nan")
    z = np.array([fit_peak(diff, var, e, cfg).z for e in controls])
    i = int(np.argmax(z))
    return max(cfg.significance_sigma, float(z[i])), float(z[i]), float(controls[i])


def second_line(lines: list[float], intensities: dict[float, float]) -> float | None:
    """Strongest non-main line with >= 5 % intensity, if any."""
    others = [e for e in lines[1:] if intensities.get(float(e), 100.0) >= 5.0]
    return max(others, key=lambda e: intensities.get(float(e), 100.0)) if others else None


def neighbours(e_kev: float, lines: list[float], cfg: Config
               ) -> tuple[tuple[float, ...], tuple[tuple[float, float], ...]]:
    """(resolved_neighbours, unresolved_neighbours) for `e_kev` among `lines`."""
    rest = [o for o in lines if o != e_kev]
    return (resolved_neighbours(e_kev, rest, cfg),
            unresolved_neighbours(e_kev, rest, cfg, cfg.line_intensities))


def evaluate(diff: np.ndarray, var: np.ndarray, lines: list[float], cfg: Config, controls: np.ndarray,
             spatial_control: tuple[float, float, float] | None = None) -> dict:
    """Apply the presence criteria to one difference spectrum."""
    threshold, ctrl_z, ctrl_e = _control_threshold(diff, var, controls, cfg)
    if spatial_control is not None:
        s_thr, s_z, s_e = spatial_control
        if np.isfinite(s_z) and (not np.isfinite(ctrl_z) or s_z > ctrl_z):
            threshold, ctrl_z, ctrl_e = max(threshold, s_thr), s_z, s_e
    main = lines[0]
    others, mult = neighbours(main, lines, cfg)
    out_lines = []
    for e in lines:
        net, sig = net_counts(diff, e, cfg, var=var, exclude=tuple(o for o in lines if o != e))
        out_lines.append({"e": e, "net": float(net), "sigma": float(sig)})
    fit = fit_peak(diff, var, main, cfg, others, mult)
    half_fwhm = 0.5 * fwhm_kev(main, cfg.fwhm_rel_662, cfg.fwhm_power)
    sb_z = out_lines[0]["net"] / out_lines[0]["sigma"]
    second = second_line(lines, cfg.line_intensities)
    if second is None:
        second_ok = True
    else:
        s_others, s_mult = neighbours(second, lines, cfg)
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


def calibrate_energy(diff: np.ndarray, var: np.ndarray, lines, cfg: Config
                     ) -> tuple[tuple[float, float], ...]:
    """Measured peak shifts ((energy, observed - table keV), ...) for `spectra.observed_energy`.

    From strong (z >= ECAL_MIN_Z), well-centred, single photopeaks; empty (identity) without any.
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
    return tuple((float(e), float(c - e)) for e, c in pts)
