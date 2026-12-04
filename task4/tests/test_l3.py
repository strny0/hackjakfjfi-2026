import json

import numpy as np
import pytest
import rasterio

from hotspots.config import Config
from hotspots.io import Grid, Survey
from hotspots.l3_unmix import count_quantum, map_lines, run_l3
from hotspots.spectra import fwhm_kev

E = 3.0 * np.arange(1024) + 1.5
N = 12
CS_AT = (4, 3)


def _cfg(tmp_path, **kw):
    return Config(name="t", input=tmp_path / "in.csv", out_dir=tmp_path / "out", **kw)


def _gauss(e0, area, rel=0.07):
    s = fwhm_kev(e0, rel) / 2.355
    return area * 3.0 * np.exp(-0.5 * ((E - e0) / s) ** 2) / (s * np.sqrt(2 * np.pi))


def _background(bi=300.0, k40=400.0):
    """Falling continuum plus natural Bi-214 609 and K-40 1461 (expected counts)."""
    return (150 * np.exp(-E / 350) + 15 * np.exp(-E / 1500)
            + _gauss(609.3, bi) + _gauss(1460.8, k40))


def _cs137(area, hump=0.0):
    """Cs-137 photopeak, Compton continuum to the 477 keV edge, optional broad
    scattered hump centred under the Ir-192 316 keV window."""
    compton = np.convolve(np.where(E < 477, area / 300, 0.0), np.ones(9) / 9, mode="same")
    bump = hump * area / 300 * np.exp(-0.5 * ((E - 330) / 25) ** 2)
    return _gauss(661.7, area) + compton + bump


def _co60(area):
    plateau = np.convolve(np.where(E < 1118, area / 250, 0.0), np.ones(9) / 9, mode="same")
    return _gauss(1173.2, area) + _gauss(1332.5, area) + plateau


def _survey(sources, seed=3, natural=None):
    """sources: list of (spectrum_fn(area), (iy, ix), peak_area) with 1/(r^2+h^2) falloff.
    natural: optional (ny, nx) map of extra natural-line spectra added per cell."""
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[:N, :N].astype(float)
    lam = np.broadcast_to(_background(), (N, N, 1024)).copy()
    if natural is not None:
        lam += natural
    h10 = np.full((N, N), 1e-7)
    for fn, (iy, ix), area in sources:
        w = 1.05**2 / ((yy - iy) ** 2 + (xx - ix) ** 2 + 1.05**2)
        lam += w[..., None] * fn(area)[None, None, :]
        h10 += 1e-5 * w
    grid = Grid(xs=458000.0 + 2 * np.arange(N), ys=5549000.0 + 2 * np.arange(N), dx=2.0, dy=2.0)
    return Survey(grid=grid, h10=h10, spectra=rng.poisson(lam).astype(np.float32),
                  e_lo=3.0 * np.arange(1024))


VERDICTS = {"Cs-137": {"present": True}, "Co-60": {"present": False},
            "Co-57": {"present": False}, "Ir-192": {"present": False}}


def _features(out, name):
    gj = json.loads((out / "maps" / f"{name}_cps.geojson").read_text())
    assert gj["type"] == "FeatureCollection"
    return gj["features"]


def test_l3_hotspot_position(tmp_path):
    cfg = _cfg(tmp_path)
    res = run_l3(_survey([(_cs137, CS_AT, 50000)]), cfg, VERDICTS)
    with rasterio.open(cfg.out_dir / "maps" / "Cs-137_cps.tif") as ds:
        arr = np.flipud(ds.read(1))  # row 0 = south, like the grid
    assert np.unravel_index(np.nanargmax(arr), arr.shape) == CS_AT
    assert res["Cs-137"]["present"] is True
    assert res["Cs-137"]["max_cps"] == pytest.approx(np.nanmax(arr), rel=1e-5)
    feats = _features(cfg.out_dir, "Cs-137")
    assert len(feats) == 4 and all(f["properties"]["level_cps"] > 0 for f in feats)
    assert [f["properties"]["level_cps"] for f in feats] == pytest.approx(res["Cs-137"]["levels_cps"])
    lon, lat = feats[0]["geometry"]["coordinates"][0][0][0]
    assert 10 < lon < 20 and 45 < lat < 55  # WGS84, not EPSG:3045


def test_l3_absent_nuclide_writes_empty(tmp_path):
    cfg = _cfg(tmp_path)
    res = run_l3(_survey([(_cs137, CS_AT, 50000)]), cfg, VERDICTS)
    for name in cfg.nuclides:
        for suffix in ("_cps.tif", "_cps_raw.tif", "_cps.geojson", "_cps.png"):
            assert (cfg.out_dir / "maps" / f"{name}{suffix}").exists()
    assert res["Ir-192"]["present"] is False
    feats = _features(cfg.out_dir, "Ir-192")
    assert feats == [] or all(f["properties"]["level_cps"] > 0 for f in feats)
    assert set(res) == set(cfg.nuclides)


@pytest.mark.parametrize("line, area, nuclide", [(1460.8, 3000.0, "Co-60"),
                                                 (609.3, 3000.0, "Cs-137")])
def test_natural_patch_does_not_fake_hotspot(tmp_path, line, area, nuclide):
    """A natural line that is much stronger in one corner (K-40 next to Co-60 1332,
    Bi-214 609 under Cs-137) must not create a hotspot in the candidate's map."""
    cfg = _cfg(tmp_path)
    patch = np.zeros((N, N, 1024))
    patch[:4, :4] = _gauss(line, area)
    v = {n: {"present": False} for n in cfg.nuclides}
    res = run_l3(_survey([], natural=patch), cfg, v)
    assert _features(cfg.out_dir, nuclide) == []
    assert res[nuclide]["max_cps"] < 5 * res[nuclide]["noise_cps"]


def test_co60_sums_both_lines(tmp_path):
    cfg = _cfg(tmp_path)
    assert map_lines("Co-60", cfg) == [1173.2, 1332.5]
    assert map_lines("Cs-137", cfg) == [661.7]
    assert map_lines("Ir-192", cfg) == [316.5]


def test_count_quantum():
    rng = np.random.default_rng(0)
    assert count_quantum(6.0 * rng.poisson(5, (3, 3, 64))) == 6.0
    assert count_quantum(rng.poisson(5, (3, 3, 64)).astype(float)) == 1.0
    assert count_quantum(np.array([0.5, 1.5])) == 1.0


def test_compton_leak_is_stripped(tmp_path):
    """A Cs scatter hump under the Ir-192 window, narrower than the quadratic
    continuum can follow, gives a positive Ir net at the Cs spot; stripping with
    the Cs template must remove it."""
    cfg = _cfg(tmp_path)
    leak = lambda a: _cs137(a, hump=3.0)  # noqa: E731
    res = run_l3(_survey([(leak, CS_AT, 50000)]), cfg, VERDICTS)
    assert _features(cfg.out_dir, "Ir-192") == []
    # without stripping the leak is ~5 % of the Cs maximum (~65 sigma)
    assert res["Ir-192"]["max_cps"] < 0.01 * res["Cs-137"]["max_cps"]
    assert res["Ir-192"]["stripped"]["Cs-137"] != 0


def test_co60_does_not_leak_into_cs(tmp_path):
    cfg = _cfg(tmp_path)
    v = dict(VERDICTS, **{"Co-60": {"present": True}})
    res = run_l3(_survey([(_cs137, CS_AT, 50000), (_co60, (8, 9), 20000)]), cfg, v)
    with rasterio.open(cfg.out_dir / "maps" / "Co-60_cps.tif") as ds:
        co = np.flipud(ds.read(1))
    with rasterio.open(cfg.out_dir / "maps" / "Cs-137_cps.tif") as ds:
        cs = np.flipud(ds.read(1))
    assert np.unravel_index(np.nanargmax(co), co.shape) == (8, 9)
    assert np.unravel_index(np.nanargmax(cs), cs.shape) == CS_AT
    # Cs map at the Co-60 spot is just the 1/r^2 Cs tail, not a second peak
    assert cs[8, 9] <= cs[7, 8] + 3 * res["Cs-137"]["noise_cps"]
