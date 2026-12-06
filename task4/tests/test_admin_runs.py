import json
import os
import time

import pytest
from fastapi.testclient import TestClient

from hotspots.config import Config
from hotspots.server.app import create_app
from hotspots.server.runs import RunIndex, SiteHotspots, dist_m, short_device, summarise_run, walked_m

UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36"
LAT0, LON0 = 50.10287, 14.4029233
M_LAT = 1 / 111_250  # about 1 m of latitude here


def fix(t_ms, dn_m, acc=5):
    return {"t": t_ms, "k": "gps", "lat": LAT0 + dn_m * M_LAT, "lon": LON0, "acc": acc}


def run_log(started_ms=1_700_000_000_000, label="R1"):
    return {"v": 1, "meta": {"site": "fjfi", "mode": "basic", "ua": UA, "startedAt": started_ms, "label": label},
            "events": [{"t": 0, "k": "event", "name": "start", "provider": "basic"},
                       fix(1000, 0), fix(2000, 1), fix(3000, 10), fix(4000, 20, acc=80), fix(5000, 30),
                       {"t": 2500, "k": "calib", "quality": "good", "sigmaPosM": 1.2, "sigmaThetaDeg": 3},
                       {"t": 2600, "k": "calib", "quality": "good"},
                       {"t": 2700, "k": "landmark", "id": "a", "label": "statue"},
                       {"t": 2800, "k": "tracking", "state": "reset", "reset": True},
                       {"t": 2900, "k": "event", "name": "perf", "fps": 30},
                       {"t": 3100, "k": "flag", "wall": 1},
                       {"t": 6000, "k": "event", "name": "final"}]}


def test_walked_m_ignores_jitter_and_bad_fixes():
    pts = [(LAT0 + d * M_LAT, LON0, a) for d, a in [(0, 5), (1, 5), (2, 5), (10, 5), (30, 90), (20, 5)]]
    # 0 -> 2 m (below 3 m, not counted) -> 10 m counts 10, the 90 m-accuracy fix is skipped, 20 m counts 10
    assert walked_m(pts) == pytest.approx(20, abs=0.2)
    assert walked_m([]) == 0


def test_short_device_has_os_and_browser_only():
    assert short_device(UA) == "Android 14 · Chrome 131"
    ios = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"
    assert short_device(ios) == "iOS 17.4 · Safari 17"
    assert short_device("") == "unknown"


def test_summarise_run_counts_timeline_and_reached():
    log = run_log()
    spots = ([{"id": "1", "e": 0.0, "n": 30.0, "radius_m": 2}, {"id": "2", "e": 500.0, "n": 0.0}],
             lambda lat, lon: (0.0, (lat - LAT0) / M_LAT))
    s = summarise_run(log["meta"], log["events"], source="log", name="x", mtime=0,
                      hotspots=lambda site: spots if site == "fjfi" else None, now=0)
    assert s["id"] == "log/x" and s["device"] == "Android 14 · Chrome 131" and s["label"] == "R1"
    assert s["started"] == 1_700_000_000 and s["duration_s"] == 6 and s["last"] == 1_700_000_006
    assert s["distance_m"] == pytest.approx(30, abs=0.5) and s["n_gps"] == 5
    assert (s["n_calib"], s["calib_quality"], s["n_points"], s["n_flags"], s["n_errors"]) == (2, "good", 1, 1, 1)
    assert s["reached"] == ["1"]
    kinds = [e["kind"] for e in s["timeline"]]
    assert kinds == ["start", "calib", "point", "error", "flag", "reached", "end"]  # one calib entry, no perf
    assert s["timeline"][1]["text"] == "good ±1.2 m ±3.0°"
    assert [p[2] for p in s["track"]] == [1, 2, 3, 4, 5] and s["pos"]["lat"] == pytest.approx(LAT0 + 30 * M_LAT)


def test_summarise_live_stream_uses_sync_wall_clock():
    events = [{"k": "sync", "t": 4000, "wall": 1_700_000_004_000}, fix(4000, 0), fix(9000, 5)]
    s = summarise_run({}, events, source="live", name="r-ab", mtime=1_700_000_020, now=1_700_000_030)
    assert s["started"] == 1_700_000_000 and s["duration_s"] == 9
    assert s["last"] == 1_700_000_020 and s["live"] is True  # the last append, within LIVE_NOW_S


def test_run_index_dedupes_uploaded_live_stream_and_caches(tmp_path):
    logs, live = tmp_path / "logs", tmp_path / "live"
    logs.mkdir()
    live.mkdir()
    log = run_log()
    (logs / "a.json").write_text(json.dumps(log))
    lines = [{"k": "meta", "t": 0, "meta": log["meta"]}, {"k": "sync", "t": 0, "wall": 1}] + log["events"][:3]
    (live / "r1-abcd.jsonl").write_text("".join(json.dumps(e) + "\n" for e in lines) + "not json\n")
    (live / "other.jsonl").write_text(json.dumps({"k": "gps", "t": 0, "lat": 1, "lon": 2}) + "\n")
    idx = RunIndex(logs, live)
    runs = idx.runs()
    assert sorted(r["id"] for r in runs) == ["live/other", "log/a"]
    a = next(r for r in runs if r["id"] == "log/a")
    assert a["live_name"] == "r1-abcd" and a["live"] is True
    assert idx.runs()[0] is not None and len(idx._cache) == 3
    (live / "other.jsonl").unlink()
    assert [r["id"] for r in idx.runs()] == ["log/a"] and len(idx._cache) == 2
    assert idx.get("log", "a")["n_gps"] == 5
    assert idx.get("log", "../a") is None and idx.get("nope", "a") is None


def test_site_hotspots_maps_the_site_into_the_data_frame(tmp_path):
    m = {"hotspots": "hotspots.geojson", "grid": {"center_wgs84": [14.0, 50.0], "center_3045": [458000.0, 5549000.0]},
         "sites": {"far": {"center_lat": LAT0, "center_lon": LON0, "rotation_deg": 90}}}
    (tmp_path / "manifest.json").write_text(json.dumps(m))
    # Hotspots sit in metres about the data centre: from the WGS84 point (20 m north of it), else from the
    # EPSG:3045 e/n minus the grid centre.
    m_lat_50 = 1 / 111320
    (tmp_path / "hotspots.geojson").write_text(json.dumps({"features": [
        {"properties": {"id": 1, "e": 458000.0, "n": 5549020.0, "radius_m": 1.5},
         "geometry": {"type": "Point", "coordinates": [14.0, 50.0 + 20 * m_lat_50]}},
        {"properties": {"id": 2, "e": 458010.0, "n": 5549000.0}, "geometry": None}]}))
    spots, to_data = SiteHotspots(tmp_path)("far")
    assert [s["id"] for s in spots] == [1, 2] and SiteHotspots(tmp_path)("nope") is None
    assert spots[0]["e"] == pytest.approx(0, abs=0.1) and spots[0]["n"] == pytest.approx(20, abs=0.1)
    assert (spots[1]["e"], spots[1]["n"]) == (10.0, 0.0)
    # The data is turned 90° clockwise onto the site (geo.js siteMapper), so 10 m north on the site is 10 m west
    # in the data (session.js siteToData).
    e, n = to_data(LAT0 + 10 * M_LAT, LON0)
    assert e == pytest.approx(-10, abs=0.1) and n == pytest.approx(0, abs=0.1)


def test_site_hotspots_placed_in_the_real_world_round_trip(tmp_path):
    # A relocated, turned and scaled site: placed() puts each hotspot where the site shows it, the inverse of
    # to_data, so mapping the placed point back lands on the hotspot in the data frame.
    m = {"hotspots": "hotspots.geojson", "grid": {"center_wgs84": [14.0, 50.0], "center_3045": [458000.0, 5549000.0]},
         "sites": {"far": {"center_lat": LAT0, "center_lon": LON0, "rotation_deg": -155.7, "scale": 2},
                   "plain": {"center_lat": LAT0, "center_lon": LON0}}}
    (tmp_path / "manifest.json").write_text(json.dumps(m))
    (tmp_path / "hotspots.geojson").write_text(json.dumps({"features": [
        {"properties": {"id": 1, "e": 458030.0, "n": 5549040.0, "radius_m": 1.5}, "geometry": None},
        {"properties": {"id": 2, "e": 457990.0, "n": 5548975.0}, "geometry": None}]}))
    sh = SiteHotspots(tmp_path)
    spots, to_data = sh("far")
    placed = sh.placed("far", reached=["2"])
    assert [(h["id"], h["reached"]) for h in placed] == [(1, False), (2, True)]
    for h, s in zip(placed, spots):
        e, n = to_data(h["lat"], h["lon"])
        assert e == pytest.approx(s["e"], abs=0.02) and n == pytest.approx(s["n"], abs=0.02)
    # Scale 2: 30/40 m in the data are 100 m from the site centre; radii scale too (reach at least 3 m in the data).
    assert dist_m((LAT0, LON0), (placed[0]["lat"], placed[0]["lon"])) == pytest.approx(100, abs=0.05)
    assert (placed[0]["radius_m"], placed[0]["reach_m"]) == (3.0, 6.0)
    assert (placed[1]["radius_m"], placed[1]["reach_m"]) == (None, 6.0)
    # Not turned or scaled: the data offset is the offset from the site centre (10 m west, 25 m south).
    h2 = sh.placed("plain")[1]
    assert dist_m((LAT0, LON0), (h2["lat"], LON0)) == pytest.approx(25, abs=0.02) and h2["lat"] < LAT0
    assert dist_m((LAT0, LON0), (LAT0, h2["lon"])) == pytest.approx(10, abs=0.02) and h2["lon"] < LON0
    assert sh.placed("nope") is None and sh.placed("") is None


@pytest.fixture
def app_client(tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    monkeypatch.setenv("HOTSPOTS_LIVE", "optin")
    web, res = tmp_path / "web", tmp_path / "results"
    web.mkdir()
    res.mkdir()
    (res / "manifest.json").write_text("{}")
    cfg = Config(name="t", input=tmp_path / "in", out_dir=res, base_dir=tmp_path)

    def make(public=False):
        return TestClient(create_app(cfg, res, web, logs_dir=tmp_path / "logs", public=public,
                                     dotenv_path=tmp_path / "none.env"))
    return make


def test_admin_runs_need_the_log_token(app_client, monkeypatch):
    c = app_client()
    # No token configured: nobody is admin, also on a local server (where /api/logs stays open).
    assert c.get("/api/admin/runs").status_code == 403
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    for h in ({}, {"X-Log-Token": "wrong"}, {"X-Hotspots-Admin": "s3cret"}):
        assert c.get("/api/admin/runs", headers=h).status_code == 403
        assert c.get("/api/admin/runs/log/x", headers=h).status_code == 403
    assert c.get("/api/admin/runs", headers={"X-Log-Token": "s3cret"}).status_code == 200
    assert app_client(public=True).get("/api/admin/runs").status_code == 403


def test_admin_runs_list_detail_and_live(app_client, monkeypatch, tmp_path):
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    ok = {"X-Log-Token": "s3cret"}
    c = app_client()
    started = int(time.time() * 1000) - 60_000
    name = c.post("/api/logs", json=run_log(started), headers=ok).json()["name"][:-5]
    meta = {**run_log()["meta"], "startedAt": started + 1}
    assert c.post("/api/live/r2-abcd", json={"events": [{"k": "meta", "t": 0, "meta": meta}, fix(1000, 0)]}).status_code == 200
    sid = c.post("/api/sessions", json={"title": "Dig"}, headers=ok).json()["id"]
    assert c.post(f"/api/sessions/{sid}/status", headers=ok,
                  json={"device": "Phone A", "pos": {"lat": LAT0, "lon": LON0}, "data_pos": {"lat": 50, "lon": 14}}).status_code == 200
    d = c.get("/api/admin/runs", headers=ok).json()
    assert d["live_mode"] == "optin" and d["total"] == 2
    assert all("track" not in r and "timeline" not in r for r in d["runs"])
    live = {x["kind"]: x for x in d["live"]}
    assert live["run"]["id"] == "live/r2-abcd" and live["run"]["pos"]["lat"] == pytest.approx(LAT0)
    assert live["session"]["device"] == "Phone A" and live["session"]["data_pos"] == {"lat": 50, "lon": 14}
    r = c.get(f"/api/admin/runs/log/{name}", headers=ok).json()
    assert r["n_gps"] == 5 and len(r["track"]) == 5 and r["timeline"][0]["kind"] == "start"
    assert r["hotspots"] is None  # site fjfi is not in this server's results
    assert c.get("/api/admin/runs/log/missing", headers=ok).status_code == 404
    old = time.time() - 3600
    os.utime(tmp_path / "live" / "r2-abcd.jsonl", (old, old))
    d = c.get("/api/admin/runs", headers=ok).json()
    assert [x["kind"] for x in d["live"]] == ["session"]
    assert next(r for r in d["runs"] if r["id"] == "live/r2-abcd")["live"] is False


def test_admin_run_detail_has_the_site_hotspots_in_the_real_world(app_client, monkeypatch, tmp_path):
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    ok = {"X-Log-Token": "s3cret"}
    res = tmp_path / "results"
    (res / "manifest.json").write_text(json.dumps({
        "hotspots": "hotspots.geojson", "grid": {"center_wgs84": [14.0, 50.0]},
        "sites": {"fjfi": {"center_lat": LAT0, "center_lon": LON0, "rotation_deg": 0}}}))
    m_lat_50 = 1 / 111320  # the data centre is at 50 N: 10 m north of it, so 10 m north of the fjfi site centre
    (res / "hotspots.geojson").write_text(json.dumps({"features": [
        {"properties": {"id": 1, "radius_m": 2}, "geometry": {"type": "Point", "coordinates": [14.0, 50.0 + 10 * m_lat_50]}},
        {"properties": {"id": 2, "radius_m": 2}, "geometry": {"type": "Point", "coordinates": [14.0, 50.0 - 50 * m_lat_50]}}]}))
    c = app_client()
    name = c.post("/api/logs", json=run_log(), headers=ok).json()["name"][:-5]
    r = c.get(f"/api/admin/runs/log/{name}", headers=ok).json()
    assert r["reached"] == ["1"]
    hs = {h["id"]: h for h in r["hotspots"]}
    assert hs[1]["reached"] and not hs[2]["reached"] and hs[1]["reach_m"] == 3.0
    assert dist_m((LAT0 + 10 * M_LAT, LON0), (hs[1]["lat"], hs[1]["lon"])) == pytest.approx(0, abs=0.1)
