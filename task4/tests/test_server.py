import json
import re
import sys
import types

import pytest
from fastapi.testclient import TestClient

from hotspots.server.certs import ensure_cert
from hotspots.config import Config
from hotspots.server.app import create_app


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
    monkeypatch.delenv("HOTSPOTS_LIVE", raising=False)
    c = client(env)
    assert c.get("/api/config").json() == {
        "googleMapsApiKey": None, "cesiumIonToken": None, "resultsUrl": "../results/",
        "liveLink": "off"}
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
    import hotspots.server.app as s
    assert s._RUN_LOCK.acquire(blocking=False)  # lock released after failure
    s._RUN_LOCK.release()


def test_read_dotenv_and_precedence(env, monkeypatch):
    from hotspots.server.app import maps_api_key, read_dotenv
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
    import hotspots.server.app as s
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


def test_splats_served(env, tmp_path):
    cfg, res, web = env
    rm = tmp_path / "splats"
    c = TestClient(create_app(cfg, res, web, dotenv_path=tmp_path / "none.env", splats_dir=rm))
    assert rm.is_dir()  # created when missing
    assert c.get("/splats/scene.json").status_code == 404
    (rm / "scene.json").write_text('{"splat": "street.spz"}')
    (rm / "street.spz").write_bytes(bytes(100))
    r = c.get("/splats/scene.json")
    assert r.json() == {"splat": "street.spz"} and r.headers["cache-control"] == "no-cache"
    r = c.get("/splats/street.spz", headers={"Range": "bytes=10-19"})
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
    import hotspots.server.logs as logs
    monkeypatch.setattr(logs, "MAX_LOG_BYTES", 100)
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
    url = c.get("/api/logs", headers=ok).json()[0]["name"]
    assert c.get(f"/logs/{url}").status_code == 401  # uploaded logs (positions) are token only
    assert c.get(f"/logs/{url}", headers=ok).status_code == 200
    assert c.get("/logs/..%2Fsecret.json", headers=ok).status_code == 404


def test_public_mode_hides_docs_and_closes_token_routes(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    c = logs_client(env, tmp_path)
    assert c.get("/docs").status_code == 200 and c.get("/openapi.json").status_code == 200
    c = logs_client(env, tmp_path, public=True)
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert c.get(path).status_code == 404
    # no token configured on a public server: closed, not open
    assert c.post("/api/logs", json={}).status_code == 401
    assert c.get("/api/logs").status_code == 401
    assert c.get("/api/live").status_code == 401
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    assert c.post("/api/logs", json={}, headers={"X-Log-Token": "s3cret"}).status_code == 200


def test_live_streams_pruned_after_retention(env, tmp_path, monkeypatch):
    import os
    import time
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    monkeypatch.setenv("HOTSPOTS_LIVE", "auto")
    c = logs_client(env, tmp_path)
    ok = {"X-Log-Token": "s3cret"}
    assert c.post("/api/live/old-run", json={"events": [{"k": "gps", "t": 1}]}).status_code == 200
    assert c.post("/api/live/new-run", json={"events": [{"k": "gps", "t": 1}]}).status_code == 200
    old = tmp_path / "live" / "old-run.jsonl"
    week = 7 * 24 * 3600
    os.utime(old, (time.time() - week - 60, time.time() - week - 60))
    assert {i["name"] for i in c.get("/api/live", headers=ok).json()} == {"new-run"}
    assert not old.exists()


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
    from hotspots.server import certs
    from hotspots.server.app import TASK_DIR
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
    import hotspots.server.sessions as hs
    import hotspots.server.session_routes as sr
    c = sess_client(env, tmp_path)
    assert c.post("/api/sessions", content=b"nope").status_code == 400
    assert c.post("/api/sessions", json=[1]).status_code == 400
    assert c.post("/api/sessions", json={"site": "../x"}).status_code == 400
    assert c.post("/api/sessions", json={"hotspots": ["a b"]}).status_code == 400
    assert c.post("/api/sessions", json={"hotspots": list(range(hs.MAX_HOTSPOTS + 1))}).status_code == 400
    assert c.post("/api/sessions", json={"landmarks": [{"lat": "x"}]}).status_code == 400
    monkeypatch.setattr(sr, "MAX_CREATE_BYTES", 50)
    assert c.post("/api/sessions", json={"title": "x" * 100}).status_code == 413
    monkeypatch.setattr(sr, "MAX_CREATE_BYTES", 64 * 1024)
    r = c.post("/api/sessions", json={"title": "a\x00b" + "c" * 500})
    assert r.status_code == 200
    title = c.get(f"/api/sessions/{r.json()['id']}").json()["title"]
    assert len(title) == 120 and "\x00" not in title


def test_sessions_token(env, tmp_path, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    c = sess_client(env, tmp_path)
    assert c.get("/api/sessions").status_code == 401
    ok = {"X-Log-Token": "s3cret"}
    # creating is open (the creator gets an edit key); listing every session still needs the token
    r = c.post("/api/sessions", json=SESSION).json()
    sid = r["id"]
    # the capability id alone is enough to read the session; posting status needs the operator key
    assert c.get(f"/api/sessions/{sid}").status_code == 200
    assert c.post(f"/api/sessions/{sid}/status", json={"device": "p"}).status_code == 403
    assert c.post(f"/api/sessions/{sid}/status", json={"device": "p"},
                  headers={"X-Operator-Key": r["operator_key"]}).status_code == 200
    assert c.get(f"/api/sessions/{sid}/qr.svg").status_code == 200
    assert [s["id"] for s in c.get("/api/sessions", headers=ok).json()] == [sid]


def test_sessions_status_heartbeat_and_events(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    c = sess_client(env, tmp_path)
    created = c.post("/api/sessions", json=SESSION).json()
    sid, op = created["id"], {"X-Operator-Key": created["operator_key"]}
    hb = {"device": "Pixel 8 / Crew A", "calib": {"acc_m": 0.4, "acc_deg": 1.2, "source": "landmarks"},
          "pos": {"lat": 50.1, "lon": 14.39, "e": 1.5, "n": -2}, "data_pos": {"lat": 50.0966, "lon": 14.4153},
          "heading": 92.5, "current": 3, "hotspots": {"3": "digging", "1": "done", "7": "done", "2": "bogus"},
          "readings": [{"lat": 50.1, "lon": 14.39, "uSv_h": 4.2, "note": "rim", "t": 1700000000000},
                       {"uSv_h": "nan"}, {"uSv_h": -5}],
          "events": [{"type": "done", "hotspot": 1, "eid": "e1", "t": 1}, {"type": "hack", "eid": "e2"}],
          "evil": "x" * 10}
    r = c.post(f"/api/sessions/{sid}/status", json=hb, headers=op)
    assert r.status_code == 200 and r.json()["accepted"] == 1
    c.post(f"/api/sessions/{sid}/status", json=hb, headers=op)  # re-sent after a lost response: event deduplicated
    s = c.get(f"/api/sessions/{sid}", headers={"X-Edit-Key": created["edit_key"]}).json()
    d = s["devices"]["pixel-8-crew-a"]
    assert d["calib"]["acc_m"] == 0.4 and d["pos"]["e"] == 1.5 and d["current"] == "3"
    assert d["hotspots"] == {"3": "digging", "1": "done"}  # unknown hotspot and state dropped
    assert len(d["readings"]) == 1 and d["readings"][0]["uSv_h"] == 4.2 and "evil" not in d
    assert [e["type"] for e in s["events"]] == ["join", "done"]
    assert s["events"][1]["device"] == "pixel-8-crew-a" and s["rev"] == 3
    items = c.get("/api/sessions").json()
    assert items[0]["devices"]["pixel-8-crew-a"]["current"] == "3" and "events" not in items[0]
    assert c.post(f"/api/sessions/{sid}/status", json={"device": "  !! "}, headers=op).status_code == 400
    assert c.post("/api/sessions/AAAAAAAAAAAAAAAAAAAAAA/status", json={"device": "p"}, headers=op).status_code == 404


def test_sessions_caps(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    import hotspots.server.sessions as hs
    import hotspots.server.session_routes as sr
    monkeypatch.setattr(hs, "MAX_EVENTS", 5)
    monkeypatch.setattr(hs, "MAX_DEVICES", 2)
    c = sess_client(env, tmp_path)
    created = c.post("/api/sessions", json=SESSION).json()
    sid = created["id"]
    c.headers["X-Operator-Key"] = created["operator_key"]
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
    monkeypatch.setattr(sr, "MAX_STATUS_BYTES", 100)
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

    import hotspots.server.session_routes as sr
    monkeypatch.setattr(sr, "SSE_POLL_S", 0.01)
    monkeypatch.setattr(sr, "SSE_MAX_S", 0.2)
    c = sess_client(env, tmp_path)
    created = c.post("/api/sessions", json=SESSION).json()
    sid = created["id"]
    c.post(f"/api/sessions/{sid}/status", json={"device": "a", "current": 3},
           headers={"X-Operator-Key": created["operator_key"]})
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
    created = c.post("/api/sessions", json=SESSION).json()
    sid, op = created["id"], {"X-Operator-Key": created["operator_key"]}
    bad = c.post(f"/api/sessions/{sid}/status", json={"device": "a", "events": [{"type": ["x"]}, {"type": {}}]},
                 headers=op)
    assert bad.status_code == 200 and bad.json()["accepted"] == 0
    assert c.post(f"/api/sessions/{sid}/status", content=b"[" * 100000, headers=op).status_code == 400


# --- perspectives: ownership, edits, analytics, admin (sessions.py / analytics.py) ---

UID = "0b6f2f0e-6a8e-4b8e-9d1c-3f2a9c1e7d55"
SPOT = {"id": "S1AB", "lat": 50.1, "lon": 14.39, "label": "cover", "kind": "source", "uSv_h": 3.5,
        "radius_m": 1.5, "note": "under the slab", "added_via": "map", "by": "Jana"}
MEAS = {"id": "M1AB", "lat": 50.1001, "lon": 14.3901, "uSv_h": 0.42, "note": "rim", "added_via": "ar"}


def create_owned(c, body=SESSION, uid=UID):
    r = c.post("/api/sessions", json=body, headers={"X-Hotspots-User": uid})
    assert r.status_code == 200
    return r.json()["id"], r.json()["edit_key"]


def test_sessions_owner_and_edit_key_never_leak(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    c = sess_client(env, tmp_path)
    sid, key = create_owned(c)
    assert re.fullmatch(r"[A-Za-z0-9_-]{32}", key)
    stored = (tmp_path / "sessions" / f"{sid}.json").read_text()
    assert key not in stored and '"edit_key_hash"' in stored and UID in stored
    s = c.get(f"/api/sessions/{sid}").json()
    assert "edit_key_hash" not in s and "owner" not in s and "edit_key" not in s
    assert s["spots"] == [] and s["measurements"] == [] and s["plan_rev"] == 1
    listed = c.get("/api/sessions").json()[0]
    assert "edit_key_hash" not in listed and listed["owner"] == UID
    for text in (c.get(f"/api/sessions/{sid}").text, c.get("/api/sessions").text,
                 c.get("/api/my/sessions", headers={"X-Hotspots-User": UID}).text):
        assert key not in text and "edit_key_hash" not in text


def test_sessions_patch_requires_edit_key(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    c = sess_client(env, tmp_path)
    sid, key = create_owned(c)
    assert c.patch(f"/api/sessions/{sid}", json={"title": "x"}).status_code == 403
    assert c.patch(f"/api/sessions/{sid}", json={"title": "x"}, headers={"X-Edit-Key": key[:-1] + "A"}).status_code == 403
    assert c.patch(f"/api/sessions/{sid}", json={"title": "x"}, headers={"X-Log-Token": "anything"}).status_code == 403
    other, _ = create_owned(c)
    assert c.patch(f"/api/sessions/{other}", json={"title": "x"}, headers={"X-Edit-Key": key}).status_code == 403
    assert c.delete(f"/api/sessions/{sid}").status_code == 403
    assert c.patch("/api/sessions/AAAAAAAAAAAAAAAAAAAAAA", json={}, headers={"X-Edit-Key": key}).status_code == 404
    assert c.get(f"/api/sessions/{sid}").json()["title"] == "Crew A, Monday"


def test_sessions_patch_fields_spots_measurements(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    c = sess_client(env, tmp_path)
    sid, key = create_owned(c)
    h = {"X-Edit-Key": key}
    r = c.patch(f"/api/sessions/{sid}", headers=h, json={
        "title": "Crew B", "description": "bring\nthe bagr", "hotspots": [2, 3],
        "spots": [SPOT, {**SPOT, "id": "S2CD", "kind": "weird", "evil": 1}], "measurements": [MEAS]})
    assert r.status_code == 200
    s = r.json()
    assert s["title"] == "Crew B" and s["description"] == "bring\nthe bagr" and s["hotspots"] == ["2", "3"]
    assert s["site"] == "ntk" and s["notes"]["3"]  # absent fields untouched
    assert [p["id"] for p in s["spots"]] == ["S1AB", "S2CD"] and s["spots"][1]["kind"] == "pit"
    assert "evil" not in s["spots"][1] and s["spots"][0]["radius_m"] == 1.5 and s["spots"][0]["t"] > 0
    assert s["measurements"][0]["uSv_h"] == 0.42 and s["measurements"][0]["added_via"] == "ar"
    assert s["rev"] == 2 and s["plan_rev"] == 2 and "edit_key_hash" not in s
    t0 = s["spots"][0]["t"]
    # upsert by id (move + relabel), delete by id; creation time and author stay
    s = c.patch(f"/api/sessions/{sid}", headers=h, json={
        "spots": [{**SPOT, "lat": 50.2, "label": "moved", "by": "", "t": 1}], "delete": ["S2CD", "M1AB"]}).json()
    assert [(p["id"], p["lat"], p["label"]) for p in s["spots"]] == [("S1AB", 50.2, "moved")]
    assert s["spots"][0]["t"] == t0 and s["spots"][0]["by"] == "Jana" and s["measurements"] == []
    assert s["rev"] == 3 and c.get(f"/api/sessions/{sid}").json()["spots"][0]["label"] == "moved"
    # bad bodies are rejected and nothing is stored
    for bad in ({"spots": [{"id": "x y", "lat": 1, "lon": 2}]}, {"spots": [{"id": "a", "lat": "1", "lon": 2}]},
                {"measurements": [{"id": "m", "lat": 1, "lon": 2}]}, {"site": "../x"}, {"delete": "S1AB"}, [1]):
        assert c.patch(f"/api/sessions/{sid}", headers=h, json=bad).status_code == 400
    assert c.get(f"/api/sessions/{sid}").json()["rev"] == 3
    # the operator may report on custom pit / source spots
    hb = {"device": "op", "hotspots": {"S1AB": "done", "S9": "done"}}
    c.post(f"/api/sessions/{sid}/status", json=hb, headers=h)  # a manager's phone may report too
    assert c.get(f"/api/sessions/{sid}").json()["devices"]["op"]["hotspots"] == {"S1AB": "done"}


def test_sessions_spot_limits(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    import hotspots.server.sessions as hs
    import hotspots.server.session_routes as sr
    monkeypatch.setattr(hs, "MAX_SPOTS", 2)
    monkeypatch.setattr(hs, "MAX_MEASUREMENTS", 1)
    c = sess_client(env, tmp_path)
    sid, key = create_owned(c)
    h = {"X-Edit-Key": key}
    assert c.patch(f"/api/sessions/{sid}", headers=h, json={"spots": [SPOT, {**SPOT, "id": "S2"}]}).status_code == 200
    assert c.patch(f"/api/sessions/{sid}", headers=h, json={"spots": [{**SPOT, "id": "S3"}]}).status_code == 400
    assert c.patch(f"/api/sessions/{sid}", headers=h, json={"spots": [{**SPOT, "id": "S3"}],
                                                            "delete": ["S2"]}).status_code == 200
    assert c.patch(f"/api/sessions/{sid}", headers=h, json={"measurements": [MEAS, {**MEAS, "id": "M2"}]}).status_code == 400
    assert c.post("/api/sessions", json={"spots": [SPOT] * 3}).status_code == 400
    monkeypatch.setattr(sr, "MAX_PATCH_BYTES", 100)
    assert c.patch(f"/api/sessions/{sid}", headers=h, json={"title": "x" * 200}).status_code == 413


def test_sessions_admin_token_edits_and_delete(env, tmp_path, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    c = sess_client(env, tmp_path)
    sid, key = create_owned(c)
    admin = {"X-Log-Token": "s3cret"}
    assert c.patch(f"/api/sessions/{sid}", json={"title": "by admin"}, headers=admin).json()["title"] == "by admin"
    assert c.delete(f"/api/sessions/{sid}", headers={"X-Edit-Key": "wrong" * 5}).status_code == 403
    assert c.delete(f"/api/sessions/{sid}", headers={"X-Edit-Key": key}).json() == {"deleted": True}
    assert c.get(f"/api/sessions/{sid}").status_code == 404
    assert not (tmp_path / "sessions" / f"{sid}.json").exists()
    sid2, _ = create_owned(c)
    assert c.delete(f"/api/sessions/{sid2}", headers=admin).status_code == 200


def test_my_sessions_by_uid(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    c = sess_client(env, tmp_path)
    a, _ = create_owned(c)
    b, _ = create_owned(c, {**SESSION, "title": "dup", "spots": [SPOT], "measurements": [MEAS]})
    create_owned(c, uid="ffffffff-0000-0000-0000-000000000000")
    c.post("/api/sessions", json=SESSION)  # no uid: nobody owns it
    mine = c.get("/api/my/sessions", headers={"X-Hotspots-User": UID}).json()
    assert {m["id"] for m in mine} == {a, b}
    row = next(m for m in mine if m["id"] == b)
    assert row["n_spots"] == 1 and row["n_measurements"] == 1 and row["title"] == "dup"
    assert set(row) >= {"id", "title", "site", "updated", "n_hotspots"} and "owner" not in row
    c.cookies.set("hs_uid", UID)  # the cookie works for plain requests too
    assert len(c.get("/api/my/sessions").json()) == 2
    c.cookies.clear()
    assert c.get("/api/my/sessions").status_code == 400
    assert c.get("/api/my/sessions", headers={"X-Hotspots-User": "../../etc"}).status_code == 400
    # a malformed uid is not recorded as owner
    sid = c.post("/api/sessions", json=SESSION, headers={"X-Hotspots-User": "x" * 200}).json()["id"]
    assert '"owner":null' in (tmp_path / "sessions" / f"{sid}.json").read_text()


def test_sessions_create_rate_limited(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    import hotspots.server.session_routes as sr
    monkeypatch.setattr(sr, "CREATE_RATE", (2, 3600.0))
    c = sess_client(env, tmp_path)
    assert [c.post("/api/sessions", json=SESSION).status_code for _ in range(3)] == [200, 200, 429]


def test_sessions_qr_is_operator_link(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    import hotspots.server.sessions as hs
    seen = []
    import qrcode
    real = qrcode.make
    monkeypatch.setattr(qrcode, "make", lambda data, **kw: seen.append(data) or real(data, **kw))
    c = sess_client(env, tmp_path)
    sid, _ = create_owned(c)
    assert c.get(f"/api/sessions/{sid}/qr.svg").status_code == 200
    assert seen == [f"http://testserver/web/open.html?session={sid}&role=operator"] and hs


def test_sessions_sse_hides_secrets(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    import hotspots.server.session_routes as sr
    monkeypatch.setattr(sr, "SSE_POLL_S", 0.01)
    monkeypatch.setattr(sr, "SSE_MAX_S", 0.1)
    c = sess_client(env, tmp_path)
    sid, key = create_owned(c)
    text = c.get(f"/api/sessions/{sid}/events").text
    assert "event: session" in text and "edit_key_hash" not in text and UID not in text


def ev(**kw):
    return {"uid": UID, "type": "page_view", "page": "start", **kw}


def test_analytics_append_and_validate(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    import json as _json
    c = sess_client(env, tmp_path)
    assert c.post("/api/analytics", json=ev(session="AAAAAAAAAAAAAAAAAAAAAA", props={
        "mode": "sim", "n": 3, "ok": True, "x" * 40: "y" * 200, "o": {"nested": 1}})).status_code == 204
    assert c.post("/api/analytics", json=ev(session="../bad")).status_code == 204
    lines = (tmp_path / "analytics" / "events.jsonl").read_text().splitlines()
    assert len(lines) == 2
    first, second = _json.loads(lines[0]), _json.loads(lines[1])
    assert first["t"] > 1.7e9 and first["uid"] == UID and first["session"] == "AAAAAAAAAAAAAAAAAAAAAA"
    assert first["props"]["mode"] == "sim" and first["props"]["n"] == 3 and first["props"]["x" * 24] == "y" * 80
    assert isinstance(first["props"]["o"], str) and "session" not in second
    for bad in (ev(type="hack"), ev(uid="short"), ev(uid="x" * 65), {"type": "page_view"}, [1]):
        assert c.post("/api/analytics", json=bad).status_code == 400
    assert c.post("/api/analytics", content=b"{" * 10).status_code == 400
    assert c.post("/api/analytics", json=ev(page="p" * 5000)).status_code == 413


def test_analytics_rate_limit_and_rollover(env, tmp_path, monkeypatch):
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    import hotspots.server.analytics as ha
    monkeypatch.setattr(ha, "UID_RATE", (3, 60.0))
    monkeypatch.setattr(ha, "MAX_FILE_BYTES", 400)
    c = sess_client(env, tmp_path)
    codes = [c.post("/api/analytics", json=ev()).status_code for _ in range(4)]
    assert codes == [204, 204, 204, 429]
    other = ev(uid="ffffffff-0000-0000-0000-000000000000")
    assert c.post("/api/analytics", json=other).status_code == 204  # per uid
    d = tmp_path / "analytics"
    assert (d / "events.1.jsonl").is_file() and (d / "events.jsonl").stat().st_size <= 400


def test_admin_stats(env, tmp_path, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    c = sess_client(env, tmp_path)
    sid, key = create_owned(c, {**SESSION, "created_by": "Jana", "spots": [SPOT], "measurements": [MEAS]})
    create_owned(c, uid="ffffffff-0000-0000-0000-000000000000")
    c.post("/api/analytics", json=ev())
    c.post("/api/analytics", json=ev(type="share_open", session=sid, uid="eeeeeeee-0000-0000-0000-000000000000"))
    assert c.get("/api/admin/stats").status_code == 401
    r = c.get("/api/admin/stats", headers={"X-Log-Token": "s3cret"})
    assert r.status_code == 200 and key not in r.text and "edit_key_hash" not in r.text
    st = r.json()
    assert st["totals"] == {"users": 3, "users_24h": 3, "sessions": 2, "spots": 1, "measurements": 1, "events": 2}
    jana = next(u for u in st["users"] if u["uid"] == UID)
    assert jana["name"] == "Jana" and jana["sessions"] == 1 and jana["spots"] == 1 and jana["events"] == 1
    row = next(s for s in st["sessions"] if s["id"] == sid)
    assert row["owner"] == UID and row["n_spots"] == 1 and row["title"] == "Crew A, Monday"
    assert st["events"][0]["type"] == "share_open" and st["event_types"] == {"page_view": 1, "share_open": 1}
    assert st["spots"][0]["session"] == sid and st["spots"][0]["kind"] == "source"
    assert st["measurements"][0]["uSv_h"] == 0.42


def test_live_link_append_and_read(env, tmp_path, monkeypatch):
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    monkeypatch.setenv("HOTSPOTS_LIVE", "auto")
    cfg, res, web = env
    c = TestClient(create_app(cfg, res, web, logs_dir=tmp_path / "logs", dotenv_path=res.parent / "none.env"))
    ok = {"X-Log-Token": "s3cret"}
    assert c.get("/api/live").status_code == 401  # reading needs the token, appending does not
    assert c.get("/api/live/run-1").status_code == 401
    assert c.post("/api/live/Bad_Name", json={"events": []}, headers=ok).status_code == 400
    assert c.post("/api/live/run-1", json={"events": "x"}, headers=ok).status_code == 400
    assert c.post("/api/live/run-1", json={"events": [{"k": "gps", "t": 1}]}).json() == {"n": 1}
    assert c.post("/api/live/run-1", json={"events": [{"k": "pose", "t": 2}, {"k": "flag", "t": 3}]}, headers=ok).json() == {"n": 2}
    r = c.get("/api/live/run-1", headers=ok)
    assert [json.loads(l)["k"] for l in r.text.splitlines()] == ["gps", "pose", "flag"]
    nxt = int(r.headers["X-Next-Offset"])
    c.post("/api/live/run-1", json={"events": [{"k": "calib", "t": 4}]}, headers=ok)
    r2 = c.get(f"/api/live/run-1?offset={nxt}", headers=ok)
    assert [json.loads(l)["k"] for l in r2.text.splitlines()] == ["calib"]
    assert [i["name"] for i in c.get("/api/live", headers=ok).json()] == ["run-1"]
    assert c.get("/api/live/none", headers=ok).status_code == 404

def test_live_link_server_setting(env, tmp_path, monkeypatch):
    cfg, res, web = env
    c = TestClient(create_app(cfg, res, web, logs_dir=tmp_path / "logs", dotenv_path=res.parent / "none.env"))
    monkeypatch.delenv("HOTSPOTS_LIVE", raising=False)
    assert c.get("/api/config").json()["liveLink"] == "off"  # default: no live link
    assert c.post("/api/live/run-1", json={"events": [{"k": "gps", "t": 1}]}).status_code == 403
    monkeypatch.setenv("HOTSPOTS_LIVE", "OptIn")
    assert c.get("/api/config").json()["liveLink"] == "optin"
    monkeypatch.setenv("HOTSPOTS_LIVE", "bogus")
    assert c.get("/api/config").json()["liveLink"] == "off"
    monkeypatch.setenv("HOTSPOTS_LIVE", "off")
    assert c.get("/api/config").json()["liveLink"] == "off"
    assert c.post("/api/live/run-1", json={"events": [{"k": "gps", "t": 1}]}).status_code == 403


def test_live_link_drops_oldest_streams_when_full(env, tmp_path, monkeypatch):
    import os
    import time
    import hotspots.server.live as live
    monkeypatch.setenv("HOTSPOTS_LIVE", "auto")
    monkeypatch.setattr(live, "MAX_LIVE_STREAMS", 2)
    cfg, res, web = env
    c = TestClient(create_app(cfg, res, web, logs_dir=tmp_path / "logs", dotenv_path=res.parent / "none.env"))
    for i, name in enumerate(["a", "b"]):
        assert c.post(f"/api/live/{name}", json={"events": [{"k": "gps", "t": 1}]}).status_code == 200
        t = time.time() - 100 + i   # recent: older than LIVE_RETENTION_S would be pruned anyway
        os.utime(tmp_path / "live" / f"{name}.jsonl", (t, t))
    assert c.post("/api/live/b", json={"events": [{"k": "gps", "t": 2}]}).status_code == 200  # existing: no drop
    assert sorted(f.stem for f in (tmp_path / "live").glob("*.jsonl")) == ["a", "b"]
    assert c.post("/api/live/c", json={"events": [{"k": "gps", "t": 1}]}).status_code == 200
    assert sorted(f.stem for f in (tmp_path / "live").glob("*.jsonl")) == ["b", "c"]  # the oldest made room


def test_sessions_operator_key_and_private_positions(env, tmp_path, monkeypatch):
    """Status needs the operator key (or a manager); device positions only reach managers; the QR carries the
    operator key only when a manager asks for it; /api/sessions/all is admin-only."""
    monkeypatch.setenv("HOTSPOTS_LOG_TOKEN", "s3cret")
    import json as _json

    import hotspots.server.session_routes as sr
    monkeypatch.setattr(sr, "SSE_POLL_S", 0.01)
    monkeypatch.setattr(sr, "SSE_MAX_S", 0.1)
    seen = []
    import qrcode
    real = qrcode.make
    monkeypatch.setattr(qrcode, "make", lambda data, **kw: seen.append(data) or real(data, **kw))
    c = sess_client(env, tmp_path)
    created = c.post("/api/sessions", json=SESSION, headers={"X-Hotspots-User": UID}).json()
    sid, key, op = created["id"], created["edit_key"], created["operator_key"]
    other = c.post("/api/sessions", json=SESSION).json()
    assert re.fullmatch(r"[A-Za-z0-9_-]{32}", op) and op != other["operator_key"]
    assert op not in (tmp_path / "sessions" / f"{sid}.json").read_text()
    hb = {"device": "crew", "pos": {"lat": 50.123456, "lon": 14.39}, "data_pos": {"lat": 50.0987, "lon": 14.41},
          "heading": 90, "current": 3, "readings": [{"uSv_h": 1.0, "lat": 50.123456, "lon": 14.39}]}
    for bad in ({}, {"X-Operator-Key": other["operator_key"]}, {"X-Operator-Key": op[:-1] + "x"},
                {"X-Edit-Key": other["edit_key"]}, {"X-Log-Token": "wrong"}):
        assert c.post(f"/api/sessions/{sid}/status", json=hb, headers=bad).status_code == 403
    for good in ({"X-Operator-Key": op}, {"X-Edit-Key": key}, {"X-Hotspots-User": UID}, {"X-Log-Token": "s3cret"}):
        assert c.post(f"/api/sessions/{sid}/status", json=hb, headers=good).status_code == 200
    # positions: hidden from the capability id alone (and from operators), shown to managers
    for text in (c.get(f"/api/sessions/{sid}").text, c.get(f"/api/sessions/{sid}", headers={"X-Operator-Key": op}).text,
                 c.get(f"/api/sessions/{sid}/export").text, c.get(f"/api/sessions/{sid}/events").text,
                 c.get(f"/api/sessions/{sid}/events?split=1&since=1").text):
        assert '"crew"' in text and "50.123456" not in text and "50.0987" not in text
        assert "heading" not in text and "readings" not in text
    assert c.get(f"/api/sessions/{sid}").json()["devices"]["crew"]["current"] == "3"  # progress stays public
    for h, q in (({"X-Edit-Key": key}, ""), ({"X-Hotspots-User": UID}, ""), ({"X-Log-Token": "s3cret"}, ""),
                 ({}, f"?key={key}")):
        d = c.get(f"/api/sessions/{sid}{q}", headers=h).json()["devices"]["crew"]
        assert d["pos"]["lat"] == 50.123456 and d["heading"] == 90 and d["readings"][0]["lat"] == 50.123456
    assert "50.123456" in c.get(f"/api/sessions/{sid}/events?key={key}").text
    assert "50.123456" in c.get(f"/api/sessions/{sid}/export", headers={"X-Edit-Key": key}).text
    # the operator link: managers only
    assert c.get(f"/api/sessions/{sid}/operator").status_code == 403
    assert c.get(f"/api/sessions/{sid}/operator", headers={"X-Operator-Key": op}).status_code == 403
    r = c.get(f"/api/sessions/{sid}/operator", headers={"X-Edit-Key": key}).json()
    assert r == {"operator_key": op, "url": f"http://testserver/web/open.html?session={sid}&role=operator&op={op}"}
    c.get(f"/api/sessions/{sid}/qr.svg")
    c.get(f"/api/sessions/{sid}/qr.svg", params={"key": key})
    c.get(f"/api/sessions/{sid}/qr.svg", headers={"X-Hotspots-User": UID})
    assert seen == [f"http://testserver/web/open.html?session={sid}&role=operator"] + [r["url"]] * 2
    # the operator key survives a restart (the secret is on disk)
    assert sess_client(env, tmp_path).post(f"/api/sessions/{sid}/status", json=hb,
                                           headers={"X-Operator-Key": op}).status_code == 200
    # every session id is a capability: the list is for the admin only
    assert c.get("/api/sessions/all").status_code == 403
    assert c.get("/api/sessions/all", headers={"X-Hotspots-User": UID}).status_code == 403
    rows = c.get("/api/sessions/all", headers={"X-Log-Token": "s3cret"}).json()
    assert {x["id"] for x in rows} == {sid, other["id"]} and _json.dumps(rows).count(key) == 0


def test_logs_and_live_accept_gzip_bodies(env, tmp_path, monkeypatch):
    """recorder.js encodeBody sends Content-Encoding: gzip; the limits hold for the inflated bytes (no bombs)."""
    import gzip

    import hotspots.server.live as live
    import hotspots.server.logs as logs
    monkeypatch.delenv("HOTSPOTS_LOG_TOKEN", raising=False)
    monkeypatch.setenv("HOTSPOTS_LIVE", "auto")
    c = logs_client(env, tmp_path)
    gz = {"Content-Encoding": "gzip", "Content-Type": "application/json"}
    log = {"v": 1, "meta": {"label": "gz run"}, "events": [{"k": "gps", "t": 1, "lat": 50.1, "lon": 14.4}]}
    name = c.post("/api/logs", content=gzip.compress(json.dumps(log).encode()), headers=gz).json()["name"]
    assert json.loads((tmp_path / "logs" / name).read_text()) == log  # stored inflated
    ev = {"events": [{"k": "gps", "t": 1}, {"k": "pose", "t": 2}]}
    assert c.post("/api/live/run-gz", content=gzip.compress(json.dumps(ev).encode()), headers=gz).json() == {"n": 2}
    assert c.post("/api/logs", content=b"not gzip", headers=gz).status_code == 400
    assert c.post("/api/logs", content=json.dumps(log).encode(),
                  headers={"Content-Encoding": "br"}).status_code == 415
    monkeypatch.setattr(logs, "MAX_LOG_BYTES", 1000)
    monkeypatch.setattr(live, "MAX_LIVE_CHUNK", 1000)
    bomb = gzip.compress(json.dumps({"pad": "x" * 100_000}).encode())  # ~200 bytes, inflates to 100 KB
    assert len(bomb) < 1000
    c = logs_client(env, tmp_path)
    assert c.post("/api/logs", content=bomb, headers=gz).status_code == 413
    assert c.post("/api/live/run-gz", content=bomb, headers=gz).status_code == 413
