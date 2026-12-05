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
        "googleMapsApiKey": None, "resultsUrl": "../results/"}
    monkeypatch.setenv("GOOGLE_MAPS_API_KEY", "abc")
    assert c.get("/api/config").json()["googleMapsApiKey"] == "abc"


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
