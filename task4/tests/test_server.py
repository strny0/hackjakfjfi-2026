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
    return TestClient(create_app(cfg, res, web))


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
    monkeypatch.setitem(sys.modules, "hotspots.pipeline", mod)
    r = client(env).post("/api/run")
    assert r.json() == {"ok": True, "manifest": "../results/manifest.json"}
    assert len(calls) == 1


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
