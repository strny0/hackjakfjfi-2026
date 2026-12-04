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
