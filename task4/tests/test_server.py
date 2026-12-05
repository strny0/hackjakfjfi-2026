import re
import sys
import types

import pytest
from fastapi.testclient import TestClient

from hotspots.certs import ensure_cert
from hotspots.config import Config
from hotspots.server import create_app


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.delenv("GOOGLE_MAPS_API_KEY", raising=False)
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<html>hi</html>")
    res = tmp_path / "results"
    res.mkdir()
    (res / "manifest.json").write_text('{"a": 1}')
    cfg = Config(name="t", input=tmp_path / "in", out_dir=res, base_dir=tmp_path)
    return cfg, res, web


def client(env):
    cfg, res, web = env
    return TestClient(create_app(cfg, res, web,
                                 dotenv_path=res.parent / "nonexistent.env"))


def test_root_redirects(env):
    r = client(env).get("/", follow_redirects=False)
    assert r.status_code in (302, 307)
    assert r.headers["location"] == "/web/"


def test_web_and_results_served(env):
    c = client(env)
    assert "hi" in c.get("/web/").text
    r = c.get("/results/manifest.json")
    assert r.json() == {"a": 1}
    assert r.headers["cache-control"] == "no-store"


def test_api_config_key(env, monkeypatch):
    c = client(env)
    assert c.get("/api/config").json() == {
        "googleMapsApiKey": None, "cesiumIonToken": None, "resultsUrl": "../results/"}
    monkeypatch.setenv("GOOGLE_MAPS_API_KEY", "abc")
    monkeypatch.setenv("CESIUM_ION_TOKEN", "ion")
    j = c.get("/api/config").json()
    assert j["googleMapsApiKey"] == "abc" and j["cesiumIonToken"] == "ion"


def test_api_run(env, monkeypatch):
    calls = []
    mod = types.SimpleNamespace(run=lambda cfg: calls.append(cfg))
    cfg, res, web = env
    other = res.parent / "other"
    monkeypatch.setitem(sys.modules, "hotspots.pipeline", mod)
    r = client(env).post("/api/run")
    assert r.json() == {"ok": True, "manifest": "../results/manifest.json"}
    assert len(calls) == 1 and calls[0].out_dir == res


def test_api_run_uses_served_dir_and_reports_errors(env, monkeypatch):
    cfg, res, web = env
    seen = []
    monkeypatch.setitem(sys.modules, "hotspots.pipeline", types.SimpleNamespace(
        run=lambda c: seen.append(c.out_dir)))
    other = res.parent / "other"
    TestClient(create_app(cfg, other, web)).post("/api/run")
    assert seen == [other]

    def boom(c):
        raise RuntimeError("bad data")
    monkeypatch.setitem(sys.modules, "hotspots.pipeline",
                        types.SimpleNamespace(run=boom))
    r = client(env).post("/api/run")
    assert r.status_code == 500 and r.json() == {"ok": False, "error": "bad data"}
    import hotspots.server as s
    assert s._RUN_LOCK.acquire(blocking=False)  # lock released after failure
    s._RUN_LOCK.release()


def test_read_dotenv_and_precedence(env, monkeypatch):
    from hotspots.server import maps_api_key, read_dotenv
    f = env[1].parent / ".env"
    f.write_text('# c\n\nOTHER=1\nexport GOOGLE_MAPS_API_KEY="fromfile"\n')
    assert read_dotenv(f)["GOOGLE_MAPS_API_KEY"] == "fromfile"
    assert read_dotenv(env[1].parent / "none") == {}
    assert maps_api_key(f) == "fromfile"
    monkeypatch.setenv("GOOGLE_MAPS_API_KEY", "fromenv")
    assert maps_api_key(f) == "fromenv"
    c = TestClient(create_app(*env, dotenv_path=f))
    assert c.get("/api/config").json()["googleMapsApiKey"] == "fromenv"


def test_cert_regenerated_for_new_host(tmp_path):
    from cryptography import x509
    d = tmp_path / "c"
    cert, _ = ensure_cert(d, ["localhost", "10.0.0.1"])
    cert, _ = ensure_cert(d, ["localhost", "10.0.0.1", "192.168.5.5"])
    c = x509.load_pem_x509_certificate(cert.read_bytes())
    san = c.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    assert "192.168.5.5" in {str(v) for v in san.get_values_for_type(x509.IPAddress)}
    m = cert.stat().st_mtime_ns
    ensure_cert(d, ["localhost", "192.168.5.5"])  # subset: no regeneration
    assert cert.stat().st_mtime_ns == m


def test_api_run_busy(env, monkeypatch):
    import hotspots.server as s
    monkeypatch.setitem(sys.modules, "hotspots.pipeline",
                        types.SimpleNamespace(run=lambda cfg: None))
    app = s.create_app(*env[:1], env[1], env[2])
    assert s._RUN_LOCK.acquire(blocking=False)
    try:
        assert TestClient(app).post("/api/run").status_code == 409
    finally:
        s._RUN_LOCK.release()


def test_ensure_cert_idempotent(tmp_path):
    d = tmp_path / ".certs"
    cert, key = ensure_cert(d, ["localhost", "127.0.0.1"])
    assert cert.exists() and key.exists()
    m = cert.stat().st_mtime_ns
    cert2, key2 = ensure_cert(d, ["localhost", "127.0.0.1"])
    assert (cert2, key2) == (cert, key) and cert2.stat().st_mtime_ns == m


def test_realmap_served(env, tmp_path):
    cfg, res, web = env
    rm = tmp_path / "realmap"
    c = TestClient(create_app(cfg, res, web, dotenv_path=tmp_path / "none.env", realmap_dir=rm))
    assert rm.is_dir()  # created when missing
    assert c.get("/realmap/scene.json").status_code == 404
    (rm / "scene.json").write_text('{"splat": "street.spz"}')
    (rm / "street.spz").write_bytes(bytes(100))
    r = c.get("/realmap/scene.json")
    assert r.json() == {"splat": "street.spz"} and r.headers["cache-control"] == "no-cache"
    r = c.get("/realmap/street.spz", headers={"Range": "bytes=10-19"})
    assert r.status_code == 206 and len(r.content) == 10


def logs_client(env, tmp_path, **kw):
    cfg, res, web = env
    return TestClient(create_app(cfg, res, web, logs_dir=tmp_path / "logs",
                                 dotenv_path=res.parent / "nonexistent.env", **kw))


def test_logs_write_list_and_serve(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    c = logs_client(env, tmp_path)
    r = c.post("/api/logs", json={"label": "Pixel 8 / Run #1!", "x": 1})
    assert r.status_code == 200
    name = r.json()["name"]
    assert name.endswith("-pixel-8-run-1.json")
    assert re.fullmatch(r"\d{8}T\d{6}Z-pixel-8-run-1\.json", name)
    assert r.json()["url"] == f"/logs/{name}"
    got = c.get(r.json()["url"])
    assert got.json()["x"] == 1 and got.headers["cache-control"] == "no-store"
    r = c.post("/api/logs", json={"meta": {"label": "webxr-ntk-R3-android"}})
    assert r.json()["name"].endswith("-webxr-ntk-r3-android.json")
    items = c.get("/api/logs").json()
    assert len(items) == 2 and {"name", "size", "mtime"} <= set(items[0])
    assert items[0]["mtime"] >= items[1]["mtime"]


def test_logs_slug_sanitized_and_capped(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    c = logs_client(env, tmp_path)
    name = c.post("/api/logs", json={"label": "../../Evil Name" + "a" * 100}).json()["name"]
    assert "/" not in name and ".." not in name
    slug = name.split("Z-", 1)[1][:-len(".json")]
    assert re.fullmatch(r"[a-z0-9-]{1,40}", slug)


def test_logs_rejects_non_json_and_oversize(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    import hotspots.server as s
    monkeypatch.setattr(s, "MAX_LOG_BYTES", 100)
    c = logs_client(env, tmp_path)
    assert c.post("/api/logs", content=b"not json").status_code == 400
    assert c.post("/api/logs", json={"pad": "x" * 200}).status_code == 413
    assert c.get("/api/logs").json() == []


def test_logs_token(env, tmp_path, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    c = logs_client(env, tmp_path)
    assert c.post("/api/logs", json={}).status_code == 401
    assert c.get("/api/logs").status_code == 401
    assert c.get("/api/logs", headers={"X-Log-Token": "wrong"}).status_code == 401
    ok = {"X-Log-Token": "s3cret"}
    assert c.post("/api/logs", json={}, headers=ok).status_code == 200
    assert len(c.get("/api/logs", headers=ok).json()) == 1


def test_no_run_disables_api_run(env, tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "hotspots.pipeline",
                        types.SimpleNamespace(run=lambda cfg: None))
    assert logs_client(env, tmp_path, allow_run=False).post("/api/run").status_code == 403
    assert logs_client(env, tmp_path).post("/api/run").status_code == 200


def test_serve_no_run_flag():
    from hotspots.__main__ import build_parser
    assert build_parser().parse_args(["serve", "--no-run"]).no_run is True
    assert build_parser().parse_args(["serve"]).no_run is False


@pytest.mark.parametrize("host, banner", [("0.0.0.0", True), ("127.0.0.1", False)])
def test_serve_lan_banner_only_on_all_interfaces(host, banner, monkeypatch, capsys):
    import uvicorn

    from hotspots import __main__ as cli
    from hotspots import certs
    from hotspots.server import TASK_DIR
    qr_urls, runs = [], []

    class FakeQR:
        def __init__(self, **kw): pass
        def add_data(self, url): qr_urls.append(url)
        def print_ascii(self, **kw): pass

    monkeypatch.setitem(sys.modules, "qrcode", types.SimpleNamespace(QRCode=FakeQR))
    monkeypatch.setattr(certs, "lan_ips", lambda: ["192.168.1.7"])
    monkeypatch.setattr(uvicorn, "run", lambda app, **kw: runs.append(kw))
    cli.main(["serve", "--http", "--no-run", "--host", host, "--port", "8000",
              "--config", str(TASK_DIR / "config.yaml")])
    out = capsys.readouterr().out
    assert runs == [{"host": host, "port": 8000}]
    if banner:
        assert qr_urls == ["http://192.168.1.7:8000/"] and "192.168.1.7" in out
    else:
        assert qr_urls == [] and "192.168.1.7" not in out
        assert "http://127.0.0.1:8000/" in out


# --- dig sessions (hotspots/sessions.py) ---

def sess_client(env, tmp_path):
    return logs_client(env, tmp_path, sessions_dir=tmp_path / "sessions")


SESSION = {"site": "ntk", "title": "Crew A, Monday", "hotspots": [3, 1, "2", 1],
           "notes": {"3": "start here\nshallow", "9": "ignored? no, kept", "bad id!": "x"},
           "landmarks": [{"lat": 50.1, "lon": 14.39, "label": "cover"}], "created_by": "survey"}


def test_sessions_create_get_and_capability_id(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    c = sess_client(env, tmp_path)
    r = c.post("/api/sessions", json=SESSION)
    assert r.status_code == 200
    sid = r.json()["id"]
    assert re.fullmatch(r"[A-Za-z0-9_-]{22}", sid)
    assert r.json()["url"] == f"http://testserver/web/?session={sid}"
    s = c.get(f"/api/sessions/{sid}").json()
    assert s["hotspots"] == ["3", "1", "2"]  # ids as strings, order kept, duplicates dropped
    assert s["notes"]["3"] == "start here\nshallow" and "bad id!" not in s["notes"]
    assert s["landmarks"][0]["label"] == "cover" and s["devices"] == {} and s["rev"] == 1
    assert (tmp_path / "sessions" / f"{sid}.json").is_file()
    assert sid != c.post("/api/sessions", json=SESSION).json()["id"]
    assert c.get("/api/sessions/AAAAAAAAAAAAAAAAAAAAAA").status_code == 404
    assert c.get("/api/sessions/..%2F..%2Fetc").status_code == 404
    assert c.get("/api/sessions/short").status_code == 404


def test_sessions_reject_bad_bodies(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    import hotspots.sessions as hs
    c = sess_client(env, tmp_path)
    assert c.post("/api/sessions", content=b"nope").status_code == 400
    assert c.post("/api/sessions", json=[1]).status_code == 400
    assert c.post("/api/sessions", json={"site": "../x"}).status_code == 400
    assert c.post("/api/sessions", json={"hotspots": ["a b"]}).status_code == 400
    assert c.post("/api/sessions", json={"hotspots": list(range(hs.MAX_HOTSPOTS + 1))}).status_code == 400
    assert c.post("/api/sessions", json={"landmarks": [{"lat": "x"}]}).status_code == 400
    monkeypatch.setattr(hs, "MAX_CREATE_BYTES", 50)
    assert c.post("/api/sessions", json={"title": "x" * 100}).status_code == 413
    monkeypatch.setattr(hs, "MAX_CREATE_BYTES", 64 * 1024)
    r = c.post("/api/sessions", json={"title": "a\x00b" + "c" * 500})
    assert r.status_code == 200
    title = c.get(f"/api/sessions/{r.json()['id']}").json()["title"]
    assert len(title) == 120 and "\x00" not in title


def test_sessions_token(env, tmp_path, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    c = sess_client(env, tmp_path)
    assert c.post("/api/sessions", json=SESSION).status_code == 401
    assert c.get("/api/sessions").status_code == 401
    ok = {"X-Log-Token": "s3cret"}
    sid = c.post("/api/sessions", json=SESSION, headers=ok).json()["id"]
    # the capability id alone is enough to read the session and post status
    assert c.get(f"/api/sessions/{sid}").status_code == 200
    assert c.post(f"/api/sessions/{sid}/status", json={"device": "p"}).status_code == 200
    assert c.get(f"/api/sessions/{sid}/qr.svg").status_code == 200
    assert [s["id"] for s in c.get("/api/sessions", headers=ok).json()] == [sid]


def test_sessions_status_heartbeat_and_events(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    c = sess_client(env, tmp_path)
    sid = c.post("/api/sessions", json=SESSION).json()["id"]
    hb = {"device": "Pixel 8 / Crew A", "calib": {"acc_m": 0.4, "acc_deg": 1.2, "source": "landmarks"},
          "pos": {"lat": 50.1, "lon": 14.39, "e": 1.5, "n": -2}, "data_pos": {"lat": 50.0966, "lon": 14.4153},
          "heading": 92.5, "current": 3, "hotspots": {"3": "digging", "1": "done", "7": "done", "2": "bogus"},
          "readings": [{"lat": 50.1, "lon": 14.39, "uSv_h": 4.2, "note": "rim", "t": 1700000000000},
                       {"uSv_h": "nan"}, {"uSv_h": -5}],
          "events": [{"type": "done", "hotspot": 1, "eid": "e1", "t": 1}, {"type": "hack", "eid": "e2"}],
          "evil": "x" * 10}
    r = c.post(f"/api/sessions/{sid}/status", json=hb)
    assert r.status_code == 200 and r.json()["accepted"] == 1
    c.post(f"/api/sessions/{sid}/status", json=hb)  # re-sent after a lost response: event deduplicated
    s = c.get(f"/api/sessions/{sid}").json()
    d = s["devices"]["pixel-8-crew-a"]
    assert d["calib"]["acc_m"] == 0.4 and d["pos"]["e"] == 1.5 and d["current"] == "3"
    assert d["hotspots"] == {"3": "digging", "1": "done"}  # unknown hotspot and state dropped
    assert len(d["readings"]) == 1 and d["readings"][0]["uSv_h"] == 4.2 and "evil" not in d
    assert [e["type"] for e in s["events"]] == ["join", "done"]
    assert s["events"][1]["device"] == "pixel-8-crew-a" and s["rev"] == 3
    items = c.get("/api/sessions").json()
    assert items[0]["devices"]["pixel-8-crew-a"]["current"] == "3" and "events" not in items[0]
    assert c.post(f"/api/sessions/{sid}/status", json={"device": "  !! "}).status_code == 400
    assert c.post("/api/sessions/AAAAAAAAAAAAAAAAAAAAAA/status", json={"device": "p"}).status_code == 404


def test_sessions_caps(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    import hotspots.sessions as hs
    monkeypatch.setattr(hs, "MAX_EVENTS", 5)
    monkeypatch.setattr(hs, "MAX_DEVICES", 2)
    c = sess_client(env, tmp_path)
    sid = c.post("/api/sessions", json=SESSION).json()["id"]
    evs = [{"type": "select", "hotspot": 3, "eid": f"e{i}"} for i in range(8)]
    c.post(f"/api/sessions/{sid}/status", json={"device": "a", "events": evs})
    assert len(c.get(f"/api/sessions/{sid}").json()["events"]) == 5
    assert c.post(f"/api/sessions/{sid}/status", json={"device": "b"}).status_code == 200
    assert c.post(f"/api/sessions/{sid}/status", json={"device": "c"}).status_code == 429
    monkeypatch.setattr(hs, "DEVICE_STALE_S", 0.0)  # silent devices free their slot
    assert c.post(f"/api/sessions/{sid}/status", json={"device": "c"}).status_code == 200
    assert "c" in c.get(f"/api/sessions/{sid}").json()["devices"]
    monkeypatch.setattr(hs, "MAX_SESSIONS", 1)
    assert c.post("/api/sessions", json=SESSION).status_code == 507
    monkeypatch.setattr(hs, "MAX_STATUS_BYTES", 100)
    assert c.post(f"/api/sessions/{sid}/status", json={"device": "a", "pad": "x" * 200}).status_code == 413


def test_sessions_persist_across_restart(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    sid = sess_client(env, tmp_path).post("/api/sessions", json=SESSION).json()["id"]
    c2 = sess_client(env, tmp_path)
    assert c2.get(f"/api/sessions/{sid}").json()["title"] == "Crew A, Monday"
    assert [s["id"] for s in c2.get("/api/sessions").json()] == [sid]


def test_sessions_qr_svg(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    c = sess_client(env, tmp_path)
    sid = c.post("/api/sessions", json=SESSION).json()["id"]
    r = c.get(f"/api/sessions/{sid}/qr.svg", params={"origin": "https://192.168.1.7:8443"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("image/svg+xml")
    assert r.text.startswith("<svg") and "<path" in r.text
    assert c.get(f"/api/sessions/{sid}/qr.svg", params={"origin": "javascript:alert(1)"}).status_code == 400
    assert c.get(f"/api/sessions/{sid}/qr.svg", params={"origin": "https://a.b/x?y"}).status_code == 400
    assert c.get(f"/api/sessions/{sid}/qr.svg", params={"origin": "https://evil.example"}).status_code == 400
    assert c.get(f"/api/sessions/{sid}/qr.svg", params={"origin": "http://testserver:8080"}).status_code == 200
    assert c.get(f"/api/sessions/{sid}/qr.svg", params={"origin": "http://[::1]:8443"}).status_code == 200
    assert c.get("/api/sessions/AAAAAAAAAAAAAAAAAAAAAA/qr.svg").status_code == 404


def test_sessions_sse_stream(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    import json as _json

    import hotspots.sessions as hs
    monkeypatch.setattr(hs, "SSE_POLL_S", 0.01)
    monkeypatch.setattr(hs, "SSE_MAX_S", 0.2)
    c = sess_client(env, tmp_path)
    sid = c.post("/api/sessions", json=SESSION).json()["id"]
    c.post(f"/api/sessions/{sid}/status", json={"device": "a", "current": 3})
    r = c.get(f"/api/sessions/{sid}/events")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    assert r.text.startswith("retry: 3000")
    blocks = [b for b in r.text.split("\n\n") if b.startswith("id: ")]
    assert len(blocks) == 1  # one snapshot, nothing changed afterwards
    lines = dict(line.split(": ", 1) for line in blocks[0].split("\n"))
    assert lines["id"] == "2" and lines["event"] == "session"
    assert _json.loads(lines["data"])["devices"]["a"]["current"] == "3"
    assert c.get("/api/sessions/AAAAAAAAAAAAAAAAAAAAAA/events").status_code == 404


def test_serve_sessions_flag():
    from hotspots.__main__ import build_parser
    assert build_parser().parse_args(["serve", "--sessions", "/x"]).sessions == "/x"
    assert build_parser().parse_args(["serve"]).sessions is None


def test_sessions_malformed_status_is_400_not_500(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    c = sess_client(env, tmp_path)
    sid = c.post("/api/sessions", json=SESSION).json()["id"]
    bad = c.post(f"/api/sessions/{sid}/status", json={"device": "a", "events": [{"type": ["x"]}, {"type": {}}]})
    assert bad.status_code == 200 and bad.json()["accepted"] == 0
    assert c.post(f"/api/sessions/{sid}/status", content=b"[" * 100000).status_code == 400
