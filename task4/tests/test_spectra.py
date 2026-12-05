import json

import numpy as np
import pytest

from hotspots.config import Config
from hotspots.io.survey import Grid, Survey
from hotspots.analysis.nuclides import run_l2
from hotspots.analysis.spectra import fwhm_kev, net_counts

E = 3.0 * np.arange(1024) + 1.5


def _cfg(tmp_path, **kw):
    return Config(name="t", input=tmp_path / "in.csv", out_dir=tmp_path / "out", **kw)


def _gauss(e0, area, rel=0.07):
    s = fwhm_kev(e0, rel) / 2.355
    return area * 3.0 * np.exp(-0.5 * ((E - e0) / s) ** 2) / (s * np.sqrt(2 * np.pi))


# Natural series lines (keV, counts per point) for the realistic background model.
_K40 = [(1460.8, 400)]
_U238 = [(295.2, 130), (351.9, 250), (609.3, 300), (1120.3, 90), (1238.1, 40), (1764.5, 60)]
_TH232 = [(238.6, 400), (583.2, 150), (911.2, 120), (969.0, 70), (2614.5, 60)]


def _natural(k=1.0, u=1.0, th=1.0):
    """Falling continuum + K-40, U-238 and Th-232 series lines, scaled per series."""
    cont = (150 * np.exp(-E / 350) + 15 * np.exp(-E / 1500)) * (k + u + th) / 3
    for lines, a in ((_K40, k), (_U238, u), (_TH232, th)):
        for e, area in lines:
            cont = cont + _gauss(e, a * area)
    return cont


def _background():
    """Uniform natural background (expected counts per channel)."""
    return _natural()


def _survey(extra: dict, n=14, seed=1, natural=None):
    """Poisson survey; `extra` maps (iy, ix) -> (expected spectrum, H10 factor).

    `natural` optionally gives an (n, n, 3) array of K/U/Th scale factors per point
    (H10 then follows the natural content).
    """
    rng = np.random.default_rng(seed)
    h10 = 1e-7 * (1 + 0.05 * rng.standard_normal((n, n)))
    if natural is None:
        lam = np.broadcast_to(_background(), (n, n, 1024)).copy()
    else:
        lam = np.stack([[_natural(*natural[iy, ix]) for ix in range(n)] for iy in range(n)])
        h10 *= natural.mean(-1)
    for (iy, ix), (spec, hf) in extra.items():
        lam[iy, ix] += spec
        h10[iy, ix] *= hf
    grid = Grid(xs=np.arange(n, dtype=float), ys=np.arange(n, dtype=float), dx=1.0, dy=1.0)
    return Survey(grid=grid, h10=h10, spectra=rng.poisson(lam).astype(np.float32),
                  e_lo=3.0 * np.arange(1024))


def _source(lines):
    """Man-made source: photopeaks, Compton continua up to each edge, backscatter bumps."""
    spec = np.zeros_like(E)
    for e, area in lines:
        back = e / (1 + 2 * e / 511)
        compton = np.where(E < e - back, area / 300 * 662 / max(e, 1), 0.0)
        spec += _gauss(e, area) + np.convolve(compton, np.ones(9) / 9, mode="same")
        spec += 0.1 * area * np.exp(-0.5 * ((E - back) / (2 * fwhm_kev(back, 0.07))) ** 2) \
            * 3 / (2 * fwhm_kev(back, 0.07) * np.sqrt(2 * np.pi))
    return spec


def _cs137(area=40000):
    """Cs-137 photopeak plus a Compton continuum ending at the 477 keV edge."""
    return _source([(661.7, area)])


def _natural_field(n, seed, patch=2.0):
    """Smoothly varying K/U/Th factors (0.7-1.3) plus a natural-rich patch (H10 hot)."""
    rng = np.random.default_rng(100 + seed)
    yy, xx = np.mgrid[:n, :n] / n
    f = np.empty((n, n, 3))
    for i in range(3):
        a, b = rng.uniform(0, 2 * np.pi, 2)
        f[..., i] = 1 + 0.3 * np.sin(2 * np.pi * xx + a) * np.cos(2 * np.pi * yy + b)
    cy, cx = rng.integers(3, n - 3, 2)
    f[cy - 2:cy + 2, cx - 2:cx + 2] *= patch
    return f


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


@pytest.mark.parametrize("seed", range(5))
def test_background_only_all_absent(tmp_path, seed):
    """Natural background only, varying K/U/Th content and a natural-rich hot patch:
    every candidate absent in every hot set (no false 'present' from any-passes)."""
    cfg = _cfg(tmp_path)
    res = run_l2(_survey({}, n=20, seed=seed, natural=_natural_field(20, seed)), cfg)
    for name, r in res.items():
        assert r["present"] is False, (name, r["by_hot_set"])
        assert set(r["by_hot_set"]) == {"global", "local"}
        for b in r["by_hot_set"].values():  # the calibrated peak test alone rejects it
            assert b["checks"]["fit"] is False, (name, b)
            assert b["control_max_z"] < b["threshold"] + 1e-9


def test_strong_cs_continuum_does_not_fake_lines(tmp_path):
    """High-statistics Cs-137 field with a broad scattered hump centred on 122 keV:
    Co-57 and Ir-192 must be rejected by a peak-shape test (calibrated fit or width),
    not only by the side-band or centroid checks."""
    cfg = _cfg(tmp_path)
    cs = _cs137(2_000_000) + 40000 * np.exp(-0.5 * ((E - 120) / 45) ** 2)
    extra = {(iy, ix): (cs / (1 + (iy - 7) ** 2 + (ix - 7) ** 2), 30.0)
             for iy in range(4, 11) for ix in range(4, 11)}
    res = run_l2(_survey(extra), cfg)
    assert res["Cs-137"]["present"] is True
    for name in ("Co-57", "Ir-192", "Co-60"):
        assert res[name]["present"] is False
        for b in res[name]["by_hot_set"].values():
            assert not (b["checks"]["fit"] and b["checks"]["width"]), (name, b)


def _co57(area):
    return _source([(122.1, area), (136.5, area * 10.7 / 85.6)])


def _ir192(area):
    return _source([(316.5, area), (468.1, area * 47.8 / 82.9),
                    (308.5, area * 30.0 / 82.9), (296.0, area * 28.7 / 82.9)])


@pytest.mark.parametrize("seed", range(3))
def test_weak_co57_found(tmp_path, seed):
    """Weak Co-57 spot next to a strong Cs-137 source on varying natural background."""
    cfg = _cfg(tmp_path)
    extra = {(iy, ix): (_co57(400), 1.5) for iy in (3, 4, 5) for ix in (3, 4, 5)}
    extra.update({(14, 14): (_cs137(), 50.0), (14, 15): (_cs137(), 50.0)})
    res = run_l2(_survey(extra, n=20, seed=seed, natural=_natural_field(20, seed, 1.0)), cfg)
    assert res["Co-57"]["present"] is True, res["Co-57"]["by_hot_set"]
    assert res["Cs-137"]["present"] is True
    assert res["Ir-192"]["present"] is False and res["Co-60"]["present"] is False


@pytest.mark.parametrize("seed", range(3))
def test_weak_ir192_found(tmp_path, seed):
    """Weak Ir-192 spot (lines among Pb-214 295/352) next to a strong Cs-137 source;
    its 140 keV backscatter must not be called Co-57."""
    cfg = _cfg(tmp_path)
    extra = {(iy, ix): (_ir192(500), 1.5) for iy in (3, 4, 5) for ix in (3, 4, 5)}
    extra.update({(14, 14): (_cs137(), 50.0), (14, 15): (_cs137(), 50.0)})
    res = run_l2(_survey(extra, n=20, seed=seed, natural=_natural_field(20, seed, 1.0)), cfg)
    assert res["Ir-192"]["present"] is True, res["Ir-192"]["by_hot_set"]
    assert res["Cs-137"]["present"] is True
    assert res["Co-57"]["present"] is False and res["Co-60"]["present"] is False


def test_constant_h10_falls_back(tmp_path):
    """No H10 spread: no exception, outputs written, nothing present."""
    cfg = _cfg(tmp_path)
    survey = _survey({})
    survey.h10[:] = 1e-7
    res = run_l2(survey, cfg)
    assert not any(r["present"] for r in res.values())
    assert (cfg.out_dir / "nuclides.md").exists() and (cfg.out_dir / "summary_spectrum.png").exists()


def test_count_quantum_scales_significance(tmp_path, monkeypatch):
    """Counts recorded as 6 x Poisson events: same verdicts and significances as the
    raw Poisson survey; ignoring the quantum would inflate side-band z by sqrt(6)."""
    import hotspots.analysis.nuclides as l2
    from hotspots.analysis.spectra import count_quantum
    co57 = _source([(122.1, 400), (136.5, 50)])
    extra = {(iy, ix): (co57, 1.5) for iy in (3, 4, 5) for ix in (3, 4, 5)}
    extra.update({(14, 14): (_cs137(), 50.0), (14, 15): (_cs137(), 50.0)})
    raw = _survey(extra, n=20, seed=2, natural=_natural_field(20, 2, 1.0))
    six = Survey(grid=raw.grid, h10=raw.h10, spectra=6 * raw.spectra, e_lo=raw.e_lo)
    assert count_quantum(six.spectra) == 6.0 and count_quantum(raw.spectra) == 1.0
    r1 = run_l2(raw, _cfg(tmp_path / "a"))
    r6 = run_l2(six, _cfg(tmp_path / "b"))
    for name in r1:
        assert r6[name]["present"] == r1[name]["present"], name
        assert r6[name]["significance"] == pytest.approx(r1[name]["significance"], rel=1e-6)
        assert r6[name]["sideband_sigma"] == pytest.approx(r1[name]["sideband_sigma"], rel=1e-6)
    assert r6["Co-57"]["present"] and r6["Cs-137"]["present"]
    monkeypatch.setattr(l2, "count_quantum", lambda spec: 1.0)
    naive = run_l2(six, _cfg(tmp_path / "c"))
    for name in ("Co-57", "Cs-137"):  # global set: no thinning involved
        honest, wrong = (r[name]["by_hot_set"]["global"]["sideband_sigma"] for r in (r6, naive))
        assert honest == pytest.approx(wrong / np.sqrt(6), rel=1e-6)


def test_force_overrides(tmp_path):
    cfg = _cfg(tmp_path, force={"Co-60": True, "Cs-137": False})
    survey = _survey({(7, 7): (_cs137(), 50.0)})
    res = run_l2(survey, cfg)
    assert res["Co-60"]["present"] is True and res["Co-60"]["forced"] is True
    assert res["Cs-137"]["present"] is False and res["Cs-137"]["forced"] is True
    assert res["Co-57"]["forced"] is False


def test_very_weak_ir192_under_leaking_cs137_found(tmp_path):
    """Weak localized Ir-192 next to a very strong Cs-137 source whose scatter
    hump leaks into 316.5 keV and whose 477 keV Compton edge biases linear
    side-band net_counts at 468.1 keV: stripping + net-SNR local selection +
    quadratic-continuum second-line check must detect Ir-192 without false
    positives when Ir-192 is absent."""
    cfg = _cfg(tmp_path)
    n = 22
    yy, xx = np.mgrid[:n, :n].astype(float)
    # Strong Cs-137 with a scatter hump under 316 keV that overwhelms raw amplitude
    cs_spec = _cs137(300_000) + 1200 * np.exp(-0.5 * ((E - 330) / 25) ** 2)
    cs_w = 1.5**2 / ((yy - 16) ** 2 + (xx - 16) ** 2 + 1.5**2)
    # Weak localized Ir-192 far from Cs-137, plus slight Cs-137 Compton tail at the spot
    ir_w = 1.2**2 / ((yy - 5) ** 2 + (xx - 5) ** 2 + 1.2**2)
    ir_spec = _ir192(180)

    def make(with_ir: bool):
        rng = np.random.default_rng(42)
        lam = np.broadcast_to(_background(), (n, n, 1024)).copy()
        lam += cs_w[..., None] * cs_spec[None, None, :]
        if with_ir:
            lam += ir_w[..., None] * ir_spec[None, None, :]
        h10 = 1e-7 * (1 + 50.0 * cs_w)
        grid = Grid(xs=np.arange(n, dtype=float), ys=np.arange(n, dtype=float), dx=1.0, dy=1.0)
        return Survey(grid=grid, h10=h10, spectra=rng.poisson(lam).astype(np.float32),
                      e_lo=3.0 * np.arange(1024))

    res_with = run_l2(make(True), _cfg(tmp_path / "with"))
    assert res_with["Cs-137"]["present"] is True
    assert res_with["Ir-192"]["present"] is True, res_with["Ir-192"]["by_hot_set"]
    assert res_with["Ir-192"]["hot_set"] == "local"
    assert res_with["Ir-192"]["by_hot_set"]["local"]["checks"]["second_line"] is True
    assert res_with["Co-57"]["present"] is False and res_with["Co-60"]["present"] is False

    res_without = run_l2(make(False), _cfg(tmp_path / "without"))
    assert res_without["Cs-137"]["present"] is True
    assert res_without["Ir-192"]["present"] is False, res_without["Ir-192"]["by_hot_set"]


def test_narrow_high_stats_co57_doublet_passes_local_fit(tmp_path):
    """High-statistics Co-57 doublet (122.1 + 136.5 keV) with a physical narrow
    NaI resolution (~0.8x nominal FWHM) must pass the local hot-set fit rather
    than being crushed by fixed-FWHM sqrt(chi2_red) inflation."""
    cfg = _cfg(tmp_path)
    s122 = 0.80 * fwhm_kev(122.1, 0.07) / 2.355
    s136 = 0.80 * fwhm_kev(136.5, 0.07) / 2.355
    narrow_co57 = (80_000 * 3.0 * np.exp(-0.5 * ((E - 122.1) / s122) ** 2) / (s122 * np.sqrt(2 * np.pi))
                   + 10_000 * 3.0 * np.exp(-0.5 * ((E - 136.5) / s136) ** 2) / (s136 * np.sqrt(2 * np.pi)))
    extra = {(iy, ix): (narrow_co57, 1.5) for iy in (3, 4, 5) for ix in (3, 4, 5)}
    extra.update({(14, 14): (_cs137(80_000), 50.0), (14, 15): (_cs137(80_000), 50.0)})
    res = run_l2(_survey(extra, n=20, seed=5), cfg)
    assert res["Co-57"]["present"] is True
    loc = res["Co-57"]["by_hot_set"]["local"]
    assert all(loc["checks"].values()), loc
    assert loc["checks"]["fit"] is True
    assert loc["significance"] >= loc["threshold"]
    assert res["Ir-192"]["present"] is False and res["Co-60"]["present"] is False


def test_control_energies_exclude_candidate_fit_windows(tmp_path):
    """No control energy's fit window may overlap a candidate photopeak
    (specifically 743.9 keV must not leak the Cs-137 661.7 keV peak tail)."""
    from hotspots.analysis.nuclides import control_energies
    from hotspots.analysis.spectra import FIT_HALF_FWHM

    cfg = _cfg(tmp_path)
    controls = control_energies(cfg)
    assert len(controls) >= 10
    cand_lines = [e for ls in cfg.nuclides.values() for e in ls]
    for c in controls:
        fc = fwhm_kev(c, cfg.fwhm_rel_662)
        for e in cand_lines:
            fe = fwhm_kev(e, cfg.fwhm_rel_662)
            assert abs(c - e) >= FIT_HALF_FWHM * fe + fc, (c, e)


@pytest.mark.parametrize("area", [1_000, 20_000, 250_000])
@pytest.mark.parametrize("seed", [0, 1, 2])
def test_ir192_at_several_strengths_keeps_co57_absent(tmp_path, area, seed):
    """Ir-192 at several strengths and seeds (with a 1/r^2 tail reaching the cold
    set and a strong 141 keV backscatter peak overlapping Co-57 122/136 keV)
    must be detected as present while Co-57 stays cleanly absent."""
    cfg = _cfg(tmp_path)
    n = 20
    yy, xx = np.mgrid[:n, :n].astype(float)
    rng = np.random.default_rng(300 + seed)
    lam = np.broadcast_to(_background(), (n, n, 1024)).copy()
    # Strong Ir-192 with 141.4 keV backscatter peak (1.2x FWHM, sharper than default _source)
    s_back = 1.2 * fwhm_kev(141.4, 0.07) / 2.355
    ir_spec = _ir192(area) + 0.12 * area * 3.0 * np.exp(-0.5 * ((E - 141.4) / s_back) ** 2) / (
        s_back * np.sqrt(2 * np.pi))
    ir_w = 1.5**2 / ((yy - 4) ** 2 + (xx - 4) ** 2 + 1.5**2)
    cs_w = 1.5**2 / ((yy - 15) ** 2 + (xx - 15) ** 2 + 1.5**2)
    lam += ir_w[..., None] * ir_spec[None, None, :] + cs_w[..., None] * _cs137(40_000)[None, None, :]
    h10 = 1e-7 * (1.0 + 10.0 * ir_w + 50.0 * cs_w)
    grid = Grid(xs=np.arange(n, dtype=float), ys=np.arange(n, dtype=float), dx=1.0, dy=1.0)
    survey = Survey(grid=grid, h10=h10, spectra=rng.poisson(lam).astype(np.float32),
                    e_lo=3.0 * np.arange(1024))
    res = run_l2(survey, cfg)
    assert res["Ir-192"]["present"] is True, res["Ir-192"]
    assert res["Co-57"]["present"] is False, res["Co-57"]["by_hot_set"]


def test_calibrate_fwhm_rel_recovers_detector_resolution(tmp_path):
    """Data-driven FWHM calibration from K-40, Cs-137, and Co-60 recovers a
    non-default NaI resolution without relying on the 0.07 config default."""
    from hotspots.analysis.spectra import calibrate_fwhm_rel

    cfg = _cfg(tmp_path)  # nominal fwhm_rel_662 = 0.07
    true_rel = 0.088
    cold = 150 * np.exp(-E / 350) + 15 * np.exp(-E / 1500) + _gauss(1460.8, 25_000, rel=true_rel)
    diff = (_gauss(661.7, 80_000, rel=true_rel)
            + _gauss(1173.2, 30_000, rel=true_rel)
            + _gauss(1332.5, 30_000, rel=true_rel))
    cal = calibrate_fwhm_rel(cold, np.maximum(cold, 1.0), diff, np.maximum(cold + diff, 1.0), cfg)
    assert cal == pytest.approx(true_rel, abs=0.004)


def test_calibrate_fwhm_fits_power_law_with_low_e_peak(tmp_path):
    """When a strong low-energy peak (e.g. Pb-212 238.6 keV) is present alongside
    higher-energy lines, calibrate_fwhm recovers both rel_662 and the E^a power."""
    from hotspots.analysis.spectra import calibrate_fwhm

    cfg = _cfg(tmp_path)
    true_rel, true_pow = 0.075, 0.65

    def g(e0, area):
        s = fwhm_kev(e0, true_rel, true_pow) / 2.355
        return area * 3.0 * np.exp(-0.5 * ((E - e0) / s) ** 2) / (s * np.sqrt(2 * np.pi))

    cold = (150 * np.exp(-E / 350) + 15 * np.exp(-E / 1500)
            + g(238.6, 40_000) + g(1460.8, 25_000))
    diff = g(661.7, 80_000) + g(1173.2, 30_000) + g(1332.5, 30_000)
    cal_rel, cal_pow = calibrate_fwhm(cold, np.maximum(cold, 1.0), diff, np.maximum(cold + diff, 1.0), cfg)
    assert cal_rel == pytest.approx(true_rel, abs=0.004)
    assert cal_pow == pytest.approx(true_pow, abs=0.04)


def test_width_refit_propagates_width_uncertainty(tmp_path):
    """Physical NaI width grids stay >= 0.65x, and when fit_peak refits width on
    a high-statistics peak, the propagated sigma exceeds the fixed-width sigma."""
    from hotspots.analysis.spectra import WIDTH_FIT_GRID, WIDTH_SCAN, _fit_design, _wls_solve, fit_peak

    assert float(WIDTH_SCAN.min()) >= 0.6
    assert float(WIDTH_FIT_GRID.min()) >= 0.65
    cfg = _cfg(tmp_path)
    spec = 500.0 + _gauss(661.7, 200_000, rel=0.07 * 0.80)
    var = np.maximum(spec, 1.0)
    pf = fit_peak(spec, var, 661.7, cfg)
    # Compare against fixed-width WLS at the same best grid width (without width-Jacobian col)
    sl, _ = _fit_design(661.7, 661.7, cfg, 1.0)
    y, w_inv = spec[sl], 1.0 / var[sl]
    best = min((_wls_solve(_fit_design(661.7, 661.7, cfg, float(w))[1], y, w_inv)
                for w in WIDTH_FIT_GRID), key=lambda t: t[2])
    fixed_sigma = float(np.sqrt(best[1][0, 0] * max(best[3], 1.0)))
    assert pf.sigma > fixed_sigma
    assert pf.z > 50.0


def test_stripping_coefficients_clamped_non_negative(tmp_path):
    """_strip_diff and _strip_map never apply negative stripping coefficients."""
    from hotspots.analysis.nuclides import _strip_diff, _strip_map

    cfg = _cfg(tmp_path)
    # Template for Cs-137 with a positive 661.7 keV peak and a negative dip at 316.5 keV
    tmpl_d = _gauss(661.7, 50_000) - _gauss(316.5, 5_000)
    tmpl_v = np.ones_like(tmpl_d)
    templates = {"Cs-137": (tmpl_d, tmpl_v)}

    # _strip_diff: negative Cs-137 amplitude in l_diff must yield alpha = 0 (unchanged spectrum)
    l_diff = -_gauss(661.7, 20_000) + _gauss(316.5, 1_000)
    l_var = np.ones_like(l_diff)
    sd, sv = _strip_diff(l_diff, l_var, ["Cs-137"], templates, cfg)
    np.testing.assert_allclose(sd, l_diff)
    np.testing.assert_allclose(sv, l_var)

    # _strip_map: negative leak at target energy must yield k = 0 (unchanged net map)
    t_amp = np.full((4, 4), 10.0)
    t_var = np.ones((4, 4))
    amp_maps = {"Cs-137": np.full((4, 4), 500.0)}
    var_maps = {"Cs-137": np.ones((4, 4))}
    meds = {"Cs-137": 0.0}
    net, nvar, k = _strip_map(316.5, (), (), t_amp, t_var, 0.0, ["Cs-137"],
                              templates, amp_maps, var_maps, meds, cfg)
    assert k.shape == (1,) and k[0] == 0.0
    np.testing.assert_allclose(net, t_amp)
    np.testing.assert_allclose(nvar, t_var)


def test_local_only_confirmation_does_not_cascade_to_templates(tmp_path, monkeypatch):
    """Only globally confirmed nuclides are turned into stripping templates; local-only
    confirmations must not cascade into stripping for later nuclides."""
    import hotspots.analysis.nuclides as l2

    cfg = _cfg(tmp_path)
    n = 16
    yy, xx = np.mgrid[:n, :n].astype(float)
    rng = np.random.default_rng(77)
    lam = np.broadcast_to(_background(), (n, n, 1024)).copy()
    # Dominant global Cs-137 + weak localized Ir-192 (passes local only, absent globally)
    cs_w = np.exp(-((yy - 12) ** 2 + (xx - 12) ** 2) / (2 * 2.5**2))
    ir_w = np.exp(-((yy - 3) ** 2 + (xx - 3) ** 2) / (2 * 1.2**2))
    lam += cs_w[..., None] * _cs137(80_000)[None, None, :] + ir_w[..., None] * _ir192(1_500)[None, None, :]
    h10 = 1e-7 * (1.0 + 100.0 * cs_w + 0.5 * ir_w)
    grid = Grid(xs=np.arange(n, dtype=float), ys=np.arange(n, dtype=float), dx=1.0, dy=1.0)
    survey = Survey(grid=grid, h10=h10, spectra=rng.poisson(lam).astype(np.float32),
                    e_lo=3.0 * np.arange(1024))

    orig_make = l2._make_template
    template_calls = 0

    def spy_make(*args, **kwargs):
        nonlocal template_calls
        template_calls += 1
        return orig_make(*args, **kwargs)

    monkeypatch.setattr(l2, "_make_template", spy_make)
    res = l2.run_l2(survey, cfg)
    assert res["Cs-137"]["by_hot_set"]["global"]["passes"] is True
    assert res["Ir-192"]["by_hot_set"]["global"]["passes"] is False
    assert res["Ir-192"]["present"] is True
    assert res["Ir-192"]["hot_set"] == "local"
    # _make_template must have been called only for globally confirmed nuclides (Cs-137)
    g_count = sum(1 for r in res.values() if r["by_hot_set"]["global"]["passes"])
    assert template_calls == g_count


def test_null_calibration_at_least_100_trials_and_reports_fp_rate(tmp_path):
    """Null calibration runs >= 100 trials per nuclide and reports empirical FP rates."""
    from hotspots.analysis.nuclides import NULL_CALIBRATION_TRIALS

    assert NULL_CALIBRATION_TRIALS >= 100
    cfg = _cfg(tmp_path)
    survey = _survey({(7, 7): (_cs137(), 50.0), (7, 8): (_cs137(20000), 25.0)})
    res = run_l2(survey, cfg)
    for name, r in res.items():
        nc = r["null_calibration"]
        assert nc is not None and nc["n_trials"] >= 100, name
        assert 0.0 <= nc["fp_rate_nominal"] <= 1.0
        assert 0.0 <= nc["fp_rate_calibrated"] <= 1.0
        assert nc["p95_z"] <= nc["p99_z"] + 1e-9 <= nc["max_z"] + 1e-9
    md = (cfg.out_dir / "nuclides.md").read_text(encoding="utf-8")
    assert "Empirical false-positive rate" in md
    assert "Empirical FP @" in md


def test_currie_limits_identities_and_quantum_scaling():
    """Verify Currie (1968) L_C/L_D formulas, asymmetric power equation, and q-scaling."""
    from hotspots.analysis.spectra import CURRIE_K_95, currie_limits

    # Classic Currie 1968: L_C = 1.645 * sigma0, L_D = 2.71 + 3.29 * sigma0 (q=1, gamma=1, lt=1)
    s0 = 100.0
    lc, ld = currie_limits(s0)
    assert lc == pytest.approx(CURRIE_K_95 * s0)
    assert ld == pytest.approx(CURRIE_K_95**2 + 2 * CURRIE_K_95 * s0)

    # Zero-background limit: L_C = 0, L_D = k_beta^2 * q_eff * gamma / lt
    lc0, ld0 = currie_limits(0.0, q_eff=6.0, gamma=2.0, live_time_s=180.0, k_alpha=5.0, k_beta=CURRIE_K_95)
    assert lc0 == 0.0
    assert ld0 == pytest.approx((CURRIE_K_95**2) * 6.0 * 2.0 / 180.0)

    # Asymmetric 5-sigma threshold with 95% detection power must satisfy exact defining equation:
    # (L_D - L_C) / sqrt(sigma0^2 + q_eff * gamma * L_D) == k_beta
    q_eff, gamma, lt, ka, kb = 6.0, 1.85, 180.0, 5.0, CURRIE_K_95
    lc5, ld5 = currie_limits(s0, q_eff=q_eff, gamma=gamma, live_time_s=lt, k_alpha=ka, k_beta=kb)
    lc_cnt, ld_cnt = lc5 * lt, ld5 * lt
    assert (ld_cnt - lc_cnt) / np.sqrt(s0**2 + q_eff * gamma * ld_cnt) == pytest.approx(kb, rel=1e-12)

    # Symmetric 5-sigma/5-sigma identity
    _, ld5_sym = currie_limits(s0, q_eff=q_eff, gamma=gamma, live_time_s=lt, k_alpha=ka, k_beta=ka)
    assert ld5_sym == pytest.approx((ka**2 * q_eff * gamma + 2 * ka * s0) / lt)
    assert ld5_sym > ld5 > lc5 > 0.0

    # Scaling recorded counts by q=6 scales sigma0 and q_eff by 6 -> L_C and L_D scale by 6
    lc1, ld1 = currie_limits(s0, q_eff=1.0, gamma=gamma, live_time_s=lt, k_alpha=ka, k_beta=kb)
    lc6, ld6 = currie_limits(6.0 * s0, q_eff=6.0, gamma=gamma, live_time_s=lt, k_alpha=ka, k_beta=kb)
    assert lc6 == pytest.approx(6.0 * lc1)
    assert ld6 == pytest.approx(6.0 * ld1)

    with pytest.raises(ValueError, match="live_time_s"):
        currie_limits(s0, live_time_s=0.0)


def test_run_l2_currie_detection_limits_and_quantum_invariance(tmp_path):
    """run_l2 writes Currie L_C/L_D (95% & 5-sigma) to nuclides.json/md with defensible H*(10) flags."""
    raw = _survey({(7, 7): (_cs137(), 50.0), (7, 8): (_cs137(20000), 25.0)})
    six = Survey(grid=raw.grid, h10=raw.h10, spectra=6.0 * raw.spectra, e_lo=raw.e_lo)
    r1 = run_l2(raw, _cfg(tmp_path / "q1"))
    r6 = run_l2(six, _cfg(tmp_path / "q6"))

    js = json.loads((tmp_path / "q6" / "out" / "nuclides.json").read_text(encoding="utf-8"))
    md = (tmp_path / "q6" / "out" / "nuclides.md").read_text(encoding="utf-8")
    assert "## Detection limits (Currie)" in md
    assert "When H*(10) rate conversion is defensible" in md

    expected_def = {"Cs-137": "yes", "Co-60": "approximate", "Ir-192": "approximate", "Co-57": "no"}
    for name in ("Co-57", "Co-60", "Cs-137", "Ir-192"):
        dl1 = r1[name]["detection_limits"]
        dl6 = js[name]["detection_limits"]
        assert dl1["quantum"] == 1.0 and dl6["quantum"] == 6.0
        assert dl6["site_h10_per_total_cps_median"] == pytest.approx(
            dl1["site_h10_per_total_cps_median"] / 6.0, rel=1e-6)

        for scope in ("global_hot_minus_cold", "l3_single_cell"):
            s1, s6 = dl1[scope], dl6[scope]
            c95, c5 = s6["currie_95"], s6["pipeline_sigma"]
            assert 0.0 < c95["lc_cps"] < c95["ld_cps"] < c5["lc_cps"] < c5["ld_cps_95"] < c5["ld_cps_sym"]
            # Recorded net cps limits scale by q=6 (true event rate limit is invariant)
            assert c95["lc_cps"] == pytest.approx(6.0 * s1["currie_95"]["lc_cps"], rel=1e-5)
            assert c95["ld_cps"] == pytest.approx(6.0 * s1["currie_95"]["ld_cps"], rel=1e-5)
            assert c5["ld_cps_95"] == pytest.approx(6.0 * s1["pipeline_sigma"]["ld_cps_95"], rel=1e-5)
            assert c5["ld_cps_sym"] == pytest.approx(6.0 * s1["pipeline_sigma"]["ld_cps_sym"], rel=1e-5)

        # Global hot-minus-cold never converts to a 1 m point-source dose rate
        assert dl6["global_hot_minus_cold"]["dose_conversion_defensible"] == "no"
        assert dl6["global_hot_minus_cold"]["mda_h10_uSv_h_currie_95"] is None

        # Single-cell L3 dose-rate conversion defensibility and q-invariance
        c1, c6 = dl1["l3_single_cell"], dl6["l3_single_cell"]
        assert c6["dose_conversion_defensible"] == expected_def[name]
        if expected_def[name] == "no":
            assert c6["mda_h10_uSv_h_currie_95"] is None
            assert c6["mda_h10_uSv_h_pipeline_95"] is None
            assert c6["mda_h10_uSv_h_pipeline_sym"] is None
        else:
            assert c6["mda_h10_uSv_h_currie_95"] > 0.0
            assert c6["mda_h10_uSv_h_currie_95"] == pytest.approx(c1["mda_h10_uSv_h_currie_95"], rel=1e-5)
            assert c6["mda_h10_uSv_h_pipeline_95"] == pytest.approx(c1["mda_h10_uSv_h_pipeline_95"], rel=1e-5)
            assert c6["mda_h10_uSv_h_pipeline_sym"] == pytest.approx(c1["mda_h10_uSv_h_pipeline_sym"], rel=1e-5)


def test_injection_recovery_strong_detected_zero_matches_null_fp(tmp_path):
    """Strong point-source injection is always detected; zero amplitude matches the null FP rate."""
    from hotspots.analysis.nuclides import estimate_injection_recovery

    cfg = _cfg(tmp_path)
    survey = _survey({(7, 7): (_cs137(), 50.0), (7, 8): (_cs137(20000), 25.0)})
    res = run_l2(survey, cfg)
    assert res["Cs-137"]["present"] is True
    assert res["Co-57"]["present"] is False and res["Ir-192"]["present"] is False

    # (a) Explicit 0 cps vs strong 200 cps check
    check = estimate_injection_recovery(
        survey, res, cfg, n_trials=20,
        amplitudes_by_nuclide={"Co-57": [0.0, 200.0], "Ir-192": [0.0, 200.0]},
        nuclides=["Co-57", "Ir-192"],
    )
    for name in ("Co-57", "Ir-192"):
        c = check[name]
        curve = {pt["s_cps"]: pt["p_det"] for pt in c["curve"]}
        assert curve[200.0] == pytest.approx(1.0)
        null_fp = res[name]["null_calibration"]["fp_rate_calibrated"]
        assert abs(curve[0.0] - null_fp) <= 0.05
        assert c["zero_amp_fp_rate"] == pytest.approx(curve[0.0])

    # (b) Default adaptive sweep on absent candidates only, plus determinism
    p1 = estimate_injection_recovery(survey, res, cfg, n_trials=15)
    p2 = estimate_injection_recovery(survey, res, cfg, n_trials=15)
    assert p1 == p2
    assert "Cs-137" not in p1
    assert {"Co-57", "Ir-192"} <= set(p1)
    for name in ("Co-57", "Ir-192"):
        r = p1[name]
        assert r["s50_cps"] is not None and r["s95_cps"] is not None
        assert 0.0 < r["s50_cps"] <= r["s95_cps"]
    assert p1["Co-57"]["dose_conversion_defensible"] == "no"
    assert p1["Co-57"]["s95_h10_uSv_h"] is None
    assert p1["Ir-192"]["dose_conversion_defensible"] == "approximate"
    assert p1["Ir-192"]["s95_h10_uSv_h"] is not None and p1["Ir-192"]["s95_h10_uSv_h"] > 0.0


def test_net_counts_excludes_same_nuclide_line_from_side_bands(tmp_path):
    """Co-60: the right side band of 1173 keV holds the 1332 keV peak and vice versa.
    With the other line excluded the side-band net recovers each area."""
    cfg = _cfg(tmp_path)
    e = 3.0 * np.arange(1024) + 1.5

    def g(e0, area):
        s = fwhm_kev(e0, 0.07) / 2.355
        return area * 3.0 * np.exp(-0.5 * ((e - e0) / s) ** 2) / (s * np.sqrt(2 * np.pi))

    from math import erf, sqrt
    inside = 10000.0 * erf(1.25 * 2.355 / sqrt(2))  # area inside the +-1.25 FWHM window
    spec = 50.0 + g(1173.2, 10000.0) + g(1332.5, 10000.0)
    for line, other in ((1173.2, 1332.5), (1332.5, 1173.2)):
        biased, _ = net_counts(spec, line, cfg)
        net, sigma = net_counts(spec, line, cfg, exclude=(other,))
        assert biased < 0.85 * inside        # the old bands read 26-32 % low on the data
        assert net == pytest.approx(inside, rel=0.02)
        assert sigma > 0


def test_observed_energy_interpolates_and_holds_measured_shifts():
    from hotspots.spectra import observed_energy
    ecal = ((661.7, 5.0), (1173.2, -3.0), (1332.5, -5.0))
    assert observed_energy(661.7, ecal) == pytest.approx(666.7)
    assert observed_energy(917.45, ecal) == pytest.approx(918.45)  # halfway: +1 keV
    assert observed_energy(122.1, ecal) == pytest.approx(127.1)    # held, not extrapolated
    assert observed_energy(2614.5, ecal) == pytest.approx(2609.5)
    assert observed_energy(500.0) == 500.0
