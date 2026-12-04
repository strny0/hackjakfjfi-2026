"""Spectrum helpers: NaI resolution model, energy windows, side-band net counts."""
from __future__ import annotations

from dataclasses import dataclass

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
               var: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray]:
    """Net peak counts and 1-sigma error, vectorised over leading axes.

    Continuum under the peak is a straight line through the mean per-channel
    counts of the two side windows (at their centres), summed over the peak
    channels. `var` is the per-channel variance (default: Poisson, = spec);
    pass it explicitly for derived spectra such as hot-minus-cold means.
    """
    spec = np.asarray(spec, dtype=float)
    var = spec if var is None else np.asarray(var, dtype=float)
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


@dataclass(frozen=True)
class PeakFit:
    """Gaussian-plus-quadratic fit result; amp = peak area in counts."""
    amp: float
    sigma: float       # 1-sigma error of amp, inflated by sqrt(chi2_red) when > 1
    chi2_red: float
    centroid_kev: float  # position that maximises the fitted amplitude

    @property
    def z(self) -> float:
        return self.amp / self.sigma if self.sigma > 0 else 0.0


def _fit_design(e_kev: float, centre_kev: float, cfg: Config) -> tuple[slice, np.ndarray]:
    """Channels of the fit region and the design matrix [gauss, 1, x, x^2]."""
    f = fwhm_kev(e_kev, cfg.fwhm_rel_662)
    sl = channel_slice(Window(e_kev - FIT_HALF_FWHM * f, e_kev + FIT_HALF_FWHM * f))
    e = E_MID[sl]
    s = f / 2.355
    g = CH_WIDTH_KEV * np.exp(-0.5 * ((e - centre_kev) / s) ** 2) / (s * np.sqrt(2 * np.pi))
    x = (e - e_kev) / f
    return sl, np.stack([g, np.ones_like(x), x, x**2], axis=1)


def peak_amplitude(spec: np.ndarray, e_kev: float, cfg: Config) -> np.ndarray:
    """Least-squares Gaussian area at e on a quadratic continuum; vectorised.

    This is a fixed linear filter, blind to any continuum up to second order,
    so it is cheap enough to map over every grid point.
    """
    sl, X = _fit_design(e_kev, e_kev, cfg)
    return np.asarray(spec, dtype=float)[..., sl] @ np.linalg.pinv(X)[0]


def fit_peak(spec: np.ndarray, var: np.ndarray, e_kev: float, cfg: Config) -> PeakFit:
    """Fit a fixed-width Gaussian on a quadratic continuum near e (1-D spectrum).

    The Gaussian position is scanned over e +- 1 FWHM (1 keV steps); the
    position with the largest amplitude is returned as `centroid_kev` (the
    caller checks it lies close to e). Amplitude and error are taken at the
    best position within e +- 0.5 FWHM, allowing for a small calibration
    offset. The error is scaled by sqrt(chi2_red) so that continuum shapes the
    model cannot describe (Compton edges, backscatter) inflate the uncertainty
    instead of producing a fake peak.
    """
    spec = np.asarray(spec, dtype=float)
    var = np.asarray(var, dtype=float)
    f = fwhm_kev(e_kev, cfg.fwhm_rel_662)
    centres = np.arange(e_kev - f, e_kev + f + 0.5, 1.0)
    sl = _fit_design(e_kev, e_kev, cfg)[0]
    y, v = spec[sl], var[sl]
    pinvs = [np.linalg.pinv(_fit_design(e_kev, c, cfg)[1]) for c in centres]
    amps = np.array([p[0] @ y for p in pinvs])
    inner = np.abs(centres - e_kev) <= 0.5 * f
    best = int(np.flatnonzero(inner)[np.argmax(amps[inner])])
    pinv, X = pinvs[best], _fit_design(e_kev, centres[best], cfg)[1]
    coef = pinv @ y
    chi2 = float(((y - X @ coef) ** 2 / v).sum() / max(len(y) - X.shape[1], 1))
    sigma = float(np.sqrt((pinv[0] ** 2 * v).sum() * max(chi2, 1.0)))
    return PeakFit(float(coef[0]), sigma, chi2, float(centres[int(np.argmax(amps))]))
