"""Task 4: generate 8 genuinely blind, fresh-seed synthetic survey variants (Finding 13).

Unlike `t4_make_variants.py` (which adds one source on top of the original survey),
every variant here is built from scratch on a new EPSG:3045 grid (shifted origin, varied
dimensions/spacing/live-time/gaps) using a pure natural K/U/Th background derived from
the real P10 cold spectrum with the global 662 keV Cs-137 fallout stripped out.

Run: examples/prototype/.venv/Scripts/python.exe examples/prototype/t4_make_blind_variants.py
Out: examples/prototype/out/t4_blind/<name>/{Hackathon_data.csv, Complete_dose_map.tif, readme.txt, truth.json}
"""
from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import from_origin
from scipy.optimize import curve_fit
from scipy.special import erfc

ROOT = Path(__file__).parent
sys.path.insert(0, str(ROOT))
import t4_make_variants as mv  # noqa: E402

OUT_BLIND = ROOT / "out/t4_blind"


def natural_background_template(d: dict, cal: dict) -> tuple[np.ndarray, float]:
    """Pure natural K/U/Th 180 s spectrum + dose rate [uSv/h] from P10 with Cs-137 stripped."""
    h = d["h10"] * 1e6
    p10 = h <= np.percentile(h, 10)
    sp = d["spec"][p10].mean(0).astype(float)
    e = mv.E
    w = (e >= 580) & (e <= 760)

    def pk_mod(ee, a, mu, sig, c0, c1):
        return a * np.exp(-0.5 * ((ee - mu) / sig) ** 2) + c0 + c1 * (ee - 662.0)

    p, _ = curve_fit(pk_mod, e[w], sp[w], p0=[90.0, 666.0, 22.0, 25.0, -0.1])
    pk_area = p[0] * abs(p[2]) * np.sqrt(2 * np.pi) / mv.KEV_PER_CH
    pt_cs = mv.peak_to_total(cal, 661.66)
    cont_area = pk_area * (1.0 - pt_cs) / pt_cs
    nat = sp - p[0] * np.exp(-0.5 * ((e - p[1]) / p[2]) ** 2) - cont_area * cal["cs_continuum"]
    nat = np.clip(nat, 0.1, None)
    cs_dose = (pk_area + cont_area) / cal["counts_per_uSv_h"]["Cs-137"]
    nat_h = max(float(np.median(h[p10])) - cs_dose, 0.08)
    return nat, nat_h


def make_grid(nx: int, ny: int, step: float, shift_e: float, shift_n: float, base_e: float, base_n: float):
    xs = base_e + shift_e + step * np.arange(nx, dtype=float)
    ys = base_n + shift_n + step * np.arange(ny, dtype=float)
    gx, gy = np.meshgrid(xs, ys)
    return xs, ys, gx, gy


def terrain_bg_field(gx: np.ndarray, gy: np.ndarray, rng: np.random.Generator, amp: float = 0.15) -> np.ndarray:
    """Smooth realistic spatial terrain variation of natural background around 1.0."""
    x_n = (gx - gx.mean()) / max(gx.max() - gx.min(), 1.0)
    y_n = (gy - gy.mean()) / max(gy.max() - gy.min(), 1.0)
    ph1, ph2 = rng.uniform(0, 2 * np.pi, size=2)
    field = (
        1.0
        + 0.55 * amp * np.sin(2.0 * np.pi * (0.7 * x_n + 0.4 * y_n) + ph1)
        + 0.45 * amp * np.cos(2.0 * np.pi * (0.3 * x_n - 0.8 * y_n) + ph2)
    )
    return np.clip(field, 0.5, 2.0)


def eval_point_source(gx: np.ndarray, gy: np.ndarray, x0: float, y0: float, h0: float, he: float) -> np.ndarray:
    return h0 * he**2 / ((gx - x0) ** 2 + (gy - y0) ** 2 + he**2)


def eval_disk_source(gx: np.ndarray, gy: np.ndarray, x0: float, y0: float, h0: float,
                     radius_m: float, h_det: float = 1.05) -> np.ndarray:
    """Uniform circular surface disk of radius `radius_m`, normalised to peak `h0` at (x0, y0)."""
    # 2D quadrature inside disk of radius `radius_m`
    n_r, n_th = 10, 24
    rs = (np.arange(n_r) + 0.5) / n_r * radius_m
    ths = np.linspace(0, 2 * np.pi, n_th, endpoint=False)
    rr, tt = np.meshgrid(rs, ths)
    dx = (rr * np.cos(tt)).ravel()
    dy = (rr * np.sin(tt)).ravel()
    w = rr.ravel()
    w /= w.sum()
    acc = np.zeros_like(gx, dtype=float)
    for dxi, dyi, wi in zip(dx, dy, w):
        acc += wi / ((gx - (x0 + dxi)) ** 2 + (gy - (y0 + dyi)) ** 2 + h_det**2)
    peak = float(np.sum(w / (dx**2 + dy**2 + h_det**2)))
    return h0 * acc / peak


def add_buried_fields(cal: dict, nuc: str, gx: np.ndarray, gy: np.ndarray, x0: float, y0: float,
                      h0: float, depth_m: float, rho: float = 1.6, h_det: float = 1.05):
    """Return (hx_uSv_h [ny, nx], lam_180s [ny, nx, 1024]) for a buried point source."""
    lines = mv.NUCLIDES[nuc]
    H = depth_m + h_det
    r2 = (gx - x0) ** 2 + (gy - y0) ** 2
    R = np.sqrt(r2 + H * H)
    sec = R / H
    geom = (H * H) / (r2 + H * H)
    dose0 = sum(
        yld * mv.h10_per_fluence(e) * float(mv.soil_buildup(e, mv.soil_mu_m(e, rho) * depth_m))
        * np.exp(-mv.soil_mu_m(e, rho) * depth_m)
        for e, yld in lines
    )
    scale_fluence = h0 / dose0
    hx = np.zeros_like(gx, dtype=float)
    lam = np.zeros((*gx.shape, mv.E.size), dtype=float)
    for e, yld in lines:
        mu = mv.soil_mu_m(e, rho)
        tau = mu * depth_m * sec
        B = mv.soil_buildup(e, tau)
        prim = scale_fluence * yld * np.exp(-tau) * geom
        scat = prim * np.maximum(B - 1.0, 0.0)
        hx += prim * B * mv.h10_per_fluence(e)
        pt, pk, ct = mv.line_response_parts(cal, e)
        eff = cal["K"] * mv.nai_intrinsic_eff(e)
        s_sc = max(mv.fwhm(cal, e), 30.0)
        soil_ct = 0.5 * erfc((mv.E - 0.85 * e) / (np.sqrt(2) * s_sc)) * np.exp(-mv.E / max(0.5 * e, 120.0))
        soil_ct[mv.E < 30] = 0
        soil_ct /= max(soil_ct.sum(), 1e-30)
        lam += (eff * prim)[..., None] * (pt * pk + (1.0 - pt) * ct)[None, None, :]
        lam += (eff * scat)[..., None] * soil_ct[None, None, :]
    return hx, lam


def build_variant(
    name: str,
    seed: int,
    d: dict,
    cal: dict,
    nat_spec: np.ndarray,
    nat_h: float,
    nx: int,
    ny: int,
    step: float,
    shift_e: float,
    shift_n: float,
    sources: list[dict],
    note: str,
    bg_scale: float = 1.0,
    bg_var_amp: float = 0.15,
    live_time_s: float = 180.0,
    include_live_time_col: bool = False,
    gap_box: tuple[int, int, int, int] | None = None,
    north_up_tif: bool = True,
):
    rng = np.random.default_rng(seed)
    base_e, base_n = float(d["x"].min()), float(d["y"].min())
    xs, ys, gx, gy = make_grid(nx, ny, step, shift_e, shift_n, base_e, base_n)
    t_scale = live_time_s / 180.0

    # Pure natural background
    bg_rel = bg_scale * terrain_bg_field(gx, gy, rng, amp=bg_var_amp)
    hx_model = bg_rel * nat_h  # uSv/h
    lam = (bg_rel * t_scale)[..., None] * nat_spec[None, None, :]

    truth_sources = []
    for s in sources:
        nuc = s["nuclide"]
        x0 = float(xs[0] + s["gx"] * step)
        y0 = float(ys[0] + s["gy"] * step)
        h0 = float(s["H0_uSv_h"])
        kind = s.get("kind", "point")
        if kind == "point":
            hx = eval_point_source(gx, gy, x0, y0, h0, cal["h_eff_m"])
            lam = lam + (hx * t_scale)[..., None] * mv.nuclide_spectrum_per_uSv_h(cal, nuc)[None, None, :]
        elif kind == "disk":
            hx = eval_disk_source(gx, gy, x0, y0, h0, float(s["radius_m"]))
            lam = lam + (hx * t_scale)[..., None] * mv.nuclide_spectrum_per_uSv_h(cal, nuc)[None, None, :]
        elif kind == "buried":
            hx, lam_b = add_buried_fields(cal, nuc, gx, gy, x0, y0, h0, float(s["depth_m"]))
            lam = lam + lam_b * t_scale
        else:
            raise ValueError(f"unknown source kind {kind!r}")
        hx_model = hx_model + hx
        rec = dict(nuclide=nuc, kind=kind, x=round(x0, 2), y=round(y0, 2), peak_H10_excess_uSv_h=h0)
        if "depth_m" in s:
            rec["depth_m"] = float(s["depth_m"])
        if "radius_m" in s:
            rec["radius_m"] = float(s["radius_m"])
        truth_sources.append(rec)

    # Poisson counts (preserve count quantum = 6) + realistic H*(10) measurement noise
    spec_grid = mv.COUNT_QUANTUM * rng.poisson(np.maximum(lam, 0.0) / mv.COUNT_QUANTUM)
    nz = cal["h10_rel_noise"]
    h10_csv_grid = np.maximum(1e-6 * hx_model * (1.0 + nz * rng.standard_normal(hx_model.shape)), 1e-9)
    h10_tif_grid = np.maximum(1e-6 * hx_model * (1.0 + nz * rng.standard_normal(hx_model.shape)), 1e-9)

    keep = np.ones((ny, nx), dtype=bool)
    if gap_box is not None:
        i0, i1, j0, j1 = gap_box
        keep[j0:j1, i0:i1] = False
        h10_tif_grid = np.where(keep, h10_tif_grid, np.nan)

    out = OUT_BLIND / name
    out.mkdir(parents=True, exist_ok=True)
    ch_cols = ",".join(f"ch_{k}" for k in range(1024))
    header = ("X,Y,Z,H10,live_time_s," + ch_cols) if include_live_time_col else ("X,Y,Z,H10," + ch_cols)
    rows = [header]
    for iy in range(ny):
        for ix in range(nx):
            if not keep[iy, ix]:
                continue
            prefix = f"{gx[iy, ix]:.4f},{gy[iy, ix]:.4f},1.0500,{h10_csv_grid[iy, ix]:.9e}"
            if include_live_time_col:
                prefix += f",{live_time_s:g}"
            rows.append(prefix + "," + ",".join(map(str, spec_grid[iy, ix])))
    (out / "Hackathon_data.csv").write_text("\n".join(rows) + "\n")

    xmin = xs[0] - step / 2
    ymax = ys[-1] + step / 2
    if north_up_tif:
        tif_data = np.flipud(h10_tif_grid.astype(np.float32))
        tr = from_origin(xmin, ymax, step, step)
    else:
        from rasterio.transform import Affine
        tif_data = h10_tif_grid.astype(np.float32)
        tr = Affine(step, 0.0, xs[0], 0.0, step, ys[0])
    with rasterio.open(
        out / "Complete_dose_map.tif", "w", driver="GTiff", height=ny, width=nx, count=1,
        dtype="float32", crs="EPSG:3045", nodata=np.nan, transform=tr,
    ) as ds:
        ds.write(tif_data, 1)
    shutil.copy(mv.DATA / "readme.txt", out / "readme.txt")

    valid_model = hx_model[keep]
    present = {n: any(s["nuclide"] == n for s in truth_sources) for n in mv.NUCLIDES}
    truth = dict(
        variant=name,
        seed=seed,
        note=note,
        grid=dict(nx=nx, ny=ny, step_m=step, shift_e=shift_e, shift_n=shift_n,
                  missing_cells=int((~keep).sum())),
        live_time_s=live_time_s,
        include_live_time_col=include_live_time_col,
        nuclides_present=present,
        sources=truth_sources,
        levels_reached_uSv_h={str(lv): bool(valid_model.max() >= lv) for lv in (1, 10, 100)},
        max_H10_model_uSv_h=round(float(valid_model.max()), 3),
        crs="EPSG:3045",
    )
    (out / "truth.json").write_text(json.dumps(truth, indent=2))
    print(f"{name} (seed={seed}): grid={nx}x{ny}@{step}m lt={live_time_s:g}s "
          f"maxH10={valid_model.max():.2f} uSv/h present={[n for n, v in present.items() if v]}")


def main():
    d = mv.load_original()
    cal = mv.calibrate(d)
    nat_spec, nat_h = natural_background_template(d, cal)
    print(f"Pure natural background: H10={nat_h:.4f} uSv/h, sum={nat_spec.sum():.0f} counts/180s")

    specs = [
        dict(
            name="blind_no_source", seed=9001, nx=81, ny=81, step=1.0, shift_e=1200.0, shift_n=-800.0,
            sources=[], bg_scale=1.0, bg_var_amp=0.18,
            note="No man-made sources; spatially varying pure natural K/U/Th background",
        ),
        dict(
            name="blind_ir192_cs_compton", seed=9002, nx=71, ny=71, step=1.0, shift_e=-650.0, shift_n=420.0,
            sources=[
                dict(nuclide="Cs-137", kind="point", gx=34.2, gy=35.4, H0_uSv_h=40.0),
                dict(nuclide="Ir-192", kind="point", gx=40.5, gy=37.1, H0_uSv_h=1.8),
            ],
            note="Ir-192 (1.8 uSv/h) sitting 6.5 m from strong Cs-137 (40 uSv/h) on its Compton tail/edge",
        ),
        dict(
            name="blind_co60_surface_buried", seed=9003, nx=71, ny=61, step=1.5, shift_e=2400.0, shift_n=1500.0,
            sources=[
                dict(nuclide="Co-60", kind="point", gx=18.3, gy=41.2, H0_uSv_h=18.0),
                dict(nuclide="Co-60", kind="buried", gx=50.4, gy=19.6, H0_uSv_h=12.0, depth_m=0.25),
            ],
            note="Co-60 only (surface + buried 25 cm) on 1.5 m grid with no Cs-137",
        ),
        dict(
            name="blind_co57_and_ir192", seed=9004, nx=81, ny=81, step=1.0, shift_e=-1900.0, shift_n=-1100.0,
            sources=[
                dict(nuclide="Co-57", kind="point", gx=24.6, gy=25.3, H0_uSv_h=4.5),
                dict(nuclide="Ir-192", kind="point", gx=57.4, gy=54.8, H0_uSv_h=14.0),
            ],
            note="Co-57 + Ir-192 only (low/mid-energy pair, no Cs-137 or Co-60)",
        ),
        dict(
            name="blind_all_four_wide_range", seed=9005, nx=101, ny=101, step=1.0, shift_e=400.0, shift_n=-3100.0,
            sources=[
                dict(nuclide="Co-60", kind="point", gx=22.4, gy=21.7, H0_uSv_h=140.0),
                dict(nuclide="Cs-137", kind="point", gx=77.6, gy=24.3, H0_uSv_h=12.0),
                dict(nuclide="Ir-192", kind="point", gx=24.2, gy=76.5, H0_uSv_h=5.0),
                dict(nuclide="Co-57", kind="point", gx=76.3, gy=74.1, H0_uSv_h=2.5),
            ],
            note="All 4 candidate nuclides present across 140..2.5 uSv/h (reaches 100 uSv/h isoline)",
        ),
        dict(
            name="blind_buried_and_extended", seed=9006, nx=91, ny=91, step=1.0, shift_e=-300.0, shift_n=2200.0,
            sources=[
                dict(nuclide="Cs-137", kind="buried", gx=25.7, gy=61.8, H0_uSv_h=16.0, depth_m=0.22),
                dict(nuclide="Cs-137", kind="disk", gx=67.5, gy=27.5, H0_uSv_h=11.0, radius_m=3.0),
                dict(nuclide="Ir-192", kind="point", gx=64.2, gy=67.9, H0_uSv_h=7.0),
            ],
            note="Buried Cs-137 (22 cm) vs extended 3 m surface Cs-137 disk vs surface Ir-192",
        ),
        dict(
            name="blind_gap_edge_60s", seed=9007, nx=71, ny=71, step=1.0, shift_e=850.0, shift_n=750.0,
            sources=[
                dict(nuclide="Cs-137", kind="point", gx=34.5, gy=71.5, H0_uSv_h=30.0),
                dict(nuclide="Co-60", kind="point", gx=48.3, gy=26.4, H0_uSv_h=8.0),
            ],
            live_time_s=60.0, include_live_time_col=True, gap_box=(16, 25, 32, 41),
            note="60 s live_time_s CSV column + 9x9 NaN cutout + north-edge Cs-137 + interior Co-60",
        ),
        dict(
            name="blind_weak_co60_only", seed=9008, nx=81, ny=81, step=1.0, shift_e=-1400.0, shift_n=900.0,
            sources=[
                dict(nuclide="Co-60", kind="point", gx=43.2, gy=38.7, H0_uSv_h=0.25),
            ],
            bg_scale=1.8, bg_var_amp=0.20,
            note="Weak Co-60 (0.25 uSv/h, below 1 uSv/h isoline) under elevated 1.8x variable natural background",
        ),
    ]
    for sp in specs:
        build_variant(d=d, cal=cal, nat_spec=nat_spec, nat_h=nat_h, **sp)


if __name__ == "__main__":
    main()
