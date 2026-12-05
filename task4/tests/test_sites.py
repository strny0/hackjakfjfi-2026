import io
import json
import sys
import time
import zipfile

import numpy as np
import pytest
import rasterio
import yaml
from fastapi.testclient import TestClient
from pyproj import Transformer
from rasterio.transform import from_origin

from hotspots.server import sites
from hotspots.config import Config, load_config
from hotspots.server.app import create_app

TOKEN = "t0ken"
ADMIN = {"X-Hotspots-Admin": TOKEN}

# Stand-in for `python -m hotspots run --config <file>`: reads the generated config like the CLI does and
# writes a manifest with the placement; a `mode` file beside the config ("fail" or "sleep") selects a failure.
FAKE = r'''
import json, sys, time
from pathlib import Path
sys.path.insert(0, ".")  # cwd = task4, like `python -m hotspots`
from hotspots.config import load_config
cfg = load_config(sys.argv[-1])
mode = Path(sys.argv[-1]).parent.joinpath("mode").read_text() if Path(sys.argv[-1]).parent.joinpath("mode").exists() else ""
print("fake pipeline for", cfg.name, flush=True)
if mode == "fail":
    print("Traceback: boom", flush=True); sys.exit(3)
if mode == "sleep":
    time.sleep(30)
out = Path(cfg.out_dir); out.mkdir(parents=True)
site = cfg.sites[cfg.default_site]
sites = {k: {"center_lat": v.get("lat", 50.0), "center_lon": v.get("lon", 14.0), "rotation_deg": v.get("rotation_deg", 0)}
         for k, v in cfg.sites.items()}
(out / "manifest.json").write_text(json.dumps({"sites": sites, "default_site": cfg.default_site,
                                               "nuclides": sorted(cfg.nuclides)}))
'''


@pytest.fixture
def env(tmp_path, monkeypatch):
    for k in ("HOTSPOTS_ADMIN_TOKEN", "GOOGLE_MAPS_API_KEY"):
        monkeypatch.delenv(k, raising=False)
    script = tmp_path / "fake_pipeline.py"
    script.write_text(FAKE)
    monkeypatch.setattr(sites, "pipeline_cmd", lambda conf: [sys.executable, str(script), str(conf)])
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<html>hi</html>")
    res = tmp_path / "results"
    res.mkdir()
    (res / "manifest.json").write_text(json.dumps(
        {"sites": {"ntk": {"center_lat": 50.1, "center_lon": 14.39, "rotation_deg": -90.9}}, "default_site": "ntk"}))
    cfg = Config(name="t", input=tmp_path / "in", out_dir=res, base_dir=tmp_path)

    def make(**kw):
        return TestClient(create_app(cfg, res, web, logs_dir=tmp_path / "logs", dotenv_path=tmp_path / "none.env",
                                     sites_dir=tmp_path / "sites", **kw))
    return make, tmp_path


def geotiff(arr, crs="EPSG:3045", transform=None, **tags) -> bytes:
    """A float32 GeoTIFF (north-up unless transform says otherwise) as bytes."""
    arr = np.asarray(arr, "float32")
    b = io.BytesIO()
    with rasterio.open(b, "w", driver="GTiff", width=arr.shape[1], height=arr.shape[0], count=1, dtype="float32",
                       crs=crs, transform=transform or from_origin(458128.0, 5549493.0, 2, 2), nodata=np.nan) as ds:
        ds.write(arr, 1)
        if tags:
            ds.update_tags(**tags)
    return b.getvalue()


def bump(n=40, peak=2e-5, bg=1e-7, at=(25, 12), sigma=2.5):
    """n x n dose field in Sv/h, row 0 = north, one Gaussian peak at (row, col)."""
    j, i = np.mgrid[0:n, 0:n]
    return bg + peak * np.exp(-((j - at[0]) ** 2 + (i - at[1]) ** 2) / (2 * sigma ** 2))


def dataset_zip(csv_path, extra=()):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.write(csv_path, "Dataset/Hackathon_data.csv")
        z.writestr("Dataset/Complete_dose_map.tif", geotiff(np.full((5, 7), 1e-7)))
        z.writestr("Dataset/readme.txt", "units: Sv/h")
        z.writestr("__MACOSX/Dataset/._readme.txt", "junk")
        for name, data in extra:
            z.writestr(name, data)
    return b.getvalue()


POINT_GJ = (b'{"type":"FeatureCollection","features":[{"type":"Feature","properties":{},'
            b'"geometry":{"type":"Point","coordinates":[14,50]}}]}')


def post(c, files, headers=ADMIN, **fields):
    return c.post("/api/sites", headers=headers, data={"name": "Test field", **fields},
                  files=[("files[]", f) for f in files] or [("files[]", ("", b""))])  # an empty file input


def wait(c, sid, timeout=30):
    t0 = time.time()
    while time.time() - t0 < timeout:
        j = c.get(f"/api/sites/{sid}/job").json()
        if j["state"] in ("done", "failed"):
            return j
        time.sleep(0.1)
    raise AssertionError(f"job still {j['state']}")


def test_list_builtin_and_creation_open_without_token(env, tiny_csv, monkeypatch):
    monkeypatch.setattr(sites, "CREATE_RATE", (2, 3600.0))
    make, _ = env
    c = make()
    r = c.get("/api/sites").json()
    assert r["creation_enabled"] is True
    assert r["sites"] == [{"id": "ntk", "name": "NTK site", "builtin": True, "results_url": "/results/",
                           "center": {"lat": 50.1, "lon": 14.39}, "rotation_deg": -90.9, "created": None,
                           "state": "done"}]
    # no token needed to upload (an empty upload gets past the gate and is refused as empty)
    assert post(c, [], headers={}).status_code == 400
    assert post(c, [], headers={}).status_code == 400
    r = post(c, [], headers={})  # per client address: at most CREATE_RATE uploads per window
    assert r.status_code == 429
    assert c.delete("/api/sites/x", headers=ADMIN).status_code == 403  # deleting another's site still needs the token
    assert c.get("/results/manifest.json").status_code == 200  # the built-in results are still the /results mount


def test_create_run_and_serve(env, tiny_csv, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_ADMIN_TOKEN", TOKEN)
    make, tmp = env
    c = make()
    r = post(c, [("Dataset.zip", dataset_zip(tiny_csv))], lat="50.08", lon="14.42", rotation_deg="30",
             nuclides="cs-137, Co-60")
    assert r.status_code == 202, r.text
    sid = r.json()["id"]
    assert sid.startswith("test-field-") and r.json()["job"]["state"] in ("queued", "running", "done")
    j = wait(c, sid)
    assert j["state"] == "done" and j["error"] is None and "fake pipeline for" in j["log_tail"]
    assert j["started"] and j["finished"]
    m = c.get(f"/results/sites/{sid}/manifest.json")
    assert m.status_code == 200 and m.headers["cache-control"] == "no-store"
    assert m.json()["default_site"] == "placed" and m.json()["nuclides"] == ["Co-60", "Cs-137"]
    assert [x["id"] for x in c.get("/api/sites").json()["sites"]] == ["ntk"]  # listed to its owner or the admin
    s = c.get("/api/sites", headers=ADMIN).json()["sites"]
    assert [x["id"] for x in s] == ["ntk", sid]
    assert s[1]["bytes"] > 0
    assert s[1] | {"created": None, "bytes": 0} == {
        "id": sid, "name": "Test field", "builtin": False, "results_url": f"/results/sites/{sid}/",
        "center": {"lat": 50.08, "lon": 14.42}, "rotation_deg": 30, "created": None, "state": "done",
        "nuclides": ["Cs-137", "Co-60"], "error": None, "kind": "dataset", "files": r.json()["files"],
        "mine": False, "shared": False, "n_editors": 0, "bytes": 0}
    assert r.json()["kind"] == "dataset" and r.json()["mode"] == "pipeline" and r.json()["crs"] == "EPSG:3045"
    by = {f["name"]: f for f in r.json()["files"]}
    assert by["Hackathon_data.csv"]["roles"] == ["survey"] and "1024 spectrum channels" in by[
        "Hackathon_data.csv"]["recognised"]
    assert by["Complete_dose_map.tif"]["roles"] == ["dose"] and "cross-check" in by[
        "Complete_dose_map.tif"]["recognised"]
    assert by["readme.txt"]["roles"] == []
    # The generated config: the server's config with input / out_dir / sites / nuclides overridden.
    d = tmp / "sites" / sid
    conf = yaml.safe_load((d / "config.yaml").read_text())
    assert conf["sites"] == {"original": {}, "placed": {"lat": 50.08, "lon": 14.42, "rotation_deg": 30.0}}
    cfg = load_config(d / "config.yaml")
    assert cfg.input == (d / "input").resolve() and cfg.out_dir == (d / "results.tmp").resolve()
    assert sorted(p.name for p in (d / "input").iterdir()) == ["Complete_dose_map.tif", "Hackathon_data.csv",
                                                                "readme.txt"]
    assert not (d / "results.tmp").exists()
    # Only results/ is served: not the config, the inputs or site.json.
    for path in ("site.json", "../site.json", "..%2Fsite.json", "%2E%2E/config.yaml", "../input/readme.txt"):
        assert c.get(f"/results/sites/{sid}/{path}").status_code == 404, path
    assert c.get("/results/sites/no-such/manifest.json").status_code == 404
    assert not list((tmp / "sites").glob(".upload-*"))


def test_separate_files_and_original_placement(env, tiny_csv, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_ADMIN_TOKEN", TOKEN)
    make, _ = env
    c = make()
    r = post(c, [("survey.csv", tiny_csv.read_bytes()), ("dose.tif", geotiff(np.full((5, 7), 1e-7)))])
    assert r.status_code == 202, r.text
    sid = r.json()["id"]
    assert wait(c, sid)["state"] == "done"
    assert c.get(f"/results/sites/{sid}/manifest.json").json()["default_site"] == "original"


@pytest.mark.parametrize("files,fields,msg", [
    ([], {}, "no files"),
    ([("x.zip", "ZIP:../evil.csv")], {}, "unsafe path"),
    ([("x.zip", "ZIP:/abs.csv")], {}, "unsafe path"),
    ([("x.zip", "ZIP:run.py")], {}, "only .tif"),
    ([("x.zip", b"not a zip")], {}, "not a zip"),
    ([("run.sh", b"x")], {}, "only .tif"),
    ([("dose.tif", b"II*")], {}, "not a readable GeoTIFF"),
    ([("a.csv", b"X,Y,Z\n1,2,3\n")], {}, "H10 missing"),
    ([("a.csv", b"X,Y,H10\n1,2,3\n"), ("b.csv", b"X,Y,H10\n1,2,3\n")], {}, "one survey CSV, found 2"),
    ([("r.csv", b"lat,lon,uSv_h\n50,14,1\n")], {}, "import them in a session"),
    ([("a.csv", b"X,Y,H10\n1,2,3\n"), ("p.geojson", POINT_GJ)], {},
     "a survey CSV is a dataset"),
    ([("a.csv", b"X,Y,H10\n1,2,3\n")], {"kind": "results"}, "a survey CSV is a dataset"),
    ([("a.csv", b"X,Y,H10\n1,2,3\n")], {"kind": "map"}, "kind must be"),
    ([("a.csv", b"X,Y,H10\n1,2,3\n")], {"crs": "EPSG:4326"}, "projected CRS in metres"),
    ([("a.csv", b"X,Y,H10\n1,2,3\n")], {"crs": "nonsense"}, "unknown coordinate system"),
    ([("p.geojson", POINT_GJ)], {"kind": "dataset"}, "use kind results"),
    ([("e.geojson", b'{"type":"FeatureCollection","features":[]}')], {}, "nothing usable"),
    ([("x.geojson", b"{not json")], {}, "not valid JSON"),
    ([("a.tif", "TIF"), ("b.tif", "TIF")], {"kind": "results"}, "several dose rasters"),
    ([("a.tif", "TIF"), ("b.tif", "TIF")], {"kind": "dataset"}, "may have one GeoTIFF"),
    (["DATA"], {"nuclides": "Pu-239"}, "unknown nuclide"),
    (["DATA"], {"lat": "50"}, "both lat and lon"),
    (["DATA"], {"lat": "95", "lon": "14"}, "lat must be between"),
    (["DATA"], {"name": " "}, "name is required"),
    (["DATA"], {"lat": "50", "lon": "14", "landmarks": "{nope"}, "landmarks: a JSON list"),
    (["DATA"], {"lat": "50", "lon": "14", "landmarks": '[{"lat": 95, "lon": 14}]'}, "landmark lat must be between"),
    (["DATA"], {"lat": "50", "lon": "14", "landmarks": '[{"lat": 50}]'}, "each point needs lat and lon"),
    (["DATA"], {"lat": "50", "lon": "14", "landmarks": "[" + ",".join(['{"lat":50,"lon":14}'] * 21) + "]"}, "at most 20"),
    (["DATA"], {"landmarks": '[{"lat": 50, "lon": 14}]'}, "landmarks need a placement"),
])
def test_upload_validation(env, tiny_csv, monkeypatch, files, fields, msg):
    monkeypatch.setenv("HOTSPOTS_ADMIN_TOKEN", TOKEN)
    make, tmp = env
    c = make()
    parts = []
    for f in files:
        if f == "DATA":
            parts.append(("d.zip", dataset_zip(tiny_csv)))
        elif f[1] == "TIF":
            parts.append((f[0], geotiff(bump(10))))
        elif isinstance(f[1], str) and f[1].startswith("ZIP:"):
            parts.append((f[0], dataset_zip(tiny_csv, [(f[1][4:], "x")])))
        else:
            parts.append(f)
    r = post(c, parts, **fields)
    assert r.status_code == 400 and msg in r.json()["detail"], r.text
    assert [p.name for p in (tmp / "sites").iterdir()] == []  # nothing left behind


def test_failed_and_timed_out_runs(env, tiny_csv, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_ADMIN_TOKEN", TOKEN)
    monkeypatch.setattr(sites, "JOB_TIMEOUT_S", 1)
    make, tmp = env
    c = make()
    real = sites.pipeline_cmd

    def cmd(conf):  # the fake reads <site>/mode
        (conf.parent / "mode").write_text("fail" if "fail" in conf.parent.name else "sleep")
        return real(conf)
    monkeypatch.setattr(sites, "pipeline_cmd", cmd)
    a = post(c, [("d.zip", dataset_zip(tiny_csv))], name="fail me").json()["id"]
    b = post(c, [("d.zip", dataset_zip(tiny_csv))], name="slow").json()["id"]
    ja = wait(c, a)
    assert ja["state"] == "failed" and "exit code 3" in ja["error"] and "boom" in ja["log_tail"]
    jb = wait(c, b)
    assert jb["state"] == "failed" and "did not finish" in jb["error"]
    for sid in (a, b):
        assert c.get(f"/results/sites/{sid}/manifest.json").status_code == 404
        assert not (tmp / "sites" / sid / "results.tmp").exists()


def test_delete_and_limits(env, tiny_csv, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_ADMIN_TOKEN", TOKEN)
    monkeypatch.setattr(sites, "MAX_SITES", 1)
    make, _ = env
    c = make()
    old = post(c, [("d.zip", dataset_zip(tiny_csv))]).json()["id"]
    wait(c, old)
    r = post(c, [("d.zip", dataset_zip(tiny_csv))])  # over MAX_SITES: the oldest site makes room
    assert r.status_code == 202 and r.json()["evicted"] == [old]
    assert c.get(f"/api/sites/{old}/job").status_code == 404
    sid = r.json()["id"]
    wait(c, sid)
    assert c.delete("/api/sites/ntk", headers=ADMIN).status_code == 400
    assert c.delete(f"/api/sites/{sid}").status_code == 401
    assert c.delete(f"/api/sites/{sid}", headers=ADMIN).json() == {"ok": True}
    assert c.get(f"/api/sites/{sid}/job").status_code == 404
    assert c.get(f"/results/sites/{sid}/manifest.json").status_code == 404
    assert c.delete(f"/api/sites/{sid}", headers=ADMIN).status_code == 404
    assert post(c, [("d.zip", dataset_zip(tiny_csv))]).status_code == 202


def test_upload_size_limit(env, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_ADMIN_TOKEN", TOKEN)
    monkeypatch.setattr(sites, "MAX_UPLOAD_BYTES", 1000)
    make, tmp = env
    r = post(make(), [("big.csv", b"X,Y,H10\n" + b"1" * 100_000)])
    assert r.status_code == 413
    assert not list((tmp / "sites").iterdir())


def test_restart_fails_interrupted_runs_and_resumes_queued(env, tiny_csv, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_ADMIN_TOKEN", TOKEN)
    make, tmp = env
    c = make()
    a = post(c, [("d.zip", dataset_zip(tiny_csv))], name="a").json()["id"]
    b = post(c, [("d.zip", dataset_zip(tiny_csv))], name="b").json()["id"]
    wait(c, a), wait(c, b)
    for sid, state in ((a, "running"), (b, "queued")):  # as a killed server left them
        p = tmp / "sites" / sid / "site.json"
        p.write_text(json.dumps(json.loads(p.read_text()) | {"state": state}))
    (tmp / "sites" / ".upload-dead").mkdir()
    c2 = make()
    ja = c2.get(f"/api/sites/{a}/job").json()
    assert ja["state"] == "failed" and "restart" in ja["error"]
    assert wait(c2, b)["state"] == "done"
    assert not (tmp / "sites" / ".upload-dead").exists()


# Real imports: site_import runs in a subprocess; only the spectra pipeline is faked.

KROVAK = "EPSG:5514"  # S-JTSK / Krovak East North, Prague is about (-743000, -1043000)


def to_wgs(crs, x, y):
    return Transformer.from_crs(crs, "EPSG:4326", always_xy=True).transform(x, y)


def run_site(c, files, **fields):
    r = post(c, files, **fields)
    assert r.status_code == 202, r.text
    sid = r.json()["id"]
    j = wait(c, sid, timeout=180)
    assert j["state"] == "done", j

    def get(path):
        g = c.get(f"/results/sites/{sid}/{path}")
        assert g.status_code == 200, path
        return g.json() if path.endswith(("json", "geojson")) else g.content
    return r.json(), get, j


def near(lonlat, crs, x, y, tol_m=1.5):
    lon, lat = to_wgs(crs, x, y)
    assert abs(lonlat[0] - lon) * 71_000 < tol_m and abs(lonlat[1] - lat) * 111_000 < tol_m, (lonlat, lon, lat)


@pytest.fixture
def admin(env, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_ADMIN_TOKEN", TOKEN)
    return env[0]()


def test_dataset_geotiff_alone_south_up(admin):
    # Row 0 = south (positive y step), like the hackathon's Complete_dose_map.tif; the peak is 25 rows below the
    # north edge, 12 columns from the west edge (2 m cells).
    arr = bump(40, at=(25, 12))
    tif = geotiff(arr[::-1], transform=rasterio.Affine(2, 0, 458128.0, 0, 2, 5549413.0))
    r, get, j = run_site(admin, [("Complete_dose_map.tif", tif)], lat="50.1", lon="14.4")
    assert (r["kind"], r["mode"], r["crs"]) == ("dataset", "convert", "EPSG:3045")
    assert "dose-rate raster, 40 x 40 cells" in r["files"][0]["recognised"]
    assert "nuclide analysis skipped" in j["log_tail"]
    m = get("manifest.json")
    assert m["crs"] == "EPSG:3045" and m["grid"]["bounds_3045"] == [458128.0, 5549413.0, 458208.0, 5549493.0]
    assert [x["id"] for x in m["layers"]] == ["dose", "isolines"] and m["default_site"] == "placed"
    assert m["sites"]["placed"]["center_lat"] == 50.1 and m["import"]["kind"] == "dataset"
    assert set(m["layers"][1]["colors"]) == {"1", "10"}
    iso = get("isolines_total.geojson")["features"]
    assert [f["properties"]["level_uSv_h"] for f in iso] == [1, 10] and all(
        f["properties"]["smoothed"] is False and f["properties"]["area_m2"] > 0 for f in iso)
    hs = get("hotspots.geojson")["features"]
    assert len(hs) == 1 and hs[0]["properties"]["peak_uSv_h"] == pytest.approx(20.1, rel=0.02)
    near(hs[0]["geometry"]["coordinates"], "EPSG:3045", 458128 + 2 * 12.5, 5549493 - 2 * 25.5)
    assert get("app/dose_grid.json")["nx"] == 40 and get("app/dose.png")[:4] == b"\x89PNG"


def krovak_csv(sep=";", cols=("x", "y", "h10")):
    arr = bump(30, at=(10, 20))
    rows = [sep.join(cols)]
    for j in range(30):
        for i in range(30):
            rows.append(sep.join(map(str, (-743000 + i, -1043000 - j, arr[j, i]))))  # 1 m grid, row 0 = north
    return ("\n".join(rows) + "\n").encode(), (-743000 + 20, -1043000 - 10)


def test_dataset_csv_alone_without_spectra_in_another_crs(admin):
    data, peak = krovak_csv()
    r, get, _ = run_site(admin, [("survey.csv", data)], crs="5514")
    assert (r["kind"], r["mode"], r["crs"]) == ("dataset", "convert", KROVAK)
    assert "no full spectra" in r["files"][0]["recognised"]
    m = get("manifest.json")
    assert m["crs"] == KROVAK and m["default_site"] == "original"
    hs = get("hotspots.geojson")["features"]
    assert len(hs) == 1 and hs[0]["properties"]["nuclide"] is None
    near(hs[0]["geometry"]["coordinates"], KROVAK, *peak)
    near(m["grid"]["center_wgs84"], KROVAK, -743000 + 14.5, -1043000 - 14.5)


def test_dataset_geotiff_and_csv_crs_from_the_geotiff(admin):
    data, peak = krovak_csv(",", ("X", "Y", "H10"))
    tif = geotiff(np.full((30, 30), 1e-7), crs=KROVAK, transform=from_origin(-743000.5, -1042999.5, 1, 1))
    r, get, _ = run_site(admin, [("survey.csv", data), ("dose.tif", tif)])
    assert r["crs"] == KROVAK and r["mode"] == "convert"
    assert "not used" in next(f for f in r["files"] if f["name"] == "dose.tif")["recognised"]
    near(get("hotspots.geojson")["features"][0]["geometry"]["coordinates"], KROVAK, *peak)


def test_dataset_with_spectra_in_another_crs_runs_the_pipeline_then_the_import(admin, tiny_csv, monkeypatch, tmp_path):
    step = tmp_path / "import_step.py"
    step.write_text("print('import step for', __import__('sys').argv[-1])\n")
    monkeypatch.setattr(sites, "convert_cmd", lambda d: [sys.executable, str(step), str(d)])
    r, _, j = run_site(admin, [("survey.csv", tiny_csv.read_bytes())], crs="EPSG:5514")
    assert (r["mode"], r["crs"]) == ("pipeline", KROVAK)
    assert j["log_tail"].index("fake pipeline for") < j["log_tail"].index("import step for")


def wgs_square(lon, lat, d):
    return [[[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]]]


def gj(*features):
    return json.dumps({"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": p, "geometry": {"type": t, "coordinates": c}} for t, c, p in features]}).encode()


def test_results_geojson(admin):
    iso = gj(("Polygon", wgs_square(14.4, 50.1, 0.0004), {"level_uSv_h": 1}),
             ("Polygon", wgs_square(14.4, 50.1, 0.0001), {"level": 10}))
    hot = gj(("Point", [14.4, 50.1], {"peak_uSv_h": 12.5, "label": "Cs-137 source", "radius_m": 2}),
             ("Point", [14.4003, 50.1], {"dose_rate": 3}))
    cs = gj(("LineString", [[14.3998, 50.1], [14.4002, 50.1001]], {"level_cps": 50}))
    x, y = Transformer.from_crs("EPSG:4326", "EPSG:3045", always_xy=True).transform(14.4, 50.1)
    fence = gj(("LineString", [[x - 30, y - 30], [x + 30, y - 30], [x + 30, y + 30]], {"name": "fence"}))
    r, get, _ = run_site(admin, [("isolines.geojson", iso), ("hotspots.json", hot), ("Cs-137_contours.geojson", cs),
                                 ("fence.geojson", fence)])
    assert (r["kind"], r["mode"]) == ("results", "convert")
    by = {f["name"]: f for f in r["files"]}
    assert by["isolines.geojson"]["roles"] == ["isolines"] and "at 1, 10 uSv/h" in by["isolines.geojson"]["recognised"]
    assert by["hotspots.json"]["roles"] == ["hotspots"] and by["Cs-137_contours.geojson"]["roles"] == ["nuclide-lines"]
    assert by["fence.geojson"]["roles"] == ["outlines"] and "not lon/lat" in by["fence.geojson"]["recognised"]
    m = get("manifest.json")
    assert [x["id"] for x in m["layers"]] == ["isolines", "Cs-137-lines", "outlines"]
    assert set(m["layers"][0]["colors"]) == {"1", "10"} and m["crs"] == "EPSG:4326"
    hs = get("hotspots.geojson")["features"]
    assert [(h["properties"]["id"], h["properties"]["peak_uSv_h"], h["properties"]["nuclide"],
             h["properties"]["radius_m"]) for h in hs] == [(1, 12.5, "Cs-137", 2), (2, 3, None, 1.0)]
    assert get("maps/Cs-137_cps.geojson")["features"][0]["properties"]["level_cps"] == 50
    fence_c = get("outlines.geojson")["features"][0]["geometry"]["coordinates"]
    assert fence_c[0] == pytest.approx(list(to_wgs("EPSG:3045", x - 30, y - 30)))
    sw, _, ne, _ = m["grid"]["corners_wgs84"]  # the features' bounding box
    assert sw[0] < 14.3996 and ne[1] > 50.1004


KML = '''<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Folder>
 <Placemark><name>10 µSv/h</name><LineString><coordinates>14.4,50.1,0 14.4001,50.1001,0 14.4002,50.1</coordinates>
 </LineString></Placemark>
 <Placemark><name>inner</name><ExtendedData><Data name="level"><value>1</value></Data></ExtendedData>
  <Polygon><outerBoundaryIs><LinearRing><coordinates>14.39,50.09 14.41,50.09 14.41,50.11 14.39,50.09</coordinates>
  </LinearRing></outerBoundaryIs></Polygon></Placemark>
 <Placemark><name>1 uSv/h</name><MultiGeometry><LineString><coordinates>14.4,50.1 14.5,50.2</coordinates></LineString>
  <LineString><coordinates>14.45,50.1 14.5,50.1</coordinates></LineString></MultiGeometry></Placemark>
 <Placemark><name>Hotspot A</name><description>Peak 35 uSv/h, Ir-192</description>
  <Point><coordinates>14.4005,50.1005,0</coordinates></Point></Placemark>
</Folder></Document></kml>'''


def test_results_kml(admin):
    r, get, _ = run_site(admin, [("survey.kml", KML.encode())], name="KML site")
    assert r["files"][0]["format"] == "KML" and r["files"][0]["roles"] == ["isolines", "hotspots"]
    iso = get("isolines_total.geojson")["features"]
    assert sorted(f["properties"]["level_uSv_h"] for f in iso) == [1, 1, 1, 10]
    h = get("hotspots.geojson")["features"][0]
    assert h["properties"]["peak_uSv_h"] == 35 and h["properties"]["nuclide"] == "Ir-192"
    assert h["properties"]["label"] == "Hotspot A" and h["geometry"]["coordinates"] == [14.4005, 50.1005]


def kmz(png_size=(20, 10)):
    from PIL import Image
    img = io.BytesIO()
    Image.new("RGBA", png_size, (255, 0, 0, 200)).save(img, "PNG")
    doc = '''<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
     <GroundOverlay><name>Cs-137 net count rate</name><Icon><href>files/cs.png</href></Icon>
      <LatLonBox><north>50.102</north><south>50.1</south><east>14.404</east><west>14.4</west></LatLonBox>
     </GroundOverlay>
     <Schema id="s"><SimpleField name="uSv_h" type="float"/></Schema>
     <Placemark><name>P1</name><ExtendedData><SchemaData schemaUrl="#s"><SimpleData name="uSv_h">5</SimpleData>
      </SchemaData></ExtendedData><Point><coordinates>14.401,50.101</coordinates></Point></Placemark>
    </Document></kml>'''
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("doc.kml", doc)
        z.writestr("files/cs.png", img.getvalue())
    return b.getvalue()


def test_results_kmz_with_ground_overlay(admin):
    r, get, _ = run_site(admin, [("export.kmz", kmz())])
    f = r["files"][0]
    assert f["format"] == "KMZ" and f["roles"] == ["hotspots", "overlay"] and "1 ground overlay" in f["recognised"]
    m = get("manifest.json")
    assert [x["id"] for x in m["layers"]] == ["Cs-137"] and m["layers"][0]["file"] == "app/Cs-137.png"
    assert m["grid"]["corners_wgs84"][0] == pytest.approx([14.4, 50.1]) and m["grid"]["corners_wgs84"][2] == \
        pytest.approx([14.404, 50.102])
    from PIL import Image
    png = Image.open(io.BytesIO(get("app/Cs-137.png")))
    assert png.mode == "RGBA" and png.getpixel((png.width // 2, png.height // 2)) == (255, 0, 0, 200)
    assert get("hotspots.geojson")["features"][0]["properties"]["peak_uSv_h"] == 5


def test_results_geotiffs_not_wgs84(admin):
    # A dose map in S-JTSK / Krovak and a Co-60 map in UTM 33N: the Co-60 map is warped onto the dose grid.
    dose = geotiff(bump(40, at=(10, 30)) * 1e6, crs=KROVAK, transform=from_origin(-743000, -1043000, 1, 1),
                   units="uSv/h")
    t = Transformer.from_crs(KROVAK, "EPSG:32633", always_xy=True)
    x0, y0 = t.transform(-743000, -1043000)
    co = geotiff(bump(40, peak=200, bg=0), crs="EPSG:32633", transform=from_origin(x0, y0, 1, 1))
    r, get, _ = run_site(admin, [("dose.tif", dose), ("Co-60_cps.tif", co)])
    assert (r["kind"], r["crs"]) == ("results", KROVAK)
    assert [f["roles"] for f in r["files"]] == [[f"nuclide:Co-60"], ["dose"]]
    m = get("manifest.json")
    assert [x["id"] for x in m["layers"]] == ["dose", "isolines", "Co-60", "Co-60-lines"]
    assert m["crs"] == KROVAK and m["grid"]["bounds"] == [-743000, -1043040, -742960, -1043000]
    near(m["grid"]["corners_wgs84"][3], KROVAK, -743000, -1043000)
    hs = get("hotspots.geojson")["features"]
    assert hs[0]["properties"]["peak_uSv_h"] == pytest.approx(20.1, rel=0.02)
    near(hs[0]["geometry"]["coordinates"], KROVAK, -743000 + 30.5, -1043000 - 10.5)
    assert get("app/Co-60.png")[:4] == b"\x89PNG" and get("maps/Co-60_cps.geojson")["features"]
    assert "isolines computed from the dose raster" in m["import"]["notes"]


def test_kind_auto_results_upload_and_the_plan_in_the_reply_and_the_job(admin):
    """The manager wizard sends kind=auto and a blank crs; the plan comes back in the 202 and in the job."""
    r, _, j = run_site(admin, [("hotspots.geojson", POINT_GJ), ("map.kmz", kmz())], kind="auto", crs="")
    plan = r["plan"]
    assert (plan["kind"], plan["mode"], plan["crs"]) == ("results", "convert", "EPSG:4326")
    assert {f["name"]: f["format"] for f in plan["files"]} == {"hotspots.geojson": "GeoJSON", "map.kmz": "KMZ"}
    assert all(f["recognised"] for f in plan["files"]) and plan["files"] == r["files"]
    assert j["plan"] == plan and r["job"]["plan"] == plan


def test_readings_parse_endpoint_takes_kml_kmz_and_geotiff(admin):
    for name, data, fmt, n in [("survey.kml", KML.encode(), "kml", 1), ("map.kmz", kmz(), "kmz", 1),
                               ("dose.tif", geotiff(bump(10)), "geotiff", 100)]:
        r = admin.post("/api/readings/parse", files={"file": (name, data)})
        assert r.status_code == 200, (name, r.text)
        assert r.json()["format"] == fmt and r.json()["count"] == n and r.json()["every_requested"] == 1


def test_session_qr_of_an_uploaded_site_carries_its_results(admin, monkeypatch):
    import qrcode
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    links = []
    real = qrcode.make
    monkeypatch.setattr(qrcode, "make", lambda data, **kw: links.append(data) or real(data, **kw))
    r, _, _ = run_site(admin, [("hotspots.geojson", POINT_GJ)])
    for site in (r["id"], "ntk", None):
        sid = admin.post("/api/sessions", json={"title": "Dig", "site": site}).json()["id"]
        assert admin.get(f"/api/sessions/{sid}/qr.svg").status_code == 200
    assert links[0].endswith(f"/web/open.html?session={links[0].split('session=')[1].split('&')[0]}&role=operator"
                             f"&results=/results/sites/{r['id']}/")
    assert [u.endswith("&role=operator") for u in links[1:]] == [True, True]


LANDMARKS = '[{"lat": 50.10289, "lon": 14.40281, "label": "Point 1"}, {"lat": 50.10297, "lon": 14.40305, "label": "  "}]'


def test_landmarks_go_to_the_placement_as_calibration_points(admin, tiny_csv, env):
    """The three-point preset: centre on the centroid, the points as the placed site's landmarks."""
    r = post(admin, [("Dataset.zip", dataset_zip(tiny_csv))], lat="50.10298", lon="14.40287", landmarks=LANDMARKS)
    assert r.status_code == 202, r.text
    assert wait(admin, r.json()["id"])["state"] == "done"
    conf = yaml.safe_load((env[1] / "sites" / r.json()["id"] / "config.yaml").read_text())
    assert conf["sites"]["placed"]["calibration_points"] == [
        {"lat": 50.10289, "lon": 14.40281, "label": "Point 1"}, {"lat": 50.10297, "lon": 14.40305, "label": "Point 2"}]
    assert "calibration_points" not in conf["sites"]["original"]
    load_config(env[1] / "sites" / r.json()["id"] / "config.yaml")  # the pipeline's own check (geo._calibration_points)
    # finished results: the import writes them into the manifest (what the phones and the map show)
    res, get, _ = run_site(admin, [("hotspots.geojson", POINT_GJ)], lat="50.10298", lon="14.40287", landmarks=LANDMARKS)
    m = get("manifest.json")
    assert m["default_site"] == "placed" and [p["label"] for p in m["sites"]["placed"]["calibration_points"]] == ["Point 1", "Point 2"]
    assert "calibration_points" not in m["sites"]["original"]


def test_site_qr_opens_the_start_page_on_the_site(admin, monkeypatch):
    import qrcode
    links = []
    real = qrcode.make
    monkeypatch.setattr(qrcode, "make", lambda data, **kw: links.append(data) or real(data, **kw))
    res, _, _ = run_site(admin, [("hotspots.geojson", POINT_GJ)])
    q = admin.get(f"/api/sites/{res['id']}/qr.svg?origin=http://192.168.1.5:8000")
    assert q.status_code == 200 and q.headers["content-type"].startswith("image/svg+xml") and b"<svg" in q.content
    assert links[-1] == f"http://192.168.1.5:8000/web/open.html?results=%2Fresults%2Fsites%2F{res['id']}%2F&site={res['id']}"
    assert admin.get("/api/sites/ntk/qr.svg?origin=http://192.168.1.5:8000").status_code == 200
    assert links[-1] == "http://192.168.1.5:8000/web/open.html?site=ntk"
    assert admin.get("/api/sites/no-such/qr.svg").status_code == 404
    assert sites.site_start_url("http://h", "a b") == "http://h/web/?results=%2Fresults%2Fsites%2Fa+b%2F&site=a+b"


def test_named_placement_of_the_builtin_results_is_a_builtin_site(env, monkeypatch):
    import qrcode
    links = []
    real = qrcode.make
    monkeypatch.setattr(qrcode, "make", lambda data, **kw: links.append(data) or real(data, **kw))
    make, tmp = env
    (tmp / "results" / "manifest.json").write_text(json.dumps({"default_site": "ntk", "sites": {
        "ntk": {"center_lat": 50.1, "center_lon": 14.39, "rotation_deg": -90.9},
        "mentor": {"center_lat": 50.1028686, "center_lon": 14.4027801, "rotation_deg": -155.7, "name": "Mentor site"},
        "plain": {"center_lat": 50.0, "center_lon": 14.0, "rotation_deg": 0}}}))
    c = make()
    assert c.get("/api/sites/mentor/qr.svg?origin=http://192.168.1.5:8000").status_code == 200
    assert links[-1] == "http://192.168.1.5:8000/web/open.html?site=mentor"
    assert c.get("/api/sites/mentor/share").json()["start_url"].endswith("/web/?site=mentor")
    assert c.post("/api/sites/mentor/share/rotate").status_code == 400
    assert c.get("/api/sites/plain/qr.svg").status_code == 404  # unnamed placements are not sites
    assert sites.site_start_url("http://h", "mentor", builtin=True) == "http://h/web/?site=mentor"


def test_builtin_site_links_name_its_default_placement(env, monkeypatch):
    """The built-in site (id ntk) shown at another placement (default_site fjfi): its share link and QR name fjfi,
    since the start page reads ?site=ntk as the NTK placement."""
    import qrcode
    links = []
    real = qrcode.make
    monkeypatch.setattr(qrcode, "make", lambda data, **kw: links.append(data) or real(data, **kw))
    make, tmp = env
    (tmp / "results" / "manifest.json").write_text(json.dumps({"default_site": "fjfi", "sites": {
        "ntk": {"center_lat": 50.1, "center_lon": 14.39, "rotation_deg": -90.9},
        "fjfi": {"center_lat": 50.10287, "center_lon": 14.4029233, "rotation_deg": 0}}}))
    c = make()
    assert c.get("/api/sites/ntk/qr.svg?origin=http://192.168.1.5:8000").status_code == 200
    assert links[-1] == "http://192.168.1.5:8000/web/open.html?site=fjfi"
    assert c.get("/api/sites/ntk/share").json()["start_url"].endswith("/web/?site=fjfi")


def test_site_json_survives_readers_during_updates(tmp_path):
    """Windows: os.replace fails while another thread has site.json open; a poll must never see 'no such site'."""
    import threading
    st = sites.SiteStore(Config(name="t", input=tmp_path / "in", out_dir=tmp_path / "r", base_dir=tmp_path),
                         tmp_path / "s", tmp_path / "r")
    (tmp_path / "s" / "x").mkdir()
    st.write_meta("x", {"state": "queued"})
    stop, missing = threading.Event(), []
    t = threading.Thread(target=lambda: [missing.append(1) for _ in iter(stop.is_set, True) if st.meta("x") is None])
    t.start()
    try:
        for i in range(500):
            st.update("x", i=i)
    finally:
        stop.set()
        t.join()
    assert not missing and st.meta("x")["i"] == 499
