"""Level 3 maps on synthetic surveys (helpers shared with test_windows)."""
import json

import numpy as np
import pytest
import rasterio

from hotspots.l3_unmix import contour_levels, map_lines, run_l3
from hotspots.spectra import currie_limits
from hotspots.windows import analyse
from test_windows import _cfg, _co60, _cs137, _survey

CS_AT = (14, 5)
CO_AT = (5, 14)


def _tif(path):
    with rasterio.open(path) as ds:
        return np.flipud(ds.read(1).astype(float))  # row 0 = south, like the grid


def test_contour_levels():
    assert contour_levels(3.3, 4100) == [3.3, 10, 100, 1000]
    assert contour_levels(2.1, 9.6) == [2.1]
    assert contour_levels(5.0, 4.0) == [5.0]


def test_l3_maps_contours_and_files(tmp_path):
    cfg = _cfg(tmp_path)
    survey = _survey([(_cs137, CS_AT, 200_000), (_co60, CO_AT, 20_000)])
    res = run_l3(survey, cfg)
    maps = cfg.out_dir / "maps"
    cs = _tif(maps / "Cs-137_cps.tif")
    assert np.unravel_index(np.nanargmax(cs), cs.shape) == CS_AT
    assert res["Cs-137"]["max_cps"] == pytest.approx(np.nanmax(cs), rel=1e-5)
    assert res["Cs-137"]["max_index"] == list(CS_AT)
    err = _tif(maps / "Cs-137_err.tif")
    assert np.all(err[np.isfinite(err)] > 0)

    # contours: L_D first (flagged), then decades
    gj = json.loads((maps / "Cs-137_cps.geojson").read_text())
    lv = [f["properties"]["level_cps"] for f in gj["features"]]
    assert gj["features"][0]["properties"]["is_detection_limit"] is True
    assert lv == sorted(lv) and lv[1:] == [10.0 ** k for k in range(1, len(lv))]
    assert gj["properties"]["detection_limit_cps"] == pytest.approx(res["Cs-137"]["detection_limit_cps"], abs=1e-3)
    areas = [f["properties"]["area_m2"] for f in gj["features"]]
    assert areas == sorted(areas, reverse=True)

    # Co-60 sums both windows; absent nuclides get an empty collection but their GeoTIFFs
    assert res["Co-60"]["present"] and res["Co-60"]["windows_kev"] == [[1173.2], [1332.5]]
    for absent in ("Ir-192", "Co-57"):
        assert not res[absent]["present"]
        assert json.loads((maps / f"{absent}_cps.geojson").read_text())["features"] == []
        assert (maps / f"{absent}_cps.tif").exists() and (maps / f"{absent}_err.tif").exists()
    assert (maps / "nuclide_maps.png").stat().st_size > 10_000


def test_l3_net_is_sum_of_stripped_windows(tmp_path):
    cfg = _cfg(tmp_path)
    survey = _survey([(_cs137, CS_AT, 100_000), (_co60, CO_AT, 20_000)])
    wa = analyse(survey, cfg)
    res = run_l3(survey, cfg, wa)
    expect = (wa.strip_net["Co-60", 0] + wa.strip_net["Co-60", 1]) / cfg.live_time_s
    assert np.allclose(res["Co-60"]["net_cps"], expect)


def test_l3_detection_limit_is_currie(tmp_path):
    cfg = _cfg(tmp_path)
    survey = _survey([(_cs137, CS_AT, 100_000)], quantum=6)
    wa = analyse(survey, cfg)
    res = run_l3(survey, cfg, wa)
    sig0 = float(np.median(np.sqrt(wa.nuc_var["Cs-137"][wa.bg_ref])))  # counts
    assert res["Cs-137"]["detection_limit_cps"] == pytest.approx(
        currie_limits(sig0, q_eff=6.0, live_time_s=cfg.live_time_s)[1], rel=1e-9)


def test_background_map_is_noise(tmp_path):
    """No source: the net map scatters with its stated error, and its common offset (the error of
    the background-reference median, shared by every point) lies within its stated uncertainty."""
    cfg = _cfg(tmp_path)
    survey = _survey([], seed=5, n=30)
    wa = analyse(survey, cfg)
    res = run_l3(survey, cfg, wa)
    net = res["Cs-137"]["net_cps"] * cfg.live_time_s
    pull = net / np.sqrt(res["Cs-137"]["var_cps"] * cfg.live_time_s ** 2)
    assert 0.85 < np.nanstd(pull) < 1.15
    assert abs(np.nanmean(net)) < 3 * np.sqrt(wa.nuc_off["Cs-137"])


def test_map_lines_all_lines():
    from hotspots.config import Config
    cfg = Config(name="t", input=".", out_dir=".")
    assert map_lines("Ir-192", cfg) == [296.0, 308.5, 316.5, 468.1]
