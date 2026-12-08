import json

import numpy as np
import pytest
import rasterio

from hotspots.config import Config
from hotspots.io.survey import Grid, Survey
from hotspots.analysis.unmix import STRIP_MAX, count_quantum, map_lines, run_l3
from hotspots.analysis.spectra import fwhm_kev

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


@pytest.mark.parametrize("ir_present", [False, True])
def test_l3_absent_nuclide_writes_empty(tmp_path, ir_present):
    """No Ir-192 source: empty contours whether the verdict gate or the
    significance mask (ir_present=True) is what has to suppress them."""
    cfg = _cfg(tmp_path)
    v = dict(VERDICTS, **{"Ir-192": {"present": ir_present}})
    res = run_l3(_survey([(_cs137, CS_AT, 50000)]), cfg, v)
    for name in cfg.nuclides:
        for suffix in ("_cps.tif", "_cps_raw.tif", "_cps.geojson", "_cps.png"):
            assert (cfg.out_dir / "maps" / f"{name}{suffix}").exists()
    assert res["Ir-192"]["present"] is ir_present
    assert _features(cfg.out_dir, "Ir-192") == []
    assert set(res) == set(cfg.nuclides)


@pytest.mark.parametrize("line, area, nuclide", [(1460.8, 3000.0, "Co-60"),
                                                 (609.3, 3000.0, "Cs-137")])
def test_natural_patch_does_not_fake_hotspot(tmp_path, line, area, nuclide):
    """A natural line that is much stronger in one corner (K-40 next to Co-60 1332,
    Bi-214 609 under Cs-137) must not create a hotspot in the candidate's map."""
    cfg = _cfg(tmp_path)
    patch = np.zeros((N, N, 1024))
    patch[:4, :4] = _gauss(line, area)
    v = {n: {"present": n == nuclide} for n in cfg.nuclides}  # mask, not gate, decides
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
    v = dict(VERDICTS, **{"Ir-192": {"present": True}})  # mask, not gate, decides
    res = run_l3(_survey([(leak, CS_AT, 50000)]), cfg, v)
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


def _ir192(area):
    """Ir-192 with its weak lines under the Cs-137 window (NNDC intensities)."""
    lines = {316.5: 82.9, 468.1: 47.8, 308.5: 30.0, 296.0: 28.7,
             604.4: 8.2, 612.5: 5.3, 588.6: 4.5}
    return sum(_gauss(e, area * i / 82.9) for e, i in lines.items())


def _x400(area):
    """Hypothetical low-energy nuclide with a weak line right under Cs-137 662."""
    return _gauss(400.0, area) + _gauss(655.0, 0.05 * area)


@pytest.mark.parametrize("name, lines, fn", [("Ir-192", None, _ir192),
                                             ("X-400", [400.0, 655.0], _x400)])
def test_lower_energy_source_does_not_leak_up(tmp_path, name, lines, fn):
    """A present lower-energy nuclide with weak lines inside the Cs-137 fit
    region must not create a Cs-137 hotspot at its own location."""
    nuclides = {"Cs-137": [661.7]}
    nuclides[name] = lines or Config(name="d", input=".", out_dir=".").nuclides[name]
    cfg = _cfg(tmp_path, nuclides=nuclides)
    v = {"Cs-137": {"present": True}, name: {"present": True}}
    res = run_l3(_survey([(_cs137, CS_AT, 50000), (fn, (8, 9), 200000)]), cfg, v)
    with rasterio.open(cfg.out_dir / "maps" / "Cs-137_cps.tif") as ds:
        cs = np.flipud(ds.read(1))
    assert np.unravel_index(np.nanargmax(cs), cs.shape) == CS_AT
    assert cs[8, 9] <= cs[7, 8] + 3 * res["Cs-137"]["noise_cps"]
    assert all(k >= 0 for k in res["Cs-137"]["stripped"].values())


@pytest.mark.parametrize("co_at", [CS_AT, (4, 4)])
def test_colocated_templates_give_bounded_strip(tmp_path, co_at):
    """Cs-137 (leaking into the Ir-192 window) and Co-60 (not leaking) at the
    same or adjacent cell: the two maps are nearly collinear. The fit must stay
    finite, non-negative and capped."""
    cfg = _cfg(tmp_path)
    hump = np.exp(-0.5 * ((E - 330) / 25) ** 2)
    cs = lambda a: _cs137(a) + 0.03 * a * hump  # noqa: E731
    v = dict(VERDICTS, **{"Co-60": {"present": True}})
    res = run_l3(_survey([(cs, CS_AT, 50000), (_co60, co_at, 50000)], seed=1), cfg, v)
    # the leaking Cs-137 is stripped; the collinear, non-leaking Co-60 drops out of the joint fit
    assert "Cs-137" in res["Ir-192"]["stripped"]
    for name, r in res.items():
        assert np.isfinite(r["max_cps"]) and r["max_cps"] >= 0
        for k in r["stripped"].values():
            assert np.isfinite(k) and 0 <= k <= STRIP_MAX
    assert _features(cfg.out_dir, "Ir-192") == []


def test_l3_high_dynamic_range_adds_low_contours(tmp_path):
    """A 300 uSv/h Cs-137 source (>20x stronger than a secondary Cs-137 source)
    must still include the secondary hotspot in Cs-137_cps.geojson via added
    low-fraction contour levels, while writing the propagated error raster."""
    cfg = _cfg(tmp_path)
    rng = np.random.default_rng(11)
    n = 20
    yy, xx = np.mgrid[:n, :n].astype(float)
    lam = np.broadcast_to(_background(), (n, n, 1024)).copy()
    h10 = np.full((n, n), 1e-7)
    for (iy, ix), area in (((4, 4), 250_000), ((15, 15), 10_000)):
        w = 1.2**2 / ((yy - iy) ** 2 + (xx - ix) ** 2 + 1.2**2)
        lam += w[..., None] * _cs137(area)[None, None, :]
        h10 += 1e-5 * w
    grid = Grid(xs=458000.0 + np.arange(n, dtype=float),
                ys=5549000.0 + np.arange(n, dtype=float), dx=1.0, dy=1.0)
    survey = Survey(grid=grid, h10=h10, spectra=rng.poisson(lam).astype(np.float32),
                    e_lo=3.0 * np.arange(1024))
    res = run_l3(survey, cfg, VERDICTS)
    levels = res["Cs-137"]["levels_cps"]
    assert len(levels) > 4
    assert min(levels) < 0.10 * res["Cs-137"]["max_cps"]
    feats = _features(cfg.out_dir, "Cs-137")
    assert any(f["geometry"]["type"] == "MultiPolygon" and len(f["geometry"]["coordinates"]) >= 2
               for f in feats)
    err_tif = cfg.out_dir / "maps" / "Cs-137_err.tif"
    assert err_tif.exists()
    with rasterio.open(err_tif) as ds:
        err = ds.read(1)
    assert np.all(np.isfinite(err)) and np.all(err > 0)


def test_low_energy_excess_map_and_cs137_correlation(tmp_path):
    """100-150 keV excess correlates strongly with Cs-137 when only Cs-137 scatter is
    present, and drops sharply when a separate Co-57 source is placed elsewhere."""
    from hotspots.analysis.unmix import append_low_energy_report, map_low_energy_excess

    def _run_case(sub, with_co57: bool):
        cfg = Config(name="t", input=tmp_path / "in.csv", out_dir=tmp_path / sub)
        n = 20
        yy, xx = np.mgrid[:n, :n].astype(float)
        rng = np.random.default_rng(19)
        lam = np.broadcast_to(_background(), (n, n, 1024)).copy()
        cs_w = np.exp(-((yy - 6) ** 2 + (xx - 6) ** 2) / (2 * 2.5**2))
        # Cs-137 peak + low-energy scatter hump in 100-150 keV tracking Cs-137
        cs_spec = _cs137(80_000) + 1500 * np.exp(-0.5 * ((E - 125.0) / 30.0) ** 2)
        lam += cs_w[..., None] * cs_spec[None, None, :]
        if with_co57:
            co_w = np.exp(-((yy - 15) ** 2 + (xx - 15) ** 2) / (2 * 2.0**2))
            lam += co_w[..., None] * _gauss(122.1, 40_000)[None, None, :]
        h10 = 1e-7 * (1.0 + 50.0 * cs_w)
        grid = Grid(xs=458000.0 + np.arange(n, dtype=float),
                    ys=5549000.0 + np.arange(n, dtype=float), dx=1.0, dy=1.0)
        survey = Survey(grid=grid, h10=h10, spectra=rng.poisson(lam).astype(np.float32),
                        e_lo=3.0 * np.arange(1024))
        verdicts = {"Cs-137": {"present": True}, "Co-60": {"present": False},
                    "Co-57": {"present": with_co57}, "Ir-192": {"present": False}}
        l3 = run_l3(survey, cfg, verdicts)
        (cfg.out_dir / "nuclides.md").write_text("# L2\n", encoding="utf-8")
        diag = map_low_energy_excess(survey, l3, cfg)
        append_low_energy_report(cfg.out_dir, diag)
        assert (cfg.out_dir / "maps" / "excess_100_150_kev_cps.tif").exists()
        md = (cfg.out_dir / "nuclides.md").read_text(encoding="utf-8")
        assert "Low-energy (100–150 keV) scatter check" in md
        assert "Pearson r" in md
        return diag

    d_scatter = _run_case("scatter_only", with_co57=False)
    assert d_scatter["pearson_r"] > 0.98 and d_scatter["r_squared"] > 0.95
    assert d_scatter["peak_distance_m"] <= 1.5

    d_co57 = _run_case("with_co57", with_co57=True)
    assert d_co57["pearson_r"] < 0.70
    assert d_co57["peak_distance_m"] > 8.0


def test_cold_median_offset_error_added_to_err_map(tmp_path):
    """The subtracted cold-area median is a common offset: its variance adds to every cell's
    smoothed variance (in quadrature on err), not per cell before smoothing."""
    from hotspots.analysis.unmix import _write_maps
    n = 12
    grid = Grid(xs=np.arange(n, dtype=float), ys=np.arange(n, dtype=float), dx=1.0, dy=1.0)
    cfg = Config(name="t", input=tmp_path / "in.csv", out_dir=tmp_path / "out")
    net = np.zeros((n, n))
    var = np.full((n, n), 4.0)
    cold = np.ones((n, n), bool)
    errs = []
    for off, sub in ((0.0, "a"), (0.5, "b")):
        out = tmp_path / sub
        out.mkdir()
        _write_maps("Cs-137", net, var, grid, cfg, out, cold, False, off)
        with rasterio.open(out / "Cs-137_err.tif") as ds:
            errs.append(ds.read(1))
    np.testing.assert_allclose(errs[1] ** 2, errs[0] ** 2 + 0.5, rtol=1e-5)


def test_co60_lines_fitted_jointly():
    """Each Co-60 line lies inside the other's fit region: fitted one by one, a unit
    area in both lines read ~2.35 (each fit takes part of the other line); fitted
    jointly the map reads 2, and a lone line reads 1."""
    from hotspots.analysis.unmix import line_net
    cfg = Config(name="t", input="in.csv", out_dir="o")
    both = _gauss(1173.2, 1.0) + _gauss(1332.5, 1.0)
    assert line_net(both, "Co-60", cfg) == pytest.approx(2.0, rel=0.02)
    assert line_net(_gauss(1173.2, 1.0), "Co-60", cfg) == pytest.approx(1.0, rel=0.02)
    assert line_net(_gauss(1332.5, 1.0), "Co-60", cfg) == pytest.approx(1.0, rel=0.02)
    # a resolved natural line in the region (K-40 1461 next to 1332) is not read as Co-60
    assert abs(line_net(_gauss(1460.8, 1.0), "Co-60", cfg)) < 0.02


def test_energy_calibration_moves_the_filter():
    """With the peak at 667 keV (+5.3 keV, as in the hackathon data) a filter at
    661.7 keV loses area; the calibrated filter recovers it."""
    from hotspots.analysis.unmix import line_net
    cfg = Config(name="t", input="in.csv", out_dir="o", fwhm_rel_662=0.068)
    peak = _gauss(667.0, 1.0, rel=0.068)
    assert line_net(peak, "Cs-137", cfg, ((661.7, 5.3),)) == pytest.approx(1.0, rel=0.01)
    assert line_net(peak, "Cs-137", cfg) < 0.99


def test_weak_source_not_mapped_on_cs_leak(tmp_path):
    """A strong Cs-137 source leaks a scatter hump into the Co-57 122 keV region; a
    weak real Co-57 source sits elsewhere. The leak must be stripped (it is fitted
    cell by cell over the Cs-137 footprint), so the Co-57 map peaks on the real
    source, not on the Cs-137 hotspot."""
    cfg = _cfg(tmp_path)
    # scatter hump 2.3x the detector FWHM: too broad for a photopeak, too narrow for the
    # quadratic continuum; unstripped it reads ~23 cps at the Cs spot against 15 cps of Co-57
    hump = np.exp(-0.5 * ((E - 120) / 20) ** 2)
    cs = lambda a: _cs137(a) + 0.02 * a * hump  # noqa: E731
    co57 = lambda a: _gauss(122.1, a) + _gauss(136.5, 0.125 * a)  # noqa: E731
    v = dict(VERDICTS, **{"Co-57": {"present": True}})
    res = run_l3(_survey([(cs, CS_AT, 200000), (co57, (9, 9), 6000)], seed=2), cfg, v)
    assert "Cs-137" in res["Co-57"]["stripped"]
    with rasterio.open(cfg.out_dir / "maps" / "Co-57_cps.tif") as ds:
        co = np.flipud(ds.read(1))
    assert np.unravel_index(np.nanargmax(co), co.shape) == (9, 9)
    assert co[CS_AT] < 0.25 * co[9, 9]
