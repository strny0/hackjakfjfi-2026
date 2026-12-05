"""Tests for ANSI/IEEE N42.42-2012 XML spectrum export."""
from __future__ import annotations

import json
import re
import uuid
import xml.etree.ElementTree as ET
import zipfile

import numpy as np
import pandas as pd
import pytest

from hotspots import pipeline
from hotspots.config import Config
from hotspots.io.n42 import N42_NS, cold_background_mask, hotspot_cells_mask
from hotspots.analysis.spectra import fwhm_kev

NS = {"n42": N42_NS}


def _quiet(monkeypatch):
    monkeypatch.setattr(pipeline, "render_rough", lambda s, p, basemap=True: p.write_bytes(b""))


def _parse_iso_seconds(dur: str) -> float:
    m = re.fullmatch(r"PT([0-9]+(?:\.[0-9]+)?)S", dur.strip())
    assert m is not None, f"unexpected ISO duration: {dur!r}"
    return float(m.group(1))


def _make_cs_csv(tiny_csv, path, *, add_timestamp: bool = False):
    df = pd.read_csv(tiny_csv)
    e_mid = 3.0 * np.arange(1024) + 1.5
    s_kev = fwhm_kev(661.7, 0.07) / 2.355
    cs_peak = np.round(
        25_000 * 3.0 * np.exp(-0.5 * ((e_mid - 661.7) / s_kev) ** 2)
        / (s_kev * np.sqrt(2.0 * np.pi))
    ).astype(int)
    hot_row = (df["X"] == 458128.0 + 6) & (df["Y"] == 5549483.0 + 4)
    ch_cols = [f"ch_{k}" for k in range(1024)]
    df.loc[hot_row, ch_cols] = df.loc[hot_row, ch_cols].to_numpy() + cs_peak
    df.loc[~hot_row, "H10"] = 1e-7 * (1.0 + 0.02 * np.linspace(-1, 1, int((~hot_row).sum())))
    if add_timestamp:
        df = pd.concat(
            [df, pd.Series("2026-06-01T12:00:00Z", index=df.index, name="timestamp")],
            axis=1,
        )
    df.to_csv(path, index=False)
    return df


def _zip_csv(csv_path, zip_path):
    with zipfile.ZipFile(zip_path, "w") as zf:
        zf.write(csv_path, csv_path.name)
    return zip_path


def test_n42_structure_counts_and_determinism(tmp_path, tiny_csv, monkeypatch):
    _quiet(monkeypatch)
    csv_path = tmp_path / "cs_survey.csv"
    df = _make_cs_csv(tiny_csv, csv_path)
    z = _zip_csv(csv_path, tmp_path / "cs_survey.zip")

    r1, r2 = tmp_path / "run1", tmp_path / "run2"
    base = dict(name="n42test", input=z, base_dir=tmp_path, hotspot_threshold_uSv_h=0.2)
    cfg1 = Config(out_dir=r1, **base)
    pipeline.run(cfg1)
    pipeline.run(Config(out_dir=r2, **base))

    spec_dir1 = r1 / "spectra"
    spec_dir2 = r2 / "spectra"
    files1 = sorted(spec_dir1.glob("*.n42"))
    files2 = sorted(spec_dir2.glob("*.n42"))
    assert len(files1) == 1
    assert [p.name for p in files1] == [p.name for p in files2]

    # Strict determinism and LF-only line endings
    raw1 = files1[0].read_bytes()
    raw2 = files2[0].read_bytes()
    assert raw1 == raw2
    assert b"\r\n" not in raw1
    assert raw1.startswith(b'<?xml version="1.0" encoding="UTF-8"?>\n')

    # Manifest must NOT list spectra (web app does not need it); REPORT.md must link it
    manifest = json.loads((r1 / "manifest.json").read_text(encoding="utf-8"))
    assert "spectra" not in manifest
    assert not any("spectra" in str(layer.get("file", "")) for layer in manifest["layers"])
    assert "[spectra/](spectra/)" in (r1 / "REPORT.md").read_text(encoding="utf-8")

    # Parse back and verify N42.42-2012 schema structure
    root = ET.fromstring(raw1)
    assert root.tag == f"{{{N42_NS}}}RadInstrumentData"
    parsed_uuid = uuid.UUID(root.attrib["n42DocUUID"])
    assert parsed_uuid.version == 5

    inst = root.find("n42:RadInstrumentInformation", NS)
    assert inst is not None and inst.attrib.get("id")
    assert inst.findtext("n42:RadInstrumentManufacturerName", namespaces=NS)
    assert inst.findtext("n42:RadInstrumentModelName", namespaces=NS)
    assert inst.findtext("n42:RadInstrumentClassCode", namespaces=NS)

    det = root.find("n42:RadDetectorInformation", NS)
    assert det is not None and det.attrib.get("id")
    det_id = det.attrib["id"]
    assert det.findtext("n42:RadDetectorCategoryCode", namespaces=NS) == "Gamma"
    assert det.findtext("n42:RadDetectorKindCode", namespaces=NS) == "NaI"

    cal = root.find("n42:EnergyCalibration", NS)
    assert cal is not None and cal.attrib.get("id")
    cal_id = cal.attrib["id"]
    coeffs = [float(x) for x in cal.findtext("n42:CoefficientValues", namespaces=NS).split()]
    assert coeffs == pytest.approx([0.0, 3.0])

    # Two RadMeasurements in ONE file: Foreground + Background, no StartDateTime (absent in CSV)
    meass = root.findall("n42:RadMeasurement", NS)
    assert len(meass) == 2
    by_class = {}
    for m in meass:
        assert m.find("n42:StartDateTime", NS) is None
        cls = m.findtext("n42:MeasurementClassCode", namespaces=NS)
        by_class[cls] = m
    assert set(by_class) == {"Foreground", "Background"}

    # Recompute exact CSV masks to verify channel counts sum to the summed CSV counts
    from hotspots.io.survey import load_survey
    survey = load_survey(csv_path)
    hs_gj = json.loads((r1 / "hotspots.geojson").read_text(encoding="utf-8"))
    hs_props = hs_gj["features"][0]["properties"]
    hot_mask = hotspot_cells_mask(survey, hs_props)
    cold_mask = cold_background_mask(survey, cfg1)

    ch_cols = [f"ch_{k}" for k in range(1024)]
    expected_fg = survey.spectra[hot_mask].sum(axis=0, dtype=np.float64)
    expected_bg = survey.spectra[cold_mask].sum(axis=0, dtype=np.float64)
    # Cross-check against raw CSV rows directly (matching exact hot cell coordinates)
    hot_coords = {
        (round(float(survey.grid.xs[ix]), 3), round(float(survey.grid.ys[iy]), 3))
        for iy, ix in np.argwhere(hot_mask)
    }
    in_hot = [(round(float(x), 3), round(float(y), 3)) in hot_coords
              for x, y in zip(df["X"], df["Y"])]
    csv_hot_total = float(df.loc[in_hot, ch_cols].to_numpy(dtype=np.float64).sum())

    for cls, exp_spec, exp_n in (
        ("Foreground", expected_fg, int(hot_mask.sum())),
        ("Background", expected_bg, int(cold_mask.sum())),
    ):
        m = by_class[cls]
        rt = _parse_iso_seconds(m.findtext("n42:RealTimeDuration", namespaces=NS))
        spec = m.find("n42:Spectrum", NS)
        assert spec is not None
        assert spec.attrib["radDetectorInformationReference"] == det_id
        assert spec.attrib["energyCalibrationReference"] == cal_id
        lt = _parse_iso_seconds(spec.findtext("n42:LiveTimeDuration", namespaces=NS))
        assert rt == pytest.approx(exp_n * cfg1.live_time_s)
        assert lt == pytest.approx(exp_n * cfg1.live_time_s)
        ch_el = spec.find("n42:ChannelData", NS)
        assert ch_el is not None and ch_el.attrib.get("compressionCode") == "None"
        vals = np.array([float(x) for x in ch_el.text.split()], dtype=np.float64)
        assert vals.size == 1024
        np.testing.assert_allclose(vals, exp_spec, atol=1e-6)
        assert vals.sum() == pytest.approx(exp_spec.sum(), abs=1e-6)
        if cls == "Foreground":
            assert vals.sum() == pytest.approx(csv_hot_total, abs=1e-6)

    # GeographicPoint recorded on foreground hotspot measurement
    gp = by_class["Foreground"].find(
        "n42:RadInstrumentState/n42:StateVector/n42:GeographicPoint", NS
    )
    assert gp is not None
    lon, lat = hs_gj["features"][0]["geometry"]["coordinates"]
    assert float(gp.findtext("n42:LatitudeValue", namespaces=NS)) == pytest.approx(lat, abs=1e-6)
    assert float(gp.findtext("n42:LongitudeValue", namespaces=NS)) == pytest.approx(lon, abs=1e-6)


def test_n42_includes_fixed_start_datetime_when_present(tmp_path, tiny_csv, monkeypatch):
    _quiet(monkeypatch)
    csv_path = tmp_path / "timed.csv"
    _make_cs_csv(tiny_csv, csv_path, add_timestamp=True)
    z = _zip_csv(csv_path, tmp_path / "timed.zip")

    res = tmp_path / "res"
    pipeline.run(Config(name="timed", input=z, out_dir=res, base_dir=tmp_path,
                        hotspot_threshold_uSv_h=0.2))
    files = list((res / "spectra").glob("*.n42"))
    assert len(files) == 1
    root = ET.fromstring(files[0].read_bytes())
    dts = [m.findtext("n42:StartDateTime", namespaces=NS)
           for m in root.findall("n42:RadMeasurement", NS)]
    assert dts == ["2026-06-01T12:00:00+00:00", "2026-06-01T12:00:00+00:00"]


def test_n42_flat_survey_writes_background_only(tmp_path, tiny_csv, monkeypatch):
    _quiet(monkeypatch)
    df = pd.read_csv(tiny_csv)
    df["H10"] = 1e-7
    csv_path = tmp_path / "flat.csv"
    df.to_csv(csv_path, index=False)
    z = _zip_csv(csv_path, tmp_path / "flat.zip")

    res = tmp_path / "res"
    cfg = Config(name="flat", input=z, out_dir=res, base_dir=tmp_path)
    pipeline.run(cfg)

    bg_file = res / "spectra" / "background.n42"
    assert bg_file.is_file()
    root = ET.fromstring(bg_file.read_bytes())
    meass = root.findall("n42:RadMeasurement", NS)
    assert len(meass) == 1
    assert meass[0].findtext("n42:MeasurementClassCode", namespaces=NS) == "Background"
    vals = np.array([float(x) for x in meass[0].findtext("n42:Spectrum/n42:ChannelData", namespaces=NS).split()])
    ch_cols = [f"ch_{k}" for k in range(1024)]
    assert vals.sum() == pytest.approx(float(df[ch_cols].to_numpy(dtype=np.float64).sum()), abs=1e-6)
