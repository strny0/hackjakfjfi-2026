"""One-page deterministic jury summary written to `<out_dir>/REPORT.md`."""
from __future__ import annotations

from collections import Counter
import math
from pathlib import Path

from shapely.geometry import Point, Polygon
import numpy as np

from .config import Config
from .io import Survey
from .n42_export import cold_background_mask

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
                          bg_uSv_h: float = 0.0) -> dict:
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
        below_lbl = "already below"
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


def _fmt_nuclide_verdict(hs: dict, l2: dict) -> str:
    nuc = str(hs.get("nuclide") or "unknown")
    net = float(hs.get("net_cps", 0.0))
    if nuc != "unknown" and nuc in l2:
        sig = l2[nuc].get("significance")
        sig_s = f"{float(sig):.1f} sigma" if sig is not None and math.isfinite(float(sig)) else "n/a"
        return f"{nuc} ({net:.1f} cps, {sig_s})"
    return f"{nuc} ({net:.1f} cps, n/a)"


def _fmt_consistency(hs: dict) -> str:
    consistent = bool(hs.get("spectrum_consistent", True))
    ratio = hs.get("h10_per_cps_ratio")
    sigma = hs.get("h10_per_cps_sigma")
    has_ratio = ratio is not None and math.isfinite(float(ratio))
    has_sigma = sigma is not None and math.isfinite(float(sigma))
    if consistent:
        return f"consistent ({float(ratio):.2f}x)" if has_ratio else "consistent"
    if has_ratio and has_sigma:
        r = float(ratio)
        r_s = f"{r:.0f}x" if r >= 10.0 else f"{r:.2f}x"
        return f"ANOMALY ({r_s}, {float(sigma):+.1f} sigma)"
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
        f"- **Peak H*(10):** {max_raw_s} (raw), {max_sm_s} (smoothed)",
        f"- **Isoline levels reached:** {_fmt_levels(l1.get('reached') or [])} | "
        f"**Not reached:** {_fmt_levels(l1.get('not_reached') or [])}",
    ]

    band = l1.get("off_limits_band")
    if isinstance(band, dict):
        cal_pct = 100.0 * float(band.get("cal_rel_uncertainty", cfg.dose_cal_rel_uncertainty))
        stat_pct = 100.0 * float(band.get("median_rel_stat", 0.0))
        k_sig = float(band.get("k_sigma", cfg.off_limits_band_k))
        pos_c = int(band.get("pos_cells", cfg.off_limits_pos_cells))
        pos_m = float(band.get("pos_m", pos_c * max(g.dx, g.dy)))
        q_val = float(band.get("count_quantum", 1.0))
        lines += [
            "",
            "## Off-limits boundary uncertainty",
            "",
            "| Band | Definition | Area [m2] | Cells |",
            "|---|---|---|---|",
            f"| Inner (certainly off-limits) | Lower {k_sig:g}-sigma bound > {_fmt_num(off_lvl)} uSv/h "
            f"(eroded by {pos_c} cell) | {float(band['inner_area_m2']):.1f} "
            f"| {int(band['n_certainly_above'])} |",
            f"| Nominal | Raw {_fmt_num(off_lvl)} uSv/h contour | {float(band['nominal_area_m2']):.1f} | - |",
            f"| Outer (possibly off-limits) | Upper {k_sig:g}-sigma bound >= {_fmt_num(off_lvl)} uSv/h "
            f"(dilated by {pos_c} cell) | {float(band['outer_area_m2']):.1f} "
            f"| {int(band['n_certainly_above']) + int(band['n_possibly_above'])} "
            f"({int(band['n_possibly_above'])} straddling) |",
            "",
            f"Assumptions: per-cell Poisson counting uncertainty from total spectrum counts "
            f"(median {stat_pct:.2f}% at count quantum q={q_val:g}) combined in quadrature with "
            f"{cal_pct:g}% (1-sigma) dosimeter calibration/response uncertainty (IEC 60846-1 field "
            f"H*(10) assumption) at k = {k_sig:g}, plus {pos_c}-cell ({_fmt_num(pos_m)} m) "
            "positional erosion/dilation. "
            "**Recommendation:** use the **outer** (possibly off-limits) boundary for the operational "
            "site safety plan so hotspots near the threshold are conservatively enclosed.",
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
            "| ID | Lat, Lon (WGS84) | Peak H*(10) [uSv/h] | Off-limits area [m2] "
            "| Nuclide (net cps, L2 sig.) | Dose-vs-spectrum | Depth |",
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

        bg_floor, n_cold = estimate_background_h10_uSv_h(survey, cfg)
        lines += [
            "",
            "## Decay projection",
            "",
            f"Site natural background floor: **{bg_floor:.3f} uSv/h** "
            f"(median H*(10) of {n_cold} cold cells, bottom {_fmt_num(cfg.cold_percentile)}% H*(10)); "
            "only the net excess (peak - floor) decays.",
            "",
            f"| Hotspot | Nuclide | Half-life | Now [uSv/h] | +1 y [uSv/h] | +5 y [uSv/h] "
            f"| +30 y [uSv/h] | Below {_fmt_num(off_lvl)} uSv/h |",
            "|---|---|---|---|---|---|---|---|",
        ]
        for hs in hotspots:
            dp = project_hotspot_decay(hs, off_lvl, bg_uSv_h=bg_floor)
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
            "Caveat: pure physical radioactive decay of net peak H*(10) above the constant "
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
            "| Nuclide | Detected | L2 significance | Threshold | Not proven clean (MDL) "
            "| Null-cal FP (nom / cal) |",
            "|---|---|---|---|---|---|",
        ]
    else:
        lines += [
            "| Nuclide | Detected | L2 significance | Threshold | Not proven clean (MDL) |",
            "|---|---|---|---|---|",
        ]

    for name in nuclides:
        r = l2.get(name) or {}
        present = bool(r.get("present", False))
        det_s = "yes (forced)" if (present and r.get("forced")) else ("yes" if present else "no")
        sig = r.get("significance")
        sig_s = f"{float(sig):.1f} sigma" if sig is not None and math.isfinite(float(sig)) else "n/a"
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

    footnote = (
        "*Not proven clean (MDL)* is the percentage of surveyed cells where the L3 net count rate "
        "is below the cell Currie detection limit L_D (k = 1.645, alpha = beta = 0.05)."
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
            "| 95% power [net cps] | 95% power H*(10) at 1 m [uSv/h] | Dose conv. |",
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
                    dose_part = f" (H*(10) conversion omitted: not defensible at {_fmt_num(e_main)} keV)"
                summary_bullets.append(
                    f"- **{nm} absent means:** a point source giving >= {float(s95):.1f} net main-line peak cps in the cell above it"
                    f"{dose_part} would have been found with 95% probability."
                )
        if summary_bullets:
            lines += ["", *summary_bullets]

    lines += [
        "",
        "## Result files",
        "",
        "- [nuclides.md](nuclides.md) / [nuclides.json](nuclides.json) - "
        "nuclide identification, Currie limits, null calibration, low-energy excess",
        "- [isolines.md](isolines.md) / [isolines_total.geojson](isolines_total.geojson) - "
        "total H*(10) isolines and smoothing check",
        "- [offlimits_band.geojson](offlimits_band.geojson) - "
        "inner (certainly off-limits) and outer (possibly off-limits) uncertainty polygons",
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
