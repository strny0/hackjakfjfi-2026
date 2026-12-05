"""Hotspot detection: local maxima of smoothed H*(10), tagged with the dominant nuclide."""
from __future__ import annotations

import json
import logging
from pathlib import Path

import numpy as np
import rasterio
from scipy import ndimage as ndi

from .config import Config
from .depth import estimate_hotspot_depths
from .geo import to_wgs84
from .io import Survey
from .l1_isolines import smooth_nan

log = logging.getLogger(__name__)
MIN_NUCLIDE_FRACTION = 0.10  # fallback share when no L3 error map or noise estimate exists
# Dose-vs-spectrum consistency gates (log10(H10_uSv_h / total_cps) vs site-wide median):
# flag one-sided high-dose excesses where H*(10) far exceeds what the spectrometer count rate
# explains. The site median is dominated by background and Cs-137; a high-energy source (Co-60)
# legitimately sits far above it, so an excess is only an anomaly when no present nuclide has a
# significant local net signal at the hotspot.
SPECTRUM_CONSISTENCY_K = 8.0         # robust sigma (1.4826 * MAD in log10 ratio) threshold
SPECTRUM_CONSISTENCY_MIN_FOLD = 5.0  # minimum H*(10)/cps excess over site median to flag
SPECTRUM_CONSISTENCY_HARD_FOLD = 10.0  # physical ceiling even when anomaly tails inflate MAD
# A confirmed nuclide keeps its label, but photon energy explains only a few-fold H*(10)/cps
# excess (Co-60 ~2-3x Cs-137): above this the dose gets a second "not explained" note.
DOSE_EXPLAINED_MAX_FOLD = SPECTRUM_CONSISTENCY_HARD_FOLD
DOSE_UNEXPLAINED_TEXT = "H*(10) not explained by the spectrum"
SPECTRUM_CONSISTENCY_SIGMA_FLOOR = 0.05  # dex (~12%) floor for noiseless/synthetic grids
ANOMALY_LABEL = "H*(10) anomaly, not confirmed by spectrum"


def fit_dose_cps_relation(survey: Survey, cfg: Config) -> dict[str, float]:
    """Fit site-wide H*(10) [uSv/h] / total_cps relation in log10 space using median & MAD."""
    h_uSv = survey.h10 * 1e6
    total_cps = survey.spectra.sum(-1, dtype=float) / cfg.live_time_s
    ok = np.isfinite(h_uSv) & np.isfinite(total_cps) & (h_uSv > 0.0) & (total_cps > 0.0)
    if not ok.any():
        return {"median_ratio": float("nan"), "med_log10": float("nan"),
                "mad_log10": float("nan"), "sigma_log10": float("nan"), "n_cells": 0}
    lr = np.log10(h_uSv[ok] / total_cps[ok])
    med = float(np.median(lr))
    mad = float(np.median(np.abs(lr - med)))
    sig = max(1.4826 * mad, SPECTRUM_CONSISTENCY_SIGMA_FLOOR)
    return {
        "median_ratio": float(10.0 ** med),
        "med_log10": med,
        "mad_log10": mad,
        "sigma_log10": sig,
        "n_cells": int(ok.sum()),
    }


def _read_tif(path: Path, shape) -> np.ndarray | None:
    if not path.exists():
        return None
    with rasterio.open(path) as ds:
        a = np.flipud(ds.read(1).astype(float))
    return a if a.shape == tuple(shape) else None


def _read_map(cfg: Config, name: str, shape) -> np.ndarray | None:
    """Smoothed per-nuclide map written by L3 as (ny, nx) with row 0 = south."""
    return _read_tif(Path(cfg.out_dir) / "maps" / f"{name}_cps.tif", shape)


def _read_err(cfg: Config, name: str, shape) -> np.ndarray | None:
    """Propagated smoothed 1-sigma error map written by L3 as (ny, nx), row 0 = south."""
    return _read_tif(Path(cfg.out_dir) / "maps" / f"{name}_err.tif", shape)


def find_hotspots(survey: Survey, l3: dict, cfg: Config) -> list[dict]:
    """Local maxima of smoothed H10 >= cfg.hotspot_threshold_uSv_h, strongest first.

    peak_uSv_h is the raw maximum in the 3x3 cells around the peak (peak_smoothed_uSv_h the smoothed value);
    radius_m is that of the connected region >= half the smoothed peak.
    """
    g = survey.grid
    sm = smooth_nan(survey.h10 * 1e6, cfg.smoothing_sigma_cells)
    ok = np.isfinite(sm)
    if not ok.any():
        return []
    filled = np.where(ok, sm, -np.inf)
    size = max(3, int(round(cfg.hotspot_min_separation_m / min(g.dx, g.dy))))
    is_max = (filled == ndi.maximum_filter(filled, size=size, mode="nearest")) \
        & ok & (filled >= cfg.hotspot_threshold_uSv_h)
    # plateaus give several equal cells: keep one per connected group
    lab, n = ndi.label(is_max, structure=np.ones((3, 3)))
    peaks = [tuple(int(v) for v in np.argwhere(lab == k)[0]) for k in range(1, n + 1)]
    peaks.sort(key=lambda p: -sm[p])

    maps = {nm: m for nm in cfg.nuclides
            if l3.get(nm, {}).get("present") and (m := _read_map(cfg, nm, sm.shape)) is not None}
    errs = {nm: _read_err(cfg, nm, sm.shape) for nm in maps}
    yy, xx = np.mgrid[:sm.shape[0], :sm.shape[1]]
    raw = survey.h10 * 1e6
    total_cps_map = survey.spectra.sum(-1, dtype=float) / cfg.live_time_s
    rel = fit_dose_cps_relation(survey, cfg)
    out = []
    for rank, (iy, ix) in enumerate(peaks, 1):
        peak = float(sm[iy, ix])
        region, _ = ndi.label(np.where(ok, sm, -np.inf) >= 0.5 * peak)
        mask = region == region[iy, ix]
        area = float(mask.sum()) * g.dx * g.dy
        radius_m = float(np.sqrt(area / np.pi))
        # Concentric local background ring around the peak, capped to stay within
        # half a separation distance even if the 50% dose plateau merges into a
        # much stronger distant source. By the subharmonic mean-value property of
        # 1/r^2 tails, v - mean(ring) <= 0 on smooth tails and > 0 at real peaks.
        step = max(g.dx, g.dy)
        r_m = np.hypot((yy - iy) * g.dy, (xx - ix) * g.dx)
        r_cap = max(2.0 * step, 0.4 * cfg.hotspot_min_separation_m)
        r_in = min(max(1.5 * radius_m, 2.0 * step), r_cap)
        r_out = r_in + 2.0 * step
        ring = ok & (r_m >= r_in) & (r_m <= r_out)
        if not ring.any():
            ring = ok & ~mask

        best, net = "unknown", 0.0
        best_score = 0.0
        confirmed = False  # best chosen on a net signal >= significance_sigma above its error
        for nm, m in maps.items():
            v = m[iy, ix]
            if not np.isfinite(v) or v <= 0:
                continue
            rvals = m[ring & np.isfinite(m)]
            bg = float(np.mean(rvals)) if rvals.size else 0.0
            prom = float(v - bg)
            e_map = errs.get(nm)
            err = (float(e_map[iy, ix])
                   if e_map is not None and np.isfinite(e_map[iy, ix])
                   else float(l3[nm].get("noise_cps", 0.0)))
            if err > 0:
                if v >= cfg.significance_sigma * err and prom >= cfg.significance_sigma * err:
                    score = prom / err
                    if score > best_score:
                        best, net, best_score, confirmed = nm, float(v), score, True
            else:
                mx = l3[nm].get("max_cps") or float(np.nanmax(m))
                if mx > 0 and prom > 0 and v / mx > MIN_NUCLIDE_FRACTION:
                    score = prom / mx
                    if score > best_score:
                        best, net, best_score, confirmed = nm, float(v), score, False
        e, nn = float(g.xs[ix]), float(g.ys[iy])
        lon, lat = to_wgs84(e, nn)
        y0, y1 = max(0, iy - 1), min(raw.shape[0], iy + 2)
        x0, x1 = max(0, ix - 1), min(raw.shape[1], ix + 2)
        win = raw[y0:y1, x0:x1]
        peak_raw = float(np.nanmax(win))
        # Evaluate total cps at the raw-peak cell inside the 3x3 neighbourhood
        flat_idx = int(np.nanargmax(win))
        wy, wx = divmod(flat_idx, win.shape[1])
        py, px = y0 + wy, x0 + wx
        hs_cps = float(total_cps_map[py, px]) if np.isfinite(total_cps_map[py, px]) else 0.0

        dose_excess = False
        fold = float("nan")
        z_log = 0.0
        if hs_cps <= 0.0 and peak_raw > 0.0:
            dose_excess = True
            fold = float("inf")
            z_log = float("inf")
        elif rel["n_cells"] > 0 and peak_raw > 0.0 and hs_cps > 0.0:
            ratio = peak_raw / hs_cps
            fold = ratio / rel["median_ratio"]
            z_log = (float(np.log10(ratio)) - rel["med_log10"]) / rel["sigma_log10"]
            if (z_log > SPECTRUM_CONSISTENCY_K and fold >= SPECTRUM_CONSISTENCY_MIN_FOLD) \
                    or fold >= SPECTRUM_CONSISTENCY_HARD_FOLD:
                dose_excess = True
        # A high dose per count is expected from a confirmed high-energy emitter (Co-60's
        # 1.17/1.33 MeV lines): only an excess without a significant nuclide is an anomaly.
        consistent = not dose_excess or confirmed
        # Second, independent question: does the spectrum explain the dose rate? A confirmed
        # nuclide sets the label, but cannot explain an excess beyond the physical ceiling.
        dose_unexplained = dose_excess and (not confirmed or not fold < DOSE_EXPLAINED_MAX_FOLD)
        dose_note = None

        if consistent and dose_excess:
            label = best
            note = (f"{best} confirmed by spectrum (net {net:.1f} cps, {best_score:.1f} sigma above "
                    f"the local background); high H*(10)/cps ({fold:.0f}x site median, "
                    f"{z_log:+.1f} MAD-sigma; the median is dominated by background and Cs-137)")
            if dose_unexplained:
                note += "."
                dose_note = (f"{DOSE_UNEXPLAINED_TEXT}: {peak_raw:.2f} uSv/h on {hs_cps:.1f} cps "
                             f"total is {fold:.0f}x the site H*(10)/cps median, while photon energy "
                             f"explains at most ~{DOSE_EXPLAINED_MAX_FOLD:g}x for a confirmed "
                             f"nuclide (Co-60 ~2-3x Cs-137). The nuclide label stands; the off-limits "
                             f"zone follows H*(10) directly, so this spot stays off-limits.")
            else:
                note += ", within what its photon energy explains."
        elif consistent:
            label = best
            if np.isfinite(fold):
                note = (f"H*(10)/cps consistent with site median "
                        f"({fold:.2f}x, {z_log:+.1f} MAD-sigma).")
            else:
                note = "Dose-vs-spectrum check not applicable (insufficient positive cells)."
        else:
            label = ANOMALY_LABEL
            fold_txt = f"{fold:.0f}x" if np.isfinite(fold) else "inf"
            z_txt = f"{z_log:+.1f}" if np.isfinite(z_log) else "+inf"
            if best != "unknown":
                nuc_txt = f"weak {best} net {net:.1f} cps, not significant, nuclide tag only"
            else:
                nuc_txt = "no significant nuclide net cps"
            note = (f"{ANOMALY_LABEL}: {peak_raw:.2f} uSv/h vs {hs_cps:.1f} cps total "
                    f"({fold_txt} site H*(10)/cps median, {z_txt} MAD-sigma; {nuc_txt}).")

        out.append({"id": rank, "e": e, "n": nn, "lon": float(lon), "lat": float(lat),
                    "peak_uSv_h": peak_raw, "peak_smoothed_uSv_h": peak,
                    "nuclide": best, "net_cps": net, "radius_m": radius_m,
                    "total_cps": round(hs_cps, 2),
                    "h10_per_cps_ratio": round(fold, 2) if np.isfinite(fold) else None,
                    "h10_per_cps_sigma": round(z_log, 2) if np.isfinite(z_log) else None,
                    "spectrum_consistent": consistent,
                    "dose_unexplained": bool(dose_unexplained),
                    "label": label, "note": note, "dose_note": dose_note})
    for hs, est in zip(out, estimate_hotspot_depths(survey, l3, out, cfg)):
        hs.update(est.as_properties())
    return out


def format_consistency_markdown(survey: Survey, hotspots: list[dict], cfg: Config,
                                *, micro: str = "u") -> str:
    """Markdown section documenting site-wide H*(10) rate / cps consistency and any flagged hotspots."""
    rel = fit_dose_cps_relation(survey, cfg)
    lines = ["## Dose-vs-spectrum consistency", ""]
    if rel["n_cells"] == 0:
        lines.append("Insufficient positive H*(10) rate and total-count cells to fit the site-wide "
                     "H*(10) rate / cps relation.")
        return "\n".join(lines) + "\n"
    unit = f"{micro}Sv/h"
    lines.append(
        f"Site-wide proportionality across {rel['n_cells']} valid cells: median "
        f"H*(10) rate / total_cps = **{rel['median_ratio']:.3e} ({unit})/cps** "
        f"(robust spread 1.4826 x MAD = {rel['sigma_log10']:.3f} dex in log10 space). "
        f"A hotspot is flagged as **`{ANOMALY_LABEL}`** when its H*(10) rate / cps exceeds the site "
        f"median by both > {SPECTRUM_CONSISTENCY_K:g} MAD-sigma and "
        f">= {SPECTRUM_CONSISTENCY_MIN_FOLD:g}x (one-sided high-dose excess; low-energy "
        f"sources such as Co-57 naturally yield more counts per {unit} and are not penalised) "
        f"**and** no present nuclide has a significant L3 net signal there (>= "
        f"{cfg.significance_sigma:g} sigma above the local background ring). The median is "
        "dominated by background and Cs-137, so a confirmed high-energy source such as Co-60 "
        "can exceed it; it keeps its nuclide label. Photon energy explains only a few-fold "
        f"excess, so at >= {DOSE_EXPLAINED_MAX_FOLD:g}x a confirmed hotspot gets a second note, "
        f"*{DOSE_UNEXPLAINED_TEXT}* (column *Dose explained*)."
    )
    lines.append("")
    if not hotspots:
        lines.append("No hotspots detected above threshold.")
        return "\n".join(lines) + "\n"
    lines += [
        f"| # | Label | Nuclide | Peak H*(10) rate [{unit}] | Total cps | H*(10) rate / cps vs site "
        "| Deviation [MAD-sigma] | Consistent | Dose explained |",
        "|---|---|---|---:|---:|---:|---:|---|---|",
    ]
    flagged, unexplained = [], []
    for h in hotspots:
        r_txt = f"{h['h10_per_cps_ratio']:.2f}x" if h.get("h10_per_cps_ratio") is not None else "inf"
        z_txt = f"{h['h10_per_cps_sigma']:+.1f}" if h.get("h10_per_cps_sigma") is not None else "+inf"
        ok = bool(h.get("spectrum_consistent", True))
        explained = not h.get("dose_unexplained", False)
        lines.append(
            f"| #{h['id']} | {h.get('label', h['nuclide'])} | {h['nuclide']} "
            f"| {h['peak_uSv_h']:.2f} | {h.get('total_cps', 0.0):.1f} | {r_txt} | {z_txt} "
            f"| {'yes' if ok else '**NO**'} | {'yes' if explained else '**NO**'} |"
        )
        if not ok:
            flagged.append(h)
        elif h.get("dose_note"):
            unexplained.append(h)
    if flagged or unexplained:
        lines.append("")
        for h in flagged:
            note = h["note"].replace("uSv/h", unit)
            lines.append(f"- **Warning (#{h['id']}):** {note} Kept off-limits conservatively; "
                         "verify with a handheld dosimeter before excavation.")
        for h in unexplained:
            note = h["dose_note"].replace("uSv/h", unit)
            lines.append(f"- **Note (#{h['id']}, {h['nuclide']}):** {note} Verify with a handheld "
                         "dosimeter before excavation.")
    return "\n".join(lines) + "\n"


def append_consistency_reports(out_dir: Path, survey: Survey, hotspots: list[dict],
                               cfg: Config) -> None:
    """Append the dose-vs-spectrum consistency section to nuclides.md and isolines.md."""
    for fname, micro in (("nuclides.md", "µ"), ("isolines.md", "u")):
        p = Path(out_dir) / fname
        if p.exists():
            section = "\n" + format_consistency_markdown(survey, hotspots, cfg, micro=micro)
            txt = p.read_text(encoding="utf-8")
            marker = "\n## Dose-vs-spectrum consistency\n"
            if marker in txt:
                txt = txt[:txt.index(marker)]
            p.write_text(txt.rstrip() + "\n" + section, encoding="utf-8")


def write_hotspots_geojson(hotspots: list[dict], path: Path) -> None:
    feats = [{"type": "Feature",
              "properties": {k: v for k, v in h.items() if k not in ("lon", "lat")},
              "geometry": {"type": "Point", "coordinates": [h["lon"], h["lat"]]}}
             for h in hotspots]
    Path(path).write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
