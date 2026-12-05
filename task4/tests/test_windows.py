"""Window method (windows.py) and Level 2 outputs, on synthetic surveys."""
import json
import math

import numpy as np
import pytest

from hotspots.config import Config
from hotspots.io import Grid, Survey
from hotspots.l2_nuclides import peak_search, run_l2
from hotspots.spectra import fwhm_kev
from hotspots.windows import (agg_z, analyse, group_windows, net_weights, net_window,
                              nuclide_windows, sigma_kev)

E = 3.0 * np.arange(1024) + 1.5
N = 20


def _cfg(tmp_path, **kw):
    return Config(name="t", input=tmp_path / "in.csv", out_dir=tmp_path / "out", **kw)


def _gauss(e0, area, rel=0.07):
    s = fwhm_kev(e0, rel) / 2.3548
    return area * 3.0 * np.exp(-0.5 * ((E - e0) / s) ** 2) / (s * np.sqrt(2 * np.pi))


def _natural():
    """Falling continuum + K-40, U-238 and Th-232 series lines (expected counts per point)."""
    s = 150 * np.exp(-E / 350) + 15 * np.exp(-E / 1500)
    for e, a in [(1460.8, 400), (295.2, 130), (351.9, 250), (609.3, 300), (1120.3, 90),
                 (1764.5, 60), (238.6, 400), (583.2, 150), (911.2, 120), (2614.5, 60)]:
        s = s + _gauss(e, a)
    return s


def _cs137(area, hump=2.0):
    """Photopeak, Compton continuum to the 477 keV edge and a scattered hump under Ir-192."""
    compton = np.convolve(np.where(E < 477, area / 300, 0.0), np.ones(9) / 9, mode="same")
    bump = hump * area / 300 * np.exp(-0.5 * ((E - 330) / 25) ** 2)
    back = 0.5 * area / 300 * np.exp(-0.5 * ((E - 184) / 30) ** 2)
    return _gauss(661.7, area) + compton + bump + back


def _co60(area):
    plateau = np.convolve(np.where(E < 1118, area / 250, 0.0), np.ones(9) / 9, mode="same")
    return _gauss(1173.2, area) + _gauss(1332.5, area) + plateau


def _ir192(area):
    lines = [(316.5, 82.9), (468.1, 47.8), (308.5, 30.0), (296.0, 28.7)]
    peaks = sum(_gauss(e, area * w / 82.9) for e, w in lines)
    return peaks + np.convolve(np.where(E < 300, area / 400, 0.0), np.ones(9) / 9, mode="same")


def _survey(sources, n=N, seed=1, quantum=1):
    """sources: list of (spectrum_fn(area), (iy, ix), area); 1/(r^2 + h^2) falloff, h = 1.05 m."""
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[:n, :n].astype(float)
    lam = np.broadcast_to(_natural(), (n, n, 1024)).copy()
    h10 = 1e-7 * (1 + 0.05 * rng.standard_normal((n, n)))
    for fn, (iy, ix), area in sources:
        w = 1.05**2 / ((yy - iy) ** 2 + (xx - ix) ** 2 + 1.05**2)
        lam += w[..., None] * fn(area)[None, None, :]
        h10 += 2e-10 * area * w
    counts = rng.poisson(lam / quantum) * quantum
    grid = Grid(xs=458000.0 + np.arange(n, dtype=float), ys=5549000.0 + np.arange(n, dtype=float),
                dx=1.0, dy=1.0)
    return Survey(grid=grid, h10=h10, spectra=counts.astype(np.float32), e_lo=3.0 * np.arange(1024))


# --- windows ---------------------------------------------------------------------

def test_sigma_from_fwhm():
    cfg = Config(name="t", input=".", out_dir=".")
    assert sigma_kev(662.0, cfg) == pytest.approx(0.07 * 662 / 2.3548, rel=1e-4)  # 19.7 keV


def test_default_windows_group_unresolved_lines():
    """Same windows as the notebook: lines whose mu +- 2 sigma windows overlap share one."""
    w = nuclide_windows(Config(name="t", input=".", out_dir="."))
    assert w == {"Co-57": [[122.1, 136.5]], "Co-60": [[1173.2], [1332.5]], "Cs-137": [[661.7]],
                 "Ir-192": [[296.0, 308.5, 316.5], [468.1]]}
    cfg = Config(name="t", input=".", out_dir=".", peak_k_sigma=0.2)
    assert group_windows([296.0, 308.5, 316.5], cfg) == [[296.0], [308.5], [316.5]]


def test_net_window_gaussian_on_sloped_continuum():
    cfg = Config(name="t", input=".", out_dir=".")
    cont = np.clip(60 - 0.04 * (E - 661.7), 0, None)
    peak = _gauss(661.7, 30_000)
    net, var = net_window(cont + peak, cont + peak, [661.7], E, cfg)
    assert 0.94 < net / 30_000 < 0.97      # mu +- 2 sigma keeps ~95 % of the peak
    net0, _ = net_window(cont, cont, [661.7], E, cfg)
    assert abs(net0) < 1.0                 # linear continuum is removed
    assert var > (cont + peak)[np.abs(E - 661.7) < 2 * 19.7].sum()  # side-band error adds variance


def test_net_weights_match_net_window():
    cfg = Config(name="t", input=".", out_dir=".")
    rng = np.random.default_rng(2)
    spec = rng.poisson(40, size=(7, 1024)).astype(float)
    for w in ([661.7], [296.0, 308.5, 316.5]):
        assert np.allclose(spec @ net_weights(w, E, cfg), net_window(spec, spec, w, E, cfg)[0])


def test_net_pull_unbiased_with_count_quantum():
    """Notebook check: pull (net - expected net) / sigma has mean ~0 and std ~1 with the q x N variance."""
    cfg = Config(name="t", input=".", out_dir=".")
    rng = np.random.default_rng(1)
    q = 6
    mu = _gauss(661.7, 3000)
    cont = np.clip(60 - 0.04 * (E - 661.7), 0, None)
    true = q * (mu @ net_weights([661.7], E, cfg) + 0)  # weights x peak = window content - tail leak
    pulls = []
    for _ in range(600):
        s = q * rng.poisson(mu + cont).astype(float)
        n, v = net_window(s, q * s, [661.7], E, cfg)
        pulls.append((n - true) / math.sqrt(v))
    assert abs(np.mean(pulls)) < 0.1
    assert 0.9 < np.std(pulls) < 1.1


def test_agg_z_of_noise_is_unit_normal():
    rng = np.random.default_rng(3)
    net = rng.standard_normal((60, 60))
    z = agg_z(net, np.ones_like(net), np.ones_like(net, bool))
    assert abs(np.nanmean(z)) < 0.1 and 0.9 < np.nanstd(z[2:-2, 2:-2]) < 1.1


# --- verdicts ----------------------------------------------------------------------

def test_strong_cs137_does_not_fake_ir192_or_co57(tmp_path):
    wa = analyse(_survey([(_cs137, (10, 10), 200_000)]), _cfg(tmp_path))
    assert wa.present == ["Cs-137"]
    for n in ("Ir-192", "Co-57", "Co-60"):
        assert not wa.verdict[n]["present"], (n, wa.verdict[n])


def test_co60_and_cs137_found_and_cross_stripping_small(tmp_path):
    wa = analyse(_survey([(_cs137, (14, 5), 100_000), (_co60, (5, 14), 20_000)]), _cfg(tmp_path))
    assert sorted(wa.present) == ["Co-60", "Cs-137"]
    assert len(wa.verdict["Co-60"]["z_windows"]) == 2 and min(wa.verdict["Co-60"]["z_windows"]) > 5
    assert abs(wa.alpha["Cs-137", 0, "Co-60"]) < 0.2  # Co-60 Compton under the Cs window is ~flat
    assert wa.verdict["Co-60"]["index"] == pytest.approx([5, 14], abs=1)


def test_separate_ir192_source_found_next_to_cs137(tmp_path):
    wa = analyse(_survey([(_cs137, (14, 5), 100_000), (_ir192, (5, 14), 15_000)]), _cfg(tmp_path))
    assert wa.verdict["Ir-192"]["present"] and wa.verdict["Cs-137"]["present"]
    assert not wa.verdict["Co-57"]["present"]


@pytest.mark.parametrize("seed", range(4))
def test_background_only_all_absent(tmp_path, seed):
    wa = analyse(_survey([], seed=seed), _cfg(tmp_path))
    assert wa.present == []


def test_count_quantum_keeps_significance(tmp_path):
    """The same counts scaled by 6 (q = 6, Var = 6 N) give the same z: net x 6, sigma x 6."""
    s1 = _survey([(_cs137, (10, 10), 30_000)], seed=4)
    s6 = Survey(grid=s1.grid, h10=s1.h10, spectra=6 * s1.spectra, e_lo=s1.e_lo)
    w1, w6 = analyse(s1, _cfg(tmp_path)), analyse(s6, _cfg(tmp_path))
    assert w6.quantum == 6.0 and w1.quantum == 1.0
    for n in w1.verdict:
        assert w6.verdict[n]["z"] == pytest.approx(w1.verdict[n]["z"], rel=1e-6)


def test_force_overrides(tmp_path):
    wa = analyse(_survey([(_cs137, (10, 10), 50_000)]), _cfg(tmp_path, force={"Cs-137": False, "Co-57": True}))
    assert not wa.verdict["Cs-137"]["present"] and wa.verdict["Co-57"]["present"]
    assert wa.verdict["Co-57"]["forced"]


# --- Level 2 files -------------------------------------------------------------------

def test_run_l2_writes_outputs(tmp_path):
    cfg = _cfg(tmp_path)
    res = run_l2(_survey([(_cs137, (10, 10), 200_000)]), cfg)
    assert res["Cs-137"]["present"] and not res["Ir-192"]["present"]
    out = cfg.out_dir
    js = json.loads((out / "nuclides.json").read_text())
    assert js["Cs-137"]["windows_kev"] == [[661.7]]
    assert js["Cs-137"]["threshold"] == 5.0
    assert set(js["Ir-192"]["stripped"]) == {"296/308.5/316.5", "468.1"}
    assert "Cs-137" in js["Ir-192"]["stripped"]["468.1"]
    cal = js["_method"]["calibration_check"]
    assert cal["line_kev"] == 661.7 and abs(cal["centroid_kev"] - 661.7) < 2.0
    assert 0.06 < cal["fwhm_rel"] < 0.08
    md = (out / "nuclides.md").read_text()
    assert "| Cs-137 | **present** |" in md and "| Ir-192 | **not present** |" in md
    assert "Stripping ratios:" in md
    assert (out / "summary_spectrum.png").stat().st_size > 10_000


def test_peak_search_finds_photopeaks():
    cfg = Config(name="t", input=".", out_dir=".")
    total = 1000 * _natural() + 50 * _cs137(20_000)
    found = E[peak_search(E, total, 1.0, cfg)]
    assert np.any(np.abs(found - 661.7) < 6) and np.any(np.abs(found - 1460.8) < 10)
