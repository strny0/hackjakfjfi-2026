"""Per-device site ownership (no login) and the upload disk limit (oldest sites deleted first)."""
import json
import re
import sys
import threading
from pathlib import Path

import pytest

from hotspots.server import sites
from hotspots.config import Config
from test_sites import ADMIN, TOKEN, env, post, wait  # noqa: F401 (env is a fixture)

A, B = "device-aaaa-1111", "device-bbbb-2222"
GB = 1 << 30

# Stand-in for the pipeline: a manifest, plus <site>/big bytes of results when that file exists.
FAKE = r'''
import json, sys
from pathlib import Path
sys.path.insert(0, ".")
from hotspots.config import load_config
cfg = load_config(sys.argv[-1])
out = Path(cfg.out_dir); out.mkdir(parents=True)
(out / "manifest.json").write_text(json.dumps({"sites": {"original": {"center_lat": 50.0, "center_lon": 14.0}},
                                               "default_site": "original", "nuclides": []}))
big = Path(sys.argv[-1]).parent / "big"
if big.exists():
    (out / "big.bin").write_bytes(b"0" * int(big.read_text()))
'''


@pytest.fixture
def c(env, monkeypatch, tmp_path):
    monkeypatch.setenv("HOTSPOTS_ADMIN_TOKEN", TOKEN)
    monkeypatch.delenv("HOTSPOTS_UPLOAD_LIMIT_GB", raising=False)
    script = tmp_path / "fake_big.py"
    script.write_text(FAKE)
    monkeypatch.setattr(sites, "pipeline_cmd", lambda conf: [sys.executable, str(script), str(conf)])
    return env[0]()


def upload(c, csv: bytes, uid=None, name="Test field", **kw):
    r = post(c, [("survey.csv", csv)], headers={**ADMIN, **({"X-Hotspots-User": uid} if uid else {})}, name=name, **kw)
    assert r.status_code == 202, r.text
    wait(c, r.json()["id"])
    return r.json()


def backdate(tmp_path: Path, sid: str, created: str) -> None:
    p = tmp_path / "sites" / sid / "site.json"
    p.write_text(json.dumps(json.loads(p.read_text()) | {"created": created}))


def listed(c, uid=None, admin=False) -> dict:
    j = c.get("/api/sites", headers={**({"X-Hotspots-User": uid} if uid else {}), **(ADMIN if admin else {})}).json()
    return {s["id"]: s for s in j["sites"]} | {"_": j}


def test_owner_is_recorded_and_never_sent_out(c, tiny_csv, tmp_path):
    sid = upload(c, tiny_csv.read_bytes(), uid=A)["id"]
    assert json.loads((tmp_path / "sites" / sid / "site.json").read_text())["owner"] == A
    assert re.fullmatch(r"test-field-[0-9a-f]{12}", sid)  # a random suffix: an unlisted URL is no easy guess
    mine, other, anon, admin = listed(c, A), listed(c, B), listed(c), listed(c, admin=True)
    assert mine[sid]["mine"] is True and admin[sid]["mine"] is False
    assert set(other) == set(anon) == {"ntk", "_"}  # another device's site is not listed
    assert mine[sid]["bytes"] > tiny_csv.stat().st_size // 2
    assert "mine" not in mine["ntk"] and "bytes" not in mine["ntk"]  # the built-in site is not counted
    for j in (mine, other, anon, admin):
        assert A not in json.dumps(j) and "owner" not in json.dumps(j)
    # the hs_uid cookie is the same device
    assert c.get("/api/sites", headers={"Cookie": f"hs_uid={A}"}).json()["sites"][1]["mine"] is True


def test_owner_device_or_admin_deletes(c, tiny_csv):
    a = upload(c, tiny_csv.read_bytes(), uid=A)["id"]
    b = upload(c, tiny_csv.read_bytes(), uid=A)["id"]
    assert c.delete(f"/api/sites/{a}", headers={"X-Hotspots-User": B}).status_code == 401
    assert c.delete(f"/api/sites/{a}").status_code == 401
    assert c.delete(f"/api/sites/{a}", headers={"X-Hotspots-User": A}).json() == {"ok": True}
    assert c.delete(f"/api/sites/{b}", headers={**ADMIN, "X-Hotspots-User": B}).json() == {"ok": True}
    assert c.delete("/api/sites/ntk", headers={"X-Hotspots-User": A}).status_code == 401


def test_owner_device_deletes_without_the_admin_token(c, tiny_csv, monkeypatch):
    sid = upload(c, tiny_csv.read_bytes(), uid=A)["id"]
    monkeypatch.delenv("HOTSPOTS_ADMIN_TOKEN")  # management disabled: the owner device may still delete its site
    assert c.delete(f"/api/sites/{sid}", headers={"X-Hotspots-User": B}).status_code == 403
    assert c.delete(f"/api/sites/{sid}", headers={"X-Hotspots-User": A}).json() == {"ok": True}


def test_me_lists_the_devices_sites_and_sessions(c, tiny_csv):
    sid = upload(c, tiny_csv.read_bytes(), uid=A)["id"]
    upload(c, tiny_csv.read_bytes(), uid=B)
    sess = c.post("/api/sessions", json={"title": "Grid A"}, headers={"X-Hotspots-User": A}).json()["id"]
    c.post("/api/sessions", json={"title": "Grid B"}, headers={"X-Hotspots-User": B})
    me = c.get("/api/me", headers={"X-Hotspots-User": A}).json()
    assert me["uid"] == A
    assert [s["id"] for s in me["sites"]] == [sid] and me["sites"][0]["mine"] is True
    assert [s["id"] for s in me["sessions"]] == [sess] and me["sessions"][0]["bytes"] > 0
    assert me["bytes"] == {"sites": me["sites"][0]["bytes"], "sessions": me["sessions"][0]["bytes"],
                           "total": me["sites"][0]["bytes"] + me["sessions"][0]["bytes"]}
    assert me["upload_limit_bytes"] == 10 * GB
    lst = listed(c)["_"]
    assert lst["used_bytes"] == me["used_bytes"] > me["bytes"]["total"]  # B's site and session count too
    anon = c.get("/api/me").json()
    assert anon["uid"] is None and anon["sites"] == [] and anon["sessions"] == [] and anon["bytes"]["total"] == 0


def test_upload_over_the_limit_deletes_the_oldest_sites(c, tiny_csv, tmp_path, monkeypatch):
    csv = tiny_csv.read_bytes()
    a = upload(c, csv, name="a")["id"]
    b = upload(c, csv, name="b")["id"]
    backdate(tmp_path, a, "2020-01-01T00:00:00Z")  # a is the oldest, though its id may sort after b's
    backdate(tmp_path, b, "2020-01-02T00:00:00Z")
    s = listed(c, admin=True)
    size = max(s[a]["bytes"], s[b]["bytes"])
    monkeypatch.setenv("HOTSPOTS_UPLOAD_LIMIT_GB", str(2.5 * size / GB))
    assert listed(c)["_"]["upload_limit_bytes"] == pytest.approx(2.5 * size, abs=2)
    r = upload(c, csv, name="c")
    assert r["evicted"] == [a] and r["job"]["evicted"] == [a]
    assert not (tmp_path / "sites" / a).exists() and (tmp_path / "sites" / b).exists()
    assert c.get(f"/api/sites/{r['id']}/job").json()["evicted"] == [a]
    assert set(listed(c, admin=True)) == {"ntk", b, r["id"], "_"}
    assert listed(c)["_"]["used_bytes"] <= 2.5 * size


def test_results_past_the_limit_delete_the_oldest_after_the_run(c, tiny_csv, tmp_path, monkeypatch):
    csv = tiny_csv.read_bytes()
    a = upload(c, csv, name="a")["id"]
    backdate(tmp_path, a, "2020-01-01T00:00:00Z")
    size = listed(c, admin=True)[a]["bytes"]
    monkeypatch.setenv("HOTSPOTS_UPLOAD_LIMIT_GB", str(3 * size / GB))
    real = sites.pipeline_cmd

    def cmd(conf):
        (conf.parent / "big").write_text(str(2 * size))
        return real(conf)
    monkeypatch.setattr(sites, "pipeline_cmd", cmd)
    r = upload(c, csv, name="big")
    assert r["evicted"] == []  # the upload itself fit
    assert c.get(f"/api/sites/{r['id']}/job").json()["evicted"] == [a]
    assert not (tmp_path / "sites" / a).exists()
    assert c.get(f"/results/sites/{r['id']}/manifest.json").status_code == 200


def test_one_upload_bigger_than_the_limit_is_refused(c, tiny_csv, tmp_path, monkeypatch):
    a = upload(c, tiny_csv.read_bytes())["id"]
    monkeypatch.setenv("HOTSPOTS_UPLOAD_LIMIT_GB", str(1000 / GB))
    r = post(c, [("survey.csv", tiny_csv.read_bytes())])
    assert r.status_code == 413 and "upload limit" in r.json()["detail"]
    assert sorted(p.name for p in (tmp_path / "sites").iterdir() if p.name != ".share-secret") == [a]


def test_max_sites_evicts_oldest_instead_of_409(c, tiny_csv, tmp_path, monkeypatch):
    monkeypatch.setattr(sites, "MAX_SITES", 2)
    csv = tiny_csv.read_bytes()
    a, b = upload(c, csv)["id"], upload(c, csv)["id"]
    backdate(tmp_path, a, "2020-01-02T00:00:00Z")
    backdate(tmp_path, b, "2020-01-01T00:00:00Z")  # b is the older one
    r = upload(c, csv)
    assert r["evicted"] == [b]
    assert set(listed(c, admin=True)) == {"ntk", a, r["id"], "_"}


def store_with(tmp_path, metas: dict) -> sites.SiteStore:
    res = tmp_path / "results"
    res.mkdir(exist_ok=True)
    (res / "huge.bin").write_bytes(b"0" * 5000)  # the built-in site's results: never counted
    st = sites.SiteStore(Config(name="t", input=tmp_path / "in", out_dir=res, base_dir=tmp_path), tmp_path / "s", res)
    for sid, meta in metas.items():
        (tmp_path / "s" / sid).mkdir()
        (tmp_path / "s" / sid / "data.bin").write_bytes(b"0" * 1000)
        st.write_meta(sid, meta)
    return st


def test_a_running_site_is_never_evicted(tmp_path, monkeypatch):
    st = store_with(tmp_path, {"old-run": {"created": "2020-01-01T00:00:00Z", "state": "running"},
                               "mid-x": {"created": "2020-01-02T00:00:00Z", "state": "done"},
                               "new-x": {"created": "2020-01-03T00:00:00Z", "state": "queued"}})
    total = st.used_bytes()
    assert 3000 < total < 4000
    monkeypatch.setenv("HOTSPOTS_UPLOAD_LIMIT_GB", str(1500 / GB))
    with st.lock:
        assert st.make_room(100) == (["mid-x", "new-x"], True)
        assert st.make_room(1000) == ([], False)  # only the running site is left
    assert st.ids() == ["old-run"]


def test_make_room_keeps_the_current_worker_site(tmp_path, monkeypatch):
    st = store_with(tmp_path, {"a-x": {"created": "2020-01-01T00:00:00Z", "state": "queued"},
                               "b-x": {"created": "2020-01-02T00:00:00Z", "state": "done"}})
    st.running = "a-x"  # picked by the worker, state not yet written
    monkeypatch.setenv("HOTSPOTS_UPLOAD_LIMIT_GB", str(1500 / GB))
    with st.lock:
        assert st.make_room(0) == (["b-x"], True)
        assert st.make_room(0, keep="a-x") == ([], True)


def test_session_files_count(tmp_path):
    from hotspots.server.sessions import SessionStore
    st = store_with(tmp_path, {"a-x": {"created": "2020-01-01T00:00:00Z", "state": "done"}})
    st.sessions = SessionStore(tmp_path / "sessions")
    before = st.used_bytes()
    st.sessions.create({"title": "t", "measurements": [{"lat": 50, "lon": 14}] * 500}, owner=A)
    assert st.used_bytes() > before + 5000


def test_sessions_do_not_evict_sites(tmp_path, monkeypatch):
    """Anyone may create a session: session files must not push uploaded sites out (they have their own caps)."""
    from hotspots.server.sessions import SessionStore
    st = store_with(tmp_path, {"a-x": {"created": "2020-01-01T00:00:00Z", "state": "done"}})
    st.sessions = SessionStore(tmp_path / "sessions")
    st.sessions.create({"title": "t", "measurements": [{"lat": 50, "lon": 14}] * 500}, owner=A)
    monkeypatch.setenv("HOTSPOTS_UPLOAD_LIMIT_GB", str((st.site_bytes("a-x") + 10) / GB))
    assert st.used_bytes() > st.site_bytes("a-x") + 10   # over the limit only with the session counted
    with st.lock:
        assert st.make_room(0) == ([], True)
    assert st.ids() == ["a-x"]


@pytest.mark.parametrize("v, want", [("", 10 * GB), ("0.5", GB // 2), ("abc", 10 * GB), ("-1", 10 * GB),
                                     ("nan", 10 * GB), ("25", 25 * GB)])
def test_limit_env(monkeypatch, v, want):
    monkeypatch.setenv("HOTSPOTS_UPLOAD_LIMIT_GB", v)
    assert sites.upload_limit_bytes() == want


def test_concurrent_listing_while_evicting(tmp_path, monkeypatch):
    st = store_with(tmp_path, {f"s{i}-x": {"created": f"2020-01-{i + 1:02d}T00:00:00Z", "state": "done"}
                               for i in range(8)})
    monkeypatch.setenv("HOTSPOTS_UPLOAD_LIMIT_GB", str(2500 / GB))
    stop = threading.Event()
    errors = []

    def reader():
        while not stop.is_set():
            try:
                st.used_bytes()
            except Exception as e:  # noqa: BLE001
                errors.append(e)
    t = threading.Thread(target=reader)
    t.start()
    try:
        with st.lock:
            evicted, fits = st.make_room(0)
    finally:
        stop.set()
        t.join()
    assert fits and evicted == [f"s{i}-x" for i in range(6)] and not errors


def H(uid=None, **kw):
    return {**({"X-Hotspots-User": uid} if uid else {}), **kw}


def test_share_key_join_and_access(c, tiny_csv, tmp_path):
    import hashlib
    sid = upload(c, tiny_csv.read_bytes(), uid=A)["id"]
    assert c.get(f"/api/sites/{sid}/share", headers=H(B)).status_code == 401
    sh = c.get(f"/api/sites/{sid}/share?origin=http://192.168.1.5:8000", headers=H(A)).json()
    key = sh["key"]
    assert sh["url"] == f"http://192.168.1.5:8000/web/open.html?results=%2Fresults%2Fsites%2F{sid}%2F&site={sid}&key={key}"
    assert sh["start_url"] == sh["url"].replace("/web/open.html?", "/web/?")
    assert sh["qr"] == f"/api/sites/{sid}/qr.svg?key={key}"
    assert c.get(f"/api/sites/{sid}/share", headers=ADMIN).json()["key"] == key  # stable; the admin may read it
    raw = (tmp_path / "sites" / sid / "site.json").read_text()
    assert key not in raw and json.loads(raw)["share_key_hash"] == hashlib.sha256(key.encode()).hexdigest()
    # joining
    assert c.post(f"/api/sites/{sid}/join", json={"key": key}).status_code == 400  # no device id
    assert c.post(f"/api/sites/{sid}/join", json={"key": "nope"}, headers=H(B)).status_code == 403
    assert c.post(f"/api/sites/{sid}/join", json={}, headers=H(B)).status_code == 403
    assert sid not in listed(c, B)  # not listed before joining
    j = c.post(f"/api/sites/{sid}/join", json={"key": key}, headers=H(B)).json()
    assert j["ok"] and j["site"]["shared"] is True and j["site"]["mine"] is False and j["site"]["n_editors"] == 1
    assert c.post(f"/api/sites/{sid}/join", headers=H(B, **{"X-Share-Key": key})).json()["site"]["n_editors"] == 1
    assert c.post(f"/api/sites/{sid}/join", json={"key": key}, headers=H(A)).json()["site"]["mine"] is True
    b = listed(c, B)[sid]
    assert b["shared"] is True and b["mine"] is False and B not in json.dumps(listed(c, A))
    me = c.get("/api/me", headers=H(B)).json()
    assert [(s["id"], s["shared"]) for s in me["sites"]] == [(sid, True)]
    # a joined device may not delete, read or rotate the key
    assert c.delete(f"/api/sites/{sid}", headers=H(B)).status_code == 401
    assert c.get(f"/api/sites/{sid}/share", headers=H(B)).status_code == 401
    assert c.post(f"/api/sites/{sid}/share/rotate", headers=H(B)).status_code == 401
    # the built-in site needs no key
    assert c.get("/api/sites/ntk/share").json()["key"] is None
    assert c.post("/api/sites/ntk/join", headers=H(B)).json()["site"]["builtin"] is True
    assert c.post("/api/sites/ntk/share/rotate", headers=ADMIN).status_code == 400
    assert c.post("/api/sites/no-such-1/join", json={"key": key}, headers=H(B)).status_code == 404


def test_rotate_stops_old_links(c, tiny_csv):
    sid = upload(c, tiny_csv.read_bytes(), uid=A)["id"]
    old = c.get(f"/api/sites/{sid}/share", headers=H(A)).json()["key"]
    c.post(f"/api/sites/{sid}/join", json={"key": old}, headers=H(B))
    new = c.post(f"/api/sites/{sid}/share/rotate", headers=H(A)).json()["key"]
    assert new != old
    assert c.post(f"/api/sites/{sid}/join", json={"key": old}, headers=H("device-cccc-3333")).status_code == 403
    assert c.post(f"/api/sites/{sid}/join", json={"key": new}, headers=H("device-cccc-3333")).status_code == 200
    assert listed(c, B)[sid]["shared"] is True  # a plain rotation keeps the joined devices
    c.post(f"/api/sites/{sid}/share/rotate?revoke=1", headers=ADMIN)
    assert sid not in listed(c, B) and listed(c, A)[sid]["n_editors"] == 0


def test_qr_carries_the_key_for_the_owner_only(c, tiny_csv, monkeypatch):
    import qrcode
    links = []
    real = qrcode.make
    monkeypatch.setattr(qrcode, "make", lambda data, **kw: links.append(data) or real(data, **kw))
    sid = upload(c, tiny_csv.read_bytes(), uid=A)["id"]
    key = c.get(f"/api/sites/{sid}/share", headers=H(A)).json()["key"]
    for headers, query, has in ((H(A), "", True), ({"Cookie": f"hs_uid={A}"}, "", True), (ADMIN, "", True),
                                (H(B), "", False), ({}, "", False), ({}, f"?key={key}", True), ({}, "?key=bad", False)):
        assert c.get(f"/api/sites/{sid}/qr.svg{query}", headers=headers).status_code == 200
        assert ("/web/open.html?" in links[-1]) and (f"&key={key}" in links[-1]) is has, (headers, query, links[-1])


def test_a_site_from_before_share_keys_gets_one(c, tiny_csv, tmp_path):
    sid = upload(c, tiny_csv.read_bytes(), uid=A)["id"]
    p = tmp_path / "sites" / sid / "site.json"
    meta = json.loads(p.read_text())
    for k in ("share_nonce", "share_key_hash", "editors"):
        meta.pop(k)
    p.write_text(json.dumps(meta))
    assert c.post(f"/api/sites/{sid}/join", json={"key": "x"}, headers=H(B)).status_code == 403
    key = c.get(f"/api/sites/{sid}/share", headers=H(A)).json()["key"]
    assert c.post(f"/api/sites/{sid}/join", json={"key": key}, headers=H(B)).status_code == 200


def test_view_only_qr_has_no_share_key(c, tiny_csv):
    """The crew's QR code (?view=1, manage.js share dialog default) must not carry the edit key, even for the owner."""
    sid = upload(c, tiny_csv.read_bytes(), uid=A)["id"]
    q = {"origin": "http://192.168.1.5:8000"}
    owner = c.get(f"/api/sites/{sid}/qr.svg", params=q, headers=H(A)).text
    crew = c.get(f"/api/sites/{sid}/qr.svg", params={**q, "view": 1}, headers=H(A)).text
    stranger = c.get(f"/api/sites/{sid}/qr.svg", params=q, headers=H(B)).text
    assert crew == stranger      # same link as a device without the key
    assert crew != owner         # the owner's default QR still carries the key
