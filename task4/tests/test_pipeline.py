import json
import zipfile

import pytest

from hotspots import pipeline
from hotspots.config import Config, load_config

MANDATED = ["rough.png", "isolines_total.geojson", "offlimits_band.geojson",
            "summary_spectrum.png", "nuclides.md", "hotspots.geojson",
            "manifest.json", "REPORT.md", "app/dose.png"]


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
    import hotspots.analysis.dose as l0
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
    for k in ("version", "name", "crs", "grid", "layers", "hotspots", "report", "off_limits_uSv_h",
              "sites", "default_site", "eye_height_m", "generated"):
        assert k in m
    assert m["report"] == "REPORT.md"
    for k in ("bounds_3045", "center_3045", "center_wgs84", "convergence_deg", "corners_wgs84"):
        assert k in m["grid"]
    assert len(m["grid"]["corners_wgs84"]) == 4
    sw, se, ne, nw = m["grid"]["corners_wgs84"]
    assert sw[0] < se[0] and sw[1] < nw[1] and ne[0] > nw[0]
    assert set(m["sites"]) == {"original", "x"} and m["sites"]["x"]["rotation_deg"] == 10
    ids = [layer["id"] for layer in m["layers"]]
    assert ids[:3] == ["dose", "isolines", "isolines-linear"] and "Cs-137" in ids and "Cs-137-lines" in ids
    lin = m["layers"][2]
    assert lin["kind"] == "lines" and lin["visible"] is False
    assert lin["file"] == "isolines_linear.geojson" and lin["property"] == "level_uSv_h"
    assert "log" in m["layers"][1]["title"]
    band_layer = next(layer for layer in m["layers"] if layer["id"] == "offlimits-band")
    assert band_layer["kind"] == "lines"
    assert band_layer["file"] == "offlimits_band.geojson"
    assert band_layer["property"] == "band"
    assert band_layer["visible"] is False
    assert set(band_layer["colors"]) == {"inner", "outer"}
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
    assert "No hotspots detected" in (res / "REPORT.md").read_text(encoding="utf-8")


def test_cell_currie_ld_matches_scalar_currie_limits():
    import numpy as np
    from hotspots.report.export_app import cell_currie_ld_cps
    from hotspots.analysis.spectra import CURRIE_K_95, currie_limits

    errs = np.array([0.0, 0.15, 0.43, 1.85, 4.2])
    lds = cell_currie_ld_cps(errs, live_time_s=180.0, quantum=6.0, gamma=1.86)
    expected = [currie_limits(e * 180.0, 6.0, 1.86, 180.0, CURRIE_K_95, CURRIE_K_95)[1] for e in errs]
    np.testing.assert_allclose(lds, expected, rtol=1e-12)


def test_present_nuclide_mdl_hatch_layer_and_no_dose_err(tmp_path, tiny_csv, monkeypatch):
    import numpy as np
    import pandas as pd
    from PIL import Image
    from hotspots.report.export_app import MDL_HATCH_SCALE
    from hotspots.analysis.spectra import fwhm_kev

    _quiet(monkeypatch)
    # Add a clear Cs-137 661.7 keV photopeak at hot cell (i=3, j=2) so Cs-137 is present
    df = pd.read_csv(tiny_csv)
    e_mid = 3.0 * np.arange(1024) + 1.5
    s_kev = fwhm_kev(661.7, 0.07) / 2.355
    cs_peak = np.round(25_000 * 3.0 * np.exp(-0.5 * ((e_mid - 661.7) / s_kev) ** 2)
                       / (s_kev * np.sqrt(2.0 * np.pi))).astype(int)
    hot_row = (df["X"] == 458128.0 + 6) & (df["Y"] == 5549483.0 + 4)
    ch_cols = [f"ch_{k}" for k in range(1024)]
    df.loc[hot_row, ch_cols] = df.loc[hot_row, ch_cols].to_numpy() + cs_peak
    # Slight H10 variation across cold cells so global hot/cold split activates cleanly
    df.loc[~hot_row, "H10"] = 1e-7 * (1.0 + 0.02 * np.linspace(-1, 1, int((~hot_row).sum())))
    cs_csv = tmp_path / "cs.csv"
    df.to_csv(cs_csv, index=False)
    cs_zip = _zip_of(cs_csv, tmp_path / "cs.zip")

    res = tmp_path / "res"
    pipeline.run(_cfg(tmp_path, cs_zip))
    m = json.loads((res / "manifest.json").read_text(encoding="utf-8"))
    by_id = {layer["id"]: layer for layer in m["layers"]}

    # No dose-err layer (no dosimeter error column or noise model in input survey)
    assert "dose-err" not in by_id

    # Only present nuclides (Cs-137) get a '<name>-mdl' layer
    assert "Cs-137-mdl" in by_id
    for absent in ("Co-57", "Co-60", "Ir-192"):
        assert f"{absent}-mdl" not in by_id

    mdl = by_id["Cs-137-mdl"]
    assert mdl["title"] == "Cs-137 not proven clean"
    assert mdl["kind"] == "raster"
    assert mdl["file"] == "app/Cs-137-mdl.png"
    assert mdl["visible"] is False
    assert mdl["present"] is True
    lg = mdl["legend"]
    assert lg["max"] > lg["min"] and len(lg["stops"]) == 2
    assert "Currie L_D" in lg["description"]

    img = np.asarray(Image.open(res / mdl["file"]))
    s = MDL_HATCH_SCALE
    assert img.shape == (5 * s, 7 * s, 4)
    # Missing cell (iy=0, ix=0) -> SW = bottom-left block is transparent
    assert (img[4 * s:5 * s, 0:s, 3] == 0).all()
    # Strong Cs-137 hot cell (iy=2, ix=3) -> middle block is detected -> transparent
    assert (img[2 * s:3 * s, 3 * s:4 * s, 3] == 0).all()
    # Cold corner cell (iy=4, ix=6) -> NE = top-right block is undetected -> grey diagonal hatch
    ne = img[0:s, 6 * s:7 * s]
    assert ne[..., 3].min() > 0 and ne[..., 3].max() < 255
    assert ne[..., 3].max() > ne[..., 3].min()  # distinct stripe vs gap alphas (hatch pattern)
    assert np.array_equal(ne[..., 0], ne[..., 1]) and np.array_equal(ne[..., 1], ne[..., 2])


def test_cli_pack_results_zip(tmp_path, tiny_zip, monkeypatch):
    from hotspots import __main__ as cli
    from hotspots.report.export_app import pack_results

    _quiet(monkeypatch)
    res = tmp_path / "res"
    pipeline.run(_cfg(tmp_path, tiny_zip))

    # Default output path: <out>.zip next to out_dir
    cli.main(["pack", "--out", str(res)])
    default_zip = tmp_path / "res.zip"
    assert default_zip.is_file()

    # Explicit --zip path (even inside out_dir must not self-include)
    inside_zip = res / "bundle.zip"
    cli.main(["pack", "--out", str(res), "--zip", str(inside_zip)])
    assert inside_zip.is_file()

    m = json.loads((res / "manifest.json").read_text(encoding="utf-8"))
    for zpath in (default_zip, inside_zip):
        with zipfile.ZipFile(zpath) as zf:
            names = set(zf.namelist())
            assert "manifest.json" in names
            assert all("\\" not in n for n in names)
            assert "bundle.zip" not in names
            for layer in m["layers"]:
                assert layer["file"] in names
                if isinstance(layer.get("data"), dict) and layer["data"].get("file"):
                    assert layer["data"]["file"] in names
            assert m["hotspots"] in names
            assert m["report"] in names

    # Missing manifest or missing referenced file raises FileNotFoundError
    empty = tmp_path / "empty"
    empty.mkdir()
    with pytest.raises(FileNotFoundError, match="manifest.json"):
        pack_results(empty)

    (res / "app" / "dose.png").unlink()
    with pytest.raises(FileNotFoundError, match="app/dose.png"):
        pack_results(res, tmp_path / "bad.zip")


def test_report_md_contents_and_determinism(tmp_path, tiny_csv, monkeypatch):
    import re
    import numpy as np
    import pandas as pd
    from hotspots.geo import to_wgs84
    from hotspots.analysis.spectra import fwhm_kev

    _quiet(monkeypatch)
    df = pd.read_csv(tiny_csv)
    e_mid = 3.0 * np.arange(1024) + 1.5
    s_kev = fwhm_kev(661.7, 0.07) / 2.355
    cs_peak = np.round(25_000 * 3.0 * np.exp(-0.5 * ((e_mid - 661.7) / s_kev) ** 2)
                       / (s_kev * np.sqrt(2.0 * np.pi))).astype(int)
    hot_row = (df["X"] == 458128.0 + 6) & (df["Y"] == 5549483.0 + 4)
    ch_cols = [f"ch_{k}" for k in range(1024)]
    df.loc[hot_row, ch_cols] = df.loc[hot_row, ch_cols].to_numpy() + cs_peak
    df.loc[hot_row, "H10"] = 15e-6  # 15 uSv/h -> reaches 10 uSv/h off-limits level
    df.loc[~hot_row, "H10"] = 1e-7 * (1.0 + 0.02 * np.linspace(-1, 1, int((~hot_row).sum())))
    cs_csv = tmp_path / "survey_fixture.csv"
    df.to_csv(cs_csv, index=False)
    z = tmp_path / "survey_fixture.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.write(cs_csv, "survey_fixture.csv")

    r1, r2 = tmp_path / "run1", tmp_path / "run2"
    base = dict(name="fixture", input=z, base_dir=tmp_path, hotspot_threshold_uSv_h=0.2)
    pipeline.run(Config(out_dir=r1, **base))
    pipeline.run(Config(out_dir=r2, **base))

    rep1 = (r1 / "REPORT.md").read_text(encoding="utf-8")
    rep2 = (r2 / "REPORT.md").read_text(encoding="utf-8")

    # Strict determinism: byte-identical across separate runs, no paths or timestamps
    assert rep1 == rep2
    assert (r1 / "offlimits_band.geojson").read_bytes() == (r2 / "offlimits_band.geojson").read_bytes()
    assert b"\r\n" not in (r1 / "offlimits_band.geojson").read_bytes()
    assert str(tmp_path) not in rep1
    assert not re.search(r"\b20\d{2}-\d{2}-\d{2}\b", rep1)

    # Off-limits boundary uncertainty section & area ordering (inner <= nominal <= outer)
    assert "## Off-limits boundary uncertainty" in rep1
    assert "**Recommendation:** use the **outer**" in rep1
    assert "Lower k = 2 bound > 10 uSv/h" in rep1
    assert "Upper k = 2 bound >= 10 uSv/h" in rep1
    band_areas = {}
    for key, prefix in (("inner", "| Inner: high-confidence off-limits (k = 2) |"),
                        ("nominal", "| Nominal |"),
                        ("outer", "| Outer: possibly off-limits (k = 2) |")):
        line = next(ln for ln in rep1.splitlines() if ln.startswith(prefix))
        cols = [c.strip() for c in line.strip("|").split("|")]
        band_areas[key] = float(cols[2])
    assert band_areas["inner"] <= band_areas["nominal"] <= band_areas["outer"]
    assert band_areas["outer"] > 0.0

    # (1) Input line: file name, grid size, cell size
    assert "`survey_fixture.csv`" in rep1
    assert "7 x 5 cells" in rep1
    assert "2 x 2 m" in rep1

    # (2) Hotspot table row: id, 6-dp lat/lon, peak H*(10), off-limits area, nuclide, flag, depth
    lon, lat = to_wgs84(458128.0 + 6, 5549483.0 + 4)
    hs_lines = [ln for ln in rep1.splitlines() if ln.startswith("| 1 |")]
    assert len(hs_lines) == 1
    row = hs_lines[0]
    assert f"{lat:.6f}, {lon:.6f}" in row
    assert "| 15.00 |" in row
    cols = [c.strip() for c in row.strip("|").split("|")]
    assert float(cols[3].split()[0]) > 0.0  # off-limits area > 0 m2
    assert "Cs-137" in cols[4] and "cps, site L2" in cols[4] and "sigma)" in cols[4]
    assert (("consistent" in cols[5]) or ("MAD-sigma)" in cols[5])
            or ("not explained by spectrum" in cols[5]))
    assert cols[6] != ""

    # (3) Off-limits level and total area
    assert "**Off-limits level:** 10 uSv/h" in rep1
    assert "**Total area above off-limits:**" in rep1

    # (4) Nuclide table: detected yes/no + MDL not-proven-clean %
    m = json.loads((r1 / "manifest.json").read_text(encoding="utf-8"))
    assert m["report"] == "REPORT.md"
    cs_mdl = next(layer for layer in m["layers"] if layer["id"] == "Cs-137-mdl")
    expected_pct = f"{100.0 * cs_mdl['legend']['undetected_fraction']:.1f}%"
    cs_row = next(ln for ln in rep1.splitlines() if ln.startswith("| Cs-137 |"))
    assert "| yes |" in cs_row
    assert " / " in cs_row
    assert f"| {expected_pct} |" in cs_row
    assert "Gaussian-smoothed (sigma = 1 cell) L3 map" in rep1
    assert "unsmoothed single-cell value" in rep1
    for absent in ("Co-57", "Co-60", "Ir-192"):
        ab_row = next(ln for ln in rep1.splitlines() if ln.startswith(f"| {absent} |"))
        assert "| no |" in ab_row
        assert "n/a (absent)" in ab_row

    # (5) Null-calibration FP rates when present in nuclides.json
    nuc_json = json.loads((r1 / "nuclides.json").read_text(encoding="utf-8"))
    if any((nuc_json.get(n) or {}).get("null_calibration") for n in nuc_json):
        assert "Null-cal FP" in rep1

    # (5b) Injection-recovery detection power for absent candidates
    assert "## Detection power (injection-recovery)" in rep1
    assert "**Ir-192 absent means:**" in rep1
    assert "would have been found with 95% probability." in rep1
    inj_sec = rep1[rep1.index("## Detection power (injection-recovery)"):rep1.index("## Uncertainty budget")]
    assert "| Ir-192 |" in inj_sec and "| Co-57 |" in inj_sec
    assert "| Cs-137 |" not in inj_sec

    # (5c) GUM-style uncertainty budget section
    assert "## Uncertainty budget" in rep1
    ub_sec = rep1[rep1.index("## Uncertainty budget"):rep1.index("## Result files")]
    assert "| Quantity | Source | Type (A/B) | Value (1 sigma) | How it propagates / where it shows |" in ub_sec
    assert "15% rel." in ub_sec
    assert "Per-cell spectra (counting proxy for H*(10) rate)" in ub_sec
    assert "dosimeter per-reading statistics not given in the CSV" in ub_sec
    assert "not given in dataset" in ub_sec
    assert "assumed, not field-measured" in ub_sec

    # Micro sign and column labels in the generated markdown files
    nuc_md = (r1 / "nuclides.md").read_text(encoding="utf-8")
    iso_md = (r1 / "isolines.md").read_text(encoding="utf-8")
    assert "| not detected |" in nuc_md
    assert "Second line net [counts/cell]" in nuc_md
    assert "Threshold (max null/control z @ energy)" in nuc_md
    assert "uSv/h" not in nuc_md
    assert "µSv/h" not in iso_md
    assert "µSv/h" not in rep1
    assert "(uSv/h)/cps" in iso_md
    assert "(µSv/h)/cps" in nuc_md

    # (6) Links to other result files and decay projection section
    assert "## Decay projection" in rep1
    # significant Cs-137 net signal confirms the hotspot despite its high H*(10)/cps -> projected
    assert "| #1 | Cs-137 | 30.08 y | 15.00 |" in rep1
    for link in ("[nuclides.md](nuclides.md)", "[isolines.md](isolines.md)",
                 "[offlimits_band.geojson](offlimits_band.geojson)",
                 "[maps/](maps/)", "[spectra/](spectra/)", "[app/](app/)"):
        assert link in rep1


def test_uncertainty_budget_pulls_calibration_from_config(tmp_path):
    """Uncertainty budget section exists and dynamically reflects config calibration uncertainty."""
    import numpy as np
    from hotspots.io.survey import Grid, Survey
    from hotspots.report.report import build_report

    grid = Grid(xs=np.arange(5, dtype=float), ys=np.arange(4, dtype=float), dx=1.0, dy=1.0)
    h10 = np.full((4, 5), 2e-7, dtype=float)
    spectra = np.full((4, 5, 1024), 6.0, dtype=np.float32)
    survey = Survey(grid=grid, h10=h10, spectra=spectra, e_lo=3.0 * np.arange(1024))
    l1 = {
        "reached": [1.0, 10.0],
        "not_reached": [100.0],
        "max_raw_uSv_h": 20.0,
        "max_smoothed_uSv_h": 12.0,
        "areas": {10.0: {"raw": 24.0, "smoothed": 18.0}},
        "off_limits_polys": [],
        "off_limits_band": {
            "inner_area_m2": 4.0,
            "nominal_area_m2": 24.0,
            "outer_area_m2": 80.0,
            "n_certainly_above": 4,
            "n_possibly_above": 20,
            "n_below": 0,
            "count_quantum": 6.0,
            "median_rel_stat": 0.031,
            "cal_rel_uncertainty": 0.22,
            "k_sigma": 2.0,
            "pos_cells": 1,
            "pos_m": 1.0,
        },
    }
    l2 = {
        "Cs-137": {
            "present": True,
            "significance": 10.0,
            "threshold": 5.0,
            "detection_limits": {"l3_single_cell": {"currie_95": {"ld_cps": 3.21}}},
            "null_calibration": {
                "n_trials": 100,
                "fp_count_nominal": 0,
                "fp_rate_nominal": 0.0,
                "fp_count_calibrated": 0,
                "fp_rate_calibrated": 0.0,
            },
        }
    }
    cfg = Config(
        name="custom-cal",
        input=tmp_path / "in.csv",
        out_dir=tmp_path / "out",
        dose_cal_rel_uncertainty=0.22,
        nuclides={"Cs-137": [661.7]},
    )

    rep = build_report("in.csv", cfg, survey, l1, l2, [], {"layers": []})
    assert "## Uncertainty budget" in rep
    ub = rep[rep.index("## Uncertainty budget"):rep.index("## Result files")]
    assert "| H*(10) rate |" in ub
    assert "| B | 22% rel. |" in ub
    assert "15% rel." not in ub
    assert "3.10% median rel." in ub
    assert "not given in dataset" in ub
    assert "+/-0.5 m half-cell (0.29 m rect. 1-sigma)" in ub
    assert "-40% peak (20.00 -> 12.00 uSv/h)" in ub
    assert "inner 4.0 / nom. 24.0 / outer 80.0 m2" in ub
    assert "single-cell Currie L_D 3.21 cps" in ub
    assert "null-cal FP 0.0% (n = 100)" in ub
    assert "assumed, not field-measured" in ub
    assert "For the off-limits line, the **22%** Type B dosimeter calibration/response" in ub
    assert "For the AR dig position in the field, phone heading and GNSS errors" in ub

    # When dataset provides GNSS sigma, report it instead of 'not given in dataset'
    survey_gnss = Survey(grid=grid, h10=h10, spectra=spectra,
                         e_lo=3.0 * np.arange(1024), gnss_sigma_m=0.8)
    rep2 = build_report("in.csv", cfg, survey_gnss, l1, l2, [], {"layers": []})
    ub2 = rep2[rep2.index("## Uncertainty budget"):rep2.index("## Result files")]
    assert "| B | 0.8 m |" in ub2
    assert "not given in dataset" not in ub2
