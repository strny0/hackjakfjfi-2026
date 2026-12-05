import logging
import numpy as np
import pandas as pd
import pytest

from hotspots.config import Config
from hotspots.io import detect_grid, load_survey, validate_live_time


def test_detect_grid_spacing(tiny_csv):
    df = pd.read_csv(tiny_csv, usecols=["X", "Y"])
    g = detect_grid(df.X.to_numpy(), df.Y.to_numpy())
    assert g.dx == g.dy == 2.0
    assert len(g.xs) == 7 and len(g.ys) == 5
    assert g.bounds == (458127.0, 5549482.0, 458141.0, 5549492.0)


def test_load_survey_missing_cell_is_nan(tiny_csv):
    s = load_survey(tiny_csv)
    assert np.isnan(s.h10[0, 0])
    assert s.h10[2, 3] == 5e-6
    assert s.spectra.shape == (5, 7, 1024)
    assert s.spectra.dtype == np.float32
    assert s.e_lo[1] == 3.0
    assert s.e_mid[0] == 1.5


def test_validate_live_time_uses_csv_column_and_warns_on_mismatch(tiny_csv, tmp_path, caplog):
    df = pd.read_csv(tiny_csv)
    df = pd.concat([df, pd.DataFrame({"live_time_s": np.full(len(df), 60.0)})], axis=1)
    p = tmp_path / "with_lt.csv"
    df.to_csv(p, index=False)
    s = load_survey(p)
    assert s.live_time_s == pytest.approx(60.0)
    cfg = Config(name="t", input=p, out_dir=tmp_path / "out", live_time_s=180.0)
    with caplog.at_level(logging.WARNING):
        eff, warns = validate_live_time(s, cfg)
    assert eff == pytest.approx(60.0)
    assert any("differs from configured" in w for w in warns)


def test_validate_live_time_checks_total_counts_and_cps_columns(tiny_csv, tmp_path):
    df = pd.read_csv(tiny_csv)
    ch_cols = [c for c in df.columns if c.startswith("ch_")]
    spec_sum = df[ch_cols].sum(axis=1)

    # Matching total_counts -> no warning
    df_ok = df.copy()
    df_ok["total_counts"] = spec_sum
    p_ok = tmp_path / "tot_ok.csv"
    df_ok.to_csv(p_ok, index=False)
    cfg = Config(name="t", input=p_ok, out_dir=tmp_path / "out", live_time_s=180.0)
    _, warns = validate_live_time(load_survey(p_ok), cfg)
    assert warns == []

    # Mismatched total_counts (2x off) -> warning
    df_bad = df.copy()
    df_bad["total_counts"] = spec_sum * 2.0
    p_bad = tmp_path / "tot_bad.csv"
    df_bad.to_csv(p_bad, index=False)
    _, warns = validate_live_time(load_survey(p_bad), cfg)
    assert any("total-count column" in w for w in warns)

    # total_cps implying 60s when config says 180s -> warning
    df_cps = df.copy()
    df_cps["total_cps"] = spec_sum / 60.0
    p_cps = tmp_path / "tot_cps.csv"
    df_cps.to_csv(p_cps, index=False)
    _, warns = validate_live_time(load_survey(p_cps), cfg)
    assert any("implies live_time_s" in w for w in warns)


def test_validate_live_time_sensitivity_sanity_without_columns(tiny_csv, tmp_path):
    df = pd.read_csv(tiny_csv)
    # Give realistic 180 s background (~74k counts at 0.25 uSv/h -> ~1640 cps/(uSv/h))
    ch_cols = [c for c in df.columns if c.startswith("ch_")]
    df[ch_cols] = 72.0  # 72 * 1024 = 73,728 counts
    df["H10"] = 2.5e-7
    p = tmp_path / "realistic.csv"
    df.to_csv(p, index=False)
    s = load_survey(p)
    cfg_ok = Config(name="t", input=p, out_dir=tmp_path / "out", live_time_s=180.0)
    _, warns_ok = validate_live_time(s, cfg_ok)
    assert warns_ok == []
    cfg_wrong = Config(name="t", input=p, out_dir=tmp_path / "out", live_time_s=1.0)
    _, warns_bad = validate_live_time(s, cfg_wrong)
    assert any("sensitivity" in w for w in warns_bad)
