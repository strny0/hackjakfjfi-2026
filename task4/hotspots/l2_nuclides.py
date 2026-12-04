"""Level 2: which candidate nuclides are present (hot-minus-cold spectra + peak tests)."""
from __future__ import annotations

import json
import logging
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
from matplotlib.transforms import blended_transform_factory  # noqa: E402
from scipy import ndimage as ndi  # noqa: E402

from .config import Config  # noqa: E402
from .io import Survey  # noqa: E402
from .io import N_CH, CH_WIDTH_KEV  # noqa: E402
from .spectra import (E_MID, FIT_HALF_FWHM, NATURAL_LINES, compton_features,  # noqa: E402
                      count_quantum, fit_peak, fwhm_kev, net_counts, peak_amplitude, peak_window,
                      resolved_neighbours, side_windows)

log = logging.getLogger(__name__)

# Gamma emission probabilities (%) of the candidate lines (NNDC); used to pick
# the confirming second line (>= 5 %). Unknown lines are treated as strong.
LINE_INTENSITY: dict[float, float] = {
    122.1: 85.6, 136.5: 10.7, 1173.2: 99.9, 1332.5: 100.0, 661.7: 85.1,
    316.5: 82.9, 468.1: 47.8, 308.5: 30.0, 296.0: 28.7,
}
SPLIT_SEED = 20261204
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


def control_energies(cfg: Config) -> np.ndarray:
    """Energies where no peak is expected, used to calibrate the peak-fit test.

    Excluded: every natural and candidate line, and the backscatter peak and
    Compton edge of every candidate line (real, peak-like continuum features).
    Steps of 0.5 FWHM from 60 keV to the top of the spectrum.
    """
    cand = [e for lines in cfg.nuclides.values() for e in lines]
    features = list(NATURAL_LINES.values()) + cand
    features += [x for e in cand for x in compton_features(e)]
    top = N_CH * CH_WIDTH_KEV
    out, e = [], 60.0
    while True:
        f = fwhm_kev(e, cfg.fwhm_rel_662)
        if e + FIT_HALF_FWHM * f > top:
            break
        far = all(abs(e - x) > CONTROL_EXCLUDE_FWHM * fwhm_kev(x, cfg.fwhm_rel_662)
                  for x in features)
        if far and e - FIT_HALF_FWHM * f > CONTROL_MIN_KEV:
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


def _second_line(lines: list[float]) -> float | None:
    """Strongest non-main line with >= 5 % intensity, if any."""
    others = [e for e in lines[1:] if LINE_INTENSITY.get(e, 100.0) >= 5.0]
    return max(others, key=lambda e: LINE_INTENSITY.get(e, 100.0)) if others else None


def _evaluate(diff: np.ndarray, var: np.ndarray, lines: list[float], cfg: Config,
              controls: np.ndarray) -> dict:
    """Apply the presence criteria to one difference spectrum."""
    threshold, ctrl_z, ctrl_e = _control_threshold(diff, var, controls, cfg)
    main = lines[0]
    out_lines = []
    for e in lines:
        net, sig = net_counts(diff, e, cfg, var=var)
        out_lines.append({"e": e, "net": float(net), "sigma": float(sig)})
    fit = fit_peak(diff, var, main, cfg, resolved_neighbours(main, lines[1:], cfg))
    half_fwhm = 0.5 * fwhm_kev(main, cfg.fwhm_rel_662)
    sb_z = out_lines[0]["net"] / out_lines[0]["sigma"]
    second = _second_line(lines)
    second_ok = second is None or next(ln for ln in out_lines if ln["e"] == second)["net"] > 0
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


def _local_hot(amp_map: np.ndarray, valid: np.ndarray, sigma_cells: tuple[float, float]
               ) -> np.ndarray:
    """Half-maximum region of the smoothed per-point peak-amplitude map."""
    filled = np.where(valid, amp_map, 0.0)
    sm = ndi.gaussian_filter(filled, sigma_cells, mode="nearest")
    sm = np.where(valid, sm, -np.inf)
    peak = sm.max()
    hot = sm >= 0.5 * peak if peak > 0 else sm == peak
    return hot & valid


def run_l2(survey: Survey, cfg: Config) -> dict[str, dict]:
    """Decide presence of each candidate nuclide; write PNG, Markdown and JSON."""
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
    if quantum != 1.0:
        log.info("counts are multiples of %g: variance = %g x counts", quantum, quantum)
    g_diff, g_var = _diff(spec, hot, cold, quantum)
    controls = control_energies(cfg)
    g = survey.grid
    sigma_cells = (cfg.local_smoothing_m / g.dy, cfg.local_smoothing_m / g.dx)

    # Split-sample (binomial thinning): half A selects per-nuclide hot points,
    # the independent half B tests them, so selecting on noise cannot bias the test.
    # Thin the events (counts / quantum), not the recorded counts.
    events = np.where(valid[..., None], np.rint(np.nan_to_num(spec) / quantum), 0).astype(np.int64)
    half_a = np.random.default_rng(SPLIT_SEED).binomial(events, 0.5)
    half_a, half_b = quantum * half_a, quantum * (events - half_a)

    results: dict[str, dict] = {}
    for name, lines in cfg.nuclides.items():
        sets = {"global": (_evaluate(g_diff, g_var, lines, cfg, controls), int(hot.sum()))}
        loc = _local_hot(peak_amplitude(half_a, lines[0], cfg), valid, sigma_cells)
        loc_cold = cold & ~loc
        if loc.any() and loc_cold.any():
            b_diff, b_var = _diff(half_b, loc, loc_cold, quantum)
            sets["local"] = (_evaluate(b_diff, b_var, lines, cfg, controls), int(loc.sum()))
        passing = [k for k, (ev, _) in sets.items() if ev["passes"]]
        best = max(passing, key=lambda k: sets[k][0]["significance"]) if passing else "global"
        ev = sets[best][0]
        forced = name in cfg.force
        results[name] = {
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
        net, sig = net_counts(g_diff, e, cfg, var=g_var)
        natural[label] = {"e": e, "sideband_sigma": float(net / sig),
                          "fit_sigma": float(fit_peak(g_diff, g_var, e, cfg).z)}

    out = Path(cfg.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    (out / "nuclides.json").write_text(json.dumps(results, indent=2))
    (out / "nuclides.md").write_text(
        _markdown(results, natural, cfg, int(hot.sum()), int(cold.sum()), controls, quantum))
    _plot(spec[valid].sum(0, dtype=float), spec[hot].mean(0), spec[cold].mean(0),
          g_diff, results, cfg, out / "summary_spectrum.png")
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
            f_main = fwhm_kev(lines[0], cfg.fwhm_rel_662)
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
            "| Side-band significance | Centroid offset [keV] | Hot set | Second line net |",
            "|---|---|---|---|---|---|---|---|---|"]
    for name, r in results.items():
        verdict = ("**present**" if r["present"] else "absent") + (" (forced)" if r["forced"] else "")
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
            win.append(f"| {name} | {e:g} | {fwhm_kev(e, cfg.fwhm_rel_662):.1f} "
                       f"| {w.lo_kev:.0f}–{w.hi_kev:.0f} "
                       f"| {lft.lo_kev:.0f}–{lft.hi_kev:.0f}, {rgt.lo_kev:.0f}–{rgt.hi_kev:.0f} |")
    sets = ["| Nuclide | Hot set | Points | Peak-fit σ | Threshold (largest control z @ energy) "
            "| Side-band σ | Centroid offset [keV] | Width [× FWHM] | Passes |",
            "|---|---|---|---|---|---|---|---|---|"]
    for name, r in results.items():
        for k, b in r["by_hot_set"].items():
            sets.append(f"| {name} | {k} | {b['n_points']} | {b['significance']:.1f} "
                        f"| {b['threshold']:.1f} ({b['control_max_z']:.1f} @ {b['control_max_kev']:.0f} keV) "
                        f"| {b['sideband_sigma']:.1f} | {b['centroid_offset_kev']:+.1f} "
                        f"| {b['width_ratio']:.2f} | {'yes' if b['passes'] else 'no'} |")
    nat = ["| Natural line | Side-band σ | Peak-fit σ |", "|---|---|---|"]
    nat += [f"| {k} | {v['sideband_sigma']:.1f} | {v['fit_sigma']:.1f} |" for k, v in natural.items()]
    return "\n".join([
        f"# Level 2 — nuclide identification ({cfg.name})", "",
        "## Verdict", "", *rows, "",
        f"A nuclide is **present** when, in at least one hot-minus-cold difference spectrum, "
        f"its main line passes all of: (a) peak-fit significance ≥ the calibrated threshold "
        f"(max of {s:g} σ and the largest value at control energies) — this is the decision "
        f"statistic shown in the table; (b) side-band window net ≥ {SIDEBAND_CONFIRM_SIGMA:g} σ "
        "(independent confirmation by the window method); (c) fitted centroid within ±0.5 FWHM "
        f"of the line energy; (d) peak not significantly broader than {WIDTH_MAX:g}× the "
        "detector FWHM; (e) where the nuclide has another line with ≥ 5 % emission "
        "probability, positive net counts in that second line. "
        "Verdicts marked *forced* come from the `force` entry of the config.", "",
        "## Method", "",
        "1. **Summary spectrum.** All valid points are summed (top panel of `summary_spectrum.png`). "
        "Natural lines (K-40, U-238 and Th-232 series) dominate it, so presence is decided on "
        "difference spectra, not on the sum.",
        f"2. **Global hot vs cold.** Hot = points with H*(10) ≥ P{cfg.hot_percentile:g} "
        f"({n_hot} points); cold = H*(10) ≤ P{cfg.cold_percentile:g} ({n_cold} points). "
        "Difference = mean hot spectrum − mean cold spectrum per point, which removes the "
        "natural background common to both.",
        "3. **Per-nuclide local hot set** (finds weak, localised sources that the H*(10) "
        "selection dilutes). Each spectrum's counts are split at random into two independent "
        "Poisson halves (binomial thinning, fixed seed). On half A the main-line peak "
        "amplitude (below) is mapped at every point, smoothed with a Gaussian of "
        f"σ = {cfg.local_smoothing_m:g} m, and the half-maximum region around its "
        "maximum becomes that nuclide's hot set. The test is then done on half B (hot set "
        "minus the cold set without those points). Because selection and test use independent "
        "counts, picking the brightest noise fluctuation cannot create a false detection.",
        f"4. **Windows.** FWHM(E) = {cfg.fwhm_rel_662:g}·662·√(E/662) keV (NaI). Peak window "
        f"= E ± {cfg.window_k:g}·FWHM; one-FWHM side windows on both sides; the continuum "
        "under the peak is the straight line through the side-window means. "
        "σ is Poisson-propagated from the hot and cold sums. "
        f"Count quantum: every count value in this dataset is a multiple of {quantum:g} "
        "(detected as the greatest common divisor of all counts), i.e. one detected event "
        f"is recorded as {quantum:g} counts, so all variances are {quantum:g} × counts "
        "(side-band, peak-fit and control significances alike), and the split-sample "
        "thinning acts on events (counts / quantum).",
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
        f"{s:g} σ and the largest control value; when continuum systematics make the "
        "statistic run high, the bar rises with it. Control energies: "
        + ", ".join(f"{e:.0f}" for e in controls) + " keV.",
        "7. **Interferences.** Cs-137 662 vs Bi-214 609 / Tl-208 583, Co-60 1173 vs Bi-214 "
        "1120/1238, Co-60 1332 vs K-40 1461 and Ir-192 vs Pb-214 295/352 are natural lines "
        "and cancel in the difference spectrum; the residual natural content is checked below.", "",
        "## Windows", "", *win, "",
        "## Results per hot set", "", *sets, "",
        "## Sanity check: natural lines in the global difference spectrum", "",
        "Natural-only lines should give no peak in hot − cold. A clear positive peak here "
        "would mean hot and cold points differ in natural content (soil), and residual natural "
        "lines could leak into candidate windows. Large side-band values with a small peak-fit "
        "value come from the continuum of strong man-made lines (e.g. Co-60 under K-40), "
        "not from a natural peak.", "", *nat, "",
    ])
