"""Level 2 local hot sets: per-nuclide peak maps, leak stripping of confirmed nuclides, null-injected scans."""
from __future__ import annotations

from dataclasses import dataclass
from typing import NamedTuple

import numpy as np
from scipy import ndimage as ndi
from scipy.optimize import nnls

from ..config import Config
from .peak_test import WIDTH_DCHI2, WIDTH_MAX, diff_var, hot_minus_cold, neighbours
from .spectra import E_MID, _fit_design, fit_peak, fwhm_kev, peak_amplitude, peak_amplitude_and_var

NULL_CALIBRATION_TRIALS = 100  # null-injected spatial scans per candidate energy (>= 100)
NULL_SEED_OFFSET = 20261204

Templates = dict[str, tuple[np.ndarray, np.ndarray]]  # nuclide -> (hot-minus-ring diff, its variance)


class LineMap(NamedTuple):
    """Main-line peak amplitude per point, its variance, and the cold-set median of the amplitude."""
    amp: np.ndarray
    var: np.ndarray
    med: float


def line_maps(spec: np.ndarray, cold: np.ndarray, quantum: float, cfg: Config) -> dict[str, LineMap]:
    """Quadratic-continuum-subtracted main-line amplitude maps of every candidate nuclide."""
    out = {}
    for name, lines in cfg.nuclides.items():
        others, mult = neighbours(lines[0], lines, cfg)
        a, v = peak_amplitude_and_var(spec, lines[0], cfg, quantum, others, mult)
        out[name] = LineMap(a, v, float(np.nanmedian(a[cold])))
    return out


def _sum_w2(sy: float, sx: float) -> float:
    """Sum of the squared Gaussian smoothing weights (variance factor of a smoothed map)."""
    r = max(int(4 * max(sy, sx)), 1)
    delta = np.zeros((2 * r + 1, 2 * r + 1))
    delta[r, r] = 1.0
    return float((ndi.gaussian_filter(delta, (sy, sx), mode="constant") ** 2).sum())


def smoothed_var_num(var: np.ndarray, ok: np.ndarray, sigma_cells: tuple[float, float], sw2: float) -> np.ndarray:
    """Numerator of the smoothed variance: divide by den**2 for the variance of the smoothed mean."""
    sy, sx = sigma_cells
    return ndi.gaussian_filter(np.where(ok, var, 0.0), (sy / np.sqrt(2), sx / np.sqrt(2)), mode="constant") * sw2


def _smooth_snr(amp: np.ndarray, var: np.ndarray, valid: np.ndarray,
                sigma_cells: tuple[float, float]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """NaN-aware Gaussian smoothing of `amp` and exact propagated variance -> (sm_amp, sm_err, snr)."""
    sy, sx = sigma_cells
    ok = valid & np.isfinite(amp) & np.isfinite(var)
    num_a = ndi.gaussian_filter(np.where(ok, amp, 0.0), (sy, sx), mode="constant")
    den = ndi.gaussian_filter(ok.astype(float), (sy, sx), mode="constant")
    sm_a = np.divide(num_a, den, out=np.full(amp.shape, np.nan), where=den > 1e-9)
    sm_a[~ok] = np.nan
    num_v = smoothed_var_num(var, ok, sigma_cells, _sum_w2(sy, sx))
    sm_v = np.divide(num_v, den**2, out=np.full(var.shape, np.nan), where=den > 1e-9)
    sm_v[~ok] = np.nan
    err = np.sqrt(np.maximum(sm_v, 0.0))
    snr = np.where(ok & (sm_v > 0), sm_a / np.sqrt(np.maximum(sm_v, 1e-30)), -np.inf)
    return sm_a, err, snr


def local_hot(snr_map: np.ndarray, valid: np.ndarray, grid, radius_m: float) -> np.ndarray:
    """Symmetric disk of radius `radius_m` centred on the peak of the smoothed SNR map."""
    if not (valid & np.isfinite(snr_map)).any():
        return np.zeros_like(valid, dtype=bool)
    iy, ix = np.unravel_index(int(np.argmax(np.where(valid, snr_map, -np.inf))), snr_map.shape)
    yy, xx = np.mgrid[:grid.ys.size, :grid.xs.size]
    r_m = np.hypot((yy - iy) * grid.dy, (xx - ix) * grid.dx)
    return valid & (r_m <= radius_m)


def local_set(net: np.ndarray, nvar: np.ndarray, valid: np.ndarray, cold: np.ndarray, grid,
              sigma_cells: tuple[float, float], radius_m: float) -> tuple[np.ndarray, np.ndarray]:
    """(local hot disk around the smoothed-SNR peak of `net`, the cold points outside it)."""
    _, _, snr = _smooth_snr(net, nvar, valid, sigma_cells)
    loc = local_hot(snr, valid, grid, radius_m)
    return loc, cold & ~loc


def _p_amp(d: np.ndarray, nm: str, cfg: Config) -> float:
    """Main-line multiplet amplitude of nuclide `nm` in spectrum `d`."""
    o, m = neighbours(cfg.nuclides[nm][0], cfg.nuclides[nm], cfg)
    return float(peak_amplitude(d, cfg.nuclides[nm][0], cfg, o, m))


def _template_matrix(src: list[str], templates: Templates, cfg: Config) -> np.ndarray:
    """M[p, q] = main-line amplitude of nuclide p in the template of q."""
    return np.array([[_p_amp(templates[q][0], p, cfg) for q in src] for p in src])


def make_template(spec: np.ndarray, m: LineMap, valid: np.ndarray, cold: np.ndarray,
                  sigma_cells: tuple[float, float], quantum: float) -> tuple[np.ndarray, np.ndarray] | None:
    """Hot-minus-ring template for a confirmed nuclide."""
    sm_a, _, _ = _smooth_snr(m.amp - m.med, m.var, valid, sigma_cells)
    pk = float(np.nanmax(sm_a)) if np.isfinite(sm_a).any() else 0.0
    ph = (valid & (sm_a >= 0.5 * pk)) if pk > 0 else np.zeros_like(valid)
    ring = valid & ndi.binary_dilation(ph, iterations=2) & ~ndi.binary_dilation(ph)
    bg = ring if ring.any() else (cold & ~ph)
    return hot_minus_cold(spec, ph, bg, quantum) if (ph.any() and bg.any()) else None


def confirmed_templates(spec: np.ndarray, maps: dict[str, LineMap], present: list[str], valid: np.ndarray,
                        cold: np.ndarray, sigma_cells: tuple[float, float], quantum: float) -> Templates:
    """Templates of the globally confirmed nuclides, used to strip their scatter leaks."""
    out: Templates = {}
    for p in present:
        tmpl = make_template(spec, maps[p], valid, cold, sigma_cells, quantum)
        if tmpl is not None:
            out[p] = tmpl
    return out


def leaking_sources(t_name: str | None, t_e: float, t_others: tuple[float, ...],
                    t_mult: tuple[tuple[float, float], ...], templates: Templates, cfg: Config) -> list[str]:
    """Confirmed nuclides P != t_name whose template significantly leaks (pos or neg) at `t_e`."""
    if not templates:
        return []
    half = 0.5 * fwhm_kev(t_e, cfg.fwhm_rel_662, cfg.fwhm_power)
    sl, X = _fit_design(t_e, t_e, cfg, 1.0, t_others, t_mult)
    w = np.linalg.pinv(X)[0]
    src: list[str] = []
    for p, (td, tv) in templates.items():
        if p == t_name:
            continue
        own_line = any(abs(e - t_e) <= half for e in cfg.nuclides[p])
        if t_name is not None and not own_line:
            pf = fit_peak(td, tv, t_e, cfg, t_others, t_mult)
            narrow = not (pf.width_ratio > WIDTH_MAX and pf.width_dchi2 > WIDTH_DCHI2)
            if pf.z >= cfg.significance_sigma and narrow and abs(pf.centroid_kev - t_e) <= half:
                continue  # co-located source of t_name on top of P; do not strip
        leak = float(td[sl] @ w)
        lerr = float(np.sqrt(tv[sl] @ (w**2)))
        if abs(leak) > cfg.significance_sigma * lerr:
            src.append(p)
    return src


def _strip_offsets(k: np.ndarray, src: list[str], maps: dict[str, LineMap], shape) -> tuple[np.ndarray, np.ndarray]:
    """Sum of k_p * (amp_p - med_p) and of k_p^2 * var_p over the stripped nuclides."""
    off_a, off_v = np.zeros(shape), np.zeros(shape)
    for kp, p in zip(k, src):
        if kp > 0.0:
            off_a = off_a + kp * (maps[p].amp - maps[p].med)
            off_v = off_v + (kp**2) * maps[p].var
    return off_a, off_v


def strip_map(t_e: float, t_others: tuple[float, ...], t_mult: tuple[tuple[float, float], ...], target: LineMap,
              src: list[str], templates: Templates, maps: dict[str, LineMap], cfg: Config
              ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Strip positively leaking confirmed nuclides `src` (`k >= 0`) from target map `amp - med`."""
    net = target.amp - target.med
    nvar = target.var.copy()
    if not src:
        return net, nvar, np.zeros(0)
    M = _template_matrix(src, templates, cfg)
    b = np.array([float(peak_amplitude(templates[p][0], t_e, cfg, t_others, t_mult)) for p in src])
    k = np.clip(nnls(M.T, b)[0], 0.0, 1.0)
    for kp, p in zip(k, src):
        if kp > 0.0:
            net = net - kp * (maps[p].amp - maps[p].med)
            nvar = nvar + (kp**2) * maps[p].var
    return net, nvar, k


def strip_diff(l_diff: np.ndarray, l_var: np.ndarray, src: list[str],
               templates: Templates, cfg: Config) -> tuple[np.ndarray, np.ndarray]:
    """Strip leaking confirmed nuclides `src` (`alpha >= 0`) from 1-D difference spectrum `l_diff`."""
    if not src:
        return l_diff, l_var
    M = _template_matrix(src, templates, cfg)
    b = np.array([_p_amp(l_diff, p, cfg) for p in src])
    alpha = np.clip(nnls(M, b)[0], 0.0, 10.0)
    sd, sv = l_diff.copy(), l_var.copy()
    for a, p in zip(alpha, src):
        if a > 0.0:
            sd = sd - a * templates[p][0]
            sv = sv + (a**2) * templates[p][1]
    return sd, sv


def null_slice(spec: np.ndarray, sl: slice, t_e: float, t_others: tuple[float, ...], src: list[str],
               templates: Templates, maps: dict[str, LineMap], cold: np.ndarray, valid: np.ndarray,
               cfg: Config) -> tuple[np.ndarray, np.ndarray | None]:
    """Expected null-hypothesis spectrum per point on channel slice `sl` (no candidate photopeak).

    Keeps each cell's cold baseline, a slope-bounded linear continuum excess from side channels outside
    ±1.25 FWHM, and the leak templates of `src`. Also returns the template matrix of `src` (None without).
    """
    e_sl = E_MID[sl]
    f = fwhm_kev(t_e, cfg.fwhm_rel_662, cfg.fwhm_power)
    obs_sl = spec[..., sl].astype(float)
    cold_mean_sl = obs_sl[cold].mean(0)
    leak_sl = np.zeros_like(obs_sl)
    M_s = None
    if src:
        M_s = _template_matrix(src, templates, cfg)
        M_inv = np.linalg.pinv(M_s)
        A_src = np.stack([maps[p].amp - maps[p].med for p in src], axis=-1)
        scales = np.maximum(np.einsum("ij,...j->...i", M_inv, A_src), 0.0)
        td_sl = np.stack([templates[p][0][sl] for p in src], axis=0)
        leak_sl = np.einsum("...i,ic->...c", scales, td_sl)
    excess_sl = (obs_sl - cold_mean_sl) - leak_sl
    # Fit the excess on the outer channels only, so a real photopeak cannot shape the null continuum; bound
    # the slope so cold_mean + c0 + c1*x stays non-negative without a zero-clip kink.
    outer = np.abs(e_sl - t_e) > 1.25 * f
    for o in t_others:
        outer &= np.abs(e_sl - o) > 1.25 * fwhm_kev(o, cfg.fwhm_rel_662, cfg.fwhm_power)
    x_sl = (e_sl - t_e) / f
    B_all = np.column_stack([np.ones_like(x_sl), x_sl])
    if outer.sum() >= 2:
        ab = np.einsum("kc,...c->...k", np.linalg.pinv(B_all[outer]), excess_sl[..., outer])
        c0 = np.maximum(ab[..., 0], -float(cold_mean_sl.min()))
        c1 = ab[..., 1]
        base = cold_mean_sl + c0[..., None]
        slope_term = c1[..., None] * x_sl
        neg = (base + slope_term) < 0.0
        with np.errstate(divide="ignore", invalid="ignore"):
            ratio = np.where(neg, -base / np.where(neg, slope_term, 1.0), 1.0)
        scale = np.clip(np.min(ratio, axis=-1), 0.0, 1.0)
        lin_excess_sl = c0[..., None] + (scale * c1)[..., None] * x_sl
    else:
        lin_excess_sl = np.zeros_like(obs_sl)
    lam_sl = np.maximum(cold_mean_sl + lin_excess_sl + leak_sl, 0.0)
    lam_sl[~valid] = 0.0
    return lam_sl, M_s


@dataclass
class NullScan:
    """Null model of one candidate line: what every simulated spatial scan at `t_e` reuses."""
    t_e: float
    others: tuple[float, ...]
    mult: tuple[tuple[float, float], ...]
    src: list[str]
    sl: slice
    w_filt: np.ndarray   # matched filter of the peak amplitude on `sl`
    lam_sl: np.ndarray   # expected null spectrum per point on `sl`
    M_s: np.ndarray | None
    mu_a: np.ndarray     # expected amplitude map and its variance
    var_a: np.ndarray
    strip_a: np.ndarray  # leak offset subtracted from every simulated map
    ok: np.ndarray
    den: np.ndarray      # smoothing normalisation
    num_v: np.ndarray    # smoothed-variance numerator (amplitude + strip variance)
    lam_cold_sum: np.ndarray


def null_scan(spec: np.ndarray, t_e: float, others, mult, src: list[str], k_strip: np.ndarray,
              templates: Templates, maps: dict[str, LineMap], cold: np.ndarray, valid: np.ndarray,
              sigma_cells: tuple[float, float], quantum: float, cfg: Config) -> NullScan:
    """Build the null model of candidate line `t_e` (after stripping `src` with coefficients `k_strip`)."""
    sl, X0 = _fit_design(t_e, t_e, cfg, 1.0, others, mult)
    w_filt = np.linalg.pinv(X0)[0]
    lam_sl, M_s = null_slice(spec, sl, t_e, others, src, templates, maps, cold, valid, cfg)
    mu_a = lam_sl @ w_filt
    var_a = quantum * (lam_sl @ (w_filt**2))
    strip_a, strip_v = _strip_offsets(k_strip, src, maps, mu_a.shape)
    tot_v = var_a + strip_v
    ok = valid & np.isfinite(mu_a) & np.isfinite(tot_v)
    sy, sx = sigma_cells
    den = ndi.gaussian_filter(ok.astype(float), (sy, sx), mode="constant")
    num_v = smoothed_var_num(tot_v, ok, sigma_cells, _sum_w2(sy, sx))
    return NullScan(t_e, others, mult, src, sl, w_filt, lam_sl, M_s, mu_a, var_a, strip_a, ok, den, num_v,
                    lam_sl[cold].sum(0))


def smoothed_err(num_v: np.ndarray, den: np.ndarray) -> np.ndarray:
    """Error of the smoothed amplitude map."""
    sm_v = np.divide(num_v, den**2, out=np.full(num_v.shape, np.nan), where=den > 1e-9)
    return np.sqrt(np.maximum(sm_v, 0.0))


def simulate_scan(rng, ns: NullScan, mu: np.ndarray, var: np.ndarray, sm_err: np.ndarray, cold: np.ndarray,
                  valid: np.ndarray, grid, sigma_cells: tuple[float, float], radius_m: float):
    """Draw one amplitude map ~ N(mu, var) and pick its local hot set -> (da, loc, cold outside loc) or None."""
    da = np.sqrt(np.maximum(var, 0.0)) * rng.standard_normal(mu.shape)
    a_sim = mu + da
    net = (a_sim - float(np.nanmedian(a_sim[cold]))) - ns.strip_a
    num_a = ndi.gaussian_filter(np.where(ns.ok, net, 0.0), sigma_cells, mode="constant")
    sm_a = np.divide(num_a, ns.den, out=np.full(net.shape, np.nan), where=ns.den > 1e-9)
    snr = np.where(ns.ok & (sm_err > 0), sm_a / np.maximum(sm_err, 1e-30), -np.inf)
    loc = local_hot(snr, valid, grid, radius_m)
    lc = cold & ~loc
    if not (loc.any() and lc.any()):
        return None
    return da, loc, lc


def conditional_diff(rng, lam_h: np.ndarray, da_loc: np.ndarray, var_loc: np.ndarray, w_filt: np.ndarray,
                     lam_c: np.ndarray, nh: int, nc: int, quantum: float) -> tuple[np.ndarray, np.ndarray]:
    """Hot-minus-cold spectrum drawn so the hot points match the drawn amplitudes `da_loc` (exact projection)."""
    e_ind = quantum * rng.poisson(lam_h / quantum).astype(float) - lam_h
    corr = (da_loc - (e_ind @ w_filt)) / np.maximum(var_loc, 1e-30)
    sig_w = quantum * lam_h * w_filt[None, :]
    sh = np.maximum(lam_h + e_ind + corr[:, None] * sig_w, 0.0).sum(0)
    sc = quantum * rng.poisson(lam_c / quantum).astype(float)
    return sh / nh - sc / nc, diff_var(sh, sc, nh, nc, quantum)


def strip_slice(ld: np.ndarray, lv: np.ndarray, sl: slice, ns: NullScan, maps: dict[str, LineMap],
                templates: Templates, loc: np.ndarray, lc: np.ndarray):
    """strip_diff on a channel slice of a simulated spectrum -> (ld, lv, alpha or None)."""
    if not ns.src:
        return ld, lv, None
    # _p_amp is linear in the spectrum: mean(amp[loc]) - mean(amp[lc]) is its value on the difference.
    b_d = np.array([float(maps[p].amp[loc].mean() - maps[p].amp[lc].mean()) for p in ns.src])
    alpha = np.clip(nnls(ns.M_s, b_d)[0], 0.0, 10.0)
    return (*apply_alpha(ld, lv, sl, alpha, ns.src, templates), alpha)


def apply_alpha(ld, lv, sl, alpha, src, templates: Templates):
    """Subtract alpha_p x template_p (channel slice `sl`) and add its variance."""
    for ad, p in zip(alpha, src):
        if ad > 0.0:
            ld = ld - ad * templates[p][0][sl]
            lv = lv + (ad**2) * templates[p][1][sl]
    return ld, lv


def null_candidate_stats(spec: np.ndarray, ns: NullScan, cold: np.ndarray, valid: np.ndarray, grid,
                         sigma_cells: tuple[float, float], radius_m: float, quantum: float,
                         templates: Templates, maps: dict[str, LineMap], cfg: Config,
                         n_trials: int = NULL_CALIBRATION_TRIALS) -> dict:
    """Look-elsewhere null distribution of the local peak-fit z at `ns.t_e` from `n_trials` simulated scans.

    Each trial draws the amplitude map, takes its local hot set and draws that set's spectrum conditionally on
    the drawn amplitudes, which keeps the channel covariance and the selection bias at < 1 s per nuclide.
    """
    rng = np.random.default_rng(int(round(ns.t_e * 100)) + NULL_SEED_OFFSET)
    sm_err = smoothed_err(ns.num_v, ns.den)
    zs: list[float] = []
    full_d = np.zeros(spec.shape[-1])
    full_v = np.ones(spec.shape[-1])
    for _ in range(n_trials):
        drawn = simulate_scan(rng, ns, ns.mu_a, ns.var_a, sm_err, cold, valid, grid, sigma_cells, radius_m)
        if drawn is None:
            continue
        da, loc, lc = drawn
        lam_c = np.maximum(ns.lam_cold_sum - ns.lam_sl[cold & loc].sum(0), 0.0)
        ld, lv = conditional_diff(rng, ns.lam_sl[loc], da[loc], ns.var_a[loc], ns.w_filt, lam_c,
                                  int(loc.sum()), int(lc.sum()), quantum)
        ld, lv, _ = strip_slice(ld, lv, ns.sl, ns, maps, templates, loc, lc)
        full_d.fill(0.0)
        full_v.fill(1.0)
        full_d[ns.sl], full_v[ns.sl] = ld, lv
        zs.append(float(fit_peak(full_d, full_v, ns.t_e, cfg, ns.others, ns.mult).z))

    arr = np.asarray(zs, dtype=float)
    if arr.size == 0:
        return {"n_trials": 0, "median_z": 0.0, "p95_z": 0.0, "p99_z": 0.0, "max_z": 0.0,
                "fp_count_nominal": 0, "fp_rate_nominal": 0.0, "zs": arr}
    fp_nom = int(np.sum(arr >= cfg.significance_sigma))
    return {
        "n_trials": int(arr.size),
        "median_z": float(np.median(arr)),
        "p95_z": float(np.percentile(arr, 95)),
        "p99_z": float(np.percentile(arr, 99)),
        "max_z": float(np.max(arr)),
        "fp_count_nominal": fp_nom,
        "fp_rate_nominal": float(fp_nom / arr.size),
        "zs": arr,
    }
