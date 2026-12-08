"""site_import helpers, fix_crs and the readings formats it adds (KML, KMZ, GeoTIFF)."""
import io
import json
import subprocess
import sys
import zipfile

import numpy as np
import pytest
import rasterio
from pyproj import Transformer
from rasterio.transform import from_origin

from hotspots.io.readings import parse_readings
from hotspots.io.site_import import feature_level, find_nuclide, fix_crs, plan_site, unit_factor

KROVAK = "EPSG:5514"


def geotiff(arr, crs="EPSG:3045", transform=None) -> bytes:
    arr = np.asarray(arr, "float32")
    b = io.BytesIO()
    with rasterio.open(b, "w", driver="GTiff", width=arr.shape[1], height=arr.shape[0], count=1, dtype="float32",
                       crs=crs, transform=transform or from_origin(458128.0, 5549493.0, 2, 2), nodata=np.nan) as ds:
        ds.write(arr, 1)
    return b.getvalue()


@pytest.mark.parametrize("text,factor", [("uSv/h", 1), ("Dose [µSv/h]", 1), ("nSv_h", 1e-3), ("mSv/h", 1e3),
                                         ("Sv/h", 1e6), ("dose_map_nSv.tif", 1e-3), ("survey", None), ("H10", None)])
def test_unit_factor(text, factor):
    assert unit_factor(text) == factor


@pytest.mark.parametrize("texts,nuc", [(("Cs-137.tif",), "Cs-137"), (("map_cs137",), "Cs-137"), (("CO 60",), "Co-60"),
                                       (("Am241 cps",), "Am-241"), (("Tc-99m",), "Tc-99m"), (("dose",), None),
                                       (("Ir_192_net",), "Ir-192"), (("I-131",), "I-131"), (("ABC123",), None)])
def test_find_nuclide(texts, nuc):
    assert find_nuclide(*texts) == nuc


@pytest.mark.parametrize("props,hint,out", [
    ({"level_uSv_h": 10}, "", (10, "dose")), ({"Level": "2.5"}, "iso_nSv.geojson", (2.5e-3, "dose")),
    ({"value": 40}, "co60_cps.geojson", (40, "cps")), ({"level_cps": 7}, "", (7, "cps")),
    ({"name": "100 nSv/h"}, "", (0.1, "dose")), ({"name": "fence"}, "", None), ({"H10": 2e-6}, "", (2, "dose"))])
def test_feature_level(props, hint, out):
    got = feature_level(props, hint)
    assert got == out if out is None else (pytest.approx(got[0]) == out[0] and got[1] == out[1])


def test_plan_site_tif_crs_wins_and_csv_in_degrees_is_refused(tmp_path):
    (tmp_path / "dose.tif").write_bytes(geotiff(np.ones((4, 4)) * 1e-7, crs=KROVAK,
                                                transform=from_origin(-743000, -1043000, 1, 1)))
    plan = plan_site(tmp_path, None, "EPSG:32633")
    assert (plan["kind"], plan["mode"], plan["crs"]) == ("dataset", "convert", KROVAK)
    assert "not the form's EPSG:32633" in plan["files"][0]["recognised"]
    (tmp_path / "dose.tif").unlink()
    (tmp_path / "s.csv").write_text("X,Y,H10\n14.4,50.1,1e-7\n")
    with pytest.raises(ValueError, match="projected CRS in metres"):
        plan_site(tmp_path, "dataset", "4326")


def test_fix_crs_moves_pipeline_output_to_the_real_crs(tmp_path):
    """The pipeline read Krovak X / Y as EPSG:3045; fix_crs puts every coordinate where it really is."""
    x, y = -743000.0, -1043000.0
    as3045 = Transformer.from_crs("EPSG:3045", "EPSG:4326", always_xy=True)
    real = Transformer.from_crs(KROVAK, "EPSG:4326", always_xy=True)
    c_wrong = list(as3045.transform(x, y))
    m = {"crs": "EPSG:3045", "grid": {"bounds_3045": [x - 10, y - 10, x + 10, y + 10], "center_3045": [x, y],
                                      "center_wgs84": c_wrong, "convergence_deg": 0.0,
                                      "corners_wgs84": [list(as3045.transform(x + dx, y + dy)) for dx, dy in
                                                        ((-10, -10), (10, -10), (10, 10), (-10, 10))]},
         "sites": {"original": {"center_lat": c_wrong[1], "center_lon": c_wrong[0], "rotation_deg": 0},
                   "placed": {"center_lat": 50.0, "center_lon": 14.0, "rotation_deg": 10}}, "default_site": "placed"}
    (tmp_path / "manifest.json").write_text(json.dumps(m))
    (tmp_path / "maps").mkdir()
    (tmp_path / "maps" / "Cs-137_cps.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {}, "geometry": {"type": "Polygon", "coordinates": [[
            list(as3045.transform(x + 1, y + 2)), list(as3045.transform(x + 3, y + 2)), list(as3045.transform(x, y))]]}}]}))
    (tmp_path / "maps" / "Cs-137_cps.tif").write_bytes(geotiff(np.ones((2, 2))))
    fix_crs(tmp_path, "5514")
    out = json.loads((tmp_path / "manifest.json").read_text())
    assert out["crs"] == KROVAK and out["grid"]["center_wgs84"] == pytest.approx(list(real.transform(x, y)))
    assert out["grid"]["corners_wgs84"][2] == pytest.approx(list(real.transform(x + 10, y + 10)))
    assert out["grid"]["bounds"] == [x - 10, y - 10, x + 10, y + 10]
    assert out["sites"]["original"]["center_lon"] == pytest.approx(real.transform(x, y)[0])
    assert out["sites"]["placed"] == m["sites"]["placed"]  # a chosen placement does not move
    assert abs(out["grid"]["convergence_deg"]) > 1  # Krovak's grid north is far from true north
    ring = json.loads((tmp_path / "maps" / "Cs-137_cps.geojson").read_text())["features"][0]["geometry"]["coordinates"][0]
    assert ring[0] == pytest.approx(list(real.transform(x + 1, y + 2)))
    with rasterio.open(tmp_path / "maps" / "Cs-137_cps.tif") as ds:
        assert ds.crs.to_epsg() == 5514


KML_READINGS = b'''<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>
<Placemark><name>r1</name><ExtendedData><Data name="dose_nSv_h"><value>250</value></Data></ExtendedData>
 <Point><coordinates>14.40,50.10,0</coordinates></Point></Placemark>
<Placemark><name>0.8 uSv/h</name><Point><coordinates>14.41,50.11</coordinates></Point></Placemark>
<Placemark><name>no dose</name><Point><coordinates>14.42,50.12</coordinates></Point></Placemark>
<Placemark><name>track</name><LineString><coordinates>14.4,50.1 14.5,50.2</coordinates></LineString></Placemark>
</Document></kml>'''


def test_readings_kml_and_kmz_points():
    r = parse_readings(KML_READINGS, "walk.kml")
    assert r["format"] == "kml" and r["total_rows"] == 3 and r["skipped"] == 1
    assert [(x["lat"], x["lon"], x["uSv_h"]) for x in r["readings"]] == [(50.1, 14.4, 0.25), (50.11, 14.41, 0.8)]
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("doc.kml", KML_READINGS)
    r = parse_readings(b.getvalue(), "walk.kmz")
    assert r["format"] == "kmz" and r["count"] == 2
    assert parse_readings(b.getvalue(), "")["format"] == "kmz"  # found by the .kml member, not the name
    with pytest.raises(ValueError, match="no dose property"):
        parse_readings(b'<kml><Placemark><Point><coordinates>14,50</coordinates></Point></Placemark></kml>', "a.kml")


def test_readings_geotiff_cells_in_another_crs_thinned():
    arr = np.full((300, 200), 2e-7)  # Sv/h like the hackathon map
    arr[0, 0] = np.nan
    arr[150, 100] = 5e-5
    r = parse_readings(geotiff(arr, crs=KROVAK, transform=from_origin(-743000, -1043000, 1, 1)), "map.tif", max_n=1000)
    assert r["format"] == "geotiff" and r["count"] <= 1000 and r["truncated"] and r["cell_step"] == 8
    assert r["total_rows"] == 60000
    lon, lat = Transformer.from_crs(KROVAK, "EPSG:4326", always_xy=True).transform(-743000 + 8.5, -1043000 - 0.5)
    first = r["readings"][0]  # cell (0, 0) is empty: the first kept cell is (0, 8)
    assert (first["lat"], first["lon"]) == (pytest.approx(lat, abs=1e-6), pytest.approx(lon, abs=1e-6))
    assert first["uSv_h"] == pytest.approx(0.2)
    small = parse_readings(geotiff(np.array([[1.0, 2.0], [3.0, -9999.0]])), "")  # magic bytes, no name needed
    assert small["count"] == 3 and small["skipped"] == 0 and small["every"] == 1
    with pytest.raises(ValueError, match="not a readable GeoTIFF"):
        parse_readings(b"II*\x00garbage", "x.tif")


def test_runs_as_a_module():
    r = subprocess.run([sys.executable, "-W", "error", "-m", "hotspots.io.site_import"], capture_output=True, text=True)
    assert r.returncode == 2 and "usage: python -m hotspots.io.site_import" in r.stderr + r.stdout
