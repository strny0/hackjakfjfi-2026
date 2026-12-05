"""Photopeak windows, stripping and the spatial presence test (the Level 2/3 method).

Same method as the manual notebook (`task4-manual-levels1-3/task4_analysis.ipynb`), where
every choice is derived and checked step by step:

1. **Windows.** A line at energy E gets the window mu +- `peak_k_sigma` sigma, with
   sigma = FWHM(E) / 2.3548 and FWHM(E) = `fwhm_rel_662` * 662 * (E / 662)^`fwhm_power`.
   Lines of one nuclide whose windows overlap are merged into one window (Ir-192
   296/308.5/316.5, Co-57 122.1/136.5): NaI cannot separate them anyway.
2. **Net counts.** Window total minus a linear continuum from two side bands (gap
   `side_gap_sigma`, width `side_width_sigma`, both in sigma of the outer lines); variance
   q * N per channel, where q is the count quantum of the data (the hackathon spectra are
   all multiples of 6, so Var = 6 N).
3. **Natural background.** Natural lines inside a window or its side bands add the same
   constant everywhere; the median net of the cleanest points (lowest `bg_percentile` % of
   H*(10)) is subtracted. The cold half is not used: a strong source is still above the
   detection limit in much of it. The median has its own error, var = (pi/2) sigma^2 / n_ref,
   which shifts *every* point the same way: it is added to each point's variance and, being
   fully correlated, enters a sum of n points n^2 times (not n times).
4. **Stripping.** Nuclides are processed from the highest energy down (Compton scatter
   only moves counts down). A window of nuclide T loses alpha * net_P of every nuclide P
   already found present. alpha is the least-squares ratio of the *fast spatial parts*
   (value minus a `strip_highpass_m` median) over the `strip_pure_n` brightest points of P:
   a near source changes quickly in space (1/r^2 from detector height), the field of far
   sources slowly, so another source's slow field does not enter the ratio.
5. **Verdict.** z of the 3x3-summed stripped net (sum / sqrt(sum var)); a nuclide is
   present when, at one grid point, every one of its windows has z > `significance_sigma`
   (5; the Bonferroni limit for ~10^4 points at 5 % is ~4.4).
"""
from __future__ import annotations

from dataclasses import dataclass, field
import math

import numpy as np
from scipy import ndimage as ndi

from .config import Config
from .io import Survey
from .spectra import count_quantum, fwhm_kev

FWHM_PER_SIGMA = 2.0 * math.sqrt(2.0 * math.log(2.0))  # 2.3548


def sigma_kev(e_kev: float, cfg: Config) -> float:
    """Gaussian sigma of the NaI photopeak at e_kev."""
    return fwhm_kev(e_kev, cfg.fwhm_rel_662, cfg.fwhm_power) / FWHM_PER_SIGMA


def group_windows(lines: list[float], cfg: Config) -> list[list[float]]:
    """Group a nuclide's lines into windows: lines whose mu +- k sigma windows overlap share one."""
    k = cfg.peak_k_sigma
    groups: list[list[float]] = []
    for e in sorted(float(v) for v in lines):
        if groups and e - k * sigma_kev(e, cfg) < groups[-1][-1] + k * sigma_kev(groups[-1][-1], cfg):
            groups[-1].append(e)
        else:
            groups.append([e])
    return groups


def nuclide_windows(cfg: Config) -> dict[str, list[list[float]]]:
    return {name: group_windows(lines, cfg) for name, lines in cfg.nuclides.items()}


@dataclass(frozen=True)
class WindowBands:
    """Channel masks of a window and its side bands, plus their energy limits [keV]."""
    peak: np.ndarray
    lo: np.ndarray
    hi: np.ndarray
    peak_kev: tuple[float, float]
    lo_kev: tuple[float, float]
    hi_kev: tuple[float, float]


def window_bands(energies: list[float], e_mid: np.ndarray, cfg: Config) -> WindowBands:
    """Window around a group of lines and its two side bands."""
    lo_e, hi_e = min(energies), max(energies)
    s_lo, s_hi = sigma_kev(lo_e, cfg), sigma_kev(hi_e, cfg)
    w_lo, w_hi = lo_e - cfg.peak_k_sigma * s_lo, hi_e + cfg.peak_k_sigma * s_hi
    b_lo = (w_lo - (cfg.side_gap_sigma + cfg.side_width_sigma) * s_lo, w_lo - cfg.side_gap_sigma * s_lo)
    b_hi = (w_hi + cfg.side_gap_sigma * s_hi, w_hi + (cfg.side_gap_sigma + cfg.side_width_sigma) * s_hi)

    def sel(a: float, b: float) -> np.ndarray:
        return (e_mid >= a) & (e_mid < b)

    return WindowBands(sel(w_lo, w_hi), sel(*b_lo), sel(*b_hi), (w_lo, w_hi), b_lo, b_hi)


def net_window(spec: np.ndarray, var: np.ndarray, energies: list[float], e_mid: np.ndarray,
               cfg: Config) -> tuple[np.ndarray, np.ndarray]:
    """Net counts and their variance; vectorised over leading axes (channels last)."""
    wb = window_bands(energies, e_mid, cfg)
    n_pk, n_lo, n_hi = wb.peak.sum(), wb.lo.sum(), wb.hi.sum()
    if not (n_pk and n_lo and n_hi):
        raise ValueError(f"window for {energies} keV has no channels in the peak or a side band")
    gross = spec[..., wb.peak].sum(-1)
    cont = n_pk / 2 * (spec[..., wb.lo].sum(-1) / n_lo + spec[..., wb.hi].sum(-1) / n_hi)
    v = var[..., wb.peak].sum(-1) + (n_pk / 2) ** 2 * (var[..., wb.lo].sum(-1) / n_lo ** 2
                                                      + var[..., wb.hi].sum(-1) / n_hi ** 2)
    return gross - cont, v


def net_weights(energies: list[float], e_mid: np.ndarray, cfg: Config) -> np.ndarray:
    """Per-channel weights w with net = spectrum @ w (the net is linear in the spectrum)."""
    wb = window_bands(energies, e_mid, cfg)
    n_pk = wb.peak.sum()
    return (wb.peak.astype(float) - n_pk / 2 * (wb.lo / wb.lo.sum() + wb.hi / wb.hi.sum()))


def agg_z(net: np.ndarray, var: np.ndarray, valid: np.ndarray, cells: int = 3,
          off_var: float = 0.0) -> np.ndarray:
    """z of the `cells` x `cells` sum around every grid point (edges use what is there).

    `var` is the per-point variance including `off_var`, the variance of an offset common to all
    points (the background-reference median): in a sum of n points it counts n^2 times, so
    (n^2 - n) * off_var is added on top of the summed per-point variances.
    """
    kern = np.ones((cells, cells))
    sn = ndi.convolve(np.where(valid, net, 0.0), kern, mode="constant")
    n = ndi.convolve(valid.astype(float), kern, mode="constant")
    sv = ndi.convolve(np.where(valid, var, 0.0), kern, mode="constant") + (n * n - n) * off_var
    with np.errstate(invalid="ignore", divide="ignore"):
        z = sn / np.sqrt(sv)
    return np.where(valid & (sv > 0), z, np.nan)


def highpass(a: np.ndarray, valid: np.ndarray, size: int) -> np.ndarray:
    """Fast spatial part: value minus the `size` x `size` median (missing cells filled with the median)."""
    fill = float(np.median(a[valid])) if valid.any() else 0.0
    g = np.where(valid, a, fill)
    return g - ndi.median_filter(g, size, mode="nearest")


@dataclass
class WindowAnalysis:
    """Everything Level 2 and Level 3 need, computed once."""
    windows: dict[str, list[list[float]]]
    valid: np.ndarray            # (ny, nx)
    hot: np.ndarray              # H10 >= P(hot_percentile)
    cold: np.ndarray             # H10 <= P(cold_percentile)
    bg_ref: np.ndarray           # H10 <= P(bg_percentile): natural-background reference
    quantum: float
    win_net: dict = field(default_factory=dict)    # (nuc, k) -> net counts, bg median removed
    win_var: dict = field(default_factory=dict)   # per point, includes the reference offset variance
    win_off: dict = field(default_factory=dict)   # (nuc, k) -> variance of the common reference offset
    strip_off: dict = field(default_factory=dict)
    nuc_off: dict = field(default_factory=dict)
    strip_net: dict = field(default_factory=dict)  # (nuc, k) -> after stripping present nuclides
    strip_var: dict = field(default_factory=dict)
    alpha: dict = field(default_factory=dict)      # (nuc, k, stronger nuclide) -> ratio
    nuc_net: dict = field(default_factory=dict)    # nuc -> sum of its stripped windows (counts)
    nuc_var: dict = field(default_factory=dict)
    verdict: dict = field(default_factory=dict)    # nuc -> {present, z, z_windows, index}
    present: list = field(default_factory=list)    # in processing order (highest energy first)


def analyse(survey: Survey, cfg: Config) -> WindowAnalysis:
    """Per-point window nets, stripping and verdicts for all candidate nuclides."""
    h10 = survey.h10
    spec = survey.spectra.astype(float)
    valid = np.isfinite(h10) & np.isfinite(spec).all(-1)
    if not valid.any():
        raise ValueError("no valid survey points")
    spec = np.where(valid[..., None], spec, 0.0)
    hv = h10[valid]
    pct = lambda p: float(np.percentile(hv, p))  # noqa: E731
    hot = valid & (h10 >= pct(cfg.hot_percentile))
    cold = valid & (h10 <= pct(cfg.cold_percentile))
    bg_ref = valid & (h10 <= pct(cfg.bg_percentile))
    quantum = count_quantum(spec[valid])
    var = quantum * spec
    e_mid = survey.e_mid
    wa = WindowAnalysis(windows=nuclide_windows(cfg), valid=valid, hot=hot, cold=cold,
                        bg_ref=bg_ref, quantum=quantum)

    for nuc, wins in wa.windows.items():
        for k, w in enumerate(wins):
            n, v = net_window(spec, var, w, e_mid, cfg)
            off = float(np.pi / 2 * np.median(v[bg_ref]) / bg_ref.sum())  # variance of the median
            wa.win_net[nuc, k] = np.where(valid, n - np.median(n[bg_ref]), np.nan)
            wa.win_var[nuc, k] = np.where(valid, v + off, np.nan)
            wa.win_off[nuc, k] = off

    hp_size = max(3, int(round(cfg.strip_highpass_m / min(survey.grid.dx, survey.grid.dy))) | 1)
    idx = np.flatnonzero(valid.ravel())
    order = sorted(wa.windows, key=lambda n: -max(max(w) for w in wa.windows[n]))
    for nuc in order:
        nw = len(wa.windows[nuc])
        for k in range(nw):
            n, v = wa.win_net[nuc, k].copy(), wa.win_var[nuc, k].copy()
            off = wa.win_off[nuc, k]
            for j in wa.present:
                pure = idx[np.argsort(wa.nuc_net[j].ravel()[idx])[-cfg.strip_pure_n:]]
                hi_ = highpass(wa.win_net[nuc, k], valid, hp_size).ravel()[pure]
                hj_ = highpass(wa.nuc_net[j], valid, hp_size).ravel()[pure]
                a = float((hi_ * hj_).sum() / (hj_ ** 2).sum())
                wa.alpha[nuc, k, j] = a
                n -= a * wa.nuc_net[j]
                v += a ** 2 * wa.nuc_var[j]
                off += a ** 2 * wa.nuc_off[j]
            wa.strip_net[nuc, k], wa.strip_var[nuc, k], wa.strip_off[nuc, k] = n, v, off
        z = np.stack([agg_z(wa.strip_net[nuc, k], wa.strip_var[nuc, k], valid, off_var=wa.strip_off[nuc, k])
                      for k in range(nw)])
        z = np.where(np.isfinite(z), z, -np.inf)   # no z (no counts, missing cell) never counts
        zmin = np.where(valid, z.min(axis=0), -np.inf)
        best = np.unravel_index(int(np.argmax(zmin)), zmin.shape)
        present = bool(zmin[best] > cfg.significance_sigma)
        forced = nuc in cfg.force
        if forced:
            present = bool(cfg.force[nuc])
        finite = lambda v: float(v) if np.isfinite(v) else 0.0  # noqa: E731
        wa.verdict[nuc] = {"present": present, "forced": forced, "z": finite(zmin[best]),
                           "z_windows": [finite(z[k][best]) for k in range(nw)],
                           "index": [int(best[0]), int(best[1])]}
        wa.nuc_net[nuc] = sum(wa.strip_net[nuc, k] for k in range(nw))
        wa.nuc_var[nuc] = sum(wa.strip_var[nuc, k] for k in range(nw))
        wa.nuc_off[nuc] = sum(wa.strip_off[nuc, k] for k in range(nw))
        if present:
            wa.present.append(nuc)
    return wa
