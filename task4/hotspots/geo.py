"""Coordinate helpers: EPSG:3045 (ETRS89 / UTM 33N) <-> WGS84 and site placement."""
from __future__ import annotations

from pyproj import Proj, Transformer

from .io import Grid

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
    """
    rot = site.get("rotation_deg", 0)
    if "lat" in site and "lon" in site:
        lat, lon = site["lat"], site["lon"]
    else:
        e, n = grid.center
        lon, lat = to_wgs84(e + site.get("shift_e", 0), n + site.get("shift_n", 0))
    return {"center_lat": lat, "center_lon": lon, "rotation_deg": rot}
