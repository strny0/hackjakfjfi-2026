import zipfile

import numpy as np
import pytest

from hotspots.geo import from_wgs84
from hotspots.io.survey import load_survey
from hotspots.analysis.synth import generate

LON, LAT = 14.39030, 50.10395


@pytest.fixture
def tiny_survey(tiny_csv):
    return load_survey(tiny_csv)


def test_synth_roundtrip(tiny_survey, tmp_path):
    sources = [{"nuclide": "Cs-137", "east_m": 2.0, "north_m": 2.0, "peak_cps": 2000},
               {"nuclide": "Co-60", "east_m": -4.0, "north_m": -2.0, "peak_cps": 100}]
    z = generate(tiny_survey, tmp_path / "out", LAT, LON, sources, seed=1)
    assert z.name == "Dataset_ntk.zip"
    with zipfile.ZipFile(z) as f:
        assert {"Hackathon_data.csv", "Complete_dose_map.tif", "readme.txt"} <= set(f.namelist())
        assert "synthetic" in f.read("readme.txt").decode().lower()
    s = load_survey(tmp_path / "out" / "Hackathon_data.csv")
    assert s.h10.shape == tiny_survey.h10.shape == (5, 7)
    assert s.grid.dx == tiny_survey.grid.dx
    cx, cy = from_wgs84(LON, LAT)
    gx, gy = s.grid.center
    assert np.hypot(gx - cx, gy - cy) < 1.0
    iy, ix = np.unravel_index(np.nanargmax(s.h10), s.h10.shape)
    ex, ey = cx + 2.0, cy + 2.0
    assert np.hypot(s.grid.xs[ix] - ex, s.grid.ys[iy] - ey) <= 2.0
    # header layout of the hackathon CSV
    head = (tmp_path / "out" / "Hackathon_data.csv").read_text().splitlines()[0]
    assert head.startswith("X,Y,Z,H10,ch_0,ch_1")


def test_synth_quantum_and_determinism(tiny_survey, tmp_path):
    src = tiny_survey
    src.spectra[...] = src.spectra * 3  # quantum 3 (or a multiple)
    src.spectra[0, 0] = np.nan
    srcs = [{"nuclide": "Cs-137", "east_m": 0.0, "north_m": 0.0, "peak_cps": 500}]
    generate(src, tmp_path / "a", LAT, LON, srcs, seed=7)
    generate(src, tmp_path / "b", LAT, LON, srcs, seed=7)
    a = (tmp_path / "a" / "Hackathon_data.csv").read_bytes()
    assert a == (tmp_path / "b" / "Hackathon_data.csv").read_bytes()
    s = load_survey(tmp_path / "a" / "Hackathon_data.csv")
    from hotspots.analysis.spectra import count_quantum
    q = count_quantum(src.spectra[np.isfinite(src.spectra)])
    assert count_quantum(s.spectra) % q == 0


def test_unknown_nuclide_raises(tiny_survey, tmp_path):
    with pytest.raises(ValueError):
        generate(tiny_survey, tmp_path, LAT, LON, [{"nuclide": "X-1", "east_m": 0,
                                                    "north_m": 0, "peak_cps": 1}])


# Dejvice dataset: Letná hotspot peaks placed exactly on three chosen points.

from pathlib import Path  # noqa: E402

from hotspots.config import load_config  # noqa: E402

TASK4 = Path(__file__).resolve().parents[1]
DEJVICE_TARGETS = [("Cs-137", 50.1037778, 14.3891944),   # P1 = 50°06'13.6"N 14°23'21.1"E
                   ("Co-60", 50.1038882, 14.3889575),    # P2
                   ("Cs-137", 50.1039780, 14.3892070)]   # P3


def test_dejvice_sources_on_target_points():
    cfg = load_config(TASK4 / "config.dejvice.yaml")
    sy = cfg.synth
    cx, cy = from_wgs84(sy["center_lon"], sy["center_lat"])
    assert [s["nuclide"] for s in sy["sources"]] == [t[0] for t in DEJVICE_TARGETS]
    for s, (_, lat, lon) in zip(sy["sources"], DEJVICE_TARGETS):
        tx, ty = from_wgs84(lon, lat)
        assert cx + s["east_m"] == pytest.approx(tx, abs=0.05)
        assert cy + s["north_m"] == pytest.approx(ty, abs=0.05)
    assert "ntk" in cfg.sites and cfg.default_site in cfg.sites


def test_dejvice_synth_deterministic(tiny_survey, tmp_path):
    cfg = load_config(TASK4 / "config.dejvice.yaml")
    sy = cfg.synth
    for d in ("a", "b"):
        generate(tiny_survey, tmp_path / d, sy["center_lat"], sy["center_lon"], sy["sources"], seed=0)
    assert ((tmp_path / "a" / "Hackathon_data.csv").read_bytes()
            == (tmp_path / "b" / "Hackathon_data.csv").read_bytes())


def test_measured_templates_free_of_other_candidate_lines():
    """A borrowed template must not carry another candidate's line (Co-60 hot set near Cs spots)."""
    from hotspots.analysis.unmix import line_net
    from hotspots.analysis.synth import _build_templates
    cfg = load_config(TASK4 / "config.yaml")
    from hotspots.io.survey import resolve_input
    src = load_survey(resolve_input(cfg)[0])
    templates, measured, *_ = _build_templates(src, cfg)
    for n, t in templates.items():
        for m in cfg.nuclides:
            if m != n:
                assert abs(float(line_net(t[None, :], m, cfg)[0])) < 0.1, (n, m)
