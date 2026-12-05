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
