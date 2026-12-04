"""Task 4 exploration: grid, dose range, summed / hot / cold spectra, naive nuclide windows.

Run: uv run t4_hotspots_explore.py   (expects data/hotspots/ extracted from Dataset.zip)
"""

from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import rasterio

ROOT = Path(__file__).parent
DATA = ROOT / "data/hotspots"
OUT = ROOT / "out/t4"
KEV_PER_CH = 3.0
LINES = {"Co-57": [122.1, 136.5], "Co-60": [1173.2, 1332.5], "Cs-137": [661.7],
         "Ir-192": [296.0, 308.5, 316.5, 468.1], "K-40": [1460.8], "Bi-214": [609.3, 1764.5],
         "Tl-208": [583.2, 2614.5]}


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    df = pd.read_csv(DATA / "Hackathon_data.csv")
    spec = df.filter(like="ch_").to_numpy(float)
    xs, ys = np.unique(df.X), np.unique(df.Y)
    print(f"points {len(df)}, unique X {xs.size} (step {np.diff(xs).mean():.3f} m), "
          f"unique Y {ys.size} (step {np.diff(ys).mean():.3f} m)")
    h = df.H10.to_numpy() * 1e6
    print(f"H*(10) µSv/h: min {h.min():.3f}, median {np.median(h):.3f}, max {h.max():.1f}; "
          f">1: {(h > 1).sum()}, >10: {(h > 10).sum()}, >100: {(h > 100).sum()}")
    print(f"counts/spectrum: median {np.median(spec.sum(1)):.0f}, max {spec.sum(1).max():.0f}")

    with rasterio.open(DATA / "Complete_dose_map.tif") as tif:
        print(f"GeoTIFF {tif.width}x{tif.height}, crs {tif.crs}, bounds {tif.bounds}, res {tif.res}")
        grid = tif.read(1) * 1e6

    energy = (np.arange(spec.shape[1]) + 0.5) * KEV_PER_CH
    cold = spec[h < np.percentile(h, 20)].mean(0)
    hot = spec[h > np.percentile(h, 99)].mean(0)
    fig, ax = plt.subplots(figsize=(15, 6))
    ax.semilogy(energy, spec.mean(0), label="mean of all points")
    ax.semilogy(energy, hot, label="mean of hottest 1 %")
    ax.semilogy(energy, cold, label="mean of coldest 20 %")
    for name, es in LINES.items():
        for e in es:
            ax.axvline(e, color="grey", lw=0.5, ls=":")
            ax.text(e, ax.get_ylim()[1] * 0.5, name, rotation=90, fontsize=7)
    ax.set_xlabel("keV")
    ax.legend()
    fig.savefig(OUT / "spectra_hot_cold.png", dpi=100)

    # Gross window counts (FWHM ~ 7 % * sqrt(662 E)); naive, no stripping — exploration only.
    fig, axs = plt.subplots(2, 4, figsize=(18, 8))
    axs[0, 0].imshow(np.log10(grid), cmap="inferno")
    axs[0, 0].set_title("log10 H*(10) GeoTIFF [µSv/h]")
    nx, ny = xs.size, ys.size
    order = np.lexsort((df.X, -df.Y))  # rows top (north) -> bottom, cols west -> east
    for ax, (name, es) in zip(axs.flat[1:], LINES.items()):
        e = es[0]
        fwhm = 0.07 * np.sqrt(661.7 * e)
        win = (energy > e - fwhm) & (energy < e + fwhm)
        m = spec[order][:, win].sum(1).reshape(ny, nx)
        ax.imshow(m, cmap="viridis")
        ax.set_title(f"{name} gross {e:.0f}±{fwhm:.0f} keV")
    for ax in axs.flat:
        ax.axis("off")
    fig.tight_layout()
    fig.savefig(OUT / "gross_window_maps.png", dpi=80)


if __name__ == "__main__":
    main()
