import json
import os
import zipfile

import pytest

from hotspots import pipeline
from hotspots.config import Config, load_config

MANDATED = ["rough.png", "isolines_total.geojson", "summary_spectrum.png", "nuclides.md",
            "hotspots.geojson", "manifest.json", "app/dose.png"]


@pytest.fixture
def tiny_zip(tiny_csv, tmp_path):
    z = tmp_path / "tiny.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.write(tiny_csv, "tiny.csv")
    return z


def _cfg(tmp_path, tiny_zip):
    return Config(name="tiny", input=tiny_zip, out_dir=tmp_path / "res", base_dir=tmp_path,
                  hotspot_threshold_uSv_h=0.2, sites={"original": {}, "x": {"rotation_deg": 10}})


def test_run_end_to_end(tmp_path, tiny_zip, monkeypatch):
    import hotspots.l0_overview as l0
    orig = l0.render_rough
    monkeypatch.setattr(pipeline, "render_rough",
                        lambda s, p, basemap=True: orig(s, p, basemap=False))
    out = pipeline.run(_cfg(tmp_path, tiny_zip))
    res = tmp_path / "res"
    assert out.resolve() == res.resolve() or out.resolve() == (res / "manifest.json").resolve()
    for f in MANDATED:
        assert (res / f).exists(), f
    for n in ("Co-57", "Co-60", "Cs-137", "Ir-192"):
        assert (res / "maps" / f"{n}_cps.tif").exists()
        assert (res / "maps" / f"{n}_cps.geojson").exists()
    m = json.loads((res / "manifest.json").read_text())
    for k in ("version", "name", "crs", "grid", "layers", "hotspots", "off_limits_uSv_h",
              "sites", "default_site", "eye_height_m", "generated"):
        assert k in m
    for k in ("bounds_3045", "center_3045", "center_wgs84", "convergence_deg", "corners_wgs84"):
        assert k in m["grid"]
    assert len(m["grid"]["corners_wgs84"]) == 4
    sw, se, ne, nw = m["grid"]["corners_wgs84"]
    assert sw[0] < se[0] and sw[1] < nw[1] and ne[0] > nw[0]
    assert set(m["sites"]) == {"original", "x"} and m["sites"]["x"]["rotation_deg"] == 10
    ids = [layer["id"] for layer in m["layers"]]
    assert ids[:2] == ["dose", "isolines"] and "Cs-137" in ids and "Cs-137-lines" in ids
    for layer in m["layers"]:
        assert (res / layer["file"]).exists(), layer["file"]
    assert (res / m["hotspots"]).exists()
    gj = json.loads((res / "hotspots.geojson").read_text())
    feats = gj["features"]
    assert feats and feats[0]["properties"]["id"] == 1
    p = feats[0]["properties"]
    assert {"peak_uSv_h", "nuclide", "net_cps", "radius_m"} <= set(p)
    # hot cell is (3,2) of 7x5 at 2 m spacing, cell (0,0) missing
    from hotspots.geo import to_wgs84
    lon, lat = to_wgs84(458128.0 + 6, 5549483.0 + 4)
    assert feats[0]["geometry"]["coordinates"] == pytest.approx([lon, lat], abs=1e-6)


def test_png_orientation_north_up(tmp_path, tiny_zip, monkeypatch):
    from PIL import Image
    import numpy as np
    monkeypatch.setattr(pipeline, "render_rough", lambda s, p, basemap=True: p.write_bytes(b""))
    pipeline.run(_cfg(tmp_path, tiny_zip))
    a = np.asarray(Image.open(tmp_path / "res/app/dose.png"))
    assert a.shape == (5, 7, 4)
    # hot cell row 2 from south of 5 -> image row 2 from the top (middle); brightest alpha
    assert a[2, 3, 3] == 255 and a[2, 3, :3].tolist() != a[0, 3, :3].tolist()
    assert a[4, 0, 3] == 0  # missing cell (0,0) is south-west -> bottom-left, transparent


def test_cli_paths_relative_to_cwd(tmp_path, tiny_zip, monkeypatch):
    from hotspots import __main__ as cli
    cfgdir = tmp_path / "cfg"
    cfgdir.mkdir()
    (cfgdir / "config.yaml").write_text("name: tiny\ninput: nothing.zip\nout_dir: results\n")
    work = tmp_path / "work"
    work.mkdir()
    monkeypatch.chdir(work)
    seen = {}
    monkeypatch.setattr(pipeline, "run", lambda cfg: seen.setdefault("cfg", cfg))
    cli.main(["run", "--config", str(cfgdir / "config.yaml"),
              "--input", "in/data.zip", "--out", "o"])
    assert seen["cfg"].input == work / "in/data.zip"
    assert seen["cfg"].out_dir == work / "o"
    assert load_config(cfgdir / "config.yaml").hotspot_min_separation_m == 5.0


def _zip_of(csv, path):
    with zipfile.ZipFile(path, "w") as f:
        f.write(csv, "d.csv")
    return path


def _quiet(monkeypatch):
    monkeypatch.setattr(pipeline, "render_rough", lambda s, p, basemap=True: p.write_bytes(b""))


def test_second_zip_with_same_config_uses_new_data(tmp_path, tiny_csv, monkeypatch):
    import pandas as pd
    _quiet(monkeypatch)
    z1 = _zip_of(tiny_csv, tmp_path / "a.zip")
    df = pd.read_csv(tiny_csv)
    df["X"] += 1000.0
    csv2 = tmp_path / "b.csv"
    df.to_csv(csv2, index=False)
    z2 = _zip_of(csv2, tmp_path / "b.zip")
    r1, r2 = tmp_path / "r1", tmp_path / "r2"
    base = dict(name="same", base_dir=tmp_path, hotspot_threshold_uSv_h=0.2)
    pipeline.run(Config(input=z1, out_dir=r1, **base))
    pipeline.run(Config(input=z2, out_dir=r2, **base))
    b1 = json.loads((r1 / "manifest.json").read_text())["grid"]["bounds_3045"]
    b2 = json.loads((r2 / "manifest.json").read_text())["grid"]["bounds_3045"]
    assert b2[0] == pytest.approx(b1[0] + 1000.0)


def test_flat_survey_no_hotspots(tmp_path, tiny_csv, monkeypatch):
    import pandas as pd
    _quiet(monkeypatch)
    df = pd.read_csv(tiny_csv)
    df["H10"] = 1e-7
    csv = tmp_path / "flat.csv"
    df.to_csv(csv, index=False)
    res = tmp_path / "res"
    cfg = Config(name="flat", input=_zip_of(csv, tmp_path / "f.zip"), out_dir=res,
                 base_dir=tmp_path)
    pipeline.run(cfg)
    gj = json.loads((res / "hotspots.geojson").read_text())
    assert gj == {"type": "FeatureCollection", "features": []}
    m = json.loads((res / "manifest.json").read_text())
    for layer in m["layers"]:
        assert (res / layer["file"]).exists()
        lg = layer.get("legend")
        if lg:
            assert lg["max"] > lg["min"]
    dose = next(layer for layer in m["layers"] if layer["id"] == "dose")
    grid = json.loads((res / dose["data"]["file"]).read_text())
    assert dose["data"]["encoding"] == "log10-json" and grid["row0"] == "north"
    assert len(grid["values"]) == grid["nx"] * grid["ny"]
    assert {round(v, 3) for v in grid["values"] if v is not None} == {-1.0}  # 1e-7 Sv/h = 0.1 uSv/h
    for f in MANDATED:
        assert (res / f).exists(), f
