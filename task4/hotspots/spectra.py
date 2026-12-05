"""Spectrum helpers: NaI resolution model, count quantum, Currie detection limits."""
from __future__ import annotations

from functools import reduce

import numpy as np

CURRIE_K_95 = 1.645  # one-sided alpha = beta = 0.05 normal quantile (Currie 1968)


def count_quantum(spec: np.ndarray) -> float:
    """Common step of the count values (1 for raw Poisson counts).

    Simulated spectra may be Poisson counts scaled by an integer (the
    hackathon data are all multiples of 6), so the variance is quantum x
    counts, not counts.
    """
    v = np.asarray(spec)
    v = v[np.isfinite(v) & (v > 0)]
    if v.size == 0 or not np.all(v == np.round(v)):
        return 1.0
    return float(max(reduce(np.gcd, np.unique(v.astype(np.int64))), 1))


def fwhm_kev(e_kev: float, rel_662: float, power: float = 0.5) -> float:
    """NaI(Tl) FWHM at energy e: rel_662 * 662 * (e / 662)^power."""
    return rel_662 * 662.0 * (e_kev / 662.0) ** power


def currie_limits(sigma0_counts: float, q_eff: float = 1.0, gamma: float = 1.0,
                  live_time_s: float = 1.0, k_alpha: float = CURRIE_K_95,
                  k_beta: float = CURRIE_K_95) -> tuple[float, float]:
    """Decision threshold L_C and detection limit L_D (Currie 1968 / ISO 11929) in cps.

    For a linear net-peak estimator S_hat = w . y with null standard deviation
    `sigma0_counts` [counts] and signal variance `Var(S_hat | S) = sigma0^2 + q_eff * gamma * S`
    (where `q_eff` is the effective count quantum per averaged measurement, e.g. `q` for a
    single cell or `q / n_hot` for an `n_hot`-cell mean, and `gamma = sum(w_i^2 * g_i)` for
    a unit-area peak template `g`):

        L_C = k_alpha * sigma0
        L_D = L_C + 0.5 * k_beta^2 * c + k_beta * sqrt(sigma0^2 + c * L_C + 0.25 * k_beta^2 * c^2)

    with `c = q_eff * gamma`. When `k_alpha = k_beta = k`, this reduces identically to
    `L_D = k^2 * q_eff * gamma + 2 * k * sigma0` (Currie 1968: `2.71 + 3.29 * sigma0` for
    `k = 1.645, q_eff = 1, gamma = 1`). Returns `(L_C / live_time_s, L_D / live_time_s)`.
    """
    s0 = max(float(sigma0_counts), 0.0)
    c = max(float(q_eff) * float(gamma), 0.0)
    ka, kb = max(float(k_alpha), 0.0), max(float(k_beta), 0.0)
    lt = float(live_time_s)
    if lt <= 0.0:
        raise ValueError(f"live_time_s must be positive, got {live_time_s!r}")
    lc = ka * s0
    ld = lc + 0.5 * (kb**2) * c + kb * float(np.sqrt(s0**2 + c * lc + 0.25 * (kb**2) * (c**2)))
    return lc / lt, ld / lt
