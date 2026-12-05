import numpy as np
import pytest

from hotspots.spectra import CURRIE_K_95, count_quantum, currie_limits, fwhm_kev


def test_fwhm_662():
    assert fwhm_kev(662, 0.07) == pytest.approx(46.34)
    assert fwhm_kev(4 * 662, 0.07) == pytest.approx(2 * 46.34)  # sqrt(E) scaling


def test_count_quantum():
    rng = np.random.default_rng(0)
    raw = rng.poisson(50, size=(10, 1024)).astype(float)
    assert count_quantum(raw) == 1.0
    assert count_quantum(6 * raw) == 6.0
    assert count_quantum(raw + 0.5) == 1.0  # not integer counts
    assert count_quantum(np.zeros(5)) == 1.0


def test_currie_limits_identities_and_quantum_scaling():
    """Verify Currie (1968) L_C/L_D formulas, asymmetric power equation, and q-scaling."""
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
