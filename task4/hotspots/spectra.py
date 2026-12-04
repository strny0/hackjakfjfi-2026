"""Spectrum helpers: NaI resolution model, energy windows, side-band net counts."""
from __future__ import annotations

from dataclasses import dataclass
from functools import reduce

import numpy as np

from .config import Config
from .io import CH_WIDTH_KEV, N_CH

# Natural background lines (keV), used for annotation and sanity checks only.
NATURAL_LINES: dict[str, float] = {
    "Pb-212 239": 238.6,
    "Pb-214 295": 295.2,
    "Pb-214 352": 351.9,
    "Tl-208 583": 583.2,
    "Bi-214 609": 609.3,
    "Ac-228 911": 911.2,
    "Ac-228 969": 969.0,
    "Bi-214 1120": 1120.3,
    "Bi-214 1238": 1238.1,
    "K-40 1461": 1460.8,
    "Bi-214 1764": 1764.5,
    "Tl-208 2614": 2614.5,
}

E_MID = CH_WIDTH_KEV * np.arange(N_CH) + CH_WIDTH_KEV / 2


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


@dataclass(frozen=True)
class Window:
    """Energy interval [lo_kev, hi_kev)."""
    lo_kev: float
    hi_kev: float


def fwhm_kev(e_kev: float, rel_662: float) -> float:
    """NaI(Tl) FWHM at energy e, scaling as sqrt(E) from rel_662 at 662 keV."""
    return rel_662 * 662.0 * np.sqrt(e_kev / 662.0)


def peak_window(e_kev: float, cfg: Config) -> Window:
    """Photopeak window e +- k*FWHM."""
    half = cfg.window_k * fwhm_kev(e_kev, cfg.fwhm_rel_662)
    return Window(e_kev - half, e_kev + half)


def side_windows(e_kev: float, cfg: Config) -> tuple[Window, Window]:
    """Continuum windows, 1 FWHM wide each, adjacent to the peak window."""
    w = peak_window(e_kev, cfg)
    f = fwhm_kev(e_kev, cfg.fwhm_rel_662)
    return Window(w.lo_kev - f, w.lo_kev), Window(w.hi_kev, w.hi_kev + f)


def channel_slice(w: Window) -> slice:
    """Channels whose centre lies inside the window (clipped to the spectrum)."""
    lo = int(np.ceil((w.lo_kev - CH_WIDTH_KEV / 2) / CH_WIDTH_KEV))
    hi = int(np.ceil((w.hi_kev - CH_WIDTH_KEV / 2) / CH_WIDTH_KEV))
    return slice(max(lo, 0), min(max(hi, 0), N_CH))


def _n(s: slice) -> int:
    return max(s.stop - s.start, 0)


def net_counts(spec: np.ndarray, e_kev: float, cfg: Config,
               var: np.ndarray | None = None, quantum: float = 1.0
               ) -> tuple[np.ndarray, np.ndarray]:
    """Net peak counts and 1-sigma error, vectorised over leading axes.

    Continuum under the peak is a straight line through the mean per-channel
    counts of the two side windows (at their centres), summed over the peak
    channels. `var` is the per-channel variance (default: quantum x spec, i.e.
    Poisson events each recorded as `quantum` counts, see `count_quantum`);
    pass it explicitly for derived spectra such as hot-minus-cold means.
    """
    spec = np.asarray(spec, dtype=float)
    var = quantum * spec if var is None else np.asarray(var, dtype=float)
    sp = channel_slice(peak_window(e_kev, cfg))
    sl, sr = (channel_slice(w) for w in side_windows(e_kev, cfg))
    n_p, n_l, n_r = _n(sp), _n(sl), _n(sr)
    if n_p == 0 or n_l == 0 or n_r == 0:
        raise ValueError(f"windows around {e_kev} keV fall outside the spectrum")
    e_p, e_l, e_r = (E_MID[s].mean() for s in (sp, sl, sr))
    t = (e_p - e_l) / (e_r - e_l)          # interpolation weight of the right band
    a, b = n_p * (1 - t) / n_l, n_p * t / n_r  # continuum = a*L + b*R
    gross = spec[..., sp].sum(-1)
    left, right = spec[..., sl].sum(-1), spec[..., sr].sum(-1)
    net = gross - a * left - b * right
    sigma = np.sqrt(var[..., sp].sum(-1) + a**2 * var[..., sl].sum(-1)
                    + b**2 * var[..., sr].sum(-1))
    return net, sigma


FIT_HALF_FWHM = 2.5  # peak-fit region: e +- 2.5 FWHM
# Centroid freedom for the decision amplitude: allows the few-keV calibration
# offsets seen in data (Cs-137 at +5.6 keV) while keeping the look-elsewhere
# effect to ~3 nearly independent positions; controls use the same statistic.
DECISION_TOL_FWHM = 0.15
# Width factors scanned to measure the apparent peak width (x expected FWHM).
WIDTH_SCAN = np.geomspace(0.5, 4.0, 31)
ELECTRON_MASS_KEV = 511.0


def compton_features(e_kev: float) -> tuple[float, float]:
    """(backscatter peak, Compton edge) energies of a gamma line, keV."""
    back = e_kev / (1 + 2 * e_kev / ELECTRON_MASS_KEV)
    return back, e_kev - back


@dataclass(frozen=True)
class PeakFit:
    """Gaussian-plus-quadratic fit result; amp = peak area in counts."""
    amp: float
    sigma: float       # 1-sigma error of amp, inflated by sqrt(chi2_red) when > 1
    chi2_red: float
    centroid_kev: float  # position that maximises the fitted amplitude
    width_ratio: float = 1.0  # best-chi2 Gaussian width / expected FWHM at the centroid
    width_dchi2: float = 0.0  # chi2(expected width) - chi2(best width): how strongly preferred

    @property
    def z(self) -> float:
        return self.amp / self.sigma if self.sigma > 0 else 0.0


def _gauss_col(e: np.ndarray, centre: float, fwhm: float) -> np.ndarray:
    """Unit-area Gaussian sampled per 3 keV channel."""
    s = fwhm / 2.355
    return CH_WIDTH_KEV * np.exp(-0.5 * ((e - centre) / s) ** 2) / (s * np.sqrt(2 * np.pi))


def _fit_design(e_kev: float, centre_kev: float, cfg: Config, width: float = 1.0,
                others: tuple[float, ...] = ()) -> tuple[slice, np.ndarray]:
    """Fit region channels and design matrix [main gauss, other gausses, 1, x, x^2].

    `others` are further lines of the same nuclide inside the region, each a
    Gaussian of nominal width at its nominal energy with its own amplitude.
    """
    f = fwhm_kev(e_kev, cfg.fwhm_rel_662)
    sl = channel_slice(Window(e_kev - FIT_HALF_FWHM * f, e_kev + FIT_HALF_FWHM * f))
    e = E_MID[sl]
    cols = [_gauss_col(e, centre_kev, width * f)]
    cols += [_gauss_col(e, o, fwhm_kev(o, cfg.fwhm_rel_662)) for o in others]
    x = (e - e_kev) / f
    return sl, np.stack(cols + [np.ones_like(x), x, x**2], axis=1)


def resolved_neighbours(e_kev: float, lines, cfg: Config) -> tuple[float, ...]:
    """Lines in `lines` inside the fit region of e but more than 1 FWHM away from it."""
    f = fwhm_kev(e_kev, cfg.fwhm_rel_662)
    return tuple(o for o in lines if f < abs(o - e_kev) < FIT_HALF_FWHM * f + fwhm_kev(o, cfg.fwhm_rel_662))


def peak_amplitude(spec: np.ndarray, e_kev: float, cfg: Config) -> np.ndarray:
    """Least-squares Gaussian area at e on a quadratic continuum; vectorised.

    This is a fixed linear filter, blind to any continuum up to second order,
    so it is cheap enough to map over every grid point.
    """
    sl, X = _fit_design(e_kev, e_kev, cfg)
    return np.asarray(spec, dtype=float)[..., sl] @ np.linalg.pinv(X)[0]


def fit_peak(spec: np.ndarray, var: np.ndarray, e_kev: float, cfg: Config,
             others: tuple[float, ...] = ()) -> PeakFit:
    """Fit a fixed-width Gaussian on a quadratic continuum near e (1-D spectrum).

    The Gaussian position is scanned over e +- 1 FWHM (1 keV steps); the
    position with the largest amplitude is returned as `centroid_kev` (the
    caller checks it lies close to e). Amplitude and error, the decision
    statistic, are taken at the best position within e +- DECISION_TOL_FWHM.
    The error is scaled by sqrt(chi2_red) when > 1 so that continuum shapes the
    model cannot describe (Compton edges, backscatter) inflate the uncertainty
    instead of producing a fake peak; for a weak peak on a smooth continuum
    chi2_red ~ 1 and nothing is inflated. `others`: see `_fit_design`.
    """
    spec = np.asarray(spec, dtype=float)
    var = np.asarray(var, dtype=float)
    f = fwhm_kev(e_kev, cfg.fwhm_rel_662)
    centres = np.arange(e_kev - f, e_kev + f + 0.5, 1.0)
    sl = _fit_design(e_kev, e_kev, cfg)[0]
    y, v = spec[sl], var[sl]
    designs = [_fit_design(e_kev, c, cfg, 1.0, others)[1] for c in centres]
    pinvs = [np.linalg.pinv(X) for X in designs]
    amps = np.array([p[0] @ y for p in pinvs])
    inner = np.abs(centres - e_kev) <= DECISION_TOL_FWHM * f + 1e-9
    best = int(np.flatnonzero(inner)[np.argmax(amps[inner])])
    pinv, X = pinvs[best], designs[best]
    coef = pinv @ y
    chi2 = float(((y - X @ coef) ** 2 / v).sum() / max(len(y) - X.shape[1], 1))
    sigma = float(np.sqrt((pinv[0] ** 2 * v).sum() * max(chi2, 1.0)))
    centroid = float(centres[int(np.argmax(amps))])
    return PeakFit(float(coef[0]), sigma, chi2, centroid,
                   *_best_width(y, v, e_kev, centroid, cfg, others))


def _best_width(y: np.ndarray, v: np.ndarray, e_kev: float, centre: float, cfg: Config,
                others: tuple[float, ...]) -> tuple[float, float]:
    """(width factor with the lowest chi2 among positive-amplitude fits, chi2 gain vs width 1)."""
    def chi2(w: float) -> float:
        X = _fit_design(e_kev, centre, cfg, w, others)[1]
        coef = np.linalg.lstsq(X, y, rcond=None)[0]
        return float(((y - X @ coef) ** 2 / v).sum()) if coef[0] > 0 else np.inf
    chi = np.array([chi2(w) for w in WIDTH_SCAN])
    if not np.isfinite(chi).any():
        return float("nan"), 0.0
    i = int(np.argmin(chi))
    ref = chi2(1.0)
    return float(WIDTH_SCAN[i]), float(ref - chi[i]) if np.isfinite(ref) else np.inf
