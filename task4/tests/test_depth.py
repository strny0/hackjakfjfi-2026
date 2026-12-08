"""Tests for burial-depth estimation from L3 unmixed photopeak profiles."""
from __future__ import annotations

import json

import numpy as np
import pytest

from hotspots.config import Config
from hotspots.analysis.depth import (
    DEPTH_METHOD,
    NOT_ESTIMATED_EDGE,
    NOT_ESTIMATED_EXTENDED,
    NOT_ESTIMATED_LOW_SNR,
    NOT_ESTIMATED_SURFACE,
    NOT_ESTIMATED_UNKNOWN,
    buried_point_profile,
    estimate_hotspot_depths,
    fit_buried_depth,
    soil_mu_m,
)
from hotspots.analysis.hotspots import find_hotspots, write_hotspots_geojson
from hotspots.io.survey import Grid, Survey, load_survey
from hotspots.analysis.unmix import run_l3
from hotspots.analysis.spectra import fwhm_kev

E = 3.0 * np.arange(1024) + 1.5

# Approximate ANS-6.4.3 / Berger dose buildup B(E, tau) = 1 + a * tau * exp(b * tau) in soil: the depth fit needs
# none (photopeak counts are unscattered), the synthetic surveys here use it for the soil-scattered dose.
_BERGER_E_KEV = np.array([100.0, 150.0, 200.0, 300.0, 500.0, 661.7, 1000.0, 1250.0, 2000.0])
_BERGER_A = np.array([1.25, 1.50, 1.65, 1.60, 1.38, 1.20, 0.96, 0.85, 0.65])
_BERGER_B = np.array([0.02, 0.04, 0.06, 0.07, 0.06, 0.05, 0.03, 0.02, 0.01])


def soil_dose_buildup(e_kev: float, tau):
    e = float(np.clip(e_kev, _BERGER_E_KEV[0], _BERGER_E_KEV[-1]))
    lgrid = np.log(_BERGER_E_KEV)
    a = float(np.interp(np.log(e), lgrid, _BERGER_A))
    b = float(np.interp(np.log(e), lgrid, _BERGER_B))
    t = np.maximum(tau, 0.0)
    return 1.0 + a * t * np.exp(b * np.minimum(t, 20.0))


def _gauss(e0: float, area: float, rel: float = 0.07) -> np.ndarray:
    s = fwhm_kev(e0, rel) / 2.355
    return area * 3.0 * np.exp(-0.5 * ((E - e0) / s) ** 2) / (s * np.sqrt(2 * np.pi))


def _background() -> np.ndarray:
    return (150 * np.exp(-E / 350) + 15 * np.exp(-E / 1500)
            + _gauss(609.3, 300.0) + _gauss(1460.8, 400.0))


def _uniform_disk(X: np.ndarray, Y: np.ndarray, x0: float, y0: float,
                  radius: float, h: float) -> np.ndarray:
    rs = np.linspace(0.5 / 8, 1.0 - 0.5 / 8, 8) * radius
    ths = np.linspace(0.0, 2.0 * np.pi, 16, endpoint=False)
    rr, tt = np.meshgrid(rs, ths)
    dx_q = (rr * np.cos(tt)).ravel()
    dy_q = (rr * np.sin(tt)).ravel()
    w_q = rr.ravel()
    w_q /= w_q.sum()
    val = np.zeros_like(X, dtype=float)
    for dxi, dyi, wi in zip(dx_q, dy_q, w_q):
        val += wi / ((X - x0 - dxi) ** 2 + (Y - y0 - dyi) ** 2 + h * h)
    v0 = float(np.sum(w_q / (dx_q ** 2 + dy_q ** 2 + h * h)))
    return val / v0


def test_soil_attenuation_and_buildup_monotonicity():
    """Lower photon energy attenuates faster in soil; buildup grows with optical depth."""
    mu_57 = soil_mu_m(122.1, 1.6)
    mu_ir = soil_mu_m(316.5, 1.6)
    mu_cs = soil_mu_m(661.7, 1.6)
    mu_co = soil_mu_m(1250.0, 1.6)
    assert mu_57 > mu_ir > mu_cs > mu_co > 5.0
    assert soil_mu_m(661.7, 1.6) == pytest.approx(12.35, rel=0.03)
    assert soil_dose_buildup(661.7, 0.0) == pytest.approx(1.0)
    assert soil_dose_buildup(661.7, 3.0) > soil_dose_buildup(661.7, 1.0) > 1.0


@pytest.mark.parametrize("offset", [(0.0, 0.0), (0.45, -0.35)])
def test_surface_point_source_returns_unconstrained(offset):
    """A surface point source (d = 0) must return null depth_m, not a fake burial depth."""
    rng = np.random.default_rng(10)
    xs = np.arange(-7, 8, 1.0)
    X, Y = np.meshgrid(xs, xs)
    m = np.hypot(X, Y) <= 6.5
    h = 1.05
    r2 = (X - offset[0]) ** 2 + (Y - offset[1]) ** 2
    true_z = 3000.0 * buried_point_profile(r2, 0.0, h, np.array([soil_mu_m(661.7)]), np.array([1.0]))
    var = 2.0 ** 2 + (6.0 / 180.0) * true_z
    obs = true_z + rng.normal(0.0, np.sqrt(var))
    est = fit_buried_depth(X[m], Y[m], obs[m], var[m], 0.0, 0.0, h, [661.7])
    assert est.depth_m is None
    assert est.depth_lo_m is None
    assert est.depth_hi_m is None
    assert est.depth_method == NOT_ESTIMATED_SURFACE


@pytest.mark.parametrize("radius_m", [1.5, 4.5])
def test_extended_surface_disk_returns_unconstrained(radius_m):
    """Extended surface sources (like the 4.5 m Cs-137 patches) must return null depth."""
    rng = np.random.default_rng(20)
    xs = np.arange(-7, 8, 1.0)
    X, Y = np.meshgrid(xs, xs)
    m = np.hypot(X, Y) <= 6.5
    h = 1.05
    true_z = 4000.0 * _uniform_disk(X, Y, 0.2, -0.1, radius_m, h)
    var = 2.0 ** 2 + (6.0 / 180.0) * true_z
    obs = true_z + rng.normal(0.0, np.sqrt(var))
    est = fit_buried_depth(X[m], Y[m], obs[m], var[m], 0.0, 0.0, h, [661.7])
    assert est.depth_m is None
    assert est.depth_method == NOT_ESTIMATED_EXTENDED


@pytest.mark.parametrize("lines,d_true,peak_cps", [
    ([661.7], 0.10, 1500.0),
    ([661.7], 0.20, 1500.0),
    ([661.7], 0.35, 1000.0),
    ([1173.2, 1332.5], 0.20, 600.0),
    ([316.5], 0.15, 1200.0),
    ([122.1], 0.10, 1200.0),
])
def test_buried_point_source_depth_recovery(lines, d_true, peak_cps):
    """Buried point sources across all 4 nuclides recover true depth within profile-likelihood CI."""
    rng = np.random.default_rng(100 + int(lines[0]))
    xs = np.arange(-7, 8, 1.0)
    X, Y = np.meshgrid(xs, xs)
    m = np.hypot(X, Y) <= 6.5
    h = 1.05
    mus = np.array([soil_mu_m(e, 1.6) for e in lines])
    wts = np.ones(len(lines))
    r2 = (X - 0.3) ** 2 + (Y + 0.2) ** 2
    true_z = peak_cps * buried_point_profile(r2, d_true, h, mus, wts)
    var = 2.0 ** 2 + (6.0 / 180.0) * np.maximum(true_z, 0.0)
    obs = true_z + rng.normal(0.0, np.sqrt(var))
    est = fit_buried_depth(X[m], Y[m], obs[m], var[m], 0.0, 0.0, h, lines)
    assert est.depth_m is not None
    assert est.depth_method == DEPTH_METHOD
    assert est.depth_lo_m < est.depth_m < est.depth_hi_m
    assert est.depth_lo_m <= d_true <= est.depth_hi_m
    assert abs(est.depth_m - d_true) < 0.04


def test_end_to_end_buried_vs_surface_and_extended_hotspots(tmp_path):
    """Full L3 -> find_hotspots -> hotspots.geojson distinguishes buried, surface, extended,
    and edge-clipped hotspots with realistic soil-scatter buildup in the spectrum."""
    rng = np.random.default_rng(77)
    n = 36
    h = 1.05
    yy, xx = np.mgrid[:n, :n].astype(float)
    lam = np.broadcast_to(_background(), (n, n, 1024)).copy()
    h10 = np.full((n, n), 1e-7)

    # 1. Buried Cs-137 at (9, 9), depth = 0.20 m, with soil-scattered Compton continuum
    d_bur = 0.20
    mu_cs = soil_mu_m(661.7, 1.6)
    H = d_bur + h
    r2_b = (yy - 9.3) ** 2 + (xx - 8.8) ** 2
    R_b = np.sqrt(r2_b + H * H)
    tau_b = mu_cs * d_bur * R_b / H
    tau0 = mu_cs * d_bur
    w_peak = np.exp(-(tau_b - tau0)) * (H * H) / (r2_b + H * H)
    B_b = soil_dose_buildup(661.7, tau_b)
    B0 = float(soil_dose_buildup(661.7, tau0))
    w_dose = (B_b / B0) * w_peak
    compton_unit = np.convolve(np.where(E < 477, 1.0 / 300.0, 0.0), np.ones(9) / 9, mode="same")
    # Unscattered photopeak scales with w_peak; scattered continuum includes (B - 1) soil scatter
    lam += w_peak[..., None] * _gauss(661.7, 250_000)[None, None, :]
    lam += (w_peak * B_b)[..., None] * (250_000 * compton_unit)[None, None, :]
    h10 += 15e-6 * w_dose

    # 2. Surface Co-60 at (9, 26), d = 0.00 m
    r2_s = (yy - 9.0) ** 2 + (xx - 26.0) ** 2
    w_surf = (h * h) / (r2_s + h * h)
    co_spec = (_gauss(1173.2, 60_000) + _gauss(1332.5, 60_000)
               + np.convolve(np.where(E < 1118, 60_000 / 250.0, 0.0), np.ones(9) / 9, mode="same"))
    lam += w_surf[..., None] * co_spec[None, None, :]
    h10 += 20e-6 * w_surf

    # 3. Extended surface Cs-137 disk at (26, 20), R = 3.0 m, d = 0.00 m
    w_disk = _uniform_disk(xx, yy, 20.0, 26.0, 3.0, h)
    lam += w_disk[..., None] * (_gauss(661.7, 200_000) + 200_000 * compton_unit)[None, None, :]
    h10 += 10e-6 * w_disk

    # 4. Edge-clipped buried Cs-137 right on west boundary (26, 0)
    r2_e = (yy - 26.0) ** 2 + (xx - 0.0) ** 2
    w_edge = buried_point_profile(r2_e, 0.20, h, np.array([mu_cs]), np.array([1.0]))
    lam += w_edge[..., None] * _gauss(661.7, 200_000)[None, None, :]
    h10 += 12e-6 * w_edge

    grid = Grid(xs=458000.0 + np.arange(n, dtype=float),
                ys=5549000.0 + np.arange(n, dtype=float), dx=1.0, dy=1.0)
    survey = Survey(grid=grid, h10=h10, spectra=rng.poisson(lam).astype(np.float32),
                    e_lo=3.0 * np.arange(1024), detector_height_m=h)
    cfg = Config(name="depth_e2e", input=tmp_path / "in.csv", out_dir=tmp_path / "out",
                 hotspot_min_separation_m=5.0)
    verdicts = {
        "Cs-137": {"present": True},
        "Co-60": {"present": True},
        "Co-57": {"present": False},
        "Ir-192": {"present": False},
    }
    l3 = run_l3(survey, cfg, verdicts)
    hs = find_hotspots(survey, l3, cfg)
    gj_path = tmp_path / "out" / "hotspots.geojson"
    write_hotspots_geojson(hs, gj_path)
    feats = json.loads(gj_path.read_text())["features"]
    assert len(feats) == 4

    def near_props(iy, ix):
        e, nn = grid.xs[ix], grid.ys[iy]
        return min(feats, key=lambda f: (f["properties"]["e"] - e) ** 2 + (f["properties"]["n"] - nn) ** 2)["properties"]

    p_bur = near_props(9, 9)
    assert p_bur["nuclide"] == "Cs-137"
    assert p_bur["depth_method"] == DEPTH_METHOD
    assert p_bur["depth_m"] == pytest.approx(0.20, abs=0.04)
    assert p_bur["depth_lo_m"] <= 0.20 <= p_bur["depth_hi_m"]

    p_surf = near_props(9, 26)
    assert p_surf["nuclide"] == "Co-60"
    assert p_surf["depth_m"] is None and p_surf["depth_method"] == NOT_ESTIMATED_SURFACE

    p_disk = near_props(26, 20)
    assert p_disk["nuclide"] == "Cs-137"
    assert p_disk["depth_m"] is None and p_disk["depth_method"] == NOT_ESTIMATED_EXTENDED

    p_edge = near_props(26, 0)
    assert p_edge["depth_m"] is None and p_edge["depth_method"] == NOT_ESTIMATED_EDGE


def test_depth_rejection_reasons_unknown_and_low_snr(tmp_path):
    """Unknown nuclide and low-SNR / tiny patches populate explicit not_estimated:<reason>."""
    # Too few cells -> low_snr
    est_small = fit_buried_depth(
        np.zeros(5), np.zeros(5), np.ones(5), np.ones(5), 0.0, 0.0, 1.05, [661.7]
    )
    assert est_small.depth_m is None and est_small.depth_method == NOT_ESTIMATED_LOW_SNR

    # Unknown nuclide via estimate_hotspot_depths -> unknown_nuclide
    n = 11
    grid = Grid(xs=np.arange(n, dtype=float), ys=np.arange(n, dtype=float), dx=1.0, dy=1.0)
    survey = Survey(grid=grid, h10=np.full((n, n), 1e-6),
                    spectra=np.zeros((n, n, 1024), dtype=np.float32),
                    e_lo=3.0 * np.arange(1024), detector_height_m=1.05)
    cfg = Config(name="t", input=tmp_path / "in.csv", out_dir=tmp_path / "out")
    hs = [{"id": 1, "nuclide": "unknown", "e": 5.0, "n": 5.0, "radius_m": 2.0}]
    ests = estimate_hotspot_depths(survey, {}, hs, cfg)
    assert ests[0].depth_m is None and ests[0].depth_method == NOT_ESTIMATED_UNKNOWN


def test_load_survey_reads_detector_height(tmp_path):
    """load_survey populates Survey.detector_height_m from the CSV Z column."""
    p = tmp_path / "s.csv"
    hdr = "X,Y,Z,H10," + ",".join(f"ch_{k}" for k in range(1024))
    zeros = ",".join(["0"] * 1024)
    rows = [hdr, f"458000,5549000,1.25,1e-7,{zeros}", f"458001,5549000,1.25,1e-7,{zeros}"]
    p.write_text("\n".join(rows))
    s = load_survey(p)
    assert s.detector_height_m == pytest.approx(1.25)
