"""Level 2: which candidate nuclides are present (hot-minus-cold spectra + peak tests)."""
from __future__ import annotations

import json
import logging
from pathlib import Path

import numpy as np

from ..config import Config
from ..io.survey import Survey
from .detection_limits import detection_limits
from .local_scan import (LineMap, Templates, _smooth_snr, confirmed_templates, leaking_sources, line_maps,
                         local_hot, local_set, null_candidate_stats, null_scan, strip_diff, strip_map)
from .nuclides_report import plot_summary, verdict_markdown
from .peak_test import calibrate_energy, control_energies, evaluate, global_sets, hot_minus_cold, neighbours
from .spectra import fit_peak, net_counts, peak_amplitude_and_var

log = logging.getLogger(__name__)

NATURAL_CHECK = {"K-40 1461": 1460.8, "Tl-208 2614": 2614.5}


def response_calibration(survey: Survey, cfg: Config, verdicts: dict
                         ) -> tuple[Config, tuple[tuple[float, float], ...]]:
    """Calibrated FWHM config and the energy calibration from present nuclides' lines (shared with Level 3)."""
    gs = global_sets(survey, cfg)
    cfg_cal = gs["cfg_cal"]
    lines = [e for n, ls in cfg_cal.nuclides.items() if verdicts.get(n, {}).get("present")
             for e in ls]
    return cfg_cal, calibrate_energy(gs["g_diff"], gs["g_var"], lines, cfg_cal)


def _spatial_control(spec, controls: np.ndarray, valid, cold, grid, sigma_cells, radius_m, quantum: float,
                     templates: Templates, maps: dict[str, LineMap], cfg: Config
                     ) -> tuple[float, float, float] | None:
    """(threshold, z, energy) of the largest local peak-fit z at the peak-free control energies."""
    if controls.size == 0:
        return None
    czs = []
    for ec in controls:
        ca, cv = peak_amplitude_and_var(spec, float(ec), cfg, quantum)
        target = LineMap(ca, cv, float(np.nanmedian(ca[cold])))
        csrc = leaking_sources(None, float(ec), (), (), templates, cfg)
        cnet, cvar, _ = strip_map(float(ec), (), (), target, csrc, templates, maps, cfg)
        _, _, csnr = _smooth_snr(cnet, cvar, valid, sigma_cells)
        cloc = local_hot(csnr, valid, grid, radius_m)
        cloc_cold = cold & ~cloc
        if cloc.any() and cloc_cold.any():
            cd, cvr = hot_minus_cold(spec, cloc, cloc_cold, quantum)
            cd, cvr = strip_diff(cd, cvr, csrc, templates, cfg)
            czs.append(fit_peak(cd, cvr, float(ec), cfg).z)
        else:
            czs.append(0.0)
    ci = int(np.argmax(czs))
    return max(cfg.significance_sigma, float(czs[ci])), float(czs[ci]), float(controls[ci])


def _local_eval(name: str, lines, spec, valid, cold, grid, sigma_cells, radius_m, quantum: float,
                controls: np.ndarray, spatial_ctrl, templates: Templates, maps: dict[str, LineMap], cfg: Config
                ) -> tuple[tuple[dict, int] | None, dict | None]:
    """Presence test on the local hot set of `name`, its threshold raised to the null-scan maximum."""
    others, mult = neighbours(lines[0], lines, cfg)
    src = leaking_sources(name, lines[0], others, mult, templates, cfg)
    net, nvar, k_strip = strip_map(lines[0], others, mult, maps[name], src, templates, maps, cfg)
    loc, loc_cold = local_set(net, nvar, valid, cold, grid, sigma_cells, radius_m)
    if not (loc.any() and loc_cold.any()):
        return None, None
    l_diff, l_var = hot_minus_cold(spec, loc, loc_cold, quantum)
    l_diff, l_var = strip_diff(l_diff, l_var, src, templates, cfg)
    ns = null_scan(spec, lines[0], others, mult, src, k_strip, templates, maps, cold, valid, sigma_cells,
                   quantum, cfg)
    stats = null_candidate_stats(spec, ns, cold, valid, grid, sigma_cells, radius_m, quantum, templates, maps,
                                 cfg)
    null_z = stats["max_z"]
    cand_ctrl = spatial_ctrl
    if cand_ctrl is None or null_z > cand_ctrl[1]:
        cand_ctrl = (max(cfg.significance_sigma, null_z), null_z, float(lines[0]))
    loc_ev = evaluate(l_diff, l_var, lines, cfg, controls, spatial_control=cand_ctrl)
    zs_arr = stats["zs"]
    fp_cal = int(np.sum(zs_arr >= loc_ev["threshold"])) if zs_arr.size else 0
    null_info = {
        "n_trials": stats["n_trials"],
        "median_z": stats["median_z"],
        "p95_z": stats["p95_z"],
        "p99_z": stats["p99_z"],
        "max_z": stats["max_z"],
        "fp_count_nominal": stats["fp_count_nominal"],
        "fp_rate_nominal": stats["fp_rate_nominal"],
        "calibrated_threshold": float(loc_ev["threshold"]),
        "fp_count_calibrated": fp_cal,
        "fp_rate_calibrated": float(fp_cal / stats["n_trials"]) if stats["n_trials"] else 0.0,
    }
    return (loc_ev, int(loc.sum())), null_info


def _verdict(name: str, sets: dict, null_info: dict | None, limits: dict, cfg: Config) -> dict:
    """Result entry: the most significant passing hot set decides (or the global one), unless forced."""
    passing = [k for k, (ev, _) in sets.items() if ev["passes"]]
    best = max(passing, key=lambda k: sets[k][0]["significance"]) if passing else "global"
    ev = sets[best][0]
    forced = name in cfg.force
    return {
        "present": bool(cfg.force[name]) if forced else bool(passing),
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
        "detection_limits": limits,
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


def run_l2(survey: Survey, cfg: Config) -> dict[str, dict]:
    """Decide presence of each candidate nuclide; write PNG, Markdown and JSON."""
    spec = survey.spectra
    gs = global_sets(survey, cfg)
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

    global_eval = {name: evaluate(g_diff, g_var, lines, cfg_cal, controls)
                   for name, lines in cfg_cal.nuclides.items()}
    g_present = [name for name, ev in global_eval.items() if ev["passes"]]
    maps = line_maps(spec, cold, quantum, cfg_cal)
    # Only globally confirmed nuclides are stripped, so a weak local-only result never cascades.
    templates = confirmed_templates(spec, maps, g_present, valid, cold, sigma_cells, quantum)
    spatial_ctrl = _spatial_control(spec, controls, valid, cold, g, sigma_cells, radius_m, quantum,
                                    templates, maps, cfg_cal)
    limits = detection_limits(survey, valid, hot, cold, g_diff, g_var, c_spec, quantum, cfg, cfg_cal)

    results: dict[str, dict] = {}
    for name, lines in cfg_cal.nuclides.items():
        sets = {"global": (global_eval[name], int(hot.sum()))}
        local, null_info = _local_eval(name, lines, spec, valid, cold, g, sigma_cells, radius_m, quantum,
                                       controls, spatial_ctrl, templates, maps, cfg_cal)
        if local is not None:
            sets["local"] = local
        results[name] = _verdict(name, sets, null_info, limits[name], cfg_cal)

    natural = {}
    for label, e in NATURAL_CHECK.items():
        net, sig = net_counts(g_diff, e, cfg_cal, var=g_var)
        natural[label] = {"e": e, "sideband_sigma": float(net / sig),
                          "fit_sigma": float(fit_peak(g_diff, g_var, e, cfg_cal).z)}

    out = Path(cfg.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    (out / "nuclides.json").write_text(json.dumps(results, indent=2))
    (out / "nuclides.md").write_text(
        verdict_markdown(results, natural, cfg_cal, int(hot.sum()), int(cold.sum()), controls, quantum))
    plot_summary(spec[valid].sum(0, dtype=float), spec[hot].mean(0), spec[cold].mean(0),
                 g_diff, results, cfg_cal, out / "summary_spectrum.png")
    return results
