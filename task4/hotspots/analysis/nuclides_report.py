"""Level 2 outputs: the summary-spectrum figure and the Markdown verdict table with the method notes."""
from __future__ import annotations

from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
from matplotlib.transforms import blended_transform_factory  # noqa: E402

from ..config import Config  # noqa: E402
from .local_scan import NULL_CALIBRATION_TRIALS  # noqa: E402
from .peak_test import SIDEBAND_CONFIRM_SIGMA, WIDTH_DCHI2, WIDTH_MAX  # noqa: E402
from .spectra import CURRIE_K_95, E_MID, NATURAL_LINES, fwhm_kev, peak_window, side_windows  # noqa: E402




def plot_summary(total, hot_mean, cold_mean, diff, results, cfg: Config, path: Path) -> None:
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


def verdict_markdown(results: dict, natural: dict, cfg: Config, n_hot: int, n_cold: int,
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
