"""End-to-end run: L0 overview, L1 isolines, L2 nuclides, L3 maps, hotspots, app export."""
from __future__ import annotations

from dataclasses import replace
import json
import logging
import time
from pathlib import Path

from .config import Config, validate_config
from .report.export_app import write_manifest
from .analysis.hotspots import append_consistency_reports, find_hotspots, write_hotspots_geojson
from .io.survey import cross_check_geotiff, load_survey, resolve_input, validate_live_time
from .analysis.dose import render_rough
from .analysis.isolines import run_l1
from .analysis.injection import estimate_injection_recovery
from .analysis.nuclides import response_calibration, run_l2
from .analysis.unmix import append_low_energy_report, map_low_energy_excess, run_l3
from .io.n42 import export_n42_spectra
from .report.report import write_report

log = logging.getLogger(__name__)


def run(cfg: Config) -> Path:
    """Run every level and return the path of manifest.json."""
    validate_config(cfg)
    t0 = time.time()
    out = Path(cfg.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    csv, tif = resolve_input(cfg)
    survey = load_survey(csv)
    if tif is not None:
        cross_check_geotiff(survey, tif)
    eff_lt, _ = validate_live_time(survey, cfg)
    if eff_lt != cfg.live_time_s:
        cfg = replace(cfg, live_time_s=eff_lt)
    log.info("loaded %s: grid %d x %d, spacing %g m, live_time_s=%g s", csv.name,
             len(survey.grid.xs), len(survey.grid.ys), survey.grid.dx, cfg.live_time_s)
    render_rough(survey, out / "rough.png")
    l1 = run_l1(survey, cfg)
    l2 = run_l2(survey, cfg)
    cfg_l3, ecal = response_calibration(survey, cfg, l2)
    log.info("L3 detector response: FWHM %.2f %% at 662 keV, peak shifts %s",
             100 * cfg_l3.fwhm_rel_662,
             ", ".join(f"{d:+.1f} keV at {e:g}" for e, d in ecal) or "none measured")
    l3 = run_l3(survey, cfg_l3, l2, ecal)
    low_e = map_low_energy_excess(survey, l3, cfg)
    append_low_energy_report(out, low_e)
    hotspots = find_hotspots(survey, l3, cfg)
    write_hotspots_geojson(hotspots, out / "hotspots.geojson")
    append_consistency_reports(out, survey, hotspots, cfg)
    export_n42_spectra(out / "spectra", survey, hotspots, cfg)
    manifest_path = write_manifest(cfg, survey, l1, l2, l3, hotspots)
    manifest_data = json.loads(manifest_path.read_text(encoding="utf-8"))
    inj_power = estimate_injection_recovery(survey, l2, cfg)
    write_report(out, csv.name, cfg, survey, l1, l2, hotspots, manifest_data,
                 injection_power=inj_power)

    log.info("verdicts: %s", ", ".join(
        f"{n}={'present' if r['present'] else 'absent'} ({r['significance']:.1f} sigma)"
        for n, r in l2.items()))
    log.info("isoline levels reached: %s; not reached: %s (max %.2f uSv/h)",
             l1["reached"], l1["not_reached"], l1["max_raw_uSv_h"])
    log.info("hotspots: %s", "; ".join(
        f"#{h['id']} {h['nuclide']} {h['peak_uSv_h']:.1f} uSv/h r={h['radius_m']:.1f} m"
        + (f" d={h['depth_m']:.2f} m" if h.get("depth_m") is not None else "")
        + ("" if h.get("spectrum_consistent", True) else " [H10/spectrum anomaly]")
        + (" [H10 not explained by spectrum]" if h.get("spectrum_consistent", True)
           and h.get("dose_unexplained") else "")
        for h in hotspots[:5]) + (f" (+{len(hotspots) - 5} more)" if len(hotspots) > 5 else ""))
    log.info("done in %.1f s -> %s", time.time() - t0, out)
    return manifest_path
