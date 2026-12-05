import json
import math

import numpy as np
import pytest
from shapely.geometry import MultiPolygon, Point, Polygon

from hotspots.config import Config, load_config, validate_config
from hotspots.io import Grid, Survey
from hotspots.l1_isolines import (
    CELL_BELOW,
    CELL_CERTAINLY_ABOVE,
    CELL_INVALID,
    CELL_POSSIBLY_ABOVE,
    classify_off_limits_cells,
    compute_off_limits_band,
    contour_polygons,
    crossing_fraction,
    run_l1,
)
from hotspots.rasterio_io import write_geotiff

X0, Y0 = 458128.0, 5549483.0


def make_grid(n=41):
    xs = X0 + np.arange(n, dtype=float)
    ys = Y0 + np.arange(n, dtype=float)
    return Grid(xs=xs, ys=ys, dx=1.0, dy=1.0)


def gauss(n=41, amp=10.0, sigma=4.0):
    r = np.arange(n) - n // 2
    rr2 = r[None, :] ** 2 + r[:, None] ** 2
    return amp * np.exp(-rr2 / 2 / sigma**2)


def make_survey(arr_uSv, grid):
    h10 = arr_uSv * 1e-6  # Sv/h
    spectra = np.zeros(h10.shape + (1024,), dtype=np.float32)
    return Survey(grid=grid, h10=h10, spectra=spectra, e_lo=3.0 * np.arange(1024))


def test_contour_area_disc():
    poly = contour_polygons(gauss(), make_grid(), 5.0)
    assert isinstance(poly, MultiPolygon)
    expected = np.pi * (4 * np.sqrt(2 * np.log(2))) ** 2
    assert poly.area == pytest.approx(expected, rel=0.10)


def test_level_not_reached(tmp_path):
    grid = make_grid()
    cfg = Config(name="t", input=tmp_path, out_dir=tmp_path / "out",
                 isoline_levels_uSv_h=[1, 100])
    res = run_l1(make_survey(gauss(), grid), cfg)
    assert res["not_reached"] == [100]
    assert res["reached"] == [1]
    assert res["max_raw_uSv_h"] == pytest.approx(10.0)
    assert res["max_smoothed_uSv_h"] < 10.0
    assert (tmp_path / "out" / "isolines.md").exists()
    assert (tmp_path / "out" / "dose_smoothed.tif").exists()


def test_edge_hotspot_closed():
    grid = make_grid(11)
    arr = np.full((11, 11), 0.1)
    arr[0, 0] = 10.0
    arr[0, 1] = arr[1, 0] = 6.0
    poly = contour_polygons(arr, grid, 5.0)
    assert poly.is_valid and poly.area > 0
    # padding closes the region around the edge sample itself
    assert poly.buffer(1e-6).contains(Point(X0, Y0))
    # whole southern edge hot: region is a strip along the edge, not a bare line
    strip = np.full((11, 11), 0.1)
    strip[0, :] = 10.0
    poly = contour_polygons(strip, grid, 5.0)
    assert poly.is_valid
    assert poly.area > 5.0  # ~10 m long, ~0.5 m deep
    assert poly.buffer(1e-6).contains(Point(X0 + 5, Y0))


def test_nan_is_below_level_and_holes_kept():
    arr = np.full((15, 15), 10.0)
    arr[7, 7] = 0.0  # hole
    arr[0, 0] = np.nan
    poly = contour_polygons(arr, make_grid(15), 5.0)
    assert poly.is_valid
    assert any(len(p.interiors) == 1 for p in poly.geoms)


def test_geojson_property_and_crs(tmp_path):
    grid = make_grid()
    cfg = Config(name="t", input=tmp_path, out_dir=tmp_path,
                 isoline_levels_uSv_h=[1, 5])
    run_l1(make_survey(gauss(), grid), cfg)
    gj = json.loads((tmp_path / "isolines_total.geojson").read_text())
    assert gj["type"] == "FeatureCollection" and len(gj["features"]) == 2
    for f in gj["features"]:
        assert "level_uSv_h" in f["properties"]
        assert f["properties"]["smoothed"] is False
        assert f["properties"]["area_m2"] > 0
        ring = f["geometry"]["coordinates"][0][0]
        lon, lat = ring[0][:2]
        assert 14 < lon < 15 and 50 < lat < 51


def test_geotiff_north_up(tmp_path):
    import rasterio
    grid = make_grid(5)
    arr = np.arange(25, dtype=float).reshape(5, 5)  # row 0 = south
    write_geotiff(tmp_path / "a.tif", arr, grid)
    with rasterio.open(tmp_path / "a.tif") as ds:
        assert ds.crs.to_epsg() == 3045
        assert ds.transform.e < 0  # north-up
        assert ds.bounds.top == pytest.approx(Y0 + 4.5)
        band = ds.read(1)
    assert band[0, 0] == 20 and band[-1, 0] == 0  # flipped


def test_render_rough_without_basemap(tmp_path):
    from hotspots.l0_overview import render_rough
    out = tmp_path / "rough.png"
    render_rough(make_survey(gauss() + 0.1, make_grid()), out, basemap=False)
    assert out.stat().st_size > 1000


def _survey_with_counts(arr_uSv, grid, total_counts=6000.0, quantum=6.0):
    s = make_survey(arr_uSv, grid)
    # Place `quantum` in one channel and the remainder in the next so GCD == quantum.
    n_tot = quantum * max(2, round(total_counts / quantum))
    s.spectra[..., 10] = quantum
    s.spectra[..., 11] = n_tot - quantum
    return s


def test_classify_off_limits_cells_math_and_morphology(tmp_path):
    grid = make_grid(11)
    arr = np.full((11, 11), 0.1, dtype=float)
    arr[0, 0] = np.nan
    arr[5, 5] = 50.0  # single isolated peak cell
    # 3x3 plateau at 20 uSv/h (with cal=0.15, k=2 -> lower bound ~ 13.8 > 10)
    arr[7:10, 7:10] = 20.0
    # Single cell just below threshold (9.0 uSv/h -> upper bound ~ 11.8 >= 10)
    arr[2, 8] = 9.0

    # Noise-free field: the H*(10) scatter estimated from the data is 0, so only the
    # calibration term remains (the spectrum counts no longer set the statistical term)
    survey = _survey_with_counts(arr, grid, total_counts=6000.0, quantum=6.0)

    cfg0 = Config(name="t", input=tmp_path, out_dir=tmp_path,
                  dose_cal_rel_uncertainty=0.15, off_limits_band_k=2.0, off_limits_pos_cells=0)
    res0 = classify_off_limits_cells(survey, cfg0)
    assert res0["count_quantum"] == pytest.approx(6.0)
    assert res0["rel_stat_source"] == "h10_scatter"
    expected_stat = 0.0
    expected_tot = np.hypot(expected_stat, 0.15)
    assert res0["rel_stat"][5, 5] == pytest.approx(expected_stat, abs=1e-12)
    assert res0["rel_tot"][5, 5] == pytest.approx(expected_tot, rel=1e-6)

    cls0 = res0["class_map"]
    assert cls0[0, 0] == CELL_INVALID
    assert cls0[5, 5] == CELL_CERTAINLY_ABOVE
    assert (cls0[7:10, 7:10] == CELL_CERTAINLY_ABOVE).all()
    assert cls0[2, 8] == CELL_POSSIBLY_ABOVE
    assert cls0[1, 1] == CELL_BELOW
    assert res0["n_certainly_above"] == 10  # 1 isolated + 9 plateau
    assert res0["n_possibly_above"] == 1

    # With 1-cell positional erosion/dilation:
    # - isolated peak (5,5) is eroded out of certainly_above, but stays possibly_above (+ 4 neighbours)
    # - 3x3 plateau (7:10, 7:10) erodes to its single center cell (8,8)
    # - cell (2,8) dilates to 5 possibly_above cells
    cfg1 = Config(name="t", input=tmp_path, out_dir=tmp_path,
                  dose_cal_rel_uncertainty=0.15, off_limits_band_k=2.0, off_limits_pos_cells=1)
    res1 = classify_off_limits_cells(survey, cfg1)
    cls1 = res1["class_map"]
    assert cls1[0, 0] == CELL_INVALID
    assert cls1[5, 5] == CELL_POSSIBLY_ABOVE
    assert cls1[5, 6] == CELL_POSSIBLY_ABOVE and cls1[4, 5] == CELL_POSSIBLY_ABOVE
    assert cls1[8, 8] == CELL_CERTAINLY_ABOVE
    assert cls1[7, 7] == CELL_POSSIBLY_ABOVE
    assert res1["n_certainly_above"] == 1
    assert res1["n_possibly_above"] > res0["n_possibly_above"]


def test_off_limits_band_area_ordering(tmp_path):
    grid = make_grid(41)
    cfg = Config(name="t", input=tmp_path, out_dir=tmp_path,
                 off_limits_uSv_h=10.0, dose_cal_rel_uncertainty=0.15,
                 off_limits_band_k=2.0, off_limits_pos_cells=1)

    # Broad hotspot peaking well above threshold: strictly 0 < inner < nominal < outer
    b_broad = compute_off_limits_band(_survey_with_counts(gauss(41, amp=40.0, sigma=4.0), grid), cfg)
    assert 0.0 < b_broad["inner_area_m2"] < b_broad["nominal_area_m2"] < b_broad["outer_area_m2"]

    # Sub-threshold hotspot (9.5 uSv/h vs 10 uSv/h level): inner = nominal = 0 < outer
    b_near = compute_off_limits_band(_survey_with_counts(gauss(41, amp=9.5, sigma=3.0), grid), cfg)
    assert b_near["inner_area_m2"] == 0.0
    assert b_near["nominal_area_m2"] == 0.0
    assert b_near["outer_area_m2"] > 0.0

    # Flat low background: all three zero
    b_low = compute_off_limits_band(_survey_with_counts(np.full((41, 41), 0.1), grid), cfg)
    assert b_low["inner_area_m2"] == 0.0
    assert b_low["nominal_area_m2"] == 0.0
    assert b_low["outer_area_m2"] == 0.0

    # Positional uncertainty monotonicity: pos_cells=1 widens the band vs pos_cells=0
    cfg0 = Config(name="t", input=tmp_path, out_dir=tmp_path,
                  off_limits_uSv_h=10.0, dose_cal_rel_uncertainty=0.15,
                  off_limits_band_k=2.0, off_limits_pos_cells=0)
    b0 = compute_off_limits_band(_survey_with_counts(gauss(41, amp=40.0, sigma=4.0), grid), cfg0)
    assert b_broad["inner_area_m2"] <= b0["inner_area_m2"] <= b0["nominal_area_m2"]
    assert b0["nominal_area_m2"] <= b0["outer_area_m2"] <= b_broad["outer_area_m2"]


def test_off_limits_band_geojson_crs_and_properties(tmp_path):
    grid = make_grid(41)
    cfg = Config(name="t", input=tmp_path, out_dir=tmp_path,
                 isoline_levels_uSv_h=[1, 10, 100], off_limits_uSv_h=10.0)
    res = run_l1(_survey_with_counts(gauss(41, amp=40.0, sigma=4.0), grid), cfg)
    p = tmp_path / "offlimits_band.geojson"
    raw_bytes = p.read_bytes()
    assert b"\r\n" not in raw_bytes
    gj = json.loads(raw_bytes.decode("utf-8"))
    assert gj["type"] == "FeatureCollection"
    feats = gj["features"]
    assert [f["properties"]["band"] for f in feats] == ["inner", "outer"]
    assert [f["properties"]["label"] for f in feats] == [
        "high-confidence off-limits (k = 2)",
        "possibly off-limits (k = 2)",
    ]
    for f in feats:
        props = f["properties"]
        assert props["level_uSv_h"] == pytest.approx(10.0)
        assert props["k_sigma"] == pytest.approx(2.0)
        assert props["cal_rel_uncertainty"] == pytest.approx(0.15)
        assert props["pos_cells"] == 1
        assert props["area_m2"] > 0
        ring = f["geometry"]["coordinates"][0][0]
        lon, lat = ring[0][:2]
        assert 14 < lon < 15 and 50 < lat < 51
    assert feats[0]["properties"]["area_m2"] < feats[1]["properties"]["area_m2"]
    band = res["off_limits_band"]
    assert band["inner_area_m2"] < band["nominal_area_m2"] < band["outer_area_m2"]


def test_off_limits_band_config_validation(tmp_path):
    from pathlib import Path

    with pytest.raises(ValueError, match="dose_cal_rel_uncertainty"):
        validate_config(Config(name="t", input=tmp_path, out_dir=tmp_path,
                               dose_cal_rel_uncertainty=-0.05))
    with pytest.raises(ValueError, match="off_limits_band_k"):
        validate_config(Config(name="t", input=tmp_path, out_dir=tmp_path,
                               off_limits_band_k=0.0))
    with pytest.raises(ValueError, match="off_limits_pos_cells"):
        validate_config(Config(name="t", input=tmp_path, out_dir=tmp_path,
                               off_limits_pos_cells=-1))
    repo_cfg = Path(__file__).resolve().parents[1] / "config.yaml"
    assert load_config(repo_cfg).dose_cal_rel_uncertainty == pytest.approx(0.15)


# --- logarithmic interpolation -------------------------------------------------

def _ramp(n_rows=5, west=0.5, east=1.5):
    g = Grid(xs=X0 + np.arange(2, dtype=float), ys=Y0 + np.arange(n_rows, dtype=float), dx=1.0, dy=1.0)
    a = np.empty((n_rows, 2))
    a[:, 0], a[:, 1] = west, east
    return a, g


def test_crossing_fraction_user_example():
    assert crossing_fraction(0.5, 1.5, 1.0, "linear") == pytest.approx(0.5)
    assert crossing_fraction(0.5, 1.5, 1.0, "log") == pytest.approx(math.log(2) / math.log(3))


@pytest.mark.parametrize("method,t", [("log", math.log(2) / math.log(3)), ("linear", 0.5)])
def test_log_contour_on_ramp(method, t):
    a, g = _ramp()
    mp = contour_polygons(a, g, 1.0, interpolation=method)
    assert not mp.is_empty
    assert mp.bounds[0] == pytest.approx(X0 + t, abs=0.01)


def test_log_contour_nonpositive_values():
    a, g = _ramp()
    a[1, 0], a[2, 0] = 0.0, -1.0
    mp = contour_polygons(a, g, 1.0, interpolation="log")
    assert mp.is_valid and mp.area > 0


def test_level_equal_to_grid_value():
    a = np.full((5, 5), 1.0)
    a[2, 2] = 10.0
    g = make_grid(5)
    log_reached = not contour_polygons(a, g, 10.0, interpolation="log").is_empty
    lin_reached = not contour_polygons(a, g, 10.0, interpolation="linear").is_empty
    assert log_reached == lin_reached


def test_contour_unknown_interpolation():
    a, g = _ramp()
    with pytest.raises(ValueError, match="log"):
        contour_polygons(a, g, 1.0, interpolation="cubic")


def _features(path):
    return json.loads(path.read_text())["features"]


@pytest.mark.parametrize("method,other", [("log", "linear"), ("linear", "log")])
def test_run_l1_writes_both_methods(tmp_path, method, other):
    grid = make_grid()
    cfg = Config(name="t", input=tmp_path, out_dir=tmp_path / "out", isoline_levels_uSv_h=[1, 10],
                 isoline_interpolation=method)
    res = run_l1(make_survey(gauss(amp=20.0), grid), cfg)
    main = _features(tmp_path / "out" / "isolines_total.geojson")
    comp = _features(tmp_path / "out" / f"isolines_{other}.geojson")
    assert main and {f["properties"]["interpolation"] for f in main} == {method}
    assert comp and {f["properties"]["interpolation"] for f in comp} == {other}
    assert all("level_uSv_h" in f["properties"] for f in main + comp)
    assert res["interpolation"] == method and res["comparison_file"] == f"isolines_{other}.geojson"


@pytest.mark.parametrize("method", ["log", "linear"])
def test_off_limits_polygon_follows_method(tmp_path, method):
    grid = make_grid()
    arr = gauss(amp=20.0)
    cfg = Config(name="t", input=tmp_path, out_dir=tmp_path / "out", isoline_levels_uSv_h=[1, 10],
                 off_limits_uSv_h=10, isoline_interpolation=method)
    res = run_l1(make_survey(arr, grid), cfg)
    expected = contour_polygons(arr, grid, 10, interpolation=method).area
    assert sum(p.area for p in res["off_limits_polys"]) == pytest.approx(expected, abs=1e-6)


def test_isolines_md_compares_methods(tmp_path):
    grid = make_grid()
    cfg = Config(name="t", input=tmp_path, out_dir=tmp_path / "out", isoline_levels_uSv_h=[1, 10])
    run_l1(make_survey(gauss(amp=20.0), grid), cfg)
    md = (tmp_path / "out" / "isolines.md").read_text()
    assert "## Interpolation" in md
    assert "63" in md and "0.5" in md and "1.5" in md
    assert "area log [m2]" in md and "area linear [m2]" in md


@pytest.mark.parametrize("method", ["log", "linear"])
def test_off_limits_band_follows_method(tmp_path, method):
    grid = make_grid()
    cfg = Config(name="t", input=tmp_path, out_dir=tmp_path / "out", isoline_levels_uSv_h=[1, 10],
                 off_limits_uSv_h=10, isoline_interpolation=method)
    res = run_l1(_survey_with_counts(gauss(amp=20.0), grid), cfg)
    main = sum(p.area for p in res["off_limits_polys"])
    assert res["off_limits_band"]["nominal_area_m2"] == pytest.approx(main, abs=1e-6)


def test_h10_field_noise_recovers_reading_scatter():
    """4 % lognormal scatter on a background with a point source: the estimate (lower half
    of the field, residual against the 8-neighbour mean) recovers it; the source gradient
    does not inflate it."""
    from hotspots.l1_isolines import h10_field_noise
    rng = np.random.default_rng(4)
    yy, xx = np.mgrid[:60, :60].astype(float)
    truth = 0.2 + 30.0 * 1.05**2 / ((yy - 30) ** 2 + (xx - 30) ** 2 + 1.05**2)
    noisy = truth * np.exp(rng.normal(0.0, 0.04, truth.shape))
    assert h10_field_noise(noisy) == pytest.approx(0.04, rel=0.1)
    assert np.isnan(h10_field_noise(np.full((3, 3), 1.0)))  # too few cells
