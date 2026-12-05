import pytest
from hotspots import geo
from hotspots.io.survey import Grid
import numpy as np

GRID = Grid(xs=np.array([458128.0, 458228.0]), ys=np.array([5549483.0, 5549583.0]), dx=100.0, dy=100.0)


def test_wgs84_roundtrip():
    lon, lat = geo.to_wgs84(458178.0275, 5549533.632)
    assert lon == pytest.approx(14.41527, abs=1e-4)
    assert lat == pytest.approx(50.09659, abs=1e-4)
    e, n = geo.from_wgs84(lon, lat)
    assert e == pytest.approx(458178.0275, abs=1e-3)
    assert n == pytest.approx(5549533.632, abs=1e-3)


def test_convergence_sign():
    assert -0.6 < geo.convergence_deg(458178, 5549533) < -0.3


def test_site_original_and_shift():
    o = geo.site_transform({}, GRID)
    lon, lat = geo.to_wgs84(*GRID.center)
    assert o["center_lon"] == pytest.approx(lon) and o["center_lat"] == pytest.approx(lat)
    assert o["rotation_deg"] == 0
    s = geo.site_transform({"shift_e": 100, "shift_n": 0, "rotation_deg": 30}, GRID)
    assert s["center_lon"] > o["center_lon"] and s["rotation_deg"] == 30


def test_site_latlon():
    s = geo.site_transform({"lat": 50.1, "lon": 14.39, "rotation_deg": 5}, GRID)
    assert (s["center_lat"], s["center_lon"], s["rotation_deg"]) == (50.1, 14.39, 5)


def test_site_calibration_points_passthrough():
    pts = [{"lat": 50.1, "lon": 14.4, "label": "A", "note": "corner"}, {"lat": 50, "lon": 14, "label": "B"}]
    site = {"lat": 50.1, "lon": 14.4, "calibration_points": pts}
    assert geo.site_transform(site, GRID)["calibration_points"] == pts
    assert "calibration_points" not in geo.site_transform({"lat": 1, "lon": 2}, GRID)


def test_site_name_passthrough():
    assert geo.site_transform({"lat": 1, "lon": 2, "name": " Mentor site "}, GRID)["name"] == "Mentor site"
    assert "name" not in geo.site_transform({"lat": 1, "lon": 2}, GRID)
    assert "name" not in geo.site_transform({"lat": 1, "lon": 2, "name": "  "}, GRID)


@pytest.mark.parametrize("pts", [
    {"lat": 1, "lon": 2, "label": "x"},
    [{"lat": 91, "lon": 2, "label": "x"}],
    [{"lat": 1, "lon": "2", "label": "x"}],
    [{"lat": 1, "lon": 2}],
])
def test_site_calibration_points_invalid(pts):
    with pytest.raises(ValueError):
        geo.site_transform({"lat": 1, "lon": 2, "calibration_points": pts}, GRID)
