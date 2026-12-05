import numpy as np

from hotspots.config import Config
from hotspots.hotspot_detect import find_hotspots
from hotspots.io import Grid, Survey
from hotspots.l3_unmix import run_l3
from hotspots.spectra import fwhm_kev

E = 3.0 * np.arange(1024) + 1.5


def _gauss(e0, area, rel=0.07):
    s = fwhm_kev(e0, rel) / 2.355
    return area * 3.0 * np.exp(-0.5 * ((E - e0) / s) ** 2) / (s * np.sqrt(2 * np.pi))


def _background():
    return (150 * np.exp(-E / 350) + 15 * np.exp(-E / 1500)
            + _gauss(609.3, 300.0) + _gauss(1460.8, 400.0))


def _cs137(area):
    compton = np.convolve(np.where(E < 477, area / 300, 0.0), np.ones(9) / 9, mode="same")
    return _gauss(661.7, area) + compton


def _co60(area):
    plateau = np.convolve(np.where(E < 1118, area / 250, 0.0), np.ones(9) / 9, mode="same")
    return _gauss(1173.2, area) + _gauss(1332.5, area) + plateau


def _make_survey(sources, n=24, seed=7):
    """sources: list of (spec_fn_or_None, (iy, ix), area, peak_uSv_h)."""
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[:n, :n].astype(float)
    lam = np.broadcast_to(_background(), (n, n, 1024)).copy()
    h10 = np.full((n, n), 1e-7)
    for fn, (iy, ix), area, peak_usv in sources:
        w = 1.5**2 / ((yy - iy) ** 2 + (xx - ix) ** 2 + 1.5**2)
        if fn is not None and area > 0:
            lam += w[..., None] * fn(area)[None, None, :]
        h10 += (peak_usv * 1e-6) * w
    grid = Grid(xs=458000.0 + np.arange(n, dtype=float),
                ys=5549000.0 + np.arange(n, dtype=float), dx=1.0, dy=1.0)
    return Survey(grid=grid, h10=h10, spectra=rng.poisson(lam).astype(np.float32),
                  e_lo=3.0 * np.arange(1024))


def test_weak_cs137_and_co60_on_tail_attributed_correctly(tmp_path):
    """A 300 uSv/h Cs-137 source must not erase a ~10 uSv/h (~4%) Cs-137 hotspot
    as 'unknown', its smooth 1/r^2 tail must not steal a Co-60 hotspot, and a
    pure dose hotspot with no spectral peak stays 'unknown'."""
    cfg = Config(name="t", input=tmp_path / "in.csv", out_dir=tmp_path / "out",
                 hotspot_min_separation_m=5.0)
    survey = _make_survey([
        (_cs137, (5, 5), 250_000, 300.0),    # #1 strong Cs-137
        (_co60, (5, 18), 8_000, 50.0),       # #2 Co-60 sitting on strong Cs-137 tail
        (_cs137, (18, 18), 10_000, 10.0),    # #3 weak Cs-137 (~4% of #1)
        (None, (18, 5), 0, 8.0),             # #4 dose-only hotspot -> unknown
    ])
    verdicts = {
        "Cs-137": {"present": True},
        "Co-60": {"present": True},
        "Co-57": {"present": False},
        "Ir-192": {"present": False},
    }
    l3 = run_l3(survey, cfg, verdicts)
    hs = find_hotspots(survey, l3, cfg)
    assert len(hs) == 4

    def near(iy, ix):
        e, n = survey.grid.xs[ix], survey.grid.ys[iy]
        return min(hs, key=lambda h: (h["e"] - e) ** 2 + (h["n"] - n) ** 2)

    assert near(5, 5)["nuclide"] == "Cs-137"
    assert near(5, 18)["nuclide"] == "Co-60"
    weak_cs = near(18, 18)
    assert weak_cs["nuclide"] == "Cs-137"
    assert weak_cs["net_cps"] < 0.10 * near(5, 5)["net_cps"]
    unknown = near(18, 5)
    assert unknown["nuclide"] == "unknown"
    assert unknown["net_cps"] == 0.0
