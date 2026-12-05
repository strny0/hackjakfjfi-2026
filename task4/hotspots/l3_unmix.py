"""Level 3: per-nuclide net count-rate maps.

The per-point net counts come from `windows.analyse` (window minus side-band continuum,
natural background removed with the median of the cleanest points, higher-energy present
nuclides stripped); a nuclide's value is the sum of its windows (Co-60: 1173 + 1332 keV).
Net rate = net counts / live time, uncertainty = sqrt(propagated variance) / live time.

Per nuclide:

* `maps/<n>_cps.tif`: raw net cps, no smoothing, no clipping (best for hotspot positions);
  `maps/<n>_err.tif`: its 1-sigma uncertainty.
* `maps/<n>_cps.geojson`: contour polygons of the 3x3 mean (noise sigma / 3) at the Currie
  detection limit L_D = (k^2 q + 2 k sigma_0) / T with k = 1.645 (alpha = beta = 5 %; 2.71 + 3.29
  sigma_0 for q = 1), sigma_0 = median net uncertainty [counts] of the natural-background
  reference points (the null standard deviation of the net, side-band error included), and at
  every decade (1, 10, 100, ... cps) up to the maximum. Only for present nuclides; an absent one
  gets an empty collection, its GeoTIFFs are still written so the residual can be inspected.
* `maps/<n>_cps.png` and `maps/nuclide_maps.png`: quick-look figures.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.colors import LogNorm  # noqa: E402
import numpy as np  # noqa: E402
from scipy import ndimage as ndi  # noqa: E402

from .config import Config  # noqa: E402
from .io import Survey  # noqa: E402
from .l1_isolines import cell_polygons, polygon_feature  # noqa: E402
from .rasterio_io import write_geotiff  # noqa: E402
from .spectra import currie_limits  # noqa: E402
from .windows import WindowAnalysis, analyse  # noqa: E402


def map_lines(name: str, cfg: Config) -> list[float]:
    """All lines of the nuclide: every window enters the nuclide's net."""
    return sorted(float(e) for e in cfg.nuclides[name])


def contour_levels(ld: float, max_cps: float) -> list[float]:
    """L_D, then every decade above it below the maximum of the smoothed map."""
    if not (ld > 0 and max_cps > ld):
        return [ld] if ld > 0 else []
    return [ld] + [10.0 ** e for e in range(math.ceil(math.log10(ld * 1.0001)),
                                            math.ceil(math.log10(max_cps)))]


def run_l3(survey: Survey, cfg: Config, wa: WindowAnalysis | None = None) -> dict[str, dict]:
    """Write maps/<nuclide>_cps{.tif,.geojson,.png} and _err.tif for every candidate."""
    wa = wa or analyse(survey, cfg)
    out = Path(cfg.out_dir) / "maps"
    out.mkdir(parents=True, exist_ok=True)
    grid, lt, valid = survey.grid, cfg.live_time_s, wa.valid
    results: dict[str, dict] = {}
    for nuc in cfg.nuclides:
        present = nuc in wa.present
        cps = np.where(valid, wa.nuc_net[nuc] / lt, np.nan)
        err = np.where(valid, np.sqrt(np.maximum(wa.nuc_var[nuc], 0.0)) / lt, np.nan)
        sig_bg = float(np.median(err[wa.bg_ref]))
        ld = currie_limits(sig_bg * lt, q_eff=wa.quantum, live_time_s=lt)[1]
        sm = ndi.uniform_filter(np.where(valid, cps, 0.0), 3, mode="nearest")
        sm = np.where(valid, sm, np.nan)
        max_raw = float(np.nanmax(cps))
        max_sm = float(np.nanmax(sm))
        write_geotiff(out / f"{nuc}_cps.tif", cps, grid)
        write_geotiff(out / f"{nuc}_err.tif", err, grid)

        levels = contour_levels(ld, max_sm) if present else []
        feats = []
        for lv in levels:
            mp = cell_polygons(sm, grid, lv)
            if mp.is_empty:
                continue
            feats.append(polygon_feature(mp, {"nuclide": nuc, "level_cps": round(float(lv), 3),
                                              "is_detection_limit": bool(lv == ld),
                                              "area_m2": round(mp.area, 1)}))
        iy, ix = np.unravel_index(int(np.nanargmax(cps)), cps.shape)
        loss = max_sm / max_raw if max_raw > 0 else float("nan")
        (out / f"{nuc}_cps.geojson").write_text(json.dumps({
            "type": "FeatureCollection", "name": f"{nuc}_cps",
            "properties": {"nuclide": nuc, "present": present,
                           "unit": "net counts per second in photopeak window(s)",
                           "windows_keV": wa.windows[nuc], "detection_limit_cps": round(ld, 3),
                           "max_cps_raw": round(max_raw, 2), "smoothing_for_polygons": "3x3 mean",
                           "peak_loss_by_smoothing": round(loss, 3) if math.isfinite(loss) else None},
            "features": feats}))
        _plot(nuc, cps, ld, feats_levels(feats), grid, present, out / f"{nuc}_cps.png", sm)
        results[nuc] = {
            "present": present, "max_cps": max_raw, "max_cps_smoothed": max_sm,
            "levels_cps": [f["properties"]["level_cps"] for f in feats],
            "noise_cps": sig_bg, "detection_limit_cps": ld,
            "max_index": [int(iy), int(ix)], "max_xy": [float(grid.xs[ix]), float(grid.ys[iy])],
            "max_err_cps": float(err[iy, ix]),
            "points_above_ld": int(np.sum(cps[valid] > ld)),
            "negative_3sigma": int(np.sum(cps[valid] < -3 * err[valid])),
            "lines_kev": map_lines(nuc, cfg), "windows_kev": wa.windows[nuc],
            "count_quantum": wa.quantum,
            # per-point arrays for depth estimation (not serialised)
            "net_cps": cps, "var_cps": err ** 2,
        }
    _overview(results, cfg, grid, Path(cfg.out_dir) / "maps" / "nuclide_maps.png")
    return results


def feats_levels(feats: list[dict]) -> list[float]:
    return [f["properties"]["level_cps"] for f in feats]


def _extent(grid) -> tuple[float, float, float, float]:
    xmin, ymin, xmax, ymax = grid.bounds
    return xmin, xmax, ymin, ymax


def _plot(name, cps, ld, levels, grid, present, path: Path, sm) -> None:
    fig, ax = plt.subplots(figsize=(7, 6))
    vmax = float(np.nanmax(cps))
    if present and vmax > ld > 0:
        im = ax.imshow(np.clip(cps, ld / 3, None), origin="lower", extent=_extent(grid),
                       cmap="viridis", norm=LogNorm(ld / 3, vmax))
    else:
        im = ax.imshow(cps, origin="lower", extent=_extent(grid), cmap="RdBu_r",
                       vmin=-max(abs(np.nanmin(cps)), vmax, 1e-9), vmax=max(abs(np.nanmin(cps)), vmax, 1e-9))
    fig.colorbar(im, ax=ax, label="net count rate [cps]")
    if levels:
        ax.contour(grid.xs, grid.ys, np.nan_to_num(sm, nan=-np.inf), levels=sorted(levels),
                   colors=["w"] + ["cyan"] * (len(levels) - 1), linewidths=1.0)
    ax.set_title(f"{name}: net count rate ({'present' if present else 'absent: residual'})")
    ax.ticklabel_format(useOffset=False, style="plain")
    fig.tight_layout()
    fig.savefig(path, dpi=110)
    plt.close(fig)


def _overview(results: dict, cfg: Config, grid, path: Path) -> None:
    present = [n for n, r in results.items() if r["present"]]
    if not present:
        return
    fig, axs = plt.subplots(1, len(present), figsize=(6.5 * len(present), 5.8), squeeze=False)
    for ax, nuc in zip(axs[0], present):
        r = results[nuc]
        cps, ld = r["net_cps"], r["detection_limit_cps"]
        im = ax.imshow(np.clip(cps, ld / 3, None), origin="lower", extent=_extent(grid), cmap="viridis",
                       norm=LogNorm(ld / 3, max(float(np.nanmax(cps)), ld)))
        fig.colorbar(im, ax=ax, label="net cps (raw, clipped at L_D/3)", shrink=0.8)
        ax.set_title(f"{nuc}: net count rate, contours at L_D (white) and decades")
        ax.ticklabel_format(useOffset=False, style="plain")
        sm = ndi.uniform_filter(np.nan_to_num(cps), 3, mode="nearest")
        if r["levels_cps"]:
            ax.contour(grid.xs, grid.ys, sm, levels=sorted(r["levels_cps"]),
                       colors=["w"] + ["cyan"] * (len(r["levels_cps"]) - 1), linewidths=1.0)
    fig.tight_layout()
    fig.savefig(path, dpi=150)
    plt.close(fig)
