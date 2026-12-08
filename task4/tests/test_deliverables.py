import io
import json
import subprocess
import sys
import time
import zipfile

import numpy as np
import pytest
import yaml
from fastapi.testclient import TestClient

from hotspots.config import Config
from hotspots.report import deliverables
from hotspots.server import sites
from hotspots.server.app import create_app

ISO = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"level_uSv_h": 1},
       "geometry": {"type": "Polygon", "coordinates": [[[14.41, 50.09], [14.42, 50.09], [14.42, 50.1], [14.41, 50.09]]]}}]}


def write(p, data=b"x"):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data if isinstance(data, bytes) else json.dumps(data).encode())


def pipeline_results(d, crs="EPSG:3045", default_site="ntk"):
    write(d / "manifest.json", {"name": "t", "crs": crs, "default_site": default_site, "sites": {
        "original": {"center_lat": 50.09, "center_lon": 14.41, "rotation_deg": 0},
        "ntk": {"center_lat": 50.1, "center_lon": 14.39, "rotation_deg": -90.9}},
        "layers": [{"id": "dose"}, {"id": "Cs-137", "present": True}, {"id": "Cs-137-lines", "present": True},
                   {"id": "Co-57", "present": False}, {"id": "Co-57-lines", "present": False}]})
    write(d / "rough.png", b"\x89PNG" + bytes(100))
    write(d / "isolines_total.geojson", ISO)
    write(d / "isolines.md", b"# isolines")
    write(d / "summary_spectrum.png", b"\x89PNG")
    write(d / "nuclides.md", b"# nuclides")
    for n in ("Cs-137", "Co-57"):
        write(d / "maps" / f"{n}_cps.geojson", ISO)
        write(d / "maps" / f"{n}_cps.tif", b"II*\x00")
        write(d / "maps" / f"{n}_cps_raw.tif", b"II*\x00")
        write(d / "maps" / f"{n}_cps.png", b"\x89PNG")
    write(d / "maps" / "excess_100_150_kev_cps.tif", b"II*\x00")
    write(d / "app" / "dose.png", b"\x89PNG")


def uploaded(sites_dir, sid, state="done", **meta):
    d = sites_dir / sid
    write(d / "site.json", {"id": sid, "name": f"Site {sid}", "state": state, **meta})
    (d / "results").mkdir(parents=True, exist_ok=True)
    return d / "results"


@pytest.fixture
def client(tmp_path, monkeypatch):
    for k in ("HOTSPOTS_ADMIN_TOKEN", "GOOGLE_MAPS_API_KEY"):
        monkeypatch.delenv(k, raising=False)
    web, res = tmp_path / "web", tmp_path / "results"
    web.mkdir()
    pipeline_results(res)
    cfg = Config(name="t", input=tmp_path / "in", out_dir=res, base_dir=tmp_path)

    def make():
        return TestClient(create_app(cfg, res, web, logs_dir=tmp_path / "logs", dotenv_path=tmp_path / "none.env",
                                     sites_dir=tmp_path / "sites"))
    return make, tmp_path


def unzip(r):
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "application/zip"
    z = zipfile.ZipFile(io.BytesIO(r.content))
    assert z.testzip() is None
    return z


def test_builtin_site_zip_has_every_deliverable_in_the_assignment_layout(client):
    make, tmp = client
    c = make()
    r = c.get("/api/sites/ntk/deliverables.zip")
    assert 'filename="ntk-deliverables.zip"' in r.headers["content-disposition"]
    z = unzip(r)
    assert sorted(z.namelist()) == sorted([
        "README.txt", "results/rough.png", "results/isolines_total.geojson", "results/isolines.md",
        "results/summary_spectrum.png", "results/nuclides.md", "results/maps/Co-57_cps.geojson",
        "results/maps/Co-57_cps.tif", "results/maps/Cs-137_cps.geojson", "results/maps/Cs-137_cps.tif"])
    # copied as written: original coordinates, never the placement
    assert z.read("results/isolines_total.geojson") == (tmp / "results" / "isolines_total.geojson").read_bytes()
    readme = z.read("README.txt").decode()
    assert "RFC 7946" in readme and "EPSG:3045" in readme and "not applied to any file" in readme
    assert "results/tabletop.mp4  [L4]  a hand-made screen recording" in readme
    j = c.get("/api/sites/ntk/deliverables").json()
    assert j["kind"] == "pipeline" and j["zip"] == "/api/sites/ntk/deliverables.zip"
    assert [m["path"] for m in j["missing"]] == ["results/tabletop.mp4"]
    assert next(f for f in j["files"] if f["path"] == "results/rough.png")["bytes"] == 104
    assert "(present)" in next(f["what"] for f in j["files"] if f["path"] == "results/maps/Cs-137_cps.tif")
    assert all("src" not in f for f in j["files"])


def test_tabletop_video_is_included_when_recorded(client):
    make, tmp = client
    write(tmp / "results" / "tabletop.mp4", bytes(3 * deliverables.CHUNK + 5))
    z = unzip(make().get("/api/sites/ntk/deliverables.zip"))
    info = z.getinfo("results/tabletop.mp4")
    assert info.file_size == 3 * deliverables.CHUNK + 5 and info.compress_type == zipfile.ZIP_STORED
    assert "Nothing: every deliverable is here." in z.read("README.txt").decode()


def test_the_zip_is_streamed_in_chunks(tmp_path):
    pipeline_results(tmp_path)
    write(tmp_path / "tabletop.mp4", bytes(4 * deliverables.CHUNK))
    chunks = [c for c in deliverables.stream_zip("ntk", "NTK", deliverables.collect(tmp_path, None)) if c]
    assert len(chunks) > 4 and max(map(len, chunks)) <= deliverables.CHUNK + 4096


def test_dose_only_site_lists_what_is_missing_and_why(client):
    make, tmp = client
    res = uploaded(tmp / "sites", "dose-abc123", kind="dataset", mode="convert", crs="EPSG:5514")
    write(res / "manifest.json", {"crs": "EPSG:5514", "default_site": "original", "sites": {}, "layers": []})
    write(res / "isolines_total.geojson", ISO)
    write(res / "hotspots.geojson", {"type": "FeatureCollection", "features": []})
    c = make()
    j = c.get("/api/sites/dose-abc123/deliverables").json()
    assert j["kind"] == "dose-only" and [f["path"] for f in j["files"]] == ["results/isolines_total.geojson"]
    reasons = {m["path"]: m["reason"] for m in j["missing"]}
    assert set(reasons) == {"results/rough.png", "results/summary_spectrum.png", "results/nuclides.md",
                            "results/maps/<nuclide>_cps.geojson", "results/tabletop.mp4"}
    assert "no spectra" in reasons["results/nuclides.md"] and "dose-only" in reasons["results/rough.png"]
    z = unzip(c.get("/api/sites/dose-abc123/deliverables.zip"))
    assert sorted(z.namelist()) == ["README.txt", "results/isolines_total.geojson"]
    readme = z.read("README.txt").decode()
    assert "EPSG:5514" in readme and "dose-only import" in readme and "relocated" not in readme


def test_results_only_site_and_a_pipeline_site_in_another_crs(client):
    make, tmp = client
    res = uploaded(tmp / "sites", "kmz-abc123", kind="results", mode="convert")
    write(res / "manifest.json", {"crs": "EPSG:3045", "default_site": "placed", "layers": [{"id": "Cs-137-lines"}],
                                  "sites": {"placed": {"center_lat": 50.1, "center_lon": 14.4, "rotation_deg": 0}}})
    write(res / "maps" / "Cs-137_cps.geojson", ISO)
    res2 = uploaded(tmp / "sites", "krovak-abc123", kind="dataset", mode="pipeline", crs="EPSG:5514")
    pipeline_results(res2, crs="EPSG:5514", default_site="original")
    c = make()
    j = c.get("/api/sites/kmz-abc123/deliverables").json()
    assert j["kind"] == "results-only" and [f["path"] for f in j["files"]] == ["results/maps/Cs-137_cps.geojson"]
    assert "no isolines" in next(m["reason"] for m in j["missing"] if m["path"] == "results/isolines_total.geojson")
    j = c.get("/api/sites/krovak-abc123/deliverables").json()
    assert "results/rough.png" not in [f["path"] for f in j["files"]]  # drawn as EPSG:3045: misplaced
    assert "EPSG:5514" in next(m["reason"] for m in j["missing"] if m["path"] == "results/rough.png")
    assert "results/maps/Cs-137_cps.tif" in [f["path"] for f in j["files"]]


@pytest.mark.parametrize("url,code", [
    ("/api/sites/nope-abc123/deliverables.zip", 404),
    ("/api/sites/Bad_Id/deliverables.zip", 404),
    ("/api/sites/..%2F..%2Fresults/deliverables.zip", 404),
    ("/api/sites/%2e%2e/deliverables", 404),
    ("/api/sites/busy-abc123/deliverables.zip", 409),
])
def test_unknown_bad_and_unfinished_sites(client, url, code):
    make, tmp = client
    uploaded(tmp / "sites", "busy-abc123", state="running", kind="dataset", mode="pipeline")
    assert make().get(url).status_code == code


def test_a_real_dose_only_import_exports_its_isolines(client, monkeypatch):
    from test_sites import bump, geotiff
    make, tmp = client
    monkeypatch.setenv("HOTSPOTS_ADMIN_TOKEN", "t0ken")
    monkeypatch.setattr(sites, "pipeline_cmd", lambda conf: [sys.executable, "-c", "raise SystemExit(5)"])
    c = make()
    r = c.post("/api/sites", headers={"X-Hotspots-Admin": "t0ken"}, data={"name": "Dose", "lat": "50.1", "lon": "14.4"},
               files=[("files[]", ("Complete_dose_map.tif", geotiff(bump(40))))])
    assert r.status_code == 202, r.text
    sid = r.json()["id"]
    t0 = time.time()
    while c.get(f"/api/sites/{sid}/job").json()["state"] not in ("done", "failed"):
        assert time.time() - t0 < 180
        time.sleep(0.2)
    z = unzip(c.get(f"/api/sites/{sid}/deliverables.zip"))
    assert sorted(z.namelist()) == ["README.txt", "results/isolines_total.geojson"]
    iso = json.loads(z.read("results/isolines_total.geojson"))
    lon, lat = np.array([pt for f in iso["features"] for ring in f["geometry"]["coordinates"][0]
                         for pt in ring]).mean(0)
    assert abs(lat - 50.096) < 0.01 and abs(lon - 14.41) < 0.02  # the survey's place (Letna), not the placement
    assert "relocated (centre 50.100000, 14.400000" in z.read("README.txt").decode()


# Export runs (POST /api/sites/<id>/deliverables/run): a stand-in for `python -m hotspots run --config <file>` that
# writes every deliverable with "fresh" content; HS_FAKE=fail fails, HS_FAKE=slow takes a second.
FRESH = r'''
import json, os, sys, time
from pathlib import Path
sys.path.insert(0, ".")
from hotspots.config import load_config
cfg = load_config(sys.argv[-1])
print("fake pipeline for", cfg.name, "->", cfg.out_dir, flush=True)
if os.environ.get("HS_FAKE") == "fail":
    print("Traceback: boom", flush=True); sys.exit(3)
if os.environ.get("HS_FAKE") == "slow":
    time.sleep(1.5)
out = Path(cfg.out_dir)
for rel in ("rough.png", "isolines_total.geojson", "isolines.md", "summary_spectrum.png", "nuclides.md",
            "maps/Cs-137_cps.geojson", "maps/Cs-137_cps.tif"):
    (out / rel).parent.mkdir(parents=True, exist_ok=True)
    (out / rel).write_bytes(b"fresh " + rel.encode())
(out / "manifest.json").write_text(json.dumps({"name": cfg.name, "crs": "EPSG:3045", "default_site": cfg.default_site,
    "sites": {k: {"center_lat": 50.1, "center_lon": 14.4, "rotation_deg": 0} for k in cfg.sites},
    "layers": [{"id": "Cs-137", "present": True}, {"id": "Cs-137-lines", "present": True}]}))
'''


@pytest.fixture
def fresh(client, monkeypatch):
    make, tmp = client
    script = tmp / "fresh_pipeline.py"
    script.write_text(FRESH)
    monkeypatch.setattr(sites, "pipeline_cmd", lambda conf: [sys.executable, str(script), str(conf)])
    monkeypatch.delenv("HS_FAKE", raising=False)
    return make, tmp


def wait_export(c, sid, timeout=30):
    t0 = time.time()
    while time.time() - t0 < timeout:
        j = c.get(f"/api/sites/{sid}/deliverables/run").json()
        if j["state"] in ("done", "failed"):
            return j
        time.sleep(0.1)
    raise AssertionError(f"export run still {j['state']}")


def test_export_run_of_the_builtin_site_makes_fresh_deliverables_beside_the_served_results(fresh):
    make, tmp = fresh
    m = json.loads((tmp / "results" / "manifest.json").read_text())
    m["sites"]["ntk_site"] = {"center_lat": 50.1, "center_lon": 14.39, "rotation_deg": 0, "name": "NTK site"}
    write(tmp / "results" / "manifest.json", m)
    write(tmp / "results" / "tabletop.mp4", b"video")
    served = (tmp / "results" / "rough.png").read_bytes()
    c = make()
    j = c.get("/api/sites/ntk_site/deliverables").json()
    assert j["name"] == "NTK site" and j["runnable"] and j["run"]["state"] is None
    r = c.post("/api/sites/ntk_site/deliverables/run")
    assert r.status_code == 202, r.text
    assert r.json()["state"] in ("queued", "running", "done")
    j = wait_export(c, "ntk_site")
    assert j["state"] == "done" and j["generated"] and "fake pipeline for t" in j["log_tail"]
    assert c.get("/api/sites/ntk/deliverables/run").json()["state"] is None  # each placement has its own export
    z = unzip(c.get("/api/sites/ntk_site/deliverables.zip"))
    assert z.read("results/rough.png") == b"fresh rough.png"
    assert z.read("results/maps/Cs-137_cps.tif") == b"fresh maps/Cs-137_cps.tif"
    assert z.read("results/tabletop.mp4") == b"video"  # the recording, from the server's results
    assert "results/maps/Co-57_cps.tif" not in z.namelist()  # only what the fresh run wrote
    assert (tmp / "results" / "rough.png").read_bytes() == served  # the AR app's results are untouched
    conf = yaml.safe_load((tmp / "sites" / ".builtin-export-ntk_site" / "config.yaml").read_text())
    assert conf["out_dir"].endswith("results.tmp") and conf["default_site"] == "placed"  # the server's config
    assert conf["sites"]["placed"] == {"lat": 50.1, "lon": 14.39, "rotation_deg": 0.0}  # at the placement
    assert c.get("/api/sites").json()["sites"][0]["id"] == "ntk"  # the export dir is not a site


def test_export_run_of_an_uploaded_site_and_a_second_request_while_it_runs(fresh, monkeypatch):
    make, tmp = fresh
    res = uploaded(tmp / "sites", "up-abc123", kind="dataset", mode="pipeline", crs="EPSG:3045", owner="u1",
                   share_key_hash="h")
    pipeline_results(res)
    (tmp / "sites" / "up-abc123" / "input").mkdir()
    write(tmp / "sites" / "up-abc123" / "config.yaml",
          yaml.safe_dump({"name": "up-abc123", "input": str(tmp / "sites" / "up-abc123" / "input"),
                          "out_dir": str(tmp / "sites" / "up-abc123" / "results.tmp")}).encode())
    monkeypatch.setenv("HS_FAKE", "slow")
    c = make()
    a = c.post("/api/sites/up-abc123/deliverables/run").json()
    b = c.post("/api/sites/up-abc123/deliverables/run")
    assert b.status_code == 202 and b.json()["state"] in ("queued", "running") and a["state"] in ("queued", "running")
    assert wait_export(c, "up-abc123")["state"] == "done"
    z = unzip(c.get("/api/sites/up-abc123/deliverables.zip"))
    assert z.read("results/nuclides.md") == b"fresh nuclides.md"
    assert (res / "nuclides.md").read_bytes() == b"# nuclides"  # the site's served results stay
    exp = json.loads((tmp / "sites" / "up-abc123" / "export" / "site.json").read_text())
    assert "owner" not in exp and "share_key_hash" not in exp
    assert c.get("/api/sites/up-abc123/job").json()["state"] == "done"  # the site's own job is not touched


def test_a_failed_export_run_keeps_the_earlier_deliverables(fresh, monkeypatch):
    make, tmp = fresh
    monkeypatch.setenv("HS_FAKE", "fail")
    c = make()
    assert c.post("/api/sites/ntk/deliverables/run").status_code == 202
    j = wait_export(c, "ntk")
    assert j["state"] == "failed" and "exit code 3" in j["error"] and "boom" in j["log_tail"]
    j = c.get("/api/sites/ntk/deliverables").json()
    assert j["run"]["state"] == "failed" and len(j["files"]) == 9  # the served results, as before
    assert unzip(c.get("/api/sites/ntk/deliverables.zip")).read("results/rough.png").startswith(b"\x89PNG")


def test_export_runs_are_rate_limited_per_address_but_not_for_the_admin(fresh, monkeypatch):
    from hotspots.server import deliverables as routes
    make, tmp = fresh
    monkeypatch.setattr(routes, "EXPORT_RATE", (1, 3600.0))
    monkeypatch.setenv("HOTSPOTS_ADMIN_TOKEN", "t0ken")
    c = make()
    assert c.post("/api/sites/ntk/deliverables/run").status_code == 202
    wait_export(c, "ntk")
    r = c.post("/api/sites/ntk/deliverables/run")
    assert r.status_code == 429 and "too many" in r.json()["detail"]
    assert c.post("/api/sites/ntk/deliverables/run", headers={"X-Hotspots-Admin": "t0ken"}).status_code == 202
    assert wait_export(c, "ntk")["state"] == "done"


def test_export_run_refusals(fresh):
    make, tmp = fresh
    uploaded(tmp / "sites", "kmz-abc123", kind="results", mode="convert")
    uploaded(tmp / "sites", "busy-abc123", state="running", kind="dataset", mode="pipeline")
    c = make()
    r = c.post("/api/sites/kmz-abc123/deliverables/run")
    assert r.status_code == 409 and "results-only" in r.json()["detail"]
    assert c.get("/api/sites/kmz-abc123/deliverables").json()["runnable"] is False
    assert c.post("/api/sites/busy-abc123/deliverables/run").status_code == 409
    for url in ("/api/sites/nope-abc123/deliverables/run", "/api/sites/Bad_Id/deliverables/run"):
        assert c.post(url).status_code == 404
        assert c.get(url).status_code == 404


def test_a_real_dose_only_import_runs_again_for_its_export(client, monkeypatch):
    from test_sites import bump, geotiff
    make, tmp = client
    c = make()
    r = c.post("/api/sites", data={"name": "Dose", "lat": "50.1", "lon": "14.4"},
               files=[("files[]", ("Complete_dose_map.tif", geotiff(bump(40))))])
    assert r.status_code == 202, r.text
    sid = r.json()["id"]
    t0 = time.time()
    while c.get(f"/api/sites/{sid}/job").json()["state"] not in ("done", "failed"):
        assert time.time() - t0 < 180
        time.sleep(0.2)
    assert c.post(f"/api/sites/{sid}/deliverables/run").status_code == 202
    j = wait_export(c, sid, timeout=180)
    assert j["state"] == "done", j
    assert (tmp / "sites" / sid / "export" / "results" / "isolines_total.geojson").is_file()
    z = unzip(c.get(f"/api/sites/{sid}/deliverables.zip"))
    assert sorted(z.namelist()) == ["README.txt", "results/isolines_total.geojson"]
    assert z.read("results/isolines_total.geojson") == (
        tmp / "sites" / sid / "export" / "results" / "isolines_total.geojson").read_bytes()


# --- export at the site's placement (hotspots.report.place) on the committed results of the hackathon dataset ---
from pathlib import Path  # noqa: E402
import shutil  # noqa: E402
import rasterio  # noqa: E402
from hotspots.geo import from_wgs84, to_wgs84  # noqa: E402
from hotspots.report.place import place_results  # noqa: E402

SERVED = Path(__file__).resolve().parent.parent / "results"


def placed_copy(tmp_path, site):
    d = tmp_path / site
    for rel in ("manifest.json", "hotspots.geojson", "isolines_total.geojson", "maps/Cs-137_cps.tif"):
        (d / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(SERVED / rel, d / rel)
    m = json.loads((d / "manifest.json").read_text(encoding="utf-8"))
    m["default_site"] = site
    (d / "manifest.json").write_text(json.dumps(m), encoding="utf-8")
    return d, place_results(d)


def peaks(d):
    return {(f["properties"]["nuclide"], f["properties"]["id"]): f["geometry"]["coordinates"]
            for f in json.loads((d / "hotspots.geojson").read_text(encoding="utf-8"))["features"]}


def dist_m(a, b):
    (e1, n1), (e2, n2) = from_wgs84(*a), from_wgs84(*b)
    return float(np.hypot(e1 - e2, n1 - n2))


def test_an_export_at_the_ntk_placement_puts_the_peaks_on_the_dejvice_points(tmp_path):
    d, moved = placed_copy(tmp_path, "ntk")
    assert moved
    p = peaks(d)
    for key, (lat, lon) in {("Cs-137", 3): (50.1037778, 14.3891944), ("Co-60", 1): (50.1038882, 14.3889575),
                            ("Cs-137", 2): (50.1039780, 14.3892070)}.items():
        assert dist_m(p[key], (lon, lat)) < 3.0, key  # the config's rigid fit: residuals ~2 m
    f = json.loads((d / "hotspots.geojson").read_text(encoding="utf-8"))["features"][0]
    e, n = from_wgs84(*f["geometry"]["coordinates"])
    assert abs(f["properties"]["e"] - e) < 0.01 and abs(f["properties"]["n"] - n) < 0.01
    xy = json.loads((d / "isolines_total.geojson").read_text())["features"][0]["geometry"]["coordinates"]
    while isinstance(xy[0], list):
        xy = xy[0]
    lon, lat = xy[:2]
    assert dist_m((lon, lat), (14.3889236, 50.1038874)) < 150  # the isolines moved too
    with rasterio.open(d / "maps/Cs-137_cps.tif") as ds, rasterio.open(SERVED / "maps/Cs-137_cps.tif") as o:
        assert abs(ds.transform.a * ds.transform.e - ds.transform.b * ds.transform.d) == pytest.approx(
            abs(o.transform.determinant), rel=1e-3)  # rigid: same cell area
        cx, cy = ds.transform @ (ds.width / 2, ds.height / 2)
        assert dist_m(to_wgs84(cx, cy), (14.3889236, 50.1038874)) < 3  # the grid centre at the site
        assert ds.bounds.left < o.bounds.left - 1000  # Dejvice is ~1.9 km west of Letná


def test_an_export_at_the_fjfi_placement_puts_hotspot_1_on_the_statue(tmp_path):
    d, _ = placed_copy(tmp_path, "fjfi")
    top = max(json.loads((d / "hotspots.geojson").read_text(encoding="utf-8"))["features"],
              key=lambda f: f["properties"]["peak_uSv_h"])
    assert dist_m(top["geometry"]["coordinates"], (14.4029233, 50.1028700)) < 1.0


def test_an_export_at_the_original_place_is_left_as_it_is(tmp_path):
    d, moved = placed_copy(tmp_path, "original")
    assert not moved
    assert (d / "hotspots.geojson").read_bytes() == (SERVED / "hotspots.geojson").read_bytes()
    assert (d / "maps/Cs-137_cps.tif").read_bytes() == (SERVED / "maps/Cs-137_cps.tif").read_bytes()
    info = deliverables.collect(d, None)
    assert "original coordinates" in deliverables.readme("ntk", "NTK", info, info["files"])


def test_the_readme_of_a_placed_export_says_where_the_files_are(tmp_path):
    d, _ = placed_copy(tmp_path, "ntk")
    info = deliverables.collect(d, None)
    text = deliverables.readme("ntk_site", "NTK site", info, info["files"])
    assert info["placed_files"] and "at the site's placement: NTK site, centre 50.1038874, 14.3889236" in text
    assert "moved rigidly" in text and "original coordinates" not in text


def test_each_builtin_placement_has_its_own_export(fresh):
    make, tmp = fresh
    m = json.loads((tmp / "results" / "manifest.json").read_text())
    m["sites"]["ntk_site"] = {"center_lat": 50.1, "center_lon": 14.39, "rotation_deg": -90.9, "name": "NTK site"}
    m["sites"]["mentor"] = {"center_lat": 50.103, "center_lon": 14.403, "rotation_deg": -155.7, "name": "Mentor"}
    write(tmp / "results" / "manifest.json", m)
    c = make()
    for sid in ("ntk", "ntk_site", "mentor"):
        assert c.post(f"/api/sites/{sid}/deliverables/run").status_code == 202
    for sid in ("ntk", "ntk_site", "mentor"):
        assert wait_export(c, sid)["state"] == "done"
    confs = {sid: yaml.safe_load((tmp / "sites" / d / "config.yaml").read_text())["sites"]["placed"]
             for sid, d in (("ntk", ".builtin-export"), ("ntk_site", ".builtin-export-ntk_site"),
                            ("mentor", ".builtin-export-mentor"))}
    assert confs["ntk"] == {"lat": 50.1, "lon": 14.39, "rotation_deg": -90.9}  # default_site ntk of the manifest
    assert confs["mentor"] == {"lat": 50.103, "lon": 14.403, "rotation_deg": -155.7}
    assert [s["id"] for s in c.get("/api/sites").json()["sites"]].count("mentor") <= 1  # export dirs are no sites


def test_place_runs_as_a_module():
    r = subprocess.run([sys.executable, "-W", "error", "-m", "hotspots.report.place"], capture_output=True, text=True)
    assert r.returncode == 2 and "usage: python -m hotspots.report.place" in r.stderr
