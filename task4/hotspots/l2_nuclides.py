"""Level 2: which candidate nuclides are present.

The verdict is the spatial window test of `windows.analyse` (stripping from the highest
energy down, 3x3 significance in every window of the nuclide at the same point). This module
adds what the notebook shows around it: the hot-minus-cold spectrum, a Gaussian fit of the
strongest present line as a calibration and resolution check, the automatic peak search
(zero-area Gaussian filter) and the labelled summary spectrum. Writes `nuclides.json`,
`nuclides.md` and `summary_spectrum.png`.
"""
from __future__ import annotations

import json
import logging
import math
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
from scipy.optimize import curve_fit  # noqa: E402
from scipy.signal import find_peaks  # noqa: E402
from scipy.stats import norm  # noqa: E402

from .config import Config, DEFAULT_LINE_INTENSITY  # noqa: E402
from .io import Survey  # noqa: E402
from .windows import FWHM_PER_SIGMA, WindowAnalysis, analyse, net_window, sigma_kev  # noqa: E402

log = logging.getLogger(__name__)

# Re-exported NNDC defaults; runtime lookups use cfg.line_intensities.
LINE_INTENSITY: dict[float, float] = DEFAULT_LINE_INTENSITY
# Natural lines used to label the summary spectrum (not reported, as the assignment allows).
NATURAL: dict[str, list[float]] = {"Pb-214": [351.9], "Tl-208": [583.2, 2614.5],
                                   "Bi-214": [609.3, 1120.3, 1764.5], "Ac-228": [911.2],
                                   "K-40": [1460.8]}
PB_XRAY_KEV = 80.0        # Pb K x-rays 75-85 keV from shielding and surroundings
PEAK_SEARCH_Z = 50.0      # summary-spectrum peak search threshold (z of the zero-area filter)
PEAK_SEARCH_MIN_KEV = 50.0


def compton_edge(e: float) -> float:
    return e - e / (1 + 2 * e / 511.0)


def window_label(energies: list[float]) -> str:
    return "/".join(f"{e:g}" for e in energies)


def hot_cold(survey: Survey, wa: WindowAnalysis, cfg: Config) -> tuple[np.ndarray, np.ndarray]:
    """Mean hot minus mean cold spectrum [cps per channel] and its variance."""
    spec = np.where(wa.valid[..., None], survey.spectra.astype(float), 0.0)
    s_hot, s_cold = spec[wa.hot].sum(0), spec[wa.cold].sum(0)
    t_hot = wa.hot.sum() * cfg.live_time_s
    t_cold = wa.cold.sum() * cfg.live_time_s
    return s_hot / t_hot - s_cold / t_cold, wa.quantum * (s_hot / t_hot ** 2 + s_cold / t_cold ** 2)


def fit_line(e_mid: np.ndarray, diff: np.ndarray, var: np.ndarray, e0: float,
             cfg: Config) -> dict | None:
    """Gaussian + linear background fit of the hot-minus-cold peak at e0 (+- 5 sigma)."""
    s0 = sigma_kev(e0, cfg)
    m = (e_mid > e0 - 5 * s0) & (e_mid < e0 + 5 * s0)

    def gauss_lin(e, a, mu, s, b0, b1):
        return a * np.exp(-0.5 * ((e - mu) / s) ** 2) + b0 + b1 * (e - e0)

    try:
        p, cov = curve_fit(gauss_lin, e_mid[m], diff[m], p0=[diff[m].max(), e0, s0, 0, 0],
                           sigma=np.sqrt(np.maximum(var[m], 1e-30)))
    except (RuntimeError, ValueError):
        return None
    fwhm = FWHM_PER_SIGMA * abs(p[2])
    delta = (p[1] - e0) / s0
    return {"line_kev": e0, "centroid_kev": float(p[1]), "centroid_err_kev": float(math.sqrt(cov[1, 1])),
            "fwhm_kev": float(fwhm), "fwhm_rel": float(fwhm / p[1]),
            "model_sigma_kev": float(s0), "shift_sigma": float(delta),
            "window_fraction": float(norm.cdf(cfg.peak_k_sigma - delta) - norm.cdf(-cfg.peak_k_sigma - delta))}


def peak_search(e_mid: np.ndarray, total: np.ndarray, quantum: float, cfg: Config) -> np.ndarray:
    """Energies of peaks in the summary spectrum: zero-area Gaussian filter z > PEAK_SEARCH_Z.

    Kernel = Gaussian of the detector sigma minus its mean, so flat and linear continuum give 0.
    """
    var = quantum * total
    z = np.zeros_like(e_mid)
    for i, e in enumerate(e_mid):
        if e < 40:
            continue
        s = sigma_kev(e, cfg)
        m = np.abs(e_mid - e) < 3 * s
        k = np.exp(-0.5 * ((e_mid[m] - e) / s) ** 2)
        k -= k.mean()
        den = np.sqrt((k ** 2 * var[m]).sum())
        z[i] = (k * total[m]).sum() / den if den > 0 else 0.0
    ch_kev = float(e_mid[1] - e_mid[0])
    fwhm662 = FWHM_PER_SIGMA * sigma_kev(662.0, cfg)
    pk, _ = find_peaks(z, height=PEAK_SEARCH_Z, distance=max(1, int(fwhm662 / ch_kev)))
    return pk[e_mid[pk] > PEAK_SEARCH_MIN_KEV]


def _label(e: float, pool: list[tuple[str, float]], cfg: Config) -> str:
    fw = FWHM_PER_SIGMA * sigma_kev(e, cfg)
    best = sorted((abs(le - e), f"{n} {le:.0f}") for n, le in pool if abs(le - e) < fw)
    return best[0][1] if best else "?"


def _where(wa: WindowAnalysis, survey: Survey, nuc: str) -> dict:
    iy, ix = wa.verdict[nuc]["index"]
    g = survey.grid
    return {"index": [iy, ix], "e": float(g.xs[ix]), "n": float(g.ys[iy]),
            "dx_m": float(ix * g.dx), "dy_m": float(iy * g.dy)}


def run_l2(survey: Survey, cfg: Config, wa: WindowAnalysis | None = None) -> dict[str, dict]:
    """Decide presence of each candidate nuclide; write PNG, Markdown and JSON."""
    wa = wa or analyse(survey, cfg)
    e_mid = survey.e_mid
    diff, dvar = hot_cold(survey, wa, cfg)
    if wa.quantum != 1.0:
        log.info("counts are multiples of %g: variance = %g x counts", wa.quantum, wa.quantum)

    results: dict[str, dict] = {}
    for nuc, wins in wa.windows.items():
        v = wa.verdict[nuc]
        results[nuc] = {
            "present": v["present"], "forced": v["forced"],
            "significance": v["z"], "threshold": float(cfg.significance_sigma),
            "windows_kev": wins, "z_windows": v["z_windows"],
            "location": _where(wa, survey, nuc),
            "stripped": {window_label(wins[k]): {j: a for (n, kk, j), a in wa.alpha.items()
                                                 if n == nuc and kk == k}
                         for k in range(len(wins))},
            "hot_cold_window_z": [float(n / math.sqrt(s)) if s > 0 else 0.0
                                  for n, s in (net_window(diff, dvar, w, e_mid, cfg) for w in wins)],
        }

    strongest = max(wa.present, key=lambda n: wa.verdict[n]["z"], default=None)
    calib = None
    if strongest is not None:
        main = max(cfg.nuclides[strongest], key=lambda e: cfg.line_intensities.get(float(e), 0.0))
        calib = fit_line(e_mid, diff, dvar, float(main), cfg)

    out = Path(cfg.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    (out / "nuclides.json").write_text(json.dumps(
        {**results, "_method": {"calibration_check": calib, "count_quantum": wa.quantum,
                                "bg_reference_points": int(wa.bg_ref.sum()),
                                "hot_points": int(wa.hot.sum()), "cold_points": int(wa.cold.sum())}},
        indent=2))
    n_valid = int(wa.valid.sum())
    (out / "nuclides.md").write_text(_markdown(results, wa, survey, cfg, calib, n_valid))
    total = np.where(wa.valid[..., None], survey.spectra.astype(float), 0.0).sum((0, 1))
    _plot(e_mid, total, diff, wa, cfg, n_valid, out / "summary_spectrum.png")
    return results


def _plot(e_mid, total, diff, wa: WindowAnalysis, cfg: Config, n_valid: int, path: Path) -> None:
    present = wa.present
    pool = [(n, e) for n, es in NATURAL.items() for e in es] + \
           [(n, e) for n in present for e in cfg.nuclides[n]] + \
           [(f"{n} Compton edge", compton_edge(max(w))) for n in present for w in wa.windows[n] if max(w) > 300] + \
           [(f"{n} backscatter", max(w) - compton_edge(max(w))) for n in present for w in wa.windows[n] if max(w) > 300] + \
           [("Pb x-rays", PB_XRAY_KEV)]
    pk = peak_search(e_mid, total, wa.quantum, cfg)
    fig, axs = plt.subplots(2, 1, figsize=(13, 8.5), sharex=True)
    axs[0].semilogy(e_mid, total, color="0.2", lw=0.9)
    for i in pk:
        lab = _label(float(e_mid[i]), pool, cfg)
        own = lab.split(" ")[0] in present and "edge" not in lab and "back" not in lab
        axs[0].annotate(lab, (e_mid[i], total[i]), xytext=(0, 12), textcoords="offset points",
                        rotation=90, fontsize=8, ha="center", va="bottom",
                        color="tab:red" if own else "0.35")
    axs[0].set_ylabel("counts / channel")
    axs[0].set_title(f"Summary spectrum, all {n_valid} points summed "
                     f"({n_valid * cfg.live_time_s / 3600:.0f} h of measurement)")
    axs[1].plot(e_mid, diff, color="tab:purple", lw=0.9)
    axs[1].set_yscale("symlog", linthresh=1e-3)
    axs[1].axhline(0, color="0.5", lw=0.7)
    axs[1].set_ylabel("hot - cold [cps / channel]")
    axs[1].set_xlabel("energy [keV]")
    axs[1].set_title(f"Mean of hot points (H10 >= P{cfg.hot_percentile:g}) minus cold points "
                     f"(H10 <= P{cfg.cold_percentile:g})")
    for a in axs:
        for n, es in NATURAL.items():
            for e in es:
                a.axvline(e, color="0.6", lw=0.6, ls=":", alpha=0.7)
        for n, es in cfg.nuclides.items():
            for e in es:
                a.axvline(e, color="tab:red" if n in present else "tab:blue", lw=0.8,
                          ls="-" if n in present else ":", alpha=0.7)
        a.set_xlim(0, float(e_mid[-1] + (e_mid[1] - e_mid[0]) / 2))
    for n, wins in wa.windows.items():
        axs[1].text(wins[0][0], 0.97, n + ("" if n in present else " (absent)"),
                    transform=axs[1].get_xaxis_transform(), rotation=90, fontsize=8,
                    color="tab:red" if n in present else "tab:blue", ha="right", va="top")
    fig.tight_layout()
    fig.savefig(path, dpi=150)
    plt.close(fig)


def _markdown(results: dict, wa: WindowAnalysis, survey: Survey, cfg: Config,
              calib: dict | None, n_valid: int) -> str:
    g = survey.grid
    md = ["# Nuclides present in the survey", "",
          f"{n_valid} points, {cfg.live_time_s:g} s each, grid {len(g.xs)} x {len(g.ys)}, step {g.dx:g} m.", "",
          "| Nuclide | Verdict | max z (3x3, weakest window) | z per window | Where (m from SW corner) |",
          "|---|---|---|---|---|"]
    for nuc, r in results.items():
        loc = r["location"]
        verdict = ("present" if r["present"] else "not present") + (" (forced)" if r["forced"] else "")
        md.append(f"| {nuc} | **{verdict}** | {r['significance']:.1f} | "
                  f"{', '.join(f'{z:.1f}' for z in r['z_windows'])} | "
                  f"{'(%g, %g)' % (loc['dx_m'], loc['dy_m']) if r['present'] else '-'} |")
    cal_s = ""
    if calib:
        cal_s = (f" Checked on the {calib['line_kev']:g} keV peak: centroid {calib['centroid_kev']:.1f} keV, "
                 f"FWHM {calib['fwhm_rel'] * 100:.1f} %; the windows keep {calib['window_fraction'] * 100:.1f} % "
                 "of the peak.")
    bonf = norm.isf(0.05 / max(n_valid, 1))
    md += ["", "## How we decided", "",
           f"1. Summary spectrum (sum of all points) and mean hot (H10 >= P{cfg.hot_percentile:g}) minus cold "
           f"(H10 <= P{cfg.cold_percentile:g}) spectrum, see `summary_spectrum.png`. Natural background "
           "cancels in the difference.",
           f"2. Energy windows mu +- {cfg.peak_k_sigma:g} sigma, sigma from {cfg.fwhm_rel_662 * 100:g} % FWHM at "
           f"662 keV scaled with E^{cfg.fwhm_power:g}.{cal_s} Lines whose windows overlap share one window. "
           f"Linear continuum from side bands ({cfg.side_gap_sigma:g} sigma gap, {cfg.side_width_sigma:g} sigma wide).",
           "3. A plain window test on the hot-minus-cold spectrum is not enough near a strong source: the "
           "curved continuum (Compton edge, scattered photons) makes positive and negative \"peaks\" in windows "
           "of absent nuclides (column `hot_cold_window_z` in nuclides.json).",
           "4. Verdict: per-point net counts, natural background removed by the median of the cleanest "
           f"{cfg.bg_percentile:g} % points (lowest H10), then stripping of already found nuclides from the "
           "highest energy down. Stripping ratios = least squares of the fast spatial part (value minus "
           f"{cfg.strip_highpass_m:g} m median) over the {cfg.strip_pure_n} brightest points of the stronger "
           "nuclide, so the slow field of other, far sources does not enter the ratio. "
           f"Present = 3x3-summed significance > {cfg.significance_sigma:g} in every window of the nuclide at "
           f"the same place (Bonferroni limit for {n_valid} points is {bonf:.1f}).",
           f"5. Counts are all multiples of {wa.quantum:g}; the variance is {wa.quantum:g} x N.", "",
           "Stripping ratios:", ""]
    for nuc, r in results.items():
        parts = [f"{w} keV <- {j}: {a:.4f}" for w, d in r["stripped"].items() for j, a in d.items()]
        md.append(f"- {nuc}: {'; '.join(parts) if parts else 'none (nothing stronger found before it)'}")
    md += ["", "## Limits", "",
           "- An absent-declared nuclide sitting exactly on top of a present source would be partly absorbed "
           "into the stripping ratio (measured at the brightest points of that source).",
           "- One constant ratio cannot follow the change of the scattered fraction with distance, so small "
           "rings of residual stay around strong sources; the rule \"every window at the same point\" keeps "
           "them from becoming a false detection.",
           "- Natural lines (K-40, U and Th series) are not evaluated, as the assignment allows.", ""]
    return "\n".join(md)
