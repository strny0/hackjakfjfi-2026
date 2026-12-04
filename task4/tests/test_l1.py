import json

import numpy as np
import pytest
from shapely.geometry import MultiPolygon, Point, Polygon

from hotspots.config import Config
from hotspots.io import Grid, Survey
from hotspots.l1_isolines import contour_polygons, run_l1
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
