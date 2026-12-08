"""Unit checks of the Level 2 helper modules split out of analysis/nuclides.py."""
import numpy as np
import pytest

from hotspots.analysis.detection_limits import l3_map_lines, nominal_peak_to_total
from hotspots.analysis.injection import _interpolate_power_amplitude, _pava_nondecreasing
from hotspots.analysis.local_scan import local_hot
from hotspots.analysis.peak_test import diff_var, hot_minus_cold
from hotspots.analysis.unmix import map_lines
from hotspots.config import Config
from hotspots.io.survey import Grid


def _cfg(tmp_path):
    return Config(name="t", input=tmp_path / "in.csv", out_dir=tmp_path / "out")


def test_pava_pools_violators():
    np.testing.assert_allclose(_pava_nondecreasing(np.array([0.0, 0.5, 0.3, 1.0])), [0.0, 0.4, 0.4, 1.0])


def test_power_amplitude_interpolates_in_log_and_handles_edges():
    s = np.array([1.0, 4.0])
    assert _interpolate_power_amplitude(s, np.array([0.0, 1.0]), 0.5) == pytest.approx(2.0)
    assert _interpolate_power_amplitude(s, np.array([0.96, 1.0]), 0.95) == 1.0
    assert _interpolate_power_amplitude(s, np.array([0.1, 0.2]), 0.95) is None
    assert _interpolate_power_amplitude(np.array([]), np.array([]), 0.5) is None


def test_l3_map_lines_match_unmix(tmp_path):
    cfg = _cfg(tmp_path)
    for name in cfg.nuclides:
        assert l3_map_lines(name, cfg) == [float(e) for e in map_lines(name, cfg)], name


def test_peak_to_total_is_bounded(tmp_path):
    cfg = _cfg(tmp_path)
    for name in cfg.nuclides:
        assert 1e-3 <= nominal_peak_to_total(name, l3_map_lines(name, cfg), cfg) <= 0.75


def test_hot_minus_cold_and_variance_floor():
    spec = np.zeros((2, 2, 3))
    spec[0, 0] = [6.0, 12.0, 0.0]
    hot = np.array([[True, False], [False, False]])
    d, v = hot_minus_cold(spec, hot, ~hot, quantum=6.0)
    np.testing.assert_allclose(d, [6.0, 12.0, 0.0])
    # an empty channel still carries the variance of one event in each set
    np.testing.assert_allclose(v[2], 6.0 * 6.0 * (1 + 1 / 9))
    np.testing.assert_allclose(v, diff_var(spec[hot].sum(0), spec[~hot].sum(0), 1, 3, 6.0))


def test_local_hot_is_a_disk_around_the_snr_peak():
    n = 9
    grid = Grid(xs=np.arange(n, dtype=float), ys=np.arange(n, dtype=float), dx=1.0, dy=1.0)
    snr = np.zeros((n, n))
    snr[2, 6] = 5.0
    valid = np.ones((n, n), bool)
    loc = local_hot(snr, valid, grid, radius_m=1.0)
    assert loc.sum() == 5 and loc[2, 6] and loc[1, 6] and loc[2, 7] and not loc[1, 7]
    assert not local_hot(np.full((n, n), np.nan), valid, grid, 1.0).any()
