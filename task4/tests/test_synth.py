import zipfile

import numpy as np
import pytest

from hotspots.geo import from_wgs84
from hotspots.io import load_survey
from hotspots.synth import generate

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
    # counts keep the source survey's quantum and header layout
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
    from hotspots.spectra import count_quantum
    q = count_quantum(src.spectra[np.isfinite(src.spectra)])
    assert count_quantum(s.spectra) % q == 0


def test_unknown_nuclide_raises(tiny_survey, tmp_path):
    with pytest.raises(ValueError):
        generate(tiny_survey, tmp_path, LAT, LON, [{"nuclide": "X-1", "east_m": 0,
                                                    "north_m": 0, "peak_cps": 1}])
