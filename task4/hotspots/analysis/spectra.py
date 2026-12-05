"""Spectrum helpers: NaI resolution model, energy windows, side-band net counts."""
from __future__ import annotations

from dataclasses import dataclass
from functools import reduce

import numpy as np

from ..config import Config
from ..io.survey import CH_WIDTH_KEV, N_CH

# Natural background lines (keV): plot annotation and control-energy exclusion.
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


def fwhm_kev(e_kev: float, rel_662: float, power: float = 0.5) -> float:
    """NaI(Tl) FWHM at energy e: rel_662 * 662 * (e / 662)^power."""
    return rel_662 * 662.0 * (e_kev / 662.0) ** power


def peak_window(e_kev: float, cfg: Config) -> Window:
    """Photopeak window e +- k*FWHM."""
    half = cfg.window_k * fwhm_kev(e_kev, cfg.fwhm_rel_662, cfg.fwhm_power)
    return Window(e_kev - half, e_kev + half)


def side_windows(e_kev: float, cfg: Config) -> tuple[Window, Window]:
    """Continuum windows, 1 FWHM wide each, adjacent to the peak window."""
    w = peak_window(e_kev, cfg)
    f = fwhm_kev(e_kev, cfg.fwhm_rel_662, cfg.fwhm_power)
    return Window(w.lo_kev - f, w.lo_kev), Window(w.hi_kev, w.hi_kev + f)


def channel_slice(w: Window) -> slice:
    """Channels whose centre lies inside the window (clipped to the spectrum)."""
    lo = int(np.ceil((w.lo_kev - CH_WIDTH_KEV / 2) / CH_WIDTH_KEV))
    hi = int(np.ceil((w.hi_kev - CH_WIDTH_KEV / 2) / CH_WIDTH_KEV))
    return slice(max(lo, 0), min(max(hi, 0), N_CH))


def _n(s: slice) -> int:
    return max(s.stop - s.start, 0)


def _band(s: slice, exclude: tuple[float, ...], cfg: Config) -> np.ndarray:
    """Channel indices of side window `s` outside the peak windows of `exclude` lines."""
    idx = np.arange(s.start, max(s.stop, s.start))
    for o in exclude:
        w = peak_window(o, cfg)
        idx = idx[(E_MID[idx] < w.lo_kev) | (E_MID[idx] >= w.hi_kev)]
    return idx


def net_counts(spec: np.ndarray, e_kev: float, cfg: Config,
               var: np.ndarray | None = None, quantum: float = 1.0,
               exclude: tuple[float, ...] = ()) -> tuple[np.ndarray, np.ndarray]:
    """Net peak counts and 1-sigma error, vectorised over leading axes.

    Continuum under the peak is a straight line through the mean per-channel
    counts of the two side windows (at their centres), summed over the peak
    channels. `var` is the per-channel variance (default: quantum x spec, i.e.
    Poisson events each recorded as `quantum` counts, see `count_quantum`);
    pass it explicitly for derived spectra such as hot-minus-cold means.
    Side-window channels inside the peak window of an `exclude` line (another
    line of the same nuclide, e.g. Co-60 1332 next to 1173) are dropped, as they
    hold that peak, not continuum; a side window left empty is replaced by the
    other one alone (flat continuum).
    """
    spec = np.asarray(spec, dtype=float)
    var = quantum * spec if var is None else np.asarray(var, dtype=float)
    sp = channel_slice(peak_window(e_kev, cfg))
    sl, sr = (_band(channel_slice(w), exclude, cfg) for w in side_windows(e_kev, cfg))
    n_p, n_l, n_r = _n(sp), len(sl), len(sr)
    if n_p == 0 or n_l + n_r == 0:
        raise ValueError(f"windows around {e_kev} keV fall outside the spectrum")
    if n_l == 0 or n_r == 0:
        if not exclude:
            raise ValueError(f"windows around {e_kev} keV fall outside the spectrum")
        a, b = (0.0, n_p / n_r) if n_l == 0 else (n_p / n_l, 0.0)
    else:
        e_p, e_l, e_r = E_MID[sp].mean(), E_MID[sl].mean(), E_MID[sr].mean()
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
WIDTH_SCAN = np.geomspace(0.65, 4.0, 25)
# Physical NaI photopeak width range near 1 allowed when refitting high-statistics peaks.
WIDTH_FIT_GRID = np.geomspace(0.7, 1.3, 11)
WIDTH_REFIT_DCHI2 = 9.0
WIDTH_GRAD_STEP = 1e-3
FWHM_REL_BOUNDS = (0.04, 0.14)  # physical NaI(Tl) 662 keV relative FWHM bounds
FWHM_POWER_BOUNDS = (0.45, 0.75)  # physical NaI(Tl) FWHM(E) ~ E^a exponent bounds
ELECTRON_MASS_KEV = 511.0
CURRIE_K_95 = 1.645  # one-sided alpha = beta = 0.05 normal quantile (Currie 1968)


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
                others: tuple[float, ...] = (),
                multiplet: tuple[tuple[float, float], ...] = ()) -> tuple[slice, np.ndarray]:
    """Fit region channels and design matrix [main gauss/multiplet, other gausses, 1, x, x^2].

    `others` are resolved lines of the same nuclide inside the region (> 1 FWHM away),
    each getting its own amplitude. `multiplet` are unresolved same-nuclide neighbours
    as `(energy_kev, rel_intensity)` pairs (relative to the main line = 1.0) combined
    into a single unit-area multi-Gaussian template shifted rigidly with `centre_kev`.
    """
    f = fwhm_kev(e_kev, cfg.fwhm_rel_662, cfg.fwhm_power)
    sl = channel_slice(Window(e_kev - FIT_HALF_FWHM * f, e_kev + FIT_HALF_FWHM * f))
    e = E_MID[sl]
    shift = centre_kev - e_kev
    tmpl = _gauss_col(e, centre_kev, width * f)
    w_sum = 1.0
    for o, rel in multiplet:
        if rel > 0:
            tmpl = tmpl + rel * _gauss_col(
                e, o + shift, width * fwhm_kev(o, cfg.fwhm_rel_662, cfg.fwhm_power))
            w_sum += rel
    cols = [tmpl / w_sum]
    cols += [_gauss_col(e, o, width * fwhm_kev(o, cfg.fwhm_rel_662, cfg.fwhm_power)) for o in others]
    x = (e - e_kev) / f
    return sl, np.stack(cols + [np.ones_like(x), x, x**2], axis=1)


def resolved_neighbours(e_kev: float, lines, cfg: Config) -> tuple[float, ...]:
    """Lines in `lines` inside the fit region of e but more than 1 FWHM away from it."""
    f = fwhm_kev(e_kev, cfg.fwhm_rel_662, cfg.fwhm_power)
    return tuple(o for o in lines
                 if f < abs(o - e_kev) < FIT_HALF_FWHM * f + fwhm_kev(o, cfg.fwhm_rel_662, cfg.fwhm_power))


def unresolved_neighbours(e_kev: float, lines, cfg: Config,
                          intensities: dict[float, float]) -> tuple[tuple[float, float], ...]:
    """Lines in `lines` within 1 FWHM of e_kev as `(energy, rel_intensity)` pairs."""
    f = fwhm_kev(e_kev, cfg.fwhm_rel_662, cfg.fwhm_power)
    i0 = intensities.get(e_kev, 100.0)
    if i0 <= 0:
        return ()
    return tuple((o, intensities[o] / i0) for o in lines
                 if 0 < abs(o - e_kev) <= f and intensities.get(o, 0.0) > 0)


def peak_amplitude(spec: np.ndarray, e_kev: float, cfg: Config,
                   others: tuple[float, ...] = (),
                   multiplet: tuple[tuple[float, float], ...] = ()) -> np.ndarray:
    """Least-squares Gaussian (or multiplet) area at e on a quadratic continuum; vectorised.

    This is a fixed linear filter, blind to any continuum up to second order,
    so it is cheap enough to map over every grid point.
    """
    sl, X = _fit_design(e_kev, e_kev, cfg, 1.0, others, multiplet)
    return np.asarray(spec, dtype=float)[..., sl] @ np.linalg.pinv(X)[0]


def observed_energy(e_kev, ecal=()):
    """Peak position of table energy `e_kev` under energy calibration `ecal`.

    `ecal` = ((energy, shift_keV), ...) measured on strong peaks; the shift is
    interpolated linearly between them and held at the nearest one outside their
    range (no extrapolation of a non-linear detector response). Empty: identity.
    """
    if not ecal:
        return float(e_kev)
    es, ds = zip(*sorted(ecal))
    return float(e_kev) + float(np.interp(float(e_kev), es, ds))


def joint_line_weights(targets, cfg: Config, nuisance=(), ecal=()) -> np.ndarray:
    """Per-channel weights of the summed area of `targets`, fitted jointly; length N_CH.

    One fit region spans all target lines (min - 2.5 FWHM ... max + 2.5 FWHM), so lines
    of the same nuclide inside each other's region (Co-60 1173 / 1332) get their own
    Gaussian instead of being read twice. `nuisance` lines (natural background) inside
    the region and more than 1 FWHM from every target get a free Gaussian too, so a
    spatially varying natural line is not read as signal; closer ones cannot be
    separated by NaI and are left to the continuum and the cold-median offset.
    Continuum: quadratic. `ecal` maps a table energy to the observed peak position
    (`observed_energy`). A fixed linear filter, mapped over every grid point.
    """
    f = lambda e: fwhm_kev(e, cfg.fwhm_rel_662, cfg.fwhm_power)  # noqa: E731
    obs = [observed_energy(e, ecal) for e in targets]
    lo, hi = min(obs) - FIT_HALF_FWHM * f(min(obs)), max(obs) + FIT_HALF_FWHM * f(max(obs))
    sl = channel_slice(Window(lo, hi))
    e = E_MID[sl]
    cols = [_gauss_col(e, t, f(t)) for t in obs]
    for n in nuisance:
        no = observed_energy(n, ecal)
        if lo < no < hi and all(abs(no - t) > f(t) for t in obs):
            cols.append(_gauss_col(e, no, f(no)))
    x = (e - (lo + hi) / 2) / ((hi - lo) / 2)
    X = np.stack(cols + [np.ones_like(x), x, x**2], axis=1)
    w = np.zeros(N_CH)
    w[sl] = np.linalg.pinv(X)[:len(obs)].sum(0)
    return w


def peak_amplitude_and_var(spec: np.ndarray, e_kev: float, cfg: Config, quantum: float = 1.0,
                           others: tuple[float, ...] = (),
                           multiplet: tuple[tuple[float, float], ...] = ()
                           ) -> tuple[np.ndarray, np.ndarray]:
    """Vectorised `peak_amplitude` and its propagated Poisson variance (`quantum * counts`)."""
    sl, X = _fit_design(e_kev, e_kev, cfg, 1.0, others, multiplet)
    w = np.linalg.pinv(X)[0]
    s = np.asarray(spec, dtype=float)[..., sl]
    return s @ w, quantum * (np.maximum(s, 0.0) @ (w**2))


def _wls_solve(X: np.ndarray, y: np.ndarray, w_inv: np.ndarray
               ) -> tuple[np.ndarray, np.ndarray, float, float]:
    """Weighted least squares with per-channel inverse variance `w_inv`."""
    xtw = X.T * w_inv
    cov = np.linalg.pinv(xtw @ X)
    coef = cov @ (xtw @ y)
    chi2_raw = float(((y - X @ coef) ** 2 * w_inv).sum())
    chi2_red = chi2_raw / max(len(y) - X.shape[1], 1)
    return coef, cov, chi2_raw, chi2_red


def fit_peak(spec: np.ndarray, var: np.ndarray, e_kev: float, cfg: Config,
             others: tuple[float, ...] = (),
             multiplet: tuple[tuple[float, float], ...] = ()) -> PeakFit:
    """Weighted least-squares Gaussian/multiplet fit on a quadratic continuum near e (1-D).

    The peak position is scanned over e +- 1 FWHM (1 keV steps); the position
    with the largest amplitude is returned as `centroid_kev` (the caller checks
    it lies close to e). Amplitude and error, the decision statistic, are taken
    at the best position within e +- DECISION_TOL_FWHM. When a high-statistics
    positive peak fits poorly at nominal FWHM (`chi2_red > 2`), the width is
    allowed to adjust within the valid photopeak range `WIDTH_FIT_GRID` if that
    improves chi2 by > WIDTH_REFIT_DCHI2, so a narrow detector FWHM mismatch
    cannot crush a strong real peak via sqrt(chi2_red) inflation. The error is
    scaled by sqrt(chi2_red) when > 1 so un-modelled continuum shapes inflate
    uncertainty instead of faking a peak.
    """
    spec = np.asarray(spec, dtype=float)
    var = np.asarray(var, dtype=float)
    f = fwhm_kev(e_kev, cfg.fwhm_rel_662, cfg.fwhm_power)
    centres = np.arange(e_kev - f, e_kev + f + 0.5, 1.0)
    sl = _fit_design(e_kev, e_kev, cfg, 1.0, others, multiplet)[0]
    y, v = spec[sl], var[sl]
    w_inv = 1.0 / np.maximum(v, 1e-30)
    fits = [_wls_solve(_fit_design(e_kev, c, cfg, 1.0, others, multiplet)[1], y, w_inv)
            for c in centres]
    amps = np.array([cf[0] for cf, _, _, _ in fits])
    inner = np.abs(centres - e_kev) <= DECISION_TOL_FWHM * f + 1e-9
    best = int(np.flatnonzero(inner)[np.argmax(amps[inner])])
    coef, cov, chi2_raw, chi2_red = fits[best]
    c_best = float(centres[best])
    if coef[0] > 0 and chi2_red > 2.0:
        best_alt = None
        for w in WIDTH_FIT_GRID:
            _, Xw = _fit_design(e_kev, c_best, cfg, float(w), others, multiplet)
            cf, _, cr, _ = _wls_solve(Xw, y, w_inv)
            if cf[0] > 0 and (best_alt is None or cr < best_alt[2]):
                best_alt = (cf, Xw, cr, float(w))
        if best_alt is not None and chi2_raw - best_alt[2] > WIDTH_REFIT_DCHI2:
            cf, Xw, cr, w_hat = best_alt
            # Propagate width uncertainty and (amp, width) correlation via Gauss-Newton Jacobian.
            _, Xp = _fit_design(e_kev, c_best, cfg, w_hat + WIDTH_GRAD_STEP, others, multiplet)
            _, Xm = _fit_design(e_kev, c_best, cfg, w_hat - WIDTH_GRAD_STEP, others, multiplet)
            dg_dw = cf[0] * (Xp[:, 0] - Xm[:, 0]) / (2.0 * WIDTH_GRAD_STEP)
            J = np.column_stack([Xw, dg_dw])
            jtw = J.T * w_inv
            cov = np.linalg.pinv(jtw @ J)
            coef = cf
            chi2_raw = cr
            chi2_red = cr / max(len(y) - J.shape[1], 1)
    sigma = float(np.sqrt(max(cov[0, 0], 0.0) * max(chi2_red, 1.0)))
    centroid = float(centres[int(np.argmax(amps))])
    return PeakFit(float(coef[0]), sigma, chi2_red, centroid,
                   *_best_width(y, w_inv, e_kev, centroid, cfg, others, multiplet))


def calibrate_fwhm(cold_spec: np.ndarray, cold_var: np.ndarray,
                   diff_spec: np.ndarray, diff_var: np.ndarray,
                   cfg: Config) -> tuple[float, float]:
    """Fit NaI resolution `(rel_662, power)` from strong natural and survey peaks.

    Probes low- and high-energy natural lines (`Pb-212 239`, `Pb-214 352`, `K-40 1461`,
    `Tl-208 2614`) in `cold_spec` plus `Cs-137` and `Co-60` in `diff_spec`. Fits a
    power law `FWHM(E) = rel_662 * 662 * (E / 662)^power` when strong peaks span both
    below 500 keV and above 600 keV; otherwise fits 1-parameter `rel_662` at `cfg.fwhm_power`.
    """
    probes = (
        (238.6, cold_spec, cold_var, ()),
        (351.9, cold_spec, cold_var, ()),
        (1460.8, cold_spec, cold_var, ()),
        (2614.5, cold_spec, cold_var, ()),
        (661.7, diff_spec, diff_var, ()),
        (1173.2, diff_spec, diff_var, (1332.5,)),
        (1332.5, diff_spec, diff_var, (1173.2,)),
    )
    w_grid = np.geomspace(0.65, 1.45, 33)
    pts: list[tuple[float, float, float]] = []  # (energy, measured_fwhm, w_ratio)
    for e0, sp, vr, oth in probes:
        pf = fit_peak(sp, vr, e0, cfg, oth)
        f_nom = fwhm_kev(e0, cfg.fwhm_rel_662, cfg.fwhm_power)
        if pf.z < 10.0 or abs(pf.centroid_kev - e0) > 0.5 * f_nom:
            continue
        sl = _fit_design(e0, e0, cfg, 1.0, oth)[0]
        y, w_inv = np.asarray(sp, dtype=float)[sl], 1.0 / np.maximum(np.asarray(vr, dtype=float)[sl], 1e-30)
        best = None
        for w in w_grid:
            X = _fit_design(e0, pf.centroid_kev, cfg, float(w), oth)[1]
            cf, _, cr, _ = _wls_solve(X, y, w_inv)
            if cf[0] > 0 and (best is None or cr < best[0]):
                best = (cr, float(w))
        if best is not None:
            pts.append((e0, best[1] * f_nom, best[1]))
    if not pts:
        return cfg.fwhm_rel_662, cfg.fwhm_power
    es = np.array([p[0] for p in pts])
    fws = np.array([p[1] for p in pts])
    if es.min() < 500.0 and es.max() >= 600.0:
        slope, intercept = np.polyfit(np.log(es / 662.0), np.log(fws), 1)
        rel = float(np.clip(np.exp(intercept) / 662.0, *FWHM_REL_BOUNDS))
        pwr = float(np.clip(slope, *FWHM_POWER_BOUNDS))
        return rel, pwr
    rels = [cfg.fwhm_rel_662 * p[2] for p in pts]
    return float(np.clip(np.median(rels), *FWHM_REL_BOUNDS)), cfg.fwhm_power


def calibrate_fwhm_rel(cold_spec: np.ndarray, cold_var: np.ndarray,
                       diff_spec: np.ndarray, diff_var: np.ndarray,
                       cfg: Config) -> float:
    """Fit NaI resolution rel_662 from strong peaks in the data."""
    return calibrate_fwhm(cold_spec, cold_var, diff_spec, diff_var, cfg)[0]


def _best_width(y: np.ndarray, w_inv: np.ndarray, e_kev: float, centre: float, cfg: Config,
                others: tuple[float, ...],
                multiplet: tuple[tuple[float, float], ...] = ()) -> tuple[float, float]:
    """(width factor with the lowest chi2 among positive-amplitude fits, chi2 gain vs width 1)."""
    def chi2(w: float) -> float:
        X = _fit_design(e_kev, centre, cfg, w, others, multiplet)[1]
        coef, _, cr, _ = _wls_solve(X, y, w_inv)
        return cr if coef[0] > 0 else np.inf
    chi = np.array([chi2(float(w)) for w in WIDTH_SCAN])
    if not np.isfinite(chi).any():
        return float("nan"), 0.0
    i = int(np.argmin(chi))
    ref = chi2(1.0)
    return float(WIDTH_SCAN[i]), float(ref - chi[i]) if np.isfinite(ref) else np.inf
