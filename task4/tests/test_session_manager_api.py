"""Session manager API: public session list, reading-file parsing, exports and re-import, caps."""
import csv
import io
import json
import threading

import pytest
from fastapi.testclient import TestClient
from pyproj import Transformer

import hotspots.readings as hr
import hotspots.sessions as hs
from hotspots.config import Config
from hotspots.server import TASK_DIR, create_app

REAL_CSV = TASK_DIR / "data" / "Dataset-5971587-1796407686403265900" / "Hackathon_data.csv"
# first row of the hackathon CSV and its WGS84 position (pyproj EPSG:3045 -> EPSG:4326)
X0, Y0, H0 = 458128.0275, 5549483.632, 1.674357444e-07
LAT0, LON0 = 50.096135081783075, 14.414573255966678
UID = "0f8fad5b-d9cb-469f-a165-70867728950e"


def make_client(tmp_path) -> TestClient:
    web, res = tmp_path / "web", tmp_path / "results"
    web.mkdir(exist_ok=True)
    res.mkdir(exist_ok=True)
    cfg = Config(name="t", input=tmp_path / "in", out_dir=res, base_dir=tmp_path)
    return TestClient(create_app(cfg, res, web, logs_dir=tmp_path / "logs", sessions_dir=tmp_path / "sessions",
                                 dotenv_path=tmp_path / "none.env"))


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    monkeypatch.delenv("GOOGLE_MAPS_API_KEY", raising=False)


@pytest.fixture
def c(tmp_path):
    return make_client(tmp_path)


def meas(i, **kw):
    return {"id": f"M{i}", "lat": round(50.0961 + i * 1e-5, 7), "lon": round(14.4145 + i * 1e-5, 7), "uSv_h": 0.125 + i,
            "note": "", "added_via": "import", "by": "survey", "t": 1733400000.5 + i, **kw}


def create(c, body=None, uid=UID):
    r = c.post("/api/sessions", json=body or {"title": "Grid A"}, headers={"X-Hotspots-User": uid})
    assert r.status_code == 200, r.text
    return r.json()["id"], r.json()["edit_key"]


def parse(c, content: bytes, filename="f.csv", **fields):
    return c.post("/api/readings/parse", files={"file": (filename, content)},
                  data={k: str(v) for k, v in fields.items()})


def hackathon_slice(tmp_path, rows=200) -> bytes:
    """The first rows of the hackathon CSV (all 1028 columns); synthesised with the same first row when the
    gitignored dataset is not on this machine."""
    if REAL_CSV.is_file():
        with REAL_CSV.open("rb") as f:
            data = b"".join(f.readline() for _ in range(rows + 1))
    else:
        head = "X,Y,Z,H10," + ",".join(f"ch_{k}" for k in range(1024))
        lines = [f"{X0 + i % 101},{Y0 + i // 101},1.05,{H0 * (1 + i)}," + ",".join(["3"] * 1024) for i in range(rows)]
        data = ("\n".join([head, *lines]) + "\n").encode()
    (tmp_path / "slice.csv").write_bytes(data)
    return data


def test_sessions_all_is_admin_only_and_newest_first(c, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    a, key = create(c, {"title": "A", "site": "ntk", "created_by": "Eva", "hotspots": [1, 2],
                        "measurements": [meas(1), meas(2)]})
    b, _ = create(c, {"title": "B"})
    assert c.get("/api/sessions").status_code == 401  # the full records still need the token
    c.patch(f"/api/sessions/{a}", headers={"X-Edit-Key": key}, json={"spots": [
        {"id": "S1", "lat": 50.1, "lon": 14.4, "kind": "pit"}]})
    assert c.get("/api/sessions/all").status_code == 403  # every id is a capability
    r = c.get("/api/sessions/all", headers={"X-Log-Token": "s3cret"})
    assert r.status_code == 200
    rows = r.json()
    assert [x["id"] for x in rows] == [a, b]  # a was updated last
    assert set(rows[0]) >= {"id", "title", "site", "created_by", "created", "updated", "n_spots",
                            "n_measurements", "n_hotspots"}
    assert (rows[0]["title"], rows[0]["site"], rows[0]["created_by"]) == ("A", "ntk", "Eva")
    assert (rows[0]["n_spots"], rows[0]["n_measurements"], rows[0]["n_hotspots"]) == (1, 2, 2)
    assert key not in r.text and "edit_key" not in r.text and "owner" not in r.text and UID not in r.text
    assert c.get("/api/my/sessions", headers={"X-Hotspots-User": UID}).json()[0]["id"] == a


def test_parse_hackathon_csv_slice(c, tmp_path):
    data = hackathon_slice(tmp_path)
    r = parse(c, (tmp_path / "slice.csv").read_bytes(), "Hackathon_data.csv")
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["format"] == "hackathon-csv" and out["count"] == 200 and out["total_rows"] == 200
    assert out["skipped"] == 0 and out["truncated"] is False
    first = out["readings"][0]
    assert abs(first["lat"] - LAT0) < 1e-5 and abs(first["lon"] - LON0) < 1e-5
    lon, lat = Transformer.from_crs("EPSG:3045", "EPSG:4326", always_xy=True).transform(X0, Y0)
    assert abs(first["lat"] - lat) < 1e-6 and abs(first["lon"] - lon) < 1e-6
    assert first["uSv_h"] == pytest.approx(H0 * 1e6, rel=1e-5)  # Sv/h -> uSv/h
    b = out["bounds"]
    assert b["south"] <= first["lat"] <= b["north"] and b["west"] <= first["lon"] <= b["east"]
    assert data.count(b"\n") == 201


def test_parse_every_and_max(c, tmp_path):
    data = hackathon_slice(tmp_path)
    out = parse(c, data).json()
    assert out["every"] == out["every_requested"] == 1 and [r["row"] for r in out["readings"]] == list(range(200))
    out = parse(c, data, every=10).json()
    assert out["count"] == 20 and out["total_rows"] == 200 and out["every"] == 10 and out["truncated"] is False
    assert [r["row"] for r in out["readings"]] == list(range(0, 200, 10))
    # over max: the row step grows (a multiple of every) so the readings thin evenly, not cut off at the end
    out = parse(c, data, every=10, max=5).json()
    assert out["count"] == 5 and out["truncated"] is True and out["every"] == 40 and out["every_requested"] == 10
    assert [r["row"] for r in out["readings"]] == [0, 40, 80, 120, 160]
    out = parse(c, data, max=7).json()
    assert out["count"] == 7 and out["every"] == 29 and out["readings"][-1]["row"] == 174
    assert parse(c, data, max=10**9).json()["count"] == 200  # max is capped at MAX_READINGS, not an error
    assert parse(c, data, every=0).status_code == 400
    assert parse(c, data, every="x").status_code == 400
    # a raw body with the options in the query works too
    r = c.post("/api/readings/parse?every=50&name=grid.csv", content=data, headers={"Content-Type": "text/csv"})
    assert r.status_code == 200 and r.json()["count"] == 4


def test_parse_generic_csv_aliases_units_and_times(c):
    csv = ("Latitude;Longitude;Dose rate [nSv/h];timestamp;note\n"
           "50,0961;14,4145;250;2024-12-05T10:00:00Z;rim\n"
           "50.0962;14.4146;1000;1733400000123;\n"
           "x;14.4147;5;;bad row\n"
           "50.0963;14.4147;-3;;negative\n").encode()
    r = parse(c, csv, "walk.csv")
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["format"] == "csv" and out["count"] == 2 and out["skipped"] == 2 and out["total_rows"] == 4
    a, b = out["readings"]
    assert a == {"row": 0, "lat": 50.0961, "lon": 14.4145, "uSv_h": 0.25, "t": 1733392800.0, "note": "rim"}
    assert b == {"row": 1, "lat": 50.0962, "lon": 14.4146, "uSv_h": 1.0, "t": 1733400000.123}
    out = parse(c, b"lat,lng,uSv_h\n50.1,14.4,0.3\n").json()
    assert out["readings"] == [{"row": 0, "lat": 50.1, "lon": 14.4, "uSv_h": 0.3}]
    out = parse(c, b"lat,lon,Sv_h,time\n50.1,14.4,2e-6,12\n").json()
    assert out["readings"] == [{"row": 0, "lat": 50.1, "lon": 14.4, "uSv_h": 2.0}]  # a relative time is no instant
    out = parse(c, b"easting,northing,dose_rate\n458128.0275,5549483.632,0.4\n").json()
    assert out["format"] == "epsg3045-csv" and abs(out["readings"][0]["lat"] - LAT0) < 1e-5


def test_parse_geojson(c):
    fc = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [14.4145, 50.0961, 210]},
         "properties": {"H10": 3e-7, "time": "2024-12-05T10:00:00+01:00", "note": "a"}},
        {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[14, 50], [14.1, 50]]},
         "properties": {"uSv_h": 1}},
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [14.4146, 50.0962]},
         "properties": {"uSv_h": 0.5}}]}
    r = parse(c, json.dumps(fc).encode(), "walk.geojson")
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["format"] == "geojson" and out["count"] == 2 and out["skipped"] == 1 and out["total_rows"] == 3
    assert out["readings"][0] == {"row": 0, "lat": 50.0961, "lon": 14.4145, "uSv_h": 0.3, "t": 1733389200.0,
                                  "note": "a"}
    assert out["readings"][1] == {"row": 2, "lat": 50.0962, "lon": 14.4146, "uSv_h": 0.5}  # row = feature index
    assert out["bounds"] == {"south": 50.0961, "west": 14.4145, "north": 50.0962, "east": 14.4146}
    # detected by content too, whatever the file is called
    assert parse(c, json.dumps(fc).encode(), "upload.txt").json()["format"] == "geojson"


@pytest.mark.parametrize("content,name,msg", [
    (b"lat,lon,temp\n50,14,20\n", "a.csv", "no dose column found"),
    (b"a,b,uSv_h\n50,14,0.2\n", "a.csv", "no coordinate columns found"),
    (b"X,Y,H10\n1,2,1e-7\n", "a.csv", "EPSG:3045"),
    (b"lat,lon,uSv_h\nx,y,z\n", "a.csv", "no valid readings"),
    (b"", "a.csv", "empty"),
    (b"  \r\n", "a.csv", "empty"),
    (b"{not json", "a.geojson", "not valid JSON"),
    (b'{"type": "Point", "coordinates": [1, 2]}', "a.json", "FeatureCollection"),
    (b'{"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": null, "properties": {}}]}',
     "a.json", "no dose property"),
    (b"PK\x03\x04rest", "a.xlsx", "CSV"),
])
def test_parse_errors_are_400(c, content, name, msg):
    r = parse(c, content, name)
    assert r.status_code == 400 and msg in r.json()["detail"], r.text


def test_parse_request_limits(c, monkeypatch):
    assert c.post("/api/readings/parse", files={"other": ("a.csv", b"lat,lon,uSv_h\n1,2,3\n")}).status_code == 400
    assert c.post("/api/readings/parse", content=b"--x\r\n",
                  headers={"Content-Type": "multipart/form-data; boundary=x"}).status_code == 400
    monkeypatch.setattr(hr, "MAX_UPLOAD_BYTES", 100)
    big = b"lat,lon,uSv_h\n" + b"50.1,14.4,0.3\n" * 20
    assert parse(c, big).status_code == 413
    assert parse(c, big[:60]).status_code == 200


def test_parse_concurrency_and_rate_limits(tmp_path, monkeypatch):
    monkeypatch.setattr(hr, "PARSE_CONCURRENCY", 1)
    monkeypatch.setattr(hr, "PARSE_RATE", (3, 3600.0))
    c = make_client(tmp_path)
    ok = b"lat,lon,uSv_h\n50.1,14.4,0.3\n"
    inside, release = threading.Event(), threading.Event()
    real = hr.parse_readings

    def slow(*a):
        inside.set()
        release.wait(5)
        return real(*a)

    monkeypatch.setattr(hr, "parse_readings", slow)
    first: list[int] = []
    t = threading.Thread(target=lambda: first.append(parse(TestClient(c.app), ok).status_code))
    t.start()
    assert inside.wait(5)
    assert parse(c, ok).status_code == 429  # one file at a time
    release.set()
    t.join(5)
    assert first == [200]
    assert [parse(c, ok).status_code for _ in range(2)] == [200, 429]  # 3 per address per hour, 1 refused above


def test_export_readings_round_trip(c):
    ms = [meas(1, note="rim, wet\nsecond line"), meas(2, note='say "hi"'), meas(3, by="")]
    sid, _ = create(c, {"title": "Grid: A/B", "measurements": ms})
    r = c.get(f"/api/sessions/{sid}/export", params={"what": "readings", "format": "csv"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert r.headers["content-disposition"] == f'attachment; filename="grid-a-b-{sid[:8]}-readings.csv"'
    assert r.text.splitlines()[0] == "id,lat,lon,uSv_h,t,note,by"
    out = parse(c, r.content, "x.csv").json()
    assert out["format"] == "hotspots-readings-csv" and out["count"] == 3
    want = [{"row": i} | {k: m[k] for k in ("lat", "lon", "uSv_h", "t")} | ({"note": m["note"]} if m["note"] else {})
            for i, m in enumerate(ms)]  # row: the record index (the quoted note spans two lines)
    assert out["readings"] == want
    r = c.get(f"/api/sessions/{sid}/export?what=readings&format=geojson")
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/geo+json")
    assert r.headers["content-disposition"].endswith('-readings.geojson"')
    fc = r.json()
    assert fc["type"] == "FeatureCollection" and fc["features"][0]["properties"]["id"] == "M1"
    assert parse(c, r.content, "x.geojson").json()["readings"] == want
    assert c.get(f"/api/sessions/{sid}/export?what=readings&format=json").status_code == 400
    assert c.get(f"/api/sessions/{sid}/export?what=session&format=csv").status_code == 400
    assert c.get(f"/api/sessions/{sid}/export?what=hack").status_code == 400
    assert c.get("/api/sessions/AAAAAAAAAAAAAAAAAAAAAA/export").status_code == 404


def test_export_session_and_import_it(c):
    spot = {"id": "S1", "lat": 50.1, "lon": 14.4, "kind": "source", "label": "drum", "uSv_h": 12.5,
            "radius_m": 2.0, "note": "", "added_via": "map", "by": "Eva", "t": 1733400000.0}
    sid, key = create(c, {"title": "Grid A", "site": "ntk", "created_by": "Eva", "description": "d",
                          "hotspots": [3, 1], "notes": {"3": "first"},
                          "landmarks": [{"lat": 50.1, "lon": 14.39, "label": "cover", "note": ""}],
                          "spots": [spot], "measurements": [meas(1), meas(2)]})
    c.post(f"/api/sessions/{sid}/status", json={"device": "phone"}, headers={"X-Edit-Key": key})
    r = c.get(f"/api/sessions/{sid}/export")  # what=session, format=json by default
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/json")
    assert r.headers["content-disposition"] == f'attachment; filename="grid-a-{sid[:8]}.json"'
    exp = r.json()
    assert exp["format"] == "hotspots-session" and exp["version"] == 1 and exp["id"] == sid
    assert key not in r.text and "edit_key_hash" not in exp and "owner" not in exp
    new, _ = create(c, exp)  # the exported file as-is (id, rev, devices, format... are ignored)
    assert new != sid
    s = c.get(f"/api/sessions/{new}").json()
    for k in ("title", "site", "created_by", "description", "hotspots", "notes", "landmarks", "spots",
              "measurements"):
        assert s[k] == exp[k], k
    assert s["devices"] == {} and s["events"] == [] and s["rev"] == 1


def test_full_grid_fits_one_session(c, tmp_path, monkeypatch):
    monkeypatch.setattr(hs, "SSE_POLL_S", 0.01)
    monkeypatch.setattr(hs, "SSE_MAX_S", 1.0)
    assert hs.MAX_MEASUREMENTS == hr.MAX_READINGS == 20000 and hs.MAX_SPOTS == 300
    grid = [meas(i, note="", lat=50.09 + (i % 200) * 1e-6, lon=14.41 + (i // 200) * 1e-6) for i in range(20000)]
    body = {"title": "Full grid", "measurements": grid}
    assert len(json.dumps(body)) < hs.MAX_CREATE_BYTES and len(json.dumps(body)) < hs.MAX_PATCH_BYTES
    sid, key = create(c, body)
    assert c.get("/api/my/sessions", headers={"X-Hotspots-User": UID}).json()[0]["n_measurements"] == 20000
    # a PATCH upsert of the whole grid, and one measurement too many
    assert c.patch(f"/api/sessions/{sid}", headers={"X-Edit-Key": key}, json=body).status_code == 200
    r = c.patch(f"/api/sessions/{sid}", headers={"X-Edit-Key": key}, json={"measurements": [meas(20001)]})
    assert r.status_code == 400 and "20000" in r.json()["detail"]
    assert create_status(c, {"title": "x", "measurements": grid + [meas(20001)]}) == 400
    # heartbeats leave the stored grid intact; ?split=1 streams them without re-sending the grid
    timer = threading.Timer(0.2, lambda: TestClient(c.app).post(f"/api/sessions/{sid}/status",
                                                                json={"device": "phone"},
                                                                headers={"X-Edit-Key": key}))
    timer.start()
    text = c.get(f"/api/sessions/{sid}/events?split=1").text
    timer.join()
    blocks = [dict(ln.split(": ", 1) for ln in b.split("\n")) for b in text.split("\n\n") if b.startswith("id: ")]
    assert [b["event"] for b in blocks] == ["session", "status"]
    assert len(json.loads(blocks[0]["data"])["measurements"]) == 20000
    st = json.loads(blocks[1]["data"])
    assert set(st) == {"id", "rev", "plan_rev", "updated", "devices", "events"} and "phone" in st["devices"]
    stored = json.loads((tmp_path / "sessions" / f"{sid}.json").read_text())
    assert len(stored["measurements"]) == 20000 and "phone" in stored["devices"]
    s = c.get(f"/api/sessions/{sid}").json()
    assert s["measurements"] == stored["measurements"] and "edit_key_hash" not in s
    # without ?split=1 every revision is a full frame (the existing clients)
    text = c.get(f"/api/sessions/{sid}/events").text
    assert text.count("event: session") == 1 and "event: status" not in text


def create_status(c, body) -> int:
    return c.post("/api/sessions", json=body).status_code


def test_imported_grid_round_trip(c, tmp_path):
    data = hackathon_slice(tmp_path)
    readings = parse(c, data).json()["readings"]
    ms = [{"id": f"I{i}", **r, "added_via": "import"} for i, r in enumerate(readings)]
    sid, _ = create(c, {"title": "Imported", "measurements": ms})
    s = c.get(f"/api/sessions/{sid}").json()
    assert len(s["measurements"]) == 200 and s["measurements"][0]["added_via"] == "import"
    csv = c.get(f"/api/sessions/{sid}/export?what=readings&format=csv").content
    back = parse(c, csv).json()["readings"]
    assert [(r["lat"], r["lon"], r["uSv_h"]) for r in back] == [(r["lat"], r["lon"], r["uSv_h"]) for r in readings]


def test_readings_csv_guards_formulas(c):
    risky = ["=HYPERLINK(\"http://x\")", "+1+1", "-2+3", "@SUM(A1)", "\tTAB", "\rCR"]
    ms = [meas(i, note=n) for i, n in enumerate(risky)] + [meas(9, note="ok", by="=cmd"), meas(10, id="-1")]
    sid, _ = create(c, {"title": "Risky", "measurements": ms})
    text = c.get(f"/api/sessions/{sid}/export?what=readings&format=csv").text
    rows = list(csv.reader(io.StringIO(text)))
    assert not [x for row in rows[1:] for x in row if x.startswith(hr.FORMULA_START)]
    notes = {r[0]: r[5] for r in rows[1:]}
    assert notes["M0"] == "'=HYPERLINK(\"http://x\")" and notes["M3"] == "'@SUM(A1)"
    assert {r[0]: r[6] for r in rows[1:]}["M9"] == "'=cmd" and "'-1" in [r[0] for r in rows[1:]]
    assert rows[1][1] == str(ms[0]["lat"])  # numbers are not touched
    back = parse(c, text.encode(), "r.csv").json()
    assert back["format"] == "hotspots-readings-csv"
    assert [r.get("note") for r in back["readings"][:4]] == ["=HYPERLINK(\"http://x\")", "+1+1", "-2+3", "@SUM(A1)"]


def test_patch_slim_reply(c):
    sid, key = create(c, {"title": "Slim", "measurements": [meas(i) for i in range(50)]})
    r = c.patch(f"/api/sessions/{sid}?slim=1", headers={"X-Edit-Key": key}, json={"measurements": [meas(50)]})
    assert r.status_code == 200
    out = r.json()
    assert out["id"] == sid and out["rev"] == 2 and out["plan_rev"] == 2 and out["n_measurements"] == 51
    assert "measurements" not in out and "edit_key_hash" not in out and "owner" not in out and out["updated"]
    full = c.patch(f"/api/sessions/{sid}", headers={"X-Edit-Key": key}, json={"title": "Slim 2"}).json()
    assert len(full["measurements"]) == 51 and full["plan_rev"] == 3


def sse(c, url, **headers) -> list[dict]:
    text = c.get(url, headers=headers).text
    return [dict(ln.split(": ", 1) for ln in b.split("\n")) for b in text.split("\n\n") if b.startswith("id: ")]


def test_sse_delta_and_resume(c, monkeypatch):
    monkeypatch.setattr(hs, "SSE_POLL_S", 0.01)
    monkeypatch.setattr(hs, "SSE_MAX_S", 0.2)
    sid, key = create(c, {"title": "Live", "measurements": [meas(i) for i in range(3)]})
    h = {"X-Edit-Key": key}
    assert c.patch(f"/api/sessions/{sid}?slim=1", headers=h,
                   json={"title": "Live 2", "delete": ["M0"]}).status_code == 200
    assert c.patch(f"/api/sessions/{sid}?slim=1", headers=h,
                   json={"measurements": [meas(1, uSv_h=9.5, t=5.0), meas(7)]}).status_code == 200  # plan_rev 3
    # deltas from plan_rev 1: one per PATCH, nothing else; ids are <rev>.<plan_rev>
    blocks = sse(c, f"/api/sessions/{sid}/events?delta=1&since=1")
    assert [(b["event"], b["id"]) for b in blocks] == [("delta", "2.2"), ("delta", "3.3")]
    d1, d2 = (json.loads(b["data"]) for b in blocks)
    assert d1["base"] == 1 and d1["plan_rev"] == 2 and d1["set"] == {"title": "Live 2"} and d1["delete"] == ["M0"]
    assert d1["upsert"] == {"spots": [], "measurements": []}
    assert d2["base"] == 2 and d2["set"] == {} and [m["id"] for m in d2["upsert"]["measurements"]] == ["M1", "M7"]
    m1 = d2["upsert"]["measurements"][0]
    assert m1["uSv_h"] == 9.5 and m1["t"] == meas(1)["t"]  # as stored: the first creation time is kept
    # applying the deltas to the plan_rev 1 copy gives the stored session
    s = c.get(f"/api/sessions/{sid}").json()
    ms = {m["id"]: m for m in (meas(i) for i in range(3))}
    for d in (d1, d2):
        for i in d["delete"]:
            ms.pop(i, None)
        ms.update({m["id"]: m for m in d["upsert"]["measurements"]})
    assert sorted(ms) == sorted(m["id"] for m in s["measurements"]) and ms["M1"] == next(
        m for m in s["measurements"] if m["id"] == "M1")
    # the client already holds the current plan: a status frame, no session
    assert [b["event"] for b in sse(c, f"/api/sessions/{sid}/events?delta=1&since=3")] == ["status"]
    assert [b["event"] for b in sse(c, f"/api/sessions/{sid}/events?split=1", **{"Last-Event-ID": "3.3"})] == [
        "status"]
    # an EventSource reconnect names its last plan_rev in Last-Event-ID (it wins over ?since)
    blocks = sse(c, f"/api/sessions/{sid}/events?delta=1&since=0", **{"Last-Event-ID": "2.2"})
    assert [b["event"] for b in blocks] == ["delta"] and json.loads(blocks[0]["data"])["base"] == 2
    # not covered by the log (or no since, an old-style id, no delta=1): the full session
    for url, hdr in ((f"/api/sessions/{sid}/events?delta=1&since=0", {}), (f"/api/sessions/{sid}/events?delta=1", {}),
                     (f"/api/sessions/{sid}/events?delta=1", {"Last-Event-ID": "3"}),
                     (f"/api/sessions/{sid}/events?split=1&since=1", {}),
                     (f"/api/sessions/{sid}/events?delta=1&since=9", {})):
        blocks = sse(c, url, **hdr)
        assert [b["event"] for b in blocks] == ["session"] and blocks[0]["id"] == "3.3", url
        assert len(json.loads(blocks[0]["data"])["measurements"]) == 3
    # without split the ids stay plain revs
    assert [(b["event"], b["id"]) for b in sse(c, f"/api/sessions/{sid}/events?since=3")] == [("session", "3")]


def test_delta_log_is_bounded(tmp_path, monkeypatch):
    monkeypatch.setattr(hs, "DELTA_LOG", 3)
    store = hs.SessionStore(tmp_path / "s")
    s = store.create(hs.clean_create({"title": "x"}))
    for i in range(5):
        store.patch(s["id"], {"measurements": [meas(i)]})
    assert store.deltas_since(s["id"], 6) == []
    assert [p for _, p, _ in store.deltas_since(s["id"], 3)] == [4, 5, 6]
    assert store.deltas_since(s["id"], 2) is None and store.deltas_since(s["id"], 7) is None
    monkeypatch.setattr(hs, "DELTA_LOG_BYTES", 10)
    store.patch(s["id"], {"title": "y"})
    assert [p for _, p, _ in store.deltas_since(s["id"], 6)] == [7]  # the newest stays even when over the bytes
    assert store.deltas_since(s["id"], 5) is None
