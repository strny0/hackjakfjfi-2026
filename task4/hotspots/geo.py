"""Coordinate helpers: EPSG:3045 (ETRS89 / UTM 33N) <-> WGS84 and site placement."""
from __future__ import annotations

from pyproj import Proj, Transformer

from .io.survey import Grid

_TO = Transformer.from_crs("EPSG:3045", "EPSG:4326", always_xy=True)
_FROM = Transformer.from_crs("EPSG:4326", "EPSG:3045", always_xy=True)
_PROJ = Proj("EPSG:3045")


def to_wgs84(e, n):
    """(easting, northing) -> (lon, lat); array-friendly."""
    return _TO.transform(e, n)


def from_wgs84(lon, lat):
    """(lon, lat) -> (easting, northing); array-friendly."""
    return _FROM.transform(lon, lat)


def convergence_deg(e: float, n: float) -> float:
    """Meridian convergence: true north minus grid north, degrees."""
    lon, lat = to_wgs84(e, n)
    return float(_PROJ.get_factors(lon, lat).meridian_convergence)


def site_transform(site: dict, grid: Grid) -> dict:
    """Where the survey is placed: {center_lat, center_lon, rotation_deg}.

    {} = original location; {lat, lon, rotation_deg} = explicit centre;
    {shift_e, shift_n, rotation_deg} = grid centre shifted in metres.
    name: a placement with a name is listed in site management as a site of its own (same results).
    """
    rot = site.get("rotation_deg", 0)
    if "lat" in site and "lon" in site:
        lat, lon = site["lat"], site["lon"]
    else:
        e, n = grid.center
        lon, lat = to_wgs84(e + site.get("shift_e", 0), n + site.get("shift_n", 0))
    out = {"center_lat": lat, "center_lon": lon, "rotation_deg": rot}
    if "calibration_points" in site:
        out["calibration_points"] = _calibration_points(site["calibration_points"])
    if isinstance(site.get("name"), str) and site["name"].strip():
        out["name"] = site["name"].strip()
    return out


def _calibration_points(points) -> list[dict]:
    """Validate landmark points {lat, lon, label[, note]}; passed through unchanged."""
    if not isinstance(points, list):
        raise ValueError("calibration_points must be a list")
    for p in points:
        if not isinstance(p, dict):
            raise ValueError(f"calibration point must be a mapping: {p!r}")
        for key, lim in (("lat", 90), ("lon", 180)):
            v = p.get(key)
            if isinstance(v, bool) or not isinstance(v, (int, float)) or abs(v) > lim:
                raise ValueError(f"calibration point {key} must be a number in [-{lim}, {lim}]: {p!r}")
        if not isinstance(p.get("label"), str):
            raise ValueError(f"calibration point needs a string label: {p!r}")
    return points
