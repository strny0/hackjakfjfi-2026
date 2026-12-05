import numpy as np

from hotspots.config import Config
from hotspots.analysis.hotspots import (ANOMALY_LABEL, append_consistency_reports,
                                     find_hotspots, fit_dose_cps_relation)
from hotspots.io.survey import Grid, Survey
from hotspots.analysis.unmix import run_l3
from hotspots.analysis.spectra import fwhm_kev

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


def test_dose_vs_spectrum_consistency_flags_anomalies_and_keeps_consistent(tmp_path):
    """Consistent Cs-137 and low-energy Co-57 pass; a Co-60 source whose H*(10)/cps is far
    above the (Cs-137/background-dominated) site median is confirmed by its significant
    net Co-60 signal and not flagged; a dose spike with no nuclide signal is flagged."""
    cfg = Config(name="t", input=tmp_path / "in.csv", out_dir=tmp_path / "out",
                 hotspot_min_separation_m=5.0)
    # Background has ~25_000 counts (~139 cps at 180s) for 0.1 uSv/h -> ~7.2e-4 uSv/h/cps.
    # Consistent 10 uSv/h Cs-137 needs ~2.5e6 total counts (~1.4e4 cps);
    # low-energy Co-57 has MORE counts per uSv/h (lower H*(10)/cps) -> still consistent;
    # 50 uSv/h Co-60 with 8_000 area counts has ~100x the site H*(10)/cps, but its net Co-60
    # signal is significant there -> Co-60, spectrum_consistent=True;
    # pure dose-only 20 uSv/h anomaly has no peak -> unknown + spectrum_consistent=False.
    def _co57(area):
        return _gauss(122.1, area) + _gauss(136.5, 0.125 * area)

    survey = _make_survey([
        (_cs137, (5, 5), 1_200_000, 10.0),   # consistent Cs-137 (~1x site ratio)
        (_co57, (5, 18), 3_000_000, 5.0),    # consistent low-energy Co-57 (more cps per uSv/h)
        (_co60, (18, 18), 8_000, 50.0),      # high dose per count, confirmed Co-60
        (None, (18, 5), 0, 20.0),            # pure H*(10) anomaly with no spectrum peak
    ], seed=11)
    verdicts = {
        "Cs-137": {"present": True},
        "Co-60": {"present": True},
        "Co-57": {"present": True},
        "Ir-192": {"present": False},
    }
    l3 = run_l3(survey, cfg, verdicts)
    hs = find_hotspots(survey, l3, cfg)
    assert len(hs) == 4
    rel = fit_dose_cps_relation(survey, cfg)
    assert rel["n_cells"] == 24 * 24 and rel["median_ratio"] > 0

    def near(iy, ix):
        e, n = survey.grid.xs[ix], survey.grid.ys[iy]
        return min(hs, key=lambda h: (h["e"] - e) ** 2 + (h["n"] - n) ** 2)

    cs = near(5, 5)
    assert cs["nuclide"] == "Cs-137" and cs["spectrum_consistent"] is True
    assert cs["label"] == "Cs-137" and cs["note"]

    co57 = near(5, 18)
    assert co57["nuclide"] == "Co-57" and co57["spectrum_consistent"] is True
    assert co57["label"] == "Co-57"

    co60 = near(18, 18)
    assert co60["nuclide"] == "Co-60" and co60["net_cps"] > 0
    assert co60["h10_per_cps_ratio"] >= 10.0      # would trip the site-median gate alone
    assert co60["spectrum_consistent"] is True
    assert co60["label"] == "Co-60"
    assert "Co-60 confirmed by spectrum" in co60["note"]
    # ...but its H*(10)/cps is above what any confirmed nuclide explains -> second note
    assert co60["dose_unexplained"] is True
    assert "not explained by the spectrum" in co60["dose_note"]
    assert cs["dose_unexplained"] is False and cs["dose_note"] is None
    assert co57["dose_unexplained"] is False and co57["dose_note"] is None

    pure_anom = near(18, 5)
    assert pure_anom["nuclide"] == "unknown" and pure_anom["net_cps"] == 0.0
    assert pure_anom["spectrum_consistent"] is False
    assert pure_anom["dose_unexplained"] is True
    assert pure_anom["label"] == ANOMALY_LABEL
    assert "no significant nuclide net cps" in pure_anom["note"]

    # Documentation appended to both nuclides.md and isolines.md (and idempotent)
    (cfg.out_dir / "nuclides.md").write_text("# L2\n")
    (cfg.out_dir / "isolines.md").write_text("# L1\n")
    append_consistency_reports(cfg.out_dir, survey, hs, cfg)
    append_consistency_reports(cfg.out_dir, survey, hs, cfg)
    for fname in ("nuclides.md", "isolines.md"):
        txt = (cfg.out_dir / fname).read_text(encoding="utf-8")
        assert txt.count("## Dose-vs-spectrum consistency") == 1
        assert ANOMALY_LABEL in txt
        assert "not explained by the spectrum" in txt
        assert "**NO**" in txt
