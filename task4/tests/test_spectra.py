import json

import numpy as np
import pytest

from hotspots.config import Config
from hotspots.io import Grid, Survey
from hotspots.l2_nuclides import run_l2
from hotspots.spectra import fwhm_kev, net_counts

E = 3.0 * np.arange(1024) + 1.5


def _cfg(tmp_path, **kw):
    return Config(name="t", input=tmp_path / "in.csv", out_dir=tmp_path / "out", **kw)


def _gauss(e0, area, rel=0.07):
    s = fwhm_kev(e0, rel) / 2.355
    return area * 3.0 * np.exp(-0.5 * ((E - e0) / s) ** 2) / (s * np.sqrt(2 * np.pi))


def _background():
    """Smooth falling continuum + natural K-40 and Tl-208 lines (expected counts)."""
    return 150 * np.exp(-E / 350) + 15 * np.exp(-E / 1500) + _gauss(1460.8, 400) + _gauss(2614.5, 60)


def _survey(extra: dict, n=14, seed=1):
    """Poisson survey; `extra` maps (iy, ix) -> (expected spectrum, H10 factor)."""
    rng = np.random.default_rng(seed)
    bg = _background()
    h10 = 1e-7 * (1 + 0.05 * rng.standard_normal((n, n)))
    lam = np.broadcast_to(bg, (n, n, 1024)).copy()
    for (iy, ix), (spec, hf) in extra.items():
        lam[iy, ix] += spec
        h10[iy, ix] *= hf
    grid = Grid(xs=np.arange(n, dtype=float), ys=np.arange(n, dtype=float), dx=1.0, dy=1.0)
    return Survey(grid=grid, h10=h10, spectra=rng.poisson(lam).astype(np.float32),
                  e_lo=3.0 * np.arange(1024))


def _cs137(area=40000):
    """Cs-137 photopeak plus a Compton continuum ending at the 477 keV edge."""
    compton = np.where(E < 477, area / 300, 0.0)
    return _gauss(661.7, area) + np.convolve(compton, np.ones(9) / 9, mode="same")


def test_fwhm_662():
    assert fwhm_kev(662, 0.07) == pytest.approx(46.34)


def test_net_counts_gaussian_on_linear(tmp_path):
    cfg = _cfg(tmp_path)
    ch = np.arange(1024)
    spec = 50 + 0.01 * ch + _gauss(661.7, 10000)
    net, sigma = net_counts(spec, 661.7, cfg)
    # fraction of a Gaussian inside +-1.25 FWHM (= +-2.94 sigma)
    from math import erf, sqrt
    inside = erf(1.25 * 2.355 / sqrt(2))
    assert net == pytest.approx(10000 * inside, rel=0.05)
    assert sigma > 0


def test_net_counts_flat_zero(tmp_path):
    cfg = _cfg(tmp_path)
    spec = np.random.default_rng(3).poisson(40, 1024).astype(float)
    net, sigma = net_counts(spec, 1173.2, cfg)
    assert abs(net) < 3 * sigma


def test_net_counts_vectorised(tmp_path):
    cfg = _cfg(tmp_path)
    spec = np.broadcast_to(50 + _gauss(661.7, 5000), (3, 4, 1024))
    net, sigma = net_counts(spec, 661.7, cfg)
    assert net.shape == sigma.shape == (3, 4)
    assert np.allclose(net, net[0, 0])


def test_identify_on_synthetic(tmp_path):
    cfg = _cfg(tmp_path)
    survey = _survey({(7, 7): (_cs137(), 50.0), (7, 8): (_cs137(20000), 25.0)})
    res = run_l2(survey, cfg)
    assert res["Cs-137"]["present"] is True
    assert res["Cs-137"]["significance"] >= cfg.significance_sigma
    for nuc in ("Co-60", "Co-57", "Ir-192"):
        assert res[nuc]["present"] is False, nuc
    assert {ln["e"] for ln in res["Co-60"]["lines"]} == {1173.2, 1332.5}
    for f in ("summary_spectrum.png", "nuclides.md", "nuclides.json"):
        assert (cfg.out_dir / f).stat().st_size > 0
    js = json.loads((cfg.out_dir / "nuclides.json").read_text())
    assert js["Cs-137"]["present"] is True
    assert "Cs-137" in (cfg.out_dir / "nuclides.md").read_text()


def test_continuum_hump_is_not_a_peak(tmp_path):
    """A broad scattered-photon hump under 122 keV must not count as Co-57."""
    cfg = _cfg(tmp_path)
    hump = 1500 * np.exp(-0.5 * ((E - 125) / 70) ** 2)
    survey = _survey({(5, 5): (hump, 30.0), (5, 6): (hump, 30.0)})
    diff = survey.spectra[5, 5:7].mean(0) - survey.spectra[0, :].mean(0)
    net, sigma = net_counts(diff, 122.1, cfg, var=np.maximum(diff, 1.0))
    assert net / sigma > cfg.significance_sigma  # the side-band test alone is fooled
    assert run_l2(survey, cfg)["Co-57"]["present"] is False


def test_weak_local_source_found(tmp_path):
    """Co-60 in a small spot that does not raise H10 is found via per-nuclide hot sets."""
    cfg = _cfg(tmp_path)
    co60 = _gauss(1173.2, 250) + _gauss(1332.5, 250)
    extra = {(iy, ix): (co60, 1.0) for iy in (1, 2, 3) for ix in (1, 2, 3)}
    extra.update({(10, 10): (_cs137(), 50.0), (10, 11): (_cs137(), 50.0)})
    res = run_l2(_survey(extra), cfg)
    assert res["Co-60"]["present"] is True
    assert res["Co-60"]["hot_set"] != "global"
    assert res["Cs-137"]["present"] is True


def test_force_overrides(tmp_path):
    cfg = _cfg(tmp_path, force={"Co-60": True, "Cs-137": False})
    survey = _survey({(7, 7): (_cs137(), 50.0)})
    res = run_l2(survey, cfg)
    assert res["Co-60"]["present"] is True and res["Co-60"]["forced"] is True
    assert res["Cs-137"]["present"] is False and res["Cs-137"]["forced"] is True
    assert res["Co-57"]["forced"] is False
