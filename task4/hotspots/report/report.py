"""One-page deterministic jury summary written to `<out_dir>/REPORT.md`."""
from __future__ import annotations

from collections import Counter
import math
from pathlib import Path

from shapely.geometry import Point, Polygon
import numpy as np

from ..config import Config
from ..io.survey import Survey
from ..io.n42 import cold_background_mask
from ..analysis.spectra import count_quantum

DAYS_PER_YEAR = 365.25  # Julian year (NNDC/DDEP convention)

# Physical radioactive half-lives in years (source: NNDC ENSDF / DDEP evaluated nuclear data:
# Cs-137 30.08 y, Co-60 5.271 y, Co-57 271.7 d, Ir-192 73.83 d).
NUCLIDE_HALF_LIFE_Y: dict[str, float] = {
    "Cs-137": 30.08,
    "Co-60": 5.271,
    "Co-57": 271.7 / DAYS_PER_YEAR,
    "Ir-192": 73.83 / DAYS_PER_YEAR,
}
DECAY_HORIZONS_Y: tuple[float, ...] = (1.0, 5.0, 30.0)


def estimate_background_h10_uSv_h(survey: Survey, cfg: Config) -> tuple[float, int]:
    """Return (median_bg_uSv_h, n_cold_cells) using the same cold-cell selection as L2/N42."""
    cold = cold_background_mask(survey, cfg)
    n_cold = int(cold.sum())
    if n_cold == 0:
        return 0.0, 0
    vals = survey.h10[cold] * 1e6
    vals = vals[np.isfinite(vals)]
    if not vals.size:
        return 0.0, 0
    return max(0.0, float(np.median(vals))), int(vals.size)


def decay_dose_rate(peak_uSv_h: float, half_life_y: float, dt_y: float,
                    bg_uSv_h: float = 0.0) -> float:
    """Pure physical exponential decay of net dose rate above a non-decaying background floor."""
    p = float(peak_uSv_h)
    bg = min(p, max(0.0, float(bg_uSv_h))) if math.isfinite(p) else max(0.0, float(bg_uSv_h))
    net = max(0.0, p - bg)
    return bg + net * (2.0 ** (-float(dt_y) / float(half_life_y)))


def years_below_threshold(peak_uSv_h: float, threshold_uSv_h: float, half_life_y: float,
                          bg_uSv_h: float = 0.0) -> float:
    """Years until `peak_uSv_h` decays below `threshold_uSv_h` above a constant background floor.

    Returns 0.0 if already below, +inf if `bg_uSv_h >= threshold_uSv_h` (never drops below).
    """
    p = float(peak_uSv_h)
    thr = float(threshold_uSv_h)
    th = float(half_life_y)
    bg = max(0.0, float(bg_uSv_h))
    if not (math.isfinite(p) and math.isfinite(thr) and math.isfinite(th) and math.isfinite(bg)):
        return float("nan")
    if thr <= 0.0 or th <= 0.0:
        return float("nan")
    if p < thr:
        return 0.0
    if bg >= thr:
        return float("inf")
    return th * math.log2((p - bg) / (thr - bg))


def _fmt_half_life(half_life_y: float | None) -> str:
    if half_life_y is None or not math.isfinite(half_life_y) or half_life_y <= 0.0:
        return "n/a"
    if half_life_y < 1.0:
        return f"{half_life_y * DAYS_PER_YEAR:.4g} d"
    return f"{half_life_y:g} y"


def project_hotspot_decay(hs: dict, off_limits_uSv_h: float,
                          horizons_y: tuple[float, ...] = DECAY_HORIZONS_Y,
                          bg_uSv_h: float = 0.0,
                          *,
                          in_outer_band: bool = False,
                          k_sigma: float = 2.0) -> dict:
    """Compute pure-decay projection for one hotspot above a constant background floor."""
    nuc = str(hs.get("nuclide") or "unknown")
    peak = float(hs.get("peak_uSv_h", float("nan")))
    th = NUCLIDE_HALF_LIFE_Y.get(nuc)
    consistent = bool(hs.get("spectrum_consistent", True))
    bg = max(0.0, float(bg_uSv_h))

    if not consistent:
        return {
            "projected": False,
            "nuclide": nuc,
            "half_life_y": th,
            "now_uSv_h": peak,
            "bg_uSv_h": bg,
            "projected_uSv_h": {},
            "below_off_limits_y": None,
            "below_off_limits_label": "not projected: nuclide not confirmed by spectrum",
        }
    if th is None or not math.isfinite(peak) or peak < 0.0:
        return {
            "projected": False,
            "nuclide": nuc,
            "half_life_y": th,
            "now_uSv_h": peak,
            "bg_uSv_h": bg,
            "projected_uSv_h": {},
            "below_off_limits_y": None,
            "below_off_limits_label": "n/a",
        }

    proj = {t: decay_dose_rate(peak, th, t, bg_uSv_h=bg) for t in horizons_y}
    thr = float(off_limits_uSv_h)
    if peak < thr:
        below_y = 0.0
        below_lbl = (
            f"below nominally; inside outer k={float(k_sigma):g} band"
            if in_outer_band
            else "already below"
        )
    elif bg >= thr:
        below_y = float("inf")
        below_lbl = "never (background >= threshold)"
    else:
        below_y = years_below_threshold(peak, thr, th, bg_uSv_h=bg)
        if not math.isfinite(below_y):
            below_lbl = "n/a"
        elif below_y < 1.0 and below_y > 0.0:
            below_lbl = f"+{below_y:.2f} y"
        else:
            below_lbl = f"+{below_y:.1f} y"

    return {
        "projected": True,
        "nuclide": nuc,
        "half_life_y": th,
        "now_uSv_h": peak,
        "bg_uSv_h": bg,
        "projected_uSv_h": proj,
        "below_off_limits_y": below_y,
        "below_off_limits_label": below_lbl,
    }


def _fmt_num(v: float) -> str:
    return f"{v:g}"


def _fmt_levels(levels: list[float]) -> str:
    return ", ".join(_fmt_num(x) for x in levels) + " uSv/h" if levels else "none"


def _off_limits_areas(l1: dict, off_limits: float) -> tuple[float, float]:
    """Return (raw_m2, smoothed_m2) for the configured off-limits level from L1."""
    for lvl, entry in (l1.get("areas") or {}).items():
        if math.isclose(float(lvl), float(off_limits), rel_tol=1e-9, abs_tol=1e-12):
            return float(entry.get("raw", 0.0)), float(entry.get("smoothed", 0.0))
    return 0.0, 0.0


def _hotspot_off_limits_areas(hotspots: list[dict], polys: list[Polygon],
                              off_limits: float, step_m: float) -> list[tuple[float, bool]]:
    """Match each hotspot to its already-computed L1 off-limits polygon, if any."""
    matches: list[int | None] = []
    for hs in hotspots:
        if float(hs.get("peak_uSv_h", 0.0)) < off_limits or not polys:
            matches.append(None)
            continue
        pt = Point(float(hs["e"]), float(hs["n"]))
        idx = next((i for i, p in enumerate(polys) if p.buffer(1e-6).contains(pt)), None)
        if idx is None:
            # Peak raw cell may be 1 cell away in the 3x3 neighbourhood of the smoothed peak.
            dists = [(p.distance(pt), i) for i, p in enumerate(polys)]
            best_d, best_i = min(dists)
            if best_d <= max(step_m * 1.5, 1e-6):
                idx = best_i
        matches.append(idx)
    counts = Counter(i for i in matches if i is not None)
    return [
        (0.0, False) if idx is None else (float(polys[idx].area), counts[idx] > 1)
        for idx in matches
    ]


def _hotspot_in_outer_band(hs: dict, band: dict | None, off_limits_uSv_h: float,
                           cfg: Config) -> tuple[bool, float]:
    """Return (inside_outer_band, k_sigma) for a hotspot relative to the L1 off-limits band."""
    if not isinstance(band, dict):
        return False, float(cfg.off_limits_band_k)
    k_sig = float(band.get("k_sigma", cfg.off_limits_band_k))
    outer_poly = band.get("outer_poly")
    if outer_poly is not None and not outer_poly.is_empty:
        e_val, n_val = hs.get("e"), hs.get("n")
        if e_val is not None and n_val is not None:
            pt = Point(float(e_val), float(n_val))
            if outer_poly.buffer(1e-6).contains(pt):
                return True, k_sig
    peak = float(hs.get("peak_uSv_h", float("nan")))
    cal_u = float(band.get("cal_rel_uncertainty", cfg.dose_cal_rel_uncertainty))
    stat_u = float(band.get("median_rel_stat", 0.0))
    u_rel = math.hypot(cal_u, stat_u)
    if math.isfinite(peak) and peak * (1.0 + k_sig * u_rel) >= float(off_limits_uSv_h):
        return True, k_sig
    return False, k_sig


def _fmt_nuclide_verdict(hs: dict, l2: dict) -> str:
    nuc = str(hs.get("nuclide") or "unknown")
    net = float(hs.get("net_cps", 0.0))
    consistent = bool(hs.get("spectrum_consistent", True))
    if nuc != "unknown" and nuc in l2:
        sig = l2[nuc].get("significance")
        sig_s = f"{float(sig):.1f} sigma" if sig is not None and math.isfinite(float(sig)) else "n/a"
    else:
        sig_s = "n/a"
    if not consistent:
        nuc_lbl = f"{nuc}?" if nuc != "unknown" else "unknown"
        return f"{nuc_lbl} (unconfirmed, {net:.1f} cps, site L2 {sig_s})"
    return f"{nuc} ({net:.1f} cps, site L2 {sig_s})"


def _fmt_consistency(hs: dict) -> str:
    consistent = bool(hs.get("spectrum_consistent", True))
    ratio = hs.get("h10_per_cps_ratio")
    sigma = hs.get("h10_per_cps_sigma")
    has_ratio = ratio is not None and math.isfinite(float(ratio))
    has_sigma = sigma is not None and math.isfinite(float(sigma))
    if consistent:
        if hs.get("dose_unexplained"):
            r_s = f", {float(ratio):.0f}x" if has_ratio else ""
            return f"nuclide confirmed; H*(10) not explained by spectrum{r_s}"
        if has_ratio and float(ratio) >= 10.0:
            return f"consistent, nuclide confirmed (high dose/cps, {float(ratio):.0f}x)"
        return f"consistent ({float(ratio):.2f}x)" if has_ratio else "consistent"
    if has_ratio and has_sigma:
        r = float(ratio)
        r_s = f"{r:.0f}x" if r >= 10.0 else f"{r:.2f}x"
        return f"ANOMALY ({r_s}, {float(sigma):+.1f} MAD-sigma)"
    if has_ratio:
        r = float(ratio)
        r_s = f"{r:.0f}x" if r >= 10.0 else f"{r:.2f}x"
        return f"ANOMALY ({r_s})"
    return "ANOMALY"


def _fmt_depth(hs: dict) -> str:
    d = hs.get("depth_m")
    method = hs.get("depth_method")
    if d is not None and math.isfinite(float(d)):
        lo = hs.get("depth_lo_m")
        hi = hs.get("depth_hi_m")
        base = f"{float(d):.2f} m"
        if lo is not None and hi is not None and math.isfinite(float(lo)) and math.isfinite(float(hi)):
            base += f" [{float(lo):.2f}, {float(hi):.2f}]"
        if method:
            base += f" ({method})"
        return base
    return str(method) if method else "not_estimated"


def _fmt_null_cal(nc: dict | None) -> str:
    if not nc or int(nc.get("n_trials", 0)) <= 0:
        return "n/a"
    nt = int(nc["n_trials"])
    fp_n = int(nc["fp_count_nominal"])
    r_n = 100.0 * float(nc["fp_rate_nominal"])
    fp_c = int(nc["fp_count_calibrated"])
    r_c = 100.0 * float(nc["fp_rate_calibrated"])
    return f"{fp_n}/{nt} ({r_n:.1f}%) / {fp_c}/{nt} ({r_c:.1f}%)"


def _median_poisson_rel(survey: Survey, band: dict | None) -> tuple[float, float]:
    """Return (median_rel_stat, count_quantum) from L1 band or survey spectra fallback."""
    if isinstance(band, dict) and "median_rel_stat" in band:
        return float(band["median_rel_stat"]), float(band.get("count_quantum", 1.0))
    q = float(count_quantum(survey.spectra))
    valid = np.isfinite(survey.h10) & np.isfinite(survey.spectra).all(-1)
    tot = np.where(valid, survey.spectra.sum(axis=-1, dtype=float), np.nan)
    ok = valid & np.isfinite(tot) & (tot > 0)
    if not ok.any():
        return 0.0, q
    return float(np.median(np.sqrt(q / tot[ok]))), q


def _build_uncertainty_budget(cfg: Config, survey: Survey, l1: dict, l2: dict,
                              nuclides: list[str]) -> list[str]:
    """Build a GUM-style uncertainty budget section strictly from config and computed outputs."""
    g = survey.grid
    off_lvl = float(cfg.off_limits_uSv_h)
    off_raw_m2, off_sm_m2 = _off_limits_areas(l1, off_lvl)
    band = l1.get("off_limits_band") if isinstance(l1.get("off_limits_band"), dict) else None

    cal_pct = 100.0 * float(cfg.dose_cal_rel_uncertainty)
    k_sig = float(band["k_sigma"]) if (band and "k_sigma" in band) else float(cfg.off_limits_band_k)
    med_stat, q_val = _median_poisson_rel(survey, band)
    stat_pct = 100.0 * med_stat
    stat_s = f"{stat_pct:.2f}% median rel." if stat_pct > 0.0 else "n/a"
    scatter = bool(band) and band.get("rel_stat_source") == "h10_scatter"
    stat_name = "per-cell H*(10) reading scatter" if scatter else "per-cell Poisson counting"
    stat_src = ("Scatter of the H*(10) readings (log H10 against its 8 neighbours, lower half of "
                "the field; dosimeter per-reading statistics not given in the CSV)" if scatter else
                f"Poisson counting statistics (total spectrum counts, quantum q = {q_val:g}; "
                "dosimeter per-reading statistics not given in the CSV)")

    pos_c = int(band["pos_cells"]) if (band and "pos_cells" in band) else int(cfg.off_limits_pos_cells)
    step_m = max(float(g.dx), float(g.dy))
    pos_m = float(band["pos_m"]) if (band and "pos_m" in band) else float(pos_c * step_m)

    gnss_m = getattr(survey, "gnss_sigma_m", None)
    if gnss_m is None:
        gnss_m = getattr(cfg, "survey_gnss_sigma_m", None)
    gnss_s = (
        f"{_fmt_num(float(gnss_m))} m"
        if (gnss_m is not None and math.isfinite(float(gnss_m)) and float(gnss_m) > 0.0)
        else "not given in dataset"
    )

    half_cell = 0.5 * step_m
    rect_sigma = half_cell / math.sqrt(3.0)

    max_raw = float(l1.get("max_raw_uSv_h", float("nan")))
    max_sm = float(l1.get("max_smoothed_uSv_h", float("nan")))
    if math.isfinite(max_raw) and math.isfinite(max_sm) and max_raw > 0.0:
        drop_pct = 100.0 * (1.0 - max_sm / max_raw)
        smooth_s = (
            f"-{drop_pct:.0f}% peak ({max_raw:.2f} -> {max_sm:.2f} uSv/h); "
            f"off-limits {off_raw_m2:.1f} vs {off_sm_m2:.1f} m2"
        )
    else:
        smooth_s = "n/a"

    if band is not None:
        inner_m2 = float(band["inner_area_m2"])
        nom_m2 = float(band["nominal_area_m2"])
        outer_m2 = float(band["outer_area_m2"])
        band_s = (
            f"inner {inner_m2:.1f} / nom. {nom_m2:.1f} / outer {outer_m2:.1f} m2 "
            f"(k = {k_sig:g} band)"
        )
    else:
        nom_m2 = off_raw_m2
        outer_m2 = float("nan")
        band_s = f"nom. {off_raw_m2:.1f} m2"

    ld_vals: list[float] = []
    fp_vals: list[float] = []
    nt_vals: list[int] = []
    for name in nuclides:
        entry = l2.get(name) or {}
        dl_cell = ((entry.get("detection_limits") or {}).get("l3_single_cell") or {})
        ld_v = ((dl_cell.get("currie_95") or {}).get("ld_cps"))
        if ld_v is not None and math.isfinite(float(ld_v)):
            ld_vals.append(float(ld_v))
        nc = entry.get("null_calibration")
        if isinstance(nc, dict) and int(nc.get("n_trials", 0)) > 0:
            nt_vals.append(int(nc["n_trials"]))
            fp_vals.append(100.0 * float(nc.get("fp_rate_calibrated", 0.0)))

    nuc_parts: list[str] = []
    if ld_vals:
        lo_ld, hi_ld = min(ld_vals), max(ld_vals)
        if math.isclose(lo_ld, hi_ld, rel_tol=1e-9, abs_tol=1e-12):
            nuc_parts.append(f"single-cell Currie L_D {lo_ld:.2f} cps (k = 1.645)")
        else:
            nuc_parts.append(f"single-cell Currie L_D {lo_ld:.2f}-{hi_ld:.2f} cps (k = 1.645)")
    if fp_vals:
        lo_fp, hi_fp = min(fp_vals), max(fp_vals)
        nt_s = f"n = {min(nt_vals)}" if len(set(nt_vals)) == 1 else f"n = {min(nt_vals)}-{max(nt_vals)}"
        if math.isclose(lo_fp, hi_fp, rel_tol=1e-9, abs_tol=1e-12):
            nuc_parts.append(f"null-cal FP {hi_fp:.1f}% ({nt_s})")
        else:
            nuc_parts.append(f"null-cal FP {lo_fp:.1f}-{hi_fp:.1f}% ({nt_s})")
    nuc_s = "; ".join(nuc_parts) if nuc_parts else "n/a"

    if band is not None:
        dom_line_sentence = (
            f"For the off-limits line, the **{cal_pct:g}%** Type B dosimeter calibration/response "
            f"uncertainty dominates over the **{stat_pct:.2f}%** median {stat_name} "
            f"uncertainty (and, combined with the {pos_c}-cell positional buffer, expands the "
            f"nominal {nom_m2:.1f} m2 zone to {outer_m2:.1f} m2)."
        )
    else:
        dom_line_sentence = (
            f"For the off-limits line, the **{cal_pct:g}%** Type B dosimeter calibration/response "
            f"uncertainty dominates over the **{stat_pct:.2f}%** median {stat_name} "
            "uncertainty."
        )
    dom_ar_sentence = (
        "For the AR dig position in the field, phone heading and GNSS errors (compass >= 8 deg, "
        "10-30 deg near steel, and ~3 m correlated GPS; assumed, not field-measured) dominate "
        "over all pipeline dose and gridding uncertainties until locked with >= 2 surveyed landmarks."
    )

    return [
        "",
        "## Uncertainty budget",
        "",
        "| Quantity | Source | Type (A/B) | Value (1 sigma) | How it propagates / where it shows |",
        "|---|---|---|---|---|",
        f"| H*(10) rate | Dosimeter calibration & energy/angular response (IEC 60846-1) "
        f"| B | {cal_pct:g}% rel. "
        f"| Uniform scale on H*(10) rate; combined in quadrature with counting noise (k = {k_sig:g}) "
        "in offlimits_band.geojson |",
        f"| Per-cell H*(10) rate | {stat_src} "
        f"| A | {stat_s} "
        "| Per-cell random error; combined in quadrature in offlimits_band.geojson and propagated "
        "into L3 `*_err.tif` & `*-mdl.png` |",
        f"| Survey reading position | Survey GNSS / positioning of each grid reading "
        f"| B | {gnss_s} "
        f"| Shifts sample coordinates before gridding; proxied by +/-{pos_c}-cell "
        f"({_fmt_num(pos_m)} m) erosion/dilation in offlimits_band.geojson |",
        f"| Grid discretisation | Grid cell size ({_fmt_num(g.dx)} x {_fmt_num(g.dy)} m) "
        "& contour interpolation "
        f"| B | +/-{_fmt_num(half_cell)} m half-cell ({rect_sigma:.2f} m rect. 1-sigma) "
        "| Quantises hotspot peak coordinates and contour vertices in isolines_total.geojson "
        "& hotspots.geojson |",
        f"| Peak H*(10) rate & contour bias | Smoothing choice (raw vs Gaussian sigma = "
        f"{_fmt_num(cfg.smoothing_sigma_cells)} cell) "
        f"| B | {smooth_s} "
        "| Raw grid kept for isolines_total.geojson to preserve peaks; smoothed check reported "
        "in isolines.md |",
        f"| Off-limits boundary (>{_fmt_num(off_lvl)} uSv/h) | Combined dose (k = {k_sig:g}) "
        f"+ {pos_c}-cell positional band "
        f"| A+B | {band_s} "
        "| Sets safety-zone margin in offlimits_band.geojson & AR `offlimits-band` layer; "
        "outer boundary recommended |",
        f"| Nuclide identification | Spectral peak fit & local-hot scan (Currie L_D, null calibration) "
        f"| A | {nuc_s} "
        "| Controls detection verdicts & not-proven-clean masks in nuclides.md, nuclides.json "
        "& `app/*-mdl.png` |",
        "| Decay projection | Evaluated nuclear half-lives (NNDC ENSDF / DDEP) "
        "| B | <= 0.3% rel. (negligible) "
        "| Negligible in Decay projection table; dominated by calibration error and unmodelled "
        "weathering/migration |",
        "| AR display position | Phone compass heading + GNSS (+ optional landmarks; "
        "task4/docs calibration SOTA/plan & REALMAP.md) "
        "| B | heading >= 8 deg (10-30 deg near steel), GPS ~3 m (AR(1), tau = 20 s); "
        "landmarks 0.3-0.4 m (assumed, not field-measured) "
        "| Shifts/rotates AR ground overlay (lever arm d * sigma_theta); dominates dig placement "
        "until locked with >= 2 landmarks |",
        "",
        f"{dom_line_sentence} {dom_ar_sentence}",
    ]


def build_report(input_name: str, cfg: Config, survey: Survey, l1: dict, l2: dict,
                 hotspots: list[dict], manifest: dict,
                 injection_power: dict[str, dict] | None = None) -> str:
    """Build deterministic plain-Markdown summary strictly from existing pipeline outputs."""
    g = survey.grid
    fname = Path(input_name).name
    nx, ny = len(g.xs), len(g.ys)

    off_lvl = float(cfg.off_limits_uSv_h)
    off_raw_m2, off_sm_m2 = _off_limits_areas(l1, off_lvl)
    max_raw = l1.get("max_raw_uSv_h", float("nan"))
    max_sm = l1.get("max_smoothed_uSv_h", float("nan"))
    max_raw_s = f"{float(max_raw):.2f} uSv/h" if math.isfinite(float(max_raw)) else "n/a"
    max_sm_s = f"{float(max_sm):.2f} uSv/h" if math.isfinite(float(max_sm)) else "n/a"

    lines: list[str] = [
        f"# Survey summary: {cfg.name}",
        "",
        f"**Input:** `{fname}` | **Grid:** {nx} x {ny} cells | "
        f"**Cell size:** {_fmt_num(g.dx)} x {_fmt_num(g.dy)} m | "
        f"**Live time:** {_fmt_num(cfg.live_time_s)} s",
        "",
        "## Off-limits zone",
        "",
        f"- **Off-limits level:** {_fmt_num(off_lvl)} uSv/h",
        f"- **Total area above off-limits:** {off_raw_m2:.1f} m2 "
        f"(smoothed check: {off_sm_m2:.1f} m2)",
        f"- **Peak H*(10) rate:** {max_raw_s} (raw), {max_sm_s} (smoothed)",
        f"- **Isoline levels reached:** {_fmt_levels(l1.get('reached') or [])} | "
        f"**Not reached:** {_fmt_levels(l1.get('not_reached') or [])}",
    ]

    band = l1.get("off_limits_band")
    k_band_lbl = (
        f"{float(band.get('k_sigma', cfg.off_limits_band_k)):g}"
        if isinstance(band, dict)
        else f"{float(cfg.off_limits_band_k):g}"
    )
    if isinstance(band, dict):
        cal_pct = 100.0 * float(band.get("cal_rel_uncertainty", cfg.dose_cal_rel_uncertainty))
        stat_pct = 100.0 * float(band.get("median_rel_stat", 0.0))
        k_sig = float(band.get("k_sigma", cfg.off_limits_band_k))
        pos_c = int(band.get("pos_cells", cfg.off_limits_pos_cells))
        pos_m = float(band.get("pos_m", pos_c * max(g.dx, g.dy)))
        q_val = float(band.get("count_quantum", 1.0))
        assume_head = (
            f"Assumptions: per-cell H*(10) reading scatter estimated from the data "
            f"({stat_pct:.2f}%) combined in quadrature with "
            if band.get("rel_stat_source") == "h10_scatter" else
            f"Assumptions: per-cell Poisson counting uncertainty from total spectrum counts "
            f"(median {stat_pct:.2f}% at count quantum q={q_val:g}) combined in quadrature with ")
        lines += [
            "",
            "## Off-limits boundary uncertainty",
            "",
            "| Band | Definition | Area [m2] | Cells |",
            "|---|---|---|---|",
            f"| Inner: high-confidence off-limits (k = {k_sig:g}) | Lower k = {k_sig:g} bound > {_fmt_num(off_lvl)} uSv/h "
            f"(eroded by {pos_c} cell) | {float(band['inner_area_m2']):.1f} "
            f"| {int(band['n_certainly_above'])} |",
            f"| Nominal | Raw {_fmt_num(off_lvl)} uSv/h contour | {float(band['nominal_area_m2']):.1f} | - |",
            f"| Outer: possibly off-limits (k = {k_sig:g}) | Upper k = {k_sig:g} bound >= {_fmt_num(off_lvl)} uSv/h "
            f"(dilated by {pos_c} cell) | {float(band['outer_area_m2']):.1f} "
            f"| {int(band['n_certainly_above']) + int(band['n_possibly_above'])} "
            f"({int(band['n_possibly_above'])} straddling) |",
            "",
            f"{assume_head}"
            f"{cal_pct:g}% (1-sigma) dosimeter calibration/response uncertainty (IEC 60846-1 field "
            f"H*(10) rate assumption) at k = {k_sig:g}, plus {pos_c}-cell ({_fmt_num(pos_m)} m) "
            "positional erosion/dilation. "
            f"**Recommendation:** use the **outer** (*possibly off-limits (k = {k_sig:g})*) "
            "boundary for the operational site safety plan so hotspots near the threshold are "
            "conservatively enclosed.",
        ]

    lines += [
        "",
        "## Hotspots",
        "",
    ]

    if not hotspots:
        lines.append(
            f"No hotspots detected above threshold ({_fmt_num(cfg.hotspot_threshold_uSv_h)} uSv/h)."
        )
    else:
        polys = list(l1.get("off_limits_polys") or [])
        hs_areas = _hotspot_off_limits_areas(hotspots, polys, off_lvl, max(g.dx, g.dy))
        lines += [
            "| ID | Lat, Lon (WGS84) | Peak H*(10) rate [uSv/h] | Off-limits area [m2] "
            "| Nuclide (net cps, site L2 sig.) | Dose-vs-spectrum | Depth |",
            "|---|---|---|---|---|---|---|",
        ]
        for hs, (area_m2, shared) in zip(hotspots, hs_areas):
            area_s = f"{area_m2:.1f} (shared)" if shared else f"{area_m2:.1f}"
            lines.append(
                f"| {hs['id']} "
                f"| {float(hs['lat']):.6f}, {float(hs['lon']):.6f} "
                f"| {float(hs['peak_uSv_h']):.2f} "
                f"| {area_s} "
                f"| {_fmt_nuclide_verdict(hs, l2)} "
                f"| {_fmt_consistency(hs)} "
                f"| {_fmt_depth(hs)} |"
            )
        dose_notes = [hs for hs in hotspots if hs.get("dose_note")]
        if dose_notes:
            lines.append("")
            lines += [f"- **Note (#{hs['id']}, {hs['nuclide']}):** {hs['dose_note']}"
                      for hs in dose_notes]

        bg_floor, n_cold = estimate_background_h10_uSv_h(survey, cfg)
        lines += [
            "",
            "## Decay projection",
            "",
            f"Site natural background floor: **{bg_floor:.3f} uSv/h** "
            f"(median H*(10) rate of {n_cold} cold cells, bottom {_fmt_num(cfg.cold_percentile)}% H*(10) rate); "
            "only the net excess (peak - floor) decays.",
            "",
            f"| Hotspot | Nuclide | Half-life | Now [uSv/h] | +1 y [uSv/h] | +5 y [uSv/h] "
            f"| +30 y [uSv/h] | Below {_fmt_num(off_lvl)} uSv/h |",
            "|---|---|---|---|---|---|---|---|",
        ]
        for hs in hotspots:
            in_outer, k_sig_hs = _hotspot_in_outer_band(hs, band, off_lvl, cfg)
            dp = project_hotspot_decay(
                hs, off_lvl, bg_uSv_h=bg_floor, in_outer_band=in_outer, k_sigma=k_sig_hs
            )
            now_s = f"{dp['now_uSv_h']:.2f}" if math.isfinite(dp["now_uSv_h"]) else "n/a"
            if dp["projected"]:
                p1 = f"{dp['projected_uSv_h'][1.0]:.2f}"
                p5 = f"{dp['projected_uSv_h'][5.0]:.2f}"
                p30 = f"{dp['projected_uSv_h'][30.0]:.2f}"
            else:
                p1 = p5 = p30 = "-"
            lines.append(
                f"| #{hs['id']} "
                f"| {dp['nuclide'] if dp['projected'] or hs.get('spectrum_consistent', True) else dp['nuclide'] + '? (unconfirmed)'} "
                f"| {_fmt_half_life(dp['half_life_y'])} "
                f"| {now_s} "
                f"| {p1} "
                f"| {p5} "
                f"| {p30} "
                f"| {dp['below_off_limits_label']} |"
            )
        lines += [
            "",
            "Caveat: pure physical radioactive decay of net peak H*(10) rate above the constant "
            "natural background floor only; ignores weathering, migration, shielding changes, "
            "or source removal.",
        ]

    nuclides = list(cfg.nuclides) if cfg.nuclides else list(l2.keys())
    layers_by_id = {layer["id"]: layer for layer in manifest.get("layers", []) if "id" in layer}
    has_null_cal = any(
        isinstance((l2.get(n) or {}).get("null_calibration"), dict)
        and int((l2[n]["null_calibration"]).get("n_trials", 0)) > 0
        for n in nuclides
    )

    lines += ["", "## Nuclides and detection coverage", ""]
    if has_null_cal:
        lines += [
            "| Nuclide | Detected | L2 significance | Threshold (global / local) | Not proven clean (MDL) "
            "| Null-cal FP (nom / cal) |",
            "|---|---|---|---|---|---|",
        ]
    else:
        lines += [
            "| Nuclide | Detected | L2 significance | Threshold (global / local) | Not proven clean (MDL) |",
            "|---|---|---|---|---|",
        ]

    for name in nuclides:
        r = l2.get(name) or {}
        present = bool(r.get("present", False))
        det_s = "yes (forced)" if (present and r.get("forced")) else ("yes" if present else "no")
        sig = r.get("significance")
        sig_s = f"{float(sig):.1f} sigma" if sig is not None and math.isfinite(float(sig)) else "n/a"
        bhs = r.get("by_hot_set") if isinstance(r.get("by_hot_set"), dict) else None
        g_thr = (bhs.get("global") or {}).get("threshold") if bhs else None
        l_thr = (bhs.get("local") or {}).get("threshold") if bhs else None
        if (g_thr is not None and l_thr is not None
                and math.isfinite(float(g_thr)) and math.isfinite(float(l_thr))):
            thr_s = f"{float(g_thr):.1f} / {float(l_thr):.1f} sigma"
        else:
            thr = r.get("threshold", cfg.significance_sigma)
            thr_s = f"{float(thr):.1f} sigma" if thr is not None and math.isfinite(float(thr)) else "n/a"
        mdl_layer = layers_by_id.get(f"{name}-mdl")
        frac = ((mdl_layer or {}).get("legend") or {}).get("undetected_fraction")
        if frac is not None and math.isfinite(float(frac)):
            mdl_s = f"{100.0 * float(frac):.1f}%"
        elif not present:
            mdl_s = "n/a (absent)"
        else:
            mdl_s = "n/a"
        row = f"| {name} | {det_s} | {sig_s} | {thr_s} | {mdl_s} |"
        if has_null_cal:
            row += f" {_fmt_null_cal(r.get('null_calibration'))} |"
        lines.append(row)

    l3_sig = _fmt_num(cfg.l3_smoothing_sigma_cells)
    footnote = (
        "*Not proven clean (MDL)* is the percentage of surveyed cells where the L3 net count rate "
        "is below the cell Currie detection limit L_D (k = 1.645, alpha = beta = 0.05), evaluated "
        f"on the Gaussian-smoothed (sigma = {l3_sig} cell) L3 map and its propagated error "
        "(`*_err.tif`). The single-cell L_D reported in `nuclides.md` is the unsmoothed "
        "single-cell value, which is therefore ~2-3x higher."
    )
    if has_null_cal:
        footnote += (
            " *Null-cal FP (nom / cal)* is the empirical false-positive rate across local-hot "
            "null-calibration trials at the nominal vs calibrated threshold."
        )
    lines += [
        "",
        footnote,
    ]

    if injection_power:
        sample = next(iter(injection_power.values()))
        h_det = float(sample.get("detector_height_m", cfg.detector_height_m or 1.0))
        nt_inj = int(sample.get("n_trials", 0))
        lines += [
            "",
            "## Detection power (injection-recovery)",
            "",
            f"Synthetic point sources (candidate photopeak lines with NNDC branching ratios, "
            f"Lorentzian profile `h^2 / (r^2 + h^2)` at detector height `h = {_fmt_num(h_det)} m`) "
            f"injected at random surveyed cells and tested with the full L2 local detection "
            f"decision at each candidate's calibrated threshold ({nt_inj} Poisson spatial-scan "
            "trials per amplitude). Power is in net main-line photopeak cps in the cell above the source.",
            "",
            "| Absent nuclide | Main line [keV] | Threshold | 50% power [net cps] "
            "| 95% power [net cps] | 95% power H*(10) rate at 1 m [uSv/h] | Dose conv. |",
            "|---|---|---|---|---|---|---|",
        ]
        summary_bullets: list[str] = []
        for nm, ip in injection_power.items():
            e_main = float(ip["main_line_kev"])
            thr_s = f"{float(ip['threshold_sigma']):.1f} sigma"
            s50 = ip.get("s50_cps")
            s95 = ip.get("s95_cps")
            s50_s = f"{float(s50):.2f}" if (s50 is not None and math.isfinite(float(s50))) else "n/a"
            if s95 is not None and math.isfinite(float(s95)):
                s95_s = f"{float(s95):.2f}"
            else:
                curve = ip.get("curve") or []
                max_s = max((float(pt["s_cps"]) for pt in curve), default=0.0)
                s95_s = f">{max_s:.2f}" if max_s > 0.0 else "n/a"
            h10_95 = ip.get("s95_h10_uSv_h")
            ddef = str(ip.get("dose_conversion_defensible", "no"))
            if h10_95 is not None and math.isfinite(float(h10_95)):
                h10_s = f"~{float(h10_95):.3f}"
            else:
                h10_s = "-"
            lines.append(
                f"| {nm} | {_fmt_num(e_main)} | {thr_s} | {s50_s} | {s95_s} | {h10_s} | {ddef} |"
            )
            if s95 is not None and math.isfinite(float(s95)):
                if h10_95 is not None and math.isfinite(float(h10_95)):
                    qual = "approx." if ddef == "approximate" else "unshielded 1 m"
                    dose_part = f" (~{float(h10_95):.3f} uSv/h at 1 m, {qual})"
                else:
                    dose_part = f" (H*(10) rate conversion omitted: not defensible at {_fmt_num(e_main)} keV)"
                summary_bullets.append(
                    f"- **{nm} absent means:** a point source giving >= {float(s95):.1f} net main-line peak cps in the cell above it"
                    f"{dose_part} would have been found with 95% probability."
                )
        if summary_bullets:
            lines += ["", *summary_bullets]

    lines += _build_uncertainty_budget(cfg, survey, l1, l2, nuclides)

    lines += [
        "",
        "## Result files",
        "",
        "- [nuclides.md](nuclides.md) / [nuclides.json](nuclides.json) - "
        "nuclide identification, Currie limits, null calibration, low-energy excess",
        "- [isolines.md](isolines.md) / [isolines_total.geojson](isolines_total.geojson) - "
        "total H*(10) rate isolines and smoothing check",
        "- [offlimits_band.geojson](offlimits_band.geojson) - "
        f"uncertainty polygons: inner (`high-confidence off-limits (k = {k_band_lbl})`) "
        f"and outer (`possibly off-limits (k = {k_band_lbl})`)",
        "- [hotspots.geojson](hotspots.geojson) - "
        "hotspot locations, consistency flags, and burial-depth estimates",
        "- [rough.png](rough.png) / [summary_spectrum.png](summary_spectrum.png) - "
        "survey overview and hot-minus-cold spectrum",
        "- [maps/](maps/) - per-nuclide GeoTIFFs (`*_cps.tif`, `*_err.tif`) and contours",
        "- [spectra/](spectra/) - ANSI N42.42-2012 XML spectra per hotspot "
        "(foreground + background, InterSpec-ready)",
        "- [app/](app/) / [manifest.json](manifest.json) - "
        "AR web-app rasters (including `*-mdl.png`) and manifest",
        "",
    ]
    return "\n".join(lines)


def write_report(out: Path, input_name: str, cfg: Config, survey: Survey,
                 l1: dict, l2: dict, hotspots: list[dict], manifest: dict,
                 injection_power: dict[str, dict] | None = None) -> Path:
    """Write `<out>/REPORT.md` and return its path."""
    path = Path(out) / "REPORT.md"
    text = build_report(input_name, cfg, survey, l1, l2, hotspots, manifest,
                        injection_power=injection_power)
    path.write_text(text, encoding="utf-8", newline="\n")
    return path
