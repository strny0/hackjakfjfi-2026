import logging
import numpy as np
import pandas as pd
import pytest

from hotspots.config import Config
from hotspots.io.survey import cross_check_geotiff, detect_grid, load_survey, validate_live_time
from hotspots.io.raster import write_geotiff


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


def test_cross_check_geotiff_clean_match(tiny_csv, tmp_path):
    s = load_survey(tiny_csv)
    tif = tmp_path / "ok.tif"
    write_geotiff(tif, s.h10, s.grid)
    assert cross_check_geotiff(s, tif) == []


def test_cross_check_geotiff_warns_on_mismatches(tiny_csv, tmp_path, caplog):
    import rasterio
    from rasterio.transform import Affine, from_origin

    s = load_survey(tiny_csv)
    xmin, ymin, _, ymax = s.grid.bounds
    ny, nx = s.h10.shape

    # 1. Wrong CRS + shifted origin + scaled values (1e6x unit mismatch)
    bad_tif = tmp_path / "bad.tif"
    with rasterio.open(
        bad_tif, "w", driver="GTiff", height=ny, width=nx, count=1,
        dtype="float32", crs="EPSG:4326", nodata=np.nan,
        transform=from_origin(xmin + 10.0, ymax, s.grid.dx, s.grid.dy),
    ) as ds:
        ds.write(np.flipud((s.h10 * 1e6).astype(np.float32)), 1)
    with caplog.at_level(logging.WARNING):
        warns = cross_check_geotiff(s, bad_tif)
    assert any("EPSG:3045" in w for w in warns)
    assert any("origin" in w for w in warns)
    assert any("median relative difference" in w or "peak" in w for w in warns)

    # 2. South-up GeoTIFF with matching values (warns about south-up, no value mismatch)
    su_tif = tmp_path / "south_up.tif"
    with rasterio.open(
        su_tif, "w", driver="GTiff", height=ny, width=nx, count=1,
        dtype="float32", crs="EPSG:3045", nodata=np.nan,
        transform=Affine(s.grid.dx, 0.0, xmin, 0.0, s.grid.dy, ymin),
    ) as ds:
        ds.write(s.h10.astype(np.float32), 1)
    warns_su = cross_check_geotiff(s, su_tif)
    assert any("south-up" in w for w in warns_su)
    assert not any("correlation" in w or "relative difference" in w or "peak" in w for w in warns_su)

    # 3. Shape mismatch
    small_tif = tmp_path / "small.tif"
    with rasterio.open(
        small_tif, "w", driver="GTiff", height=ny - 1, width=nx, count=1,
        dtype="float32", crs="EPSG:3045", nodata=np.nan,
        transform=from_origin(xmin, ymax, s.grid.dx, s.grid.dy),
    ) as ds:
        ds.write(np.zeros((ny - 1, nx), dtype=np.float32), 1)
    warns_sh = cross_check_geotiff(s, small_tif)
    assert any("shape" in w for w in warns_sh)


def test_resolve_input_skips_macos_zip_metadata(tiny_csv, tmp_path):
    """A zip made on macOS holds __MACOSX/._<name>.csv (AppleDouble), which sorts before
    a CSV named in lower case; it must not be taken as the survey."""
    import zipfile
    from hotspots.config import Config
    from hotspots.io import resolve_input
    z = tmp_path / "survey.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.write(tiny_csv, "survey.csv")
        f.writestr("__MACOSX/._survey.csv", b"\x00\x05\x16\x07 AppleDouble")
        f.writestr("._survey.csv", b"\x00\x05\x16\x07 AppleDouble")
    cfg = Config(name="t", input=z, out_dir=tmp_path / "o", base_dir=tmp_path)
    csv, tif = resolve_input(cfg)
    assert csv.name == "survey.csv" and "__MACOSX" not in csv.parts
    assert tif is None
