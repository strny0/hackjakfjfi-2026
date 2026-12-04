"""Figures for the task-selection report (docs/report/). Run after the t1..t4 exploration scripts.

Run: uv run report_figures.py
"""

from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import SimpleITK as sitk

import t3_sct_explore as t3

ROOT = Path(__file__).parent
OUT = ROOT / "../../docs/report/figures"
INK, INK2, GRID = "#191919", "#666666", "#e7e7e7"
BLUE, ORANGE, AQUA, YELLOW, RED = "#257de0", "#f47230", "#00b894", "#f2a600", "#ec4647"
plt.rcParams.update({"font.size": 8, "axes.edgecolor": "#c2c2c2", "axes.labelcolor": INK2, "xtick.color": INK2,
                     "ytick.color": INK2, "axes.titlesize": 9, "axes.titlecolor": INK, "axes.grid": False,
                     "grid.color": GRID, "grid.linewidth": 0.5, "axes.spines.top": False,
                     "axes.spines.right": False, "lines.linewidth": 1.2, "legend.frameon": False})


def save(fig, name: str) -> None:
    fig.savefig(OUT / name, dpi=200, bbox_inches="tight")
    plt.close(fig)


def xrf() -> None:
    cube = np.load(ROOT / "out/t1/cube.npy")
    gain, offset = np.load(ROOT / "out/t1/calib.npy")
    energy = offset + gain * np.arange(cube.shape[2])

    def roi(e_kev: float, half: float = 0.12) -> np.ndarray:
        return cube[:, :, (energy > e_kev - half) & (energy < e_kev + half)].sum(2).astype(float)

    fig, ax = plt.subplots(figsize=(7.2, 2.4))
    ax.semilogy(energy, cube.sum((0, 1)) + 1, color=BLUE)
    ax.grid(axis="y")
    for name, e in [("Ar K / Ag L", 2.98), ("Ca K", 3.69), ("Fe K", 6.40), ("Cu Kα", 8.05), ("Cu Kβ", 8.91),
                    ("Au Lα", 9.71), ("Pb Lα", 10.55), ("Au Lβ", 11.44), ("Mo Compton", 16.4),
                    ("Mo Kα Rayleigh", 17.44), ("Ag Kα", 22.16), ("Ag Kβ", 24.94)]:
        i = np.argmin(abs(energy - e))
        ax.annotate(name, (e, cube.sum((0, 1))[i - 3:i + 4].max()), xytext=(0, 4), textcoords="offset points",
                    rotation=90, fontsize=6.5, color=INK, ha="center", va="bottom")
    ax.set(xlabel="photon energy [keV] (calibrated on NIST SRM 1412)", ylabel="counts, all 5300 pixels",
           xlim=(1, 27), ylim=(1e3, 3e9))
    save(fig, "t1_spectrum.png")

    ag_l, ag_k, cu, au = roi(2.98), roi(22.16, 0.25), roi(8.05), roi(9.71)
    fig, axs = plt.subplots(1, 4, figsize=(7.2, 1.35))
    for ax, (title, m) in zip(axs, [("Cu Kα 8.0 keV", cu), ("Ag Kα 22.2 keV (deep)", ag_k),
                                    ("Au Lα 9.7 keV (gilding?)", au),
                                    ("Ag L / Ag K (depth or tilt)", ag_l / np.maximum(ag_k, 1))]):
        lo, hi = np.percentile(m, [1, 99])
        ax.imshow(m, cmap="Greys_r", vmin=lo, vmax=hi, interpolation="nearest")
        ax.set_title(title, fontsize=7)
        ax.axis("off")
    axs[0].text(0, 58, "3.0 × 1.6 mm, 30 µm pixels; bright = more counts", fontsize=6, color=INK2, va="top")
    save(fig, "t1_maps.png")


def tepc() -> None:
    df = pd.read_csv(ROOT / "out/t2/task1_parsed.csv", parse_dates=["time"])
    dt_h = df.time.diff().dt.total_seconds().fillna(60) / 3600
    gle = (pd.Timestamp("2005-01-20 06:48"), pd.Timestamp("2005-01-20 07:50"))
    fig, axs = plt.subplots(4, 1, figsize=(7.2, 4.6), sharex=True,
                            gridspec_kw={"height_ratios": [2.2, 1, 1, 1], "hspace": 0.25})
    axs[0].semilogy(df.time, df.dose_eq_nsv / dt_h / 1e3, color=ORANGE, label="dose equivalent rate H [µSv/h]")
    axs[0].semilogy(df.time, df.dose_ngy / dt_h / 1e3, color=BLUE, label="absorbed dose rate D [µGy/h]")
    axs[0].legend(loc="upper right", fontsize=7)
    axs[0].annotate("GLE 69 solar storm", (pd.Timestamp("2005-01-20 07:14"), 110), xytext=(30, -6),
                    textcoords="offset points", fontsize=7, color=INK)
    axs[1].plot(df.time, df.alt / 1000, color=INK2)
    axs[1].set_ylabel("alt. [km]")
    axs[2].plot(df.time, df.temp, color=INK2)
    axs[2].set_ylabel("T [°C]")
    axs[3].plot(df.time, df.hv, color=INK2)
    axs[3].set_ylabel("HV [V]")
    axs[3].set_ylim(-745, -725)
    for ax in axs:
        ax.axvspan(*gle, color=YELLOW, alpha=0.18, lw=0)
        ax.grid(axis="y")
    axs[2].text(gle[1], 31, "  T and HV jump inside the storm window:\n  physics or instrument fault?", fontsize=6.5,
                color=INK, va="top")
    fig.align_ylabels(axs)
    axs[3].xaxis.set_major_formatter(matplotlib.dates.DateFormatter("%H:%M"))
    axs[3].set_xlabel("20 Jan 2005, time in file")
    save(fig, "t2_gle.png")


def sct() -> None:
    fig, axs = plt.subplots(2, 3, figsize=(7.2, 4.9))
    for row, n in zip(axs, (1, 5)):
        case = next((t3.DATA / "pCT_Data" / f"pCT_{n}").iterdir())
        pct = sitk.GetArrayFromImage(t3.read_series(case)).astype(np.float32)
        sct_img = sitk.GetArrayFromImage(t3.read_series(t3.DATA / "sCT_data (deformed)" / f"sCT_{n}"))
        diff = sct_img.astype(np.float32) - pct
        body = pct > -500
        filled = (sct_img > -900).sum((1, 2)) >= 50
        err = (np.abs(diff) * body).sum((1, 2))
        z = int(np.argmax(np.where(filled, err, -1)))
        print(f"case {n}: {int((~filled).sum())} empty sCT slices, figure slice {z}")
        for ax, im, title in zip(row, [pct[z], sct_img[z], diff[z]],
                                 ["planning CT", "synthetic CT", "sCT − pCT"]):
            if "−" in title:
                h = ax.imshow(im[60:460, 30:480], cmap="RdBu_r", vmin=-500, vmax=500)
            else:
                ax.imshow(im[60:460, 30:480], cmap="gray", vmin=-1000, vmax=600)
            ax.set_title(f"case {n}: {title}", fontsize=7.5)
            ax.axis("off")
    cb = fig.colorbar(h, ax=axs[:, 2], shrink=0.6, label="HU (blue = sCT too low)")
    cb.outline.set_visible(False)
    save(fig, "t3_cases.png")


def hotspots() -> None:
    import rasterio  # noqa: F401  (keeps the dependency explicit; the map below uses the CSV grid)

    df = pd.read_csv(ROOT / "data/hotspots/Hackathon_data.csv")
    spec = df.filter(like="ch_").to_numpy(float)
    energy = (np.arange(spec.shape[1]) + 0.5) * 3.0
    order = np.lexsort((df.X, -df.Y))
    ny, nx = np.unique(df.Y).size, np.unique(df.X).size
    h = (df.H10.to_numpy() * 1e6)[order].reshape(ny, nx)

    def win(e: float) -> np.ndarray:
        fwhm = 46.3 * np.sqrt(e / 662)
        return spec[:, (energy > e - fwhm / 2) & (energy < e + fwhm / 2)].sum(1)

    hcs, hco = np.argsort(win(661.7))[-15:], np.argsort(win(1332.5))[-15:]
    cold = spec[df.H10 < df.H10.quantile(0.2)].mean(0)
    fig, (a, b) = plt.subplots(1, 2, figsize=(7.2, 2.9), gridspec_kw={"width_ratios": [1, 1.5]}, layout="constrained")
    im = a.imshow(np.log10(h), cmap="Blues", extent=(0, nx, 0, ny))
    a.contour(np.flipud(np.log10(h)), levels=[0, 1], colors=[ORANGE, RED], linewidths=1.0,
              extent=(0, nx, 0, ny))
    a.set_title("H*(10), isolines 1 (orange) and 10 µSv/h (red)", fontsize=7)
    a.set(xlabel="east [m]", ylabel="north [m]")
    cb = fig.colorbar(im, ax=a, shrink=0.7, location="bottom", label="log10 H*(10) [µSv/h]")
    cb.outline.set_visible(False)
    for s, c, lab in [(cold, INK2, "coldest 20 % (background)"), (spec[hcs].mean(0), BLUE, "Cs-137 hotspot"),
                      (spec[hco].mean(0), AQUA, "Co-60 hotspot")]:
        b.semilogy(energy, s + 0.01, color=c, label=lab)
    for e, lab in [(122, "Co-57?"), (468, "Ir-192 468?"), (662, "Cs-137"), (1173, "Co-60"), (1332, "Co-60"),
                   (1461, "K-40")]:
        b.axvline(e, color=GRID, lw=0.8, zorder=0)
        b.text(e, 9e4, lab, rotation=90, fontsize=6, color=INK2, ha="right", va="top")
    b.text(780, 4e2, "Cs-137 Compton edge (477 keV)\nsits on the Ir-192 window", fontsize=6.5, color=INK)
    b.set(xlim=(50, 1600), ylim=(0.3, 1e5), xlabel="energy [keV]", ylabel="mean counts / channel / 180 s")
    b.legend(fontsize=6.5, loc="lower left")
    b.grid(axis="y")
    save(fig, "t4_hotspots.png")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    xrf()
    tepc()
    sct()
    hotspots()
