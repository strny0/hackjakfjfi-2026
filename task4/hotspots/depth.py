"""Burial-depth estimation per hotspot from L3 unmixed photopeak spatial profiles.

Physics model
-------------
A point (or small, R << d + h) gamma source buried at depth `d >= 0` below soil of
bulk density `rho` (default 1.6 g/cm^3), viewed by a handheld ~2"x2" NaI(Tl) detector
at height `h` above ground (from CSV `Z`, typically 1.05 m), produces an unscattered
full-energy photopeak rate at horizontal offset `r` given by:

    I(r) = S * [sum_k w_k exp(-mu(E_k, rho) * d * sec(theta))]
               / [sum_k w_k exp(-mu(E_k, rho) * d)]
             * (d + h)^2 / (r^2 + (d + h)^2) + b,

with `sec(theta) = sqrt(r^2 + (d + h)^2) / (d + h)`. Because Compton scattering in soil
lowers photon energy out of the full-energy photopeak, the L3 unmixed photopeak map
measures unscattered primary photons (`B_peak = 1`), whereas total dose rate `H*(10)`
includes the full soil dose buildup factor `B_dose(E, mu * d * sec(theta))`. For an
upright 2"x2" cylindrical crystal (1:1 aspect ratio) the angular response is nearly
isotropic (`A_ang ≈ 1`).

Soil self-collimation (`exp(-mu * d * (sec(theta) - 1))`) narrows the spatial profile
and exponentially suppresses off-axis tails relative to a surface point source (`d = 0`,
Lorentzian `h^2 / (r^2 + h^2)`). By contrast, any non-negative extended surface source
(convolution with `1 / (r^2 + h^2)`) can only broaden the profile beyond `HWHM = h`.

Uncertainty & honesty
---------------------
Confidence intervals `[depth_lo_m, depth_hi_m]` (68 %, `Delta chi^2_eff = 1`) are
computed via profile likelihood over `(x0, y0, S, b)` and a Gaussian nuisance prior on
soil bulk density (`rho ~ N(rho_0, (0.15 * rho_0)^2)`), with data chi^2 rescaled by
`max(1.0, chi2_red)` when overdispersed. Depth is reported as `null` (unconstrained)
whenever:
- the hotspot nuclide is unknown, SNR is too low, or the patch is boundary-clipped;
- a surface point source (`d = 0`) or an extended surface source (broader Lorentzian
  `he >= h` or uniform surface disk `R >= 0`) fits within `Delta chi^2_eff < 4.0` (2 sigma);
- the 68 % profile-likelihood upper bound hits the observable ceiling (`d_hi` unbounded).
"""
from __future__ import annotations

import logging
from dataclasses import dataclass

import numpy as np
from scipy.optimize import minimize, minimize_scalar

from .config import Config
from .io import Survey
from .l2_nuclides import LINE_INTENSITY
from .l3_unmix import _net_var, line_net, map_lines
from .spectra import count_quantum

log = logging.getLogger(__name__)

# NIST XCOM total photon mass attenuation mu/rho [cm^2/g] for typical silicate soil
# (~50% O, 30% Si, 8% Al, 5% Fe, 3% Ca, 2% H, 2% C/K; ICRU-53 / Beck 1972).
_SOIL_E_KEV = np.array([
    50.0, 60.0, 80.0, 100.0, 150.0, 200.0, 300.0, 400.0,
    500.0, 600.0, 800.0, 1000.0, 1250.0, 1500.0, 2000.0, 3000.0,
])
_SOIL_MU_RHO = np.array([
    0.330, 0.258, 0.200, 0.175, 0.141, 0.126, 0.107, 0.0956,
    0.0872, 0.0806, 0.0707, 0.0636, 0.0569, 0.0518, 0.0445, 0.0363,
])

# Approximate ANS-6.4.3 / Berger dose buildup parameters B(E, tau) = 1 + a * tau * exp(b * tau)
# in concrete/soil (used for realistic buried-source dose/scatter modeling & diagnostics).
_BERGER_E_KEV = np.array([100.0, 150.0, 200.0, 300.0, 500.0, 661.7, 1000.0, 1250.0, 2000.0])
_BERGER_A = np.array([1.25, 1.50, 1.65, 1.60, 1.38, 1.20, 0.96, 0.85, 0.65])
_BERGER_B = np.array([0.02, 0.04, 0.06, 0.07, 0.06, 0.05, 0.03, 0.02, 0.01])

# Statistical / geometric gates
DCHI2_REJECT = 4.0           # 2-sigma rejection required vs surface (d=0) and extended models
RHO_REL_PRIOR = 0.15         # 15% 1-sigma prior uncertainty on soil bulk density
MIN_PATCH_CELLS = 15         # minimum valid cells in fitting patch
MIN_INNER_COVERAGE = 0.75    # require >= 75% valid cells inside r <= 2.5 m (rejects edge clipping)
MAX_CENTER_SHIFT_M = 1.5     # max allowed (dx, dy) offset from integer peak cell
MAX_MFP_OBS = 8.0            # observable photopeak ceiling (~3e-4 primary transmission)
MAX_DEPTH_M = 1.0            # hard upper search limit for point-estimate [m]
DEPTH_METHOD = "l3_profile"  # reported in hotspots.geojson when constrained
NOT_ESTIMATED_UNKNOWN = "not_estimated:unknown_nuclide"
NOT_ESTIMATED_EDGE = "not_estimated:edge_clipped"
NOT_ESTIMATED_LOW_SNR = "not_estimated:low_snr"
NOT_ESTIMATED_SURFACE = "not_estimated:surface_like"
NOT_ESTIMATED_EXTENDED = "not_estimated:extended"
NOT_ESTIMATED_UNCONSTRAINED = "not_estimated:unconstrained"

# Precomputed polar quadrature nodes on unit disk for fast surface-disk extended check
_DISK_RS = np.linspace(0.5 / 6, 1.0 - 0.5 / 6, 6)
_DISK_TH = np.linspace(0.0, 2.0 * np.pi, 12, endpoint=False)
_RR, _TT = np.meshgrid(_DISK_RS, _DISK_TH)
_DISK_UX = (_RR * np.cos(_TT)).ravel()
_DISK_UY = (_RR * np.sin(_TT)).ravel()
_DISK_W = _RR.ravel()
_DISK_W = _DISK_W / _DISK_W.sum()


@dataclass(frozen=True)
class DepthEstimate:
    depth_m: float | None
    depth_lo_m: float | None
    depth_hi_m: float | None
    depth_method: str | None
    dchi2_surface: float = 0.0
    dchi2_extended: float = 0.0
    chi2_red: float = np.nan

    def as_properties(self) -> dict[str, float | str | None]:
        return {
            "depth_m": self.depth_m,
            "depth_lo_m": self.depth_lo_m,
            "depth_hi_m": self.depth_hi_m,
            "depth_method": self.depth_method,
        }


def _not_estimated(reason: str, dchi2_surface: float = 0.0,
                   dchi2_extended: float = 0.0, chi2_red: float = np.nan) -> DepthEstimate:
    return DepthEstimate(None, None, None, reason, dchi2_surface, dchi2_extended, chi2_red)


UNCONSTRAINED = _not_estimated(NOT_ESTIMATED_UNCONSTRAINED)


def soil_mu_m(e_kev: float, rho_g_cm3: float = 1.6) -> float:
    """Linear photon attenuation coefficient mu [m^-1] in soil of density `rho_g_cm3`."""
    e = float(np.clip(e_kev, _SOIL_E_KEV[0], _SOIL_E_KEV[-1]))
    mu_rho = float(np.exp(np.interp(np.log(e), np.log(_SOIL_E_KEV), np.log(_SOIL_MU_RHO))))
    return mu_rho * float(rho_g_cm3) * 100.0


def soil_dose_buildup(e_kev: float, tau: np.ndarray | float) -> np.ndarray | float:
    """Approximate ANS-6.4.3 / Berger dose buildup factor B(E, tau) in soil."""
    e = float(np.clip(e_kev, _BERGER_E_KEV[0], _BERGER_E_KEV[-1]))
    le = np.log(e)
    lgrid = np.log(_BERGER_E_KEV)
    a = float(np.interp(le, lgrid, _BERGER_A))
    b = float(np.interp(le, lgrid, _BERGER_B))
    t = np.maximum(tau, 0.0)
    return 1.0 + a * t * np.exp(b * np.minimum(t, 20.0))


def buried_point_profile(r2: np.ndarray, d: float, h: float,
                         mus_m: np.ndarray, weights: np.ndarray) -> np.ndarray:
    """Unit-peak unscattered photopeak profile I(r)/I(0) for a point source at depth `d`."""
    H = d + h
    R = np.sqrt(r2 + H * H)
    geom = (H * H) / (r2 + H * H)
    if d <= 0.0:
        return geom
    dsec = d * (R / H - 1.0)
    if mus_m.size == 1:
        return np.exp(-float(mus_m[0]) * dsec) * geom
    # Multi-line superposition (e.g. Co-60 1173.2 + 1332.5 keV), weighted by transmitted peak yield
    w0 = weights * np.exp(-mus_m * d)
    w0 = w0 / np.sum(w0)
    bcast = (mus_m.size,) + (1,) * dsec.ndim
    atten = np.sum(w0.reshape(bcast) * np.exp(-mus_m.reshape(bcast) * dsec[None, ...]), axis=0)
    return atten * geom


def _surface_disk_profile(x: np.ndarray, y: np.ndarray, x0: float, y0: float,
                          radius_m: float, h: float) -> np.ndarray:
    """Unit-peak profile of a uniform surface disk of radius `radius_m` at detector height `h`."""
    if radius_m <= 1e-3:
        r2 = (x - x0) ** 2 + (y - y0) ** 2
        return (h * h) / (r2 + h * h)
    qx = x0 + radius_m * _DISK_UX[:, None]
    qy = y0 + radius_m * _DISK_UY[:, None]
    r2_q = (x[None, :] - qx) ** 2 + (y[None, :] - qy) ** 2 + h * h
    val = _DISK_W @ (1.0 / r2_q)
    v0 = float(np.sum(_DISK_W / ((radius_m * _DISK_UX) ** 2 + (radius_m * _DISK_UY) ** 2 + h * h)))
    return val / max(v0, 1e-30)


def fit_buried_depth(x: np.ndarray, y: np.ndarray, z: np.ndarray, var: np.ndarray,
                     x_init: float, y_init: float, h: float,
                     lines_kev: list[float], rho0: float = 1.6,
                     rho_rel_prior: float = RHO_REL_PRIOR,
                     max_shift_m: float = MAX_CENTER_SHIFT_M,
                     line_intensities: dict[float, float] | None = None) -> DepthEstimate:
    """Profile-likelihood fit of burial depth `d` on unsmoothed L3 net cps around one hotspot."""
    x = np.asarray(x, dtype=float)
    y = np.asarray(y, dtype=float)
    z = np.asarray(z, dtype=float)
    var = np.asarray(var, dtype=float)
    if not lines_kev or h <= 0 or rho0 <= 0:
        return _not_estimated(NOT_ESTIMATED_UNKNOWN)
    if z.size < MIN_PATCH_CELLS:
        return _not_estimated(NOT_ESTIMATED_LOW_SNR)

    w = 1.0 / np.maximum(var, 1e-12)
    dof = max(1, z.size - 7)  # S, b0, bx, by, x0, y0, d
    mus0 = np.array([soil_mu_m(e, rho0) for e in lines_kev], dtype=float)
    tbl = line_intensities if line_intensities is not None else LINE_INTENSITY
    weights = np.array([tbl.get(float(e), 100.0) for e in lines_kev], dtype=float)
    mu_eff = float(np.sum(weights * mus0) / np.sum(weights))
    d_max = min(MAX_DEPTH_M, MAX_MFP_OBS / max(mu_eff, 1e-6))

    # Linear background plane (1, dx_c, dy_c) absorbs smooth tails of distant hotspots
    dx_c = x - x_init
    dy_c = y - y_init
    sw = np.sqrt(w)
    yw = sw * z
    B_bg = np.column_stack([np.ones_like(x), dx_c, dy_c])
    Bw = B_bg * sw[:, None]

    def solve_lin(f: np.ndarray) -> float:
        Aw = np.column_stack([f * sw, Bw])
        gram = Aw.T @ Aw
        rhs = Aw.T @ yw
        try:
            coef = np.linalg.solve(gram, rhs)
        except np.linalg.LinAlgError:
            coef = np.linalg.lstsq(gram, rhs, rcond=None)[0]
        if coef[0] <= 0.0:
            return 1e30
        res = yw - Aw @ coef
        return float(res @ res)

    def data_chi2_at(d: float, rho: float, xy0: np.ndarray) -> tuple[float, np.ndarray]:
        mus = mus0 * (rho / rho0)

        def obj(pars):
            dx, dy = float(pars[0]), float(pars[1])
            if abs(dx) > max_shift_m or abs(dy) > max_shift_m:
                return 1e30
            r2 = (x - (x_init + dx)) ** 2 + (y - (y_init + dy)) ** 2
            return solve_lin(buried_point_profile(r2, d, h, mus, weights))

        simplex = np.array([xy0, xy0 + [0.15, 0.0], xy0 + [0.0, 0.15]], dtype=float)
        res = minimize(obj, xy0, method="Nelder-Mead",
                       options={"initial_simplex": simplex, "xatol": 5e-4, "fatol": 1e-3, "maxiter": 140})
        return float(res.fun), res.x

    # 1. Coarse scan over d in [0, d_max] at nominal soil density rho0
    d_grid = np.concatenate([[0.0], np.geomspace(0.01, d_max, 28)])
    xy = np.array([0.0, 0.0])
    c_nom = np.empty(d_grid.size)
    xy_nom = np.empty((d_grid.size, 2))
    for i, dv in enumerate(d_grid):
        c_nom[i], xy = data_chi2_at(float(dv), rho0, xy)
        xy_nom[i] = xy

    i_best = int(np.argmin(c_nom))
    xy_best = xy_nom[i_best].copy()
    if i_best == 0:
        d_best, c_best = 0.0, float(c_nom[0])
    else:
        lo_b = float(d_grid[max(0, i_best - 1)])
        hi_b = float(d_grid[min(d_grid.size - 1, i_best + 1)])
        opt = minimize_scalar(lambda dv: data_chi2_at(float(dv), rho0, xy_best)[0],
                              bounds=(lo_b, hi_b), method="bounded", options={"xatol": 5e-4})
        d_best = float(opt.x)
        c_best, xy_best = data_chi2_at(d_best, rho0, xy_best)

    # Reject boundary-pinned center (source likely outside patch / mislocalized)
    if abs(xy_best[0]) >= 0.95 * max_shift_m or abs(xy_best[1]) >= 0.95 * max_shift_m:
        return _not_estimated(NOT_ESTIMATED_EDGE)

    chi2_red = c_best / dof
    scale = max(1.0, chi2_red)
    c_surf = float(c_nom[0])
    dchi2_surf = (c_surf - c_best) / scale

    # 2. Competing physical surface-extended hypotheses:
    #    (a) Broader Lorentzian he >= h (surface diffuse / elevated source)
    def obj_ext_lor(pars):
        dx, dy, log_dh = float(pars[0]), float(pars[1]), float(pars[2])
        if abs(dx) > max_shift_m or abs(dy) > max_shift_m or log_dh < -7.0 or log_dh > 3.5:
            return 1e30
        he = h + float(np.exp(log_dh))
        r2 = (x - (x_init + dx)) ** 2 + (y - (y_init + dy)) ** 2
        return solve_lin((he * he) / (r2 + he * he))

    res_lor = minimize(obj_ext_lor, [xy_best[0], xy_best[1], np.log(0.5)], method="Nelder-Mead",
                       options={"xatol": 1e-3, "fatol": 1e-2, "maxiter": 160})

    #    (b) Uniform surface disk of radius R >= 0 at height h
    def obj_ext_disk(pars):
        dx, dy, log_r = float(pars[0]), float(pars[1]), float(pars[2])
        if abs(dx) > max_shift_m or abs(dy) > max_shift_m or log_r < -5.0 or log_r > 2.5:
            return 1e30
        rad = float(np.exp(log_r))
        return solve_lin(_surface_disk_profile(x, y, x_init + dx, y_init + dy, rad, h))

    res_disk = minimize(obj_ext_disk, [xy_best[0], xy_best[1], np.log(1.5)], method="Nelder-Mead",
                        options={"xatol": 1e-3, "fatol": 1e-2, "maxiter": 160})

    c_ext = min(float(res_lor.fun), float(res_disk.fun))
    dchi2_ext = (c_ext - c_best) / scale

    # If surface (d=0) or any extended surface source fits within 2 sigma, return reason
    if d_best <= 0.0 or dchi2_surf < DCHI2_REJECT or dchi2_ext < DCHI2_REJECT:
        dchi2_ext_vs_surf = (c_surf - c_ext) / scale
        if dchi2_ext_vs_surf >= DCHI2_REJECT or (dchi2_surf >= DCHI2_REJECT and dchi2_ext < DCHI2_REJECT):
            reason = NOT_ESTIMATED_EXTENDED
        else:
            reason = NOT_ESTIMATED_SURFACE
        return _not_estimated(reason, dchi2_surf, dchi2_ext, chi2_red)

    # 3. Statistical 68% profile-likelihood CI (Delta chi^2_eff = 1.0) at nominal rho0,
    #    combined in quadrature with soil bulk-density systematic (rho0 +/- rho_rel_prior).
    def prof_dchi2(d: float) -> float:
        if d <= 0.0:
            return dchi2_surf
        return (data_chi2_at(d, rho0, xy_best)[0] - c_best) / scale

    # Left 68% statistical bound (bisection in [0, d_best])
    if dchi2_surf <= 1.0:
        return _not_estimated(NOT_ESTIMATED_SURFACE, dchi2_surf, dchi2_ext, chi2_red)
    a_l, b_l = 0.0, d_best
    for _ in range(16):
        mid = 0.5 * (a_l + b_l)
        if prof_dchi2(mid) > 1.0:
            a_l = mid
        else:
            b_l = mid
    d_lo_stat = 0.5 * (a_l + b_l)

    # Right 68% statistical bound (bisection in [d_best, d_hi_cap])
    d_hi_cap = min(1.5, 1.5 * d_max)
    if prof_dchi2(d_hi_cap) <= 1.0:
        # Upper bound unconstrained (profile saturated at deep d or low SNR)
        return _not_estimated(NOT_ESTIMATED_UNCONSTRAINED, dchi2_surf, dchi2_ext, chi2_red)
    a_r, b_r = d_best, d_hi_cap
    for _ in range(16):
        mid = 0.5 * (a_r + b_r)
        if prof_dchi2(mid) > 1.0:
            b_r = mid
        else:
            a_r = mid
    d_hi_stat = 0.5 * (a_r + b_r)

    # Propagate soil-density prior uncertainty (optical depth tau ~ rho * d -> d ~ 1 / rho)
    sys_lo = d_best - d_best / (1.0 + rho_rel_prior) if rho_rel_prior > 0.0 else 0.0
    sys_hi = d_best / max(1.0 - rho_rel_prior, 0.2) - d_best if rho_rel_prior > 0.0 else 0.0
    d_lo = max(0.0, d_best - float(np.hypot(d_best - d_lo_stat, sys_lo)))
    d_hi = d_best + float(np.hypot(d_hi_stat - d_best, sys_hi))

    # Sanity guard: reject absurdly loose intervals (> 1.0 m full width)
    if (d_hi - d_lo) > 1.0 or d_lo <= 0.0:
        return _not_estimated(NOT_ESTIMATED_UNCONSTRAINED, dchi2_surf, dchi2_ext, chi2_red)

    return DepthEstimate(
        depth_m=round(d_best, 3),
        depth_lo_m=round(d_lo, 3),
        depth_hi_m=round(d_hi, 3),
        depth_method=DEPTH_METHOD,
        dchi2_surface=dchi2_surf,
        dchi2_extended=dchi2_ext,
        chi2_red=chi2_red,
    )


def _local_l3_patch(survey: Survey, l3_entry: dict, nuclide: str, cfg: Config,
                    patch_mask: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Reconstruct exact unsmoothed, unclipped, stripped L3 net cps and variance on `patch_mask`."""
    lt = cfg.live_time_s
    quantum = float(l3_entry.get("count_quantum") or count_quantum(survey.spectra))
    spec_p = survey.spectra[patch_mask].astype(float)
    c = line_net(spec_p, nuclide, cfg) / lt
    v = _net_var(spec_p, nuclide, cfg, quantum) / (lt * lt)
    for p, kp in (l3_entry.get("stripped") or {}).items():
        if kp > 0.0 and p in cfg.nuclides:
            c = c - kp * (line_net(spec_p, p, cfg) / lt)
            v = v + (kp * kp) * (_net_var(spec_p, p, cfg, quantum) / (lt * lt))
    med = float(l3_entry.get("cold_median_cps", 0.0))
    return c - med, v


def estimate_hotspot_depths(survey: Survey, l3: dict, hotspots: list[dict],
                            cfg: Config) -> list[DepthEstimate]:
    """Estimate burial depth for every detected hotspot from its L3 unmixed photopeak map."""
    g = survey.grid
    h = float(survey.detector_height_m) if survey.detector_height_m else float(cfg.detector_height_m)
    valid = np.isfinite(survey.h10) & np.isfinite(survey.spectra).all(-1)
    yy, xx = np.mgrid[:len(g.ys), :len(g.xs)]
    X = g.xs[xx]
    Y = g.ys[yy]
    step = max(g.dx, g.dy)
    max_shift = max(MAX_CENTER_SHIFT_M, 1.5 * step)

    estimates: list[DepthEstimate] = []
    for hs in hotspots:
        nuc = hs.get("nuclide")
        if not nuc or nuc == "unknown" or nuc not in cfg.nuclides:
            estimates.append(_not_estimated(NOT_ESTIMATED_UNKNOWN))
            continue
        entry = l3.get(nuc)
        if not entry or not entry.get("present"):
            estimates.append(_not_estimated(NOT_ESTIMATED_UNKNOWN))
            continue

        e0, n0 = float(hs["e"]), float(hs["n"])
        r = np.hypot(X - e0, Y - n0)

        # Boundary coverage check: ideal full-grid cell count inside r <= 2.5 m
        r_inner = max(2.5, 2.0 * step)
        n_ideal = int(np.sum((np.arange(-int(np.ceil(r_inner / g.dy)), int(np.ceil(r_inner / g.dy)) + 1)[:, None] * g.dy) ** 2
                             + (np.arange(-int(np.ceil(r_inner / g.dx)), int(np.ceil(r_inner / g.dx)) + 1)[None, :] * g.dx) ** 2
                             <= r_inner ** 2))
        n_inner = int(np.sum(valid & (r <= r_inner)))
        if n_ideal > 0 and n_inner / n_ideal < MIN_INNER_COVERAGE:
            estimates.append(_not_estimated(NOT_ESTIMATED_EDGE))
            continue

        # Local fitting patch, Voronoi-isolated from other hotspots
        r_fit = max(6.5, min(10.0, 2.0 * float(hs.get("radius_m", 2.0))))
        patch = valid & (r <= r_fit)
        for other in hotspots:
            if other["id"] != hs["id"]:
                ro = np.hypot(X - float(other["e"]), Y - float(other["n"]))
                patch &= (r < 0.9 * ro)
        if int(patch.sum()) < MIN_PATCH_CELLS:
            estimates.append(_not_estimated(NOT_ESTIMATED_LOW_SNR))
            continue

        net_p, var_p = _local_l3_patch(survey, entry, nuc, cfg, patch)
        # Check peak SNR inside inner 1.5*step around hotspot
        near_pk = r[patch] <= 1.5 * step
        if not near_pk.any():
            estimates.append(_not_estimated(NOT_ESTIMATED_LOW_SNR))
            continue
        snr_pk = float(np.nanmax(net_p[near_pk] / np.sqrt(np.maximum(var_p[near_pk], 1e-12))))
        if snr_pk < cfg.significance_sigma:
            estimates.append(_not_estimated(NOT_ESTIMATED_LOW_SNR))
            continue

        lines = list(entry.get("lines_kev") or map_lines(nuc, cfg))
        est = fit_buried_depth(
            X[patch], Y[patch], net_p, var_p,
            x_init=e0, y_init=n0, h=h, lines_kev=lines,
            rho0=cfg.soil_density_g_cm3, max_shift_m=max_shift,
            line_intensities=cfg.line_intensities,
        )
        estimates.append(est)
    return estimates
