"""Hotspot decay projection: half-life math, threshold crossing, and the anomaly skip."""
from __future__ import annotations

from pathlib import Path
import math
import numpy as np
import pytest

from hotspots.config import Config
from hotspots.io.survey import Grid, Survey
from hotspots.report.report import (
    DAYS_PER_YEAR,
    NUCLIDE_HALF_LIFE_Y,
    build_report,
    decay_dose_rate,
    estimate_background_h10_uSv_h,
    project_hotspot_decay,
    years_below_threshold,
)


def test_half_life_constants_and_halving():
    assert NUCLIDE_HALF_LIFE_Y["Cs-137"] == pytest.approx(30.08)
    assert NUCLIDE_HALF_LIFE_Y["Co-60"] == pytest.approx(5.271)
    assert NUCLIDE_HALF_LIFE_Y["Co-57"] * DAYS_PER_YEAR == pytest.approx(271.7)
    assert NUCLIDE_HALF_LIFE_Y["Ir-192"] * DAYS_PER_YEAR == pytest.approx(73.83)

    for nuc, th in NUCLIDE_HALF_LIFE_Y.items():
        assert decay_dose_rate(100.0, th, 0.0) == pytest.approx(100.0)
        assert decay_dose_rate(100.0, th, th) == pytest.approx(50.0)
        assert decay_dose_rate(100.0, th, 2.0 * th) == pytest.approx(25.0)
        assert decay_dose_rate(100.0, th, 3.0 * th) == pytest.approx(12.5)
        # With non-decaying background floor: only net (peak - bg) halves
        assert decay_dose_rate(100.0, th, 0.0, bg_uSv_h=20.0) == pytest.approx(100.0)
        assert decay_dose_rate(100.0, th, th, bg_uSv_h=20.0) == pytest.approx(60.0)
        assert decay_dose_rate(100.0, th, 2.0 * th, bg_uSv_h=20.0) == pytest.approx(40.0)
        assert decay_dose_rate(100.0, th, 100.0 * th, bg_uSv_h=20.0) == pytest.approx(20.0)


def test_threshold_crossing_years_background_floor_and_never():
    # Exact powers of 2 -> exact integer multiples of half-life (zero and nonzero floor)
    assert years_below_threshold(20.0, 10.0, NUCLIDE_HALF_LIFE_Y["Cs-137"]) == pytest.approx(30.08)
    assert years_below_threshold(18.0, 10.0, NUCLIDE_HALF_LIFE_Y["Cs-137"], bg_uSv_h=2.0) == pytest.approx(30.08)
    assert years_below_threshold(40.0, 10.0, NUCLIDE_HALF_LIFE_Y["Co-60"]) == pytest.approx(10.542)
    assert years_below_threshold(9.5, 10.0, NUCLIDE_HALF_LIFE_Y["Cs-137"], bg_uSv_h=0.2) == 0.0
    # Floor at or above threshold: never drops below
    assert math.isinf(years_below_threshold(20.0, 10.0, NUCLIDE_HALF_LIFE_Y["Cs-137"], bg_uSv_h=10.0))
    assert math.isinf(years_below_threshold(20.0, 10.0, NUCLIDE_HALF_LIFE_Y["Cs-137"], bg_uSv_h=12.0))

    p_never = project_hotspot_decay(
        {"id": 5, "nuclide": "Cs-137", "peak_uSv_h": 20.0, "spectrum_consistent": True},
        off_limits_uSv_h=10.0,
        bg_uSv_h=10.0,
    )
    assert p_never["projected"] is True
    assert math.isinf(p_never["below_off_limits_y"])
    assert p_never["below_off_limits_label"] == "never (background >= threshold)"

    p_co60 = project_hotspot_decay(
        {"id": 1, "nuclide": "Co-60", "peak_uSv_h": 40.0, "spectrum_consistent": True},
        off_limits_uSv_h=10.0,
    )
    assert p_co60["projected"] is True
    assert p_co60["below_off_limits_y"] == pytest.approx(10.542)
    assert p_co60["below_off_limits_label"] == "+10.5 y"
    assert p_co60["projected_uSv_h"][1.0] == pytest.approx(40.0 * 2.0 ** (-1.0 / 5.271))
    assert p_co60["projected_uSv_h"][5.0] == pytest.approx(40.0 * 2.0 ** (-5.0 / 5.271))
    assert p_co60["projected_uSv_h"][30.0] == pytest.approx(40.0 * 2.0 ** (-30.0 / 5.271))

    p_ir192 = project_hotspot_decay(
        {"id": 2, "nuclide": "Ir-192", "peak_uSv_h": 40.0, "spectrum_consistent": True},
        off_limits_uSv_h=10.0,
    )
    assert p_ir192["projected"] is True
    assert p_ir192["below_off_limits_y"] == pytest.approx(2.0 * 73.83 / DAYS_PER_YEAR)
    assert p_ir192["below_off_limits_label"] == "+0.40 y"

    p_below = project_hotspot_decay(
        {"id": 3, "nuclide": "Cs-137", "peak_uSv_h": 9.5, "spectrum_consistent": True},
        off_limits_uSv_h=10.0,
        bg_uSv_h=0.2,
    )
    assert p_below["projected"] is True
    assert p_below["below_off_limits_y"] == 0.0
    assert p_below["below_off_limits_label"] == "already below"

    p_outer = project_hotspot_decay(
        {"id": 3, "nuclide": "Cs-137", "peak_uSv_h": 9.5, "spectrum_consistent": True},
        off_limits_uSv_h=10.0,
        bg_uSv_h=0.2,
        in_outer_band=True,
        k_sigma=2.0,
    )
    assert p_outer["projected"] is True
    assert p_outer["below_off_limits_y"] == 0.0
    assert p_outer["below_off_limits_label"] == "below nominally; inside outer k=2 band"

    p_unk = project_hotspot_decay(
        {"id": 4, "nuclide": "unknown", "peak_uSv_h": 15.0, "spectrum_consistent": True},
        off_limits_uSv_h=10.0,
    )
    assert p_unk["projected"] is False
    assert p_unk["below_off_limits_label"] == "n/a"


def test_anomaly_hotspot_is_not_projected_and_report_renders_table():
    anom = {
        "id": 1, "e": 458178.0, "n": 5549533.0, "lat": 50.096588, "lon": 14.415267,
        "peak_uSv_h": 49.59, "nuclide": "Co-60", "net_cps": 14.9,
        "spectrum_consistent": False, "h10_per_cps_ratio": 116.4, "h10_per_cps_sigma": 33.3,
        "depth_m": None, "depth_method": "not_estimated:extended",
    }
    above = {
        "id": 2, "e": 458189.0, "n": 5549511.0, "lat": 50.096391, "lon": 14.415423,
        "peak_uSv_h": 20.0, "nuclide": "Cs-137", "net_cps": 8000.0,
        "spectrum_consistent": True, "h10_per_cps_ratio": 0.95, "h10_per_cps_sigma": -0.3,
        "depth_m": None, "depth_method": "not_estimated:extended",
    }
    below = {
        "id": 3, "e": 458164.0, "n": 5549513.0, "lat": 50.096407, "lon": 14.415073,
        "peak_uSv_h": 9.5, "nuclide": "Cs-137", "net_cps": 4100.0,
        "spectrum_consistent": True, "h10_per_cps_ratio": 0.91, "h10_per_cps_sigma": -0.7,
        "depth_m": None, "depth_method": "not_estimated:extended",
    }

    p_anom = project_hotspot_decay(anom, off_limits_uSv_h=10.0, bg_uSv_h=0.2)
    assert p_anom["projected"] is False
    assert p_anom["projected_uSv_h"] == {}
    assert p_anom["below_off_limits_y"] is None
    assert p_anom["below_off_limits_label"] == "not projected: nuclide not confirmed by spectrum"

    grid = Grid(xs=np.array([458178.0, 458179.0]), ys=np.array([5549533.0, 5549534.0]), dx=1.0, dy=1.0)
    survey = Survey(
        grid=grid,
        h10=np.full((2, 2), 2e-7),  # 0.200 uSv/h constant background floor
        spectra=np.zeros((2, 2, 1024), dtype=np.float32),
        e_lo=3.0 * np.arange(1024),
    )
    cfg = Config(name="decay_test", input=Path("dummy.csv"), out_dir=Path("out"))
    bg_val, n_cold = estimate_background_h10_uSv_h(survey, cfg)
    assert bg_val == pytest.approx(0.2) and n_cold == 4

    l1 = {
        "reached": [1, 10], "not_reached": [100],
        "max_raw_uSv_h": 49.59, "max_smoothed_uSv_h": 28.75,
        "areas": {10.0: {"raw": 23.9, "smoothed": 26.5}}, "off_limits_polys": [],
    }
    l2 = {
        "Co-60": {"present": True, "significance": 49.9, "threshold": 5.0, "forced": False},
        "Cs-137": {"present": True, "significance": 254.1, "threshold": 5.0, "forced": False},
    }
    md = build_report("dummy.csv", cfg, survey, l1, l2, [anom, above, below], {"layers": []})

    assert "## Decay projection" in md
    assert "| Co-60? (unconfirmed, 14.9 cps, site L2 49.9 sigma) | ANOMALY (116x, +33.3 MAD-sigma) |" in md
    assert "| Cs-137 (8000.0 cps, site L2 254.1 sigma) |" in md
    assert "Site natural background floor: **0.200 uSv/h**" in md
    assert "| #1 | Co-60? (unconfirmed) | 5.271 y | 49.59 | - | - | - | not projected: nuclide not confirmed by spectrum |" in md
    # Net decay above 0.200 uSv/h floor:
    # 20.0 -> 0.2 + 19.8 * 2^(-t/30.08): +1y=19.55, +5y=17.85, +30y=10.12, below 10 -> +30.5 y
    assert "| #2 | Cs-137 | 30.08 y | 20.00 | 19.55 | 17.85 | 10.12 | +30.5 y |" in md
    # 9.5 -> 0.2 + 9.3 * 2^(-t/30.08): +1y=9.29, +5y=8.49, +30y=4.86, already below (no band passed)
    assert "| #3 | Cs-137 | 30.08 y | 9.50 | 9.29 | 8.49 | 4.86 | already below |" in md
    assert "above the constant natural background floor" in md.lower()

    # With off-limits band: 9.5 uSv/h falls inside outer k=2 band, 5.0 uSv/h stays already below
    far_below = {
        "id": 4, "e": 458150.0, "n": 5549500.0, "lat": 50.096300, "lon": 14.414880,
        "peak_uSv_h": 5.0, "nuclide": "Cs-137", "net_cps": 2000.0,
        "spectrum_consistent": True, "h10_per_cps_ratio": 0.95, "h10_per_cps_sigma": -0.2,
        "depth_m": None, "depth_method": "not_estimated:extended",
    }
    l1_band = dict(l1, off_limits_band={
        "inner_area_m2": 10.0, "nominal_area_m2": 23.9, "outer_area_m2": 153.4,
        "n_certainly_above": 10, "n_possibly_above": 40, "n_below": 50,
        "count_quantum": 6.0, "median_rel_stat": 0.01, "cal_rel_uncertainty": 0.15,
        "k_sigma": 2.0, "pos_cells": 1, "pos_m": 1.0,
    })
    md_band = build_report("dummy.csv", cfg, survey, l1_band, l2, [below, far_below], {"layers": []})
    assert "| #3 | Cs-137 | 30.08 y | 9.50 | 9.29 | 8.49 | 4.86 | below nominally; inside outer k=2 band |" in md_band
    assert "| #4 | Cs-137 | 30.08 y | 5.00 |" in md_band and "| already below |" in md_band

    # High-background survey where background >= threshold reports never
    survey_hi = Survey(
        grid=grid,
        h10=np.full((2, 2), 12e-6),  # 12 uSv/h >= 10 uSv/h off-limits
        spectra=np.zeros((2, 2, 1024), dtype=np.float32),
        e_lo=3.0 * np.arange(1024),
    )
    md_hi = build_report("dummy.csv", cfg, survey_hi, l1, l2, [above], {"layers": []})
    assert "never (background >= threshold)" in md_hi
