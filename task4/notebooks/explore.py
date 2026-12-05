"""Exploratory plots of the Task 4 dataset: what do H10, the GeoTIFF and the spectra capture?

Usage: python explore.py [Dataset.zip | extracted dir] [out_dir]
"""
import sys
import zipfile
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import rasterio
from matplotlib.colors import LinearSegmentedColormap, LogNorm

HERE = Path(__file__).resolve().parent
src = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parents[1] / "assignments/4/Dataset.zip"
out = Path(sys.argv[2]) if len(sys.argv) > 2 else HERE / "plots"
out.mkdir(parents=True, exist_ok=True)

# palette (dataviz reference instance)
INK, INK2, MUTED, GRID, SURF = "#0b0b0b", "#52514e", "#8a8984", "#e4e3df", "#fcfcfb"
S1, S2, S3, S4 = "#2a78d6", "#eb6834", "#1baf7a", "#6250d6"
SEQ = LinearSegmentedColormap.from_list(
    "blue", ["#f3f7fc", "#cde2fb", "#9ec5f4", "#6da7ec", "#3987e5", "#256abf", "#184f95", "#0d366b"])
plt.rcParams.update({
    "figure.facecolor": SURF, "axes.facecolor": SURF, "savefig.facecolor": SURF,
    "axes.edgecolor": GRID, "axes.labelcolor": INK2, "xtick.color": INK2, "ytick.color": INK2,
    "text.color": INK, "axes.titlecolor": INK, "axes.titleweight": "bold", "axes.titlesize": 11,
    "axes.titlelocation": "left", "font.size": 9, "axes.grid": True, "grid.color": GRID,
    "grid.linewidth": 0.6, "axes.spines.top": False, "axes.spines.right": False,
    "lines.linewidth": 1.4, "legend.frameon": False,
})

if src.suffix == ".zip":
    with zipfile.ZipFile(src) as z, z.open("Hackathon_data.csv") as f:
        d = pd.read_csv(f)
    tif_path = f"zip://{src}!Complete_dose_map.tif"
else:
    d = pd.read_csv(src / "Hackathon_data.csv")
    tif_path = src / "Complete_dose_map.tif"
spec = d.filter(like="ch_").to_numpy(float)
E = np.arange(1024) * 3 + 1.5  # channel centre, keV
T = 180.0
x0, y0 = d.X.min(), d.Y.min()
ix = np.rint(d.X - x0).astype(int).to_numpy()
iy = np.rint(d.Y - y0).astype(int).to_numpy()
n = ix.max() + 1
h10 = d.H10.to_numpy() * 1e6  # µSv/h


def grid(v):
    g = np.full((n, n), np.nan)
    g[iy, ix] = v
    return g


EXT = [-0.5, n - 0.5, -0.5, n - 0.5]


def mapax(ax, title):
    ax.set_title(title)
    ax.set_xlabel("easting − %.0f m" % x0)
    ax.set_ylabel("northing − %.0f m" % y0)
    ax.grid(False)
    ax.set_aspect("equal")


def fwhm(e):
    return 0.07 * 662 * np.sqrt(e / 662)


def net_window(e):
    """Net counts in E±1.25 FWHM with a linear continuum from 1-FWHM side bands, per point."""
    w = fwhm(e)
    pk = (E >= e - 1.25 * w) & (E < e + 1.25 * w)
    lo = (E >= e - 2.25 * w) & (E < e - 1.25 * w)
    hi = (E >= e + 1.25 * w) & (E < e + 2.25 * w)
    gross = spec[:, pk].sum(1)
    cont = (spec[:, lo].mean(1) + spec[:, hi].mean(1)) / 2 * pk.sum()
    return gross, gross - cont


# ---------- 1. dose-rate field ----------
fig, axs = plt.subplots(1, 3, figsize=(15, 4.8), gridspec_kw={"width_ratios": [1, 1, 1.1]})
g = grid(h10)
im = axs[0].imshow(g, origin="lower", extent=EXT, cmap=SEQ, norm=LogNorm(h10.min(), h10.max()))
cs = axs[0].contour(g, levels=[0.3, 1, 10], colors=[MUTED, INK2, INK], linewidths=[0.8, 1.2, 1.6], origin="lower", extent=EXT)
axs[0].clabel(cs, fmt="%g µSv/h", fontsize=7)
fig.colorbar(im, ax=axs[0], label="H*(10) rate [µSv/h]", shrink=0.85)
mapax(axs[0], "H*(10) rate from CSV (log scale)")

bins = np.logspace(np.log10(h10.min()), np.log10(h10.max()), 70)
axs[1].hist(h10, bins=bins, color=S1, edgecolor=SURF, linewidth=0.5)
axs[1].set_xscale("log"); axs[1].set_yscale("log")
for lv, lab in [(0.05, "natural\n0.05"), (0.2, "0.2"), (1, "1"), (10, "10"), (100, "100")]:
    axs[1].axvline(lv, color=MUTED, lw=0.8, ls="--")
    axs[1].text(lv, axs[1].get_ylim()[1], lab, ha="center", va="bottom", fontsize=7, color=INK2)
axs[1].set_xlabel("H*(10) rate [µSv/h]"); axs[1].set_ylabel("grid points")
axs[1].set_title("Distribution: most of the site is background", pad=18)
for lv in [1, 10, 100]:
    axs[1].text(0.98, 0.95 - 0.07 * [1, 10, 100].index(lv), f"≥ {lv:>3} µSv/h: {(h10 >= lv).sum():5d} pts  ({(h10 >= lv).mean():.1%})",
                transform=axs[1].transAxes, ha="right", va="top", fontsize=8, family="monospace", color=INK2)

with rasterio.open(tif_path) as r:
    tif = r.read(1).astype(float) * 1e6  # row 0 = southernmost row (positive y pixel size)
ratio = tif / g
im = axs[2].imshow(ratio, origin="lower", extent=EXT, cmap="RdBu_r", vmin=0.5, vmax=1.5)
fig.colorbar(im, ax=axs[2], label="GeoTIFF / CSV H10", shrink=0.85)
mapax(axs[2], "GeoTIFF vs CSV: same field, different noise")
fig.tight_layout(); fig.savefig(out / "1_dose_field.png", dpi=150); plt.close(fig)

# ---------- 2. spectra ----------
hot = h10 >= np.percentile(h10, 90)
cold = h10 <= np.percentile(h10, 50)
total = spec.sum(0)
mh, mc = spec[hot].mean(0) / T, spec[cold].mean(0) / T

CAND = {"Co-57": ([122.1, 136.5], S4), "Co-60": ([1173.2, 1332.5], S2),
        "Cs-137": ([661.7], S1), "Ir-192": ([296.0, 308.5, 316.5, 468.1], S3)}
NAT = {"Pb-214 352": 351.9, "Tl-208 583": 583.2, "Bi-214 609": 609.3, "Ac-228 911": 911.2,
       "Bi-214 1120": 1120.3, "Bi-214 1764": 1764.5, "K-40 1461": 1460.8, "Tl-208 2614": 2614.5}

fig, axs = plt.subplots(3, 1, figsize=(14, 12), sharex=True)
ax = axs[0]
ax.semilogy(E, total, color=INK2, lw=1)
ax.set_ylabel("counts / 3 keV"); ax.set_title("Summary spectrum: all 10 201 points summed (510 h of 180 s spectra)", pad=34)
ax2 = axs[1]
ax2.semilogy(E, mc, color=S3, label=f"cold: H10 ≤ P50 ({cold.sum()} pts)")
ax2.semilogy(E, mh, color=S2, label=f"hot: H10 ≥ P90 ({hot.sum()} pts)")
ax2.set_ylabel("counts / s / 3 keV (mean per point)"); ax2.legend(loc="upper right")
ax2.set_title("Mean spectrum of hot vs cold points")
ax3 = axs[2]
diff = mh - mc
ax3.plot(E, diff, color=INK2, lw=1)
ax3.axhline(0, color=MUTED, lw=0.8)
ax3.set_yscale("symlog", linthresh=1e-2)
ax3.set_ylabel("hot − cold [cps / 3 keV]"); ax3.set_xlabel("energy [keV]")
ax3.set_title("Difference: natural background cancels, man-made lines + their Compton continua remain")
for a in axs:
    for name, (lines, c) in CAND.items():
        for i, e in enumerate(lines):
            a.axvline(e, color=c, lw=1.1, alpha=0.85, label=None)
    for name, e in NAT.items():
        a.axvline(e, color=MUTED, lw=0.7, ls=":")
    a.set_xlim(0, 3072)
for name, (lines, c) in CAND.items():
    axs[0].text(lines[0], 1.02, name, color=INK, fontsize=8, rotation=90, ha="center", va="bottom",
                transform=axs[0].get_xaxis_transform())
    axs[0].plot([], [], color=c, label=name)
axs[0].plot([], [], color=MUTED, ls=":", label="natural lines")
axs[0].legend(loc="upper right", ncols=5)
for name, e in NAT.items():
    axs[2].text(e, 0.02, name, color=INK2, fontsize=7, rotation=90, ha="right", va="bottom",
                transform=axs[2].get_xaxis_transform())
fig.tight_layout(); fig.savefig(out / "2_spectra.png", dpi=150); plt.close(fig)

# zoom panels on the regions the hints warn about
fig, axs = plt.subplots(1, 4, figsize=(16, 4))
zooms = [("Co-57 region", 60, 220), ("Ir-192 region", 230, 520), ("Cs-137 vs Bi-214/Tl-208", 520, 760),
         ("Co-60 vs Bi-214/K-40", 1050, 1560)]
for ax, (t, a, b) in zip(axs, zooms):
    m = (E >= a) & (E <= b)
    ax.plot(E[m], mc[m], color=S3, label="cold")
    ax.plot(E[m], mh[m], color=S2, label="hot")
    for name, (lines, c) in CAND.items():
        for e in lines:
            if a <= e <= b:
                ax.axvline(e, color=c, lw=1.2); ax.text(e, 1.01, name, transform=ax.get_xaxis_transform(), fontsize=7, ha="center", va="bottom", rotation=90)
    for name, e in NAT.items():
        if a <= e <= b:
            ax.axvline(e, color=MUTED, lw=0.8, ls=":"); ax.text(e, 0.98, name.split()[0], transform=ax.get_xaxis_transform(), fontsize=7, ha="right", va="top", rotation=90, color=INK2)
    ax.set_yscale("log"); ax.set_title(t, pad=28); ax.set_xlabel("energy [keV]")
axs[0].set_ylabel("cps / 3 keV (mean per point)"); axs[0].legend()
fig.tight_layout(); fig.savefig(out / "3_spectral_zooms.png", dpi=150); plt.close(fig)

# ---------- 4. per-line window maps ----------
lines = [("Co-57 122", 122.1), ("Ir-192 317", 316.5), ("Cs-137 662", 661.7), ("Co-60 1173", 1173.2),
         ("Co-60 1332", 1332.5), ("K-40 1461", 1460.8), ("Bi-214 1764", 1764.5), ("Tl-208 2614", 2614.5)]
fig, axs = plt.subplots(2, 4, figsize=(17, 8.6))
for ax, (name, e) in zip(axs.ravel(), lines):
    _, net = net_window(e)
    cps = net / T
    g = grid(cps)
    lo, hi = np.percentile(cps, [2, 99.8])
    im = ax.imshow(g, origin="lower", extent=EXT, cmap=SEQ, vmin=lo, vmax=hi)
    fig.colorbar(im, ax=ax, shrink=0.8, label="net cps")
    mapax(ax, f"{name} keV — net window")
    ax.text(0.02, 0.02, f"median {np.median(cps):.2f} · max {cps.max():.1f} cps", transform=ax.transAxes,
            fontsize=7, color=INK, bbox=dict(fc=SURF, ec="none", alpha=0.8))
fig.suptitle("Net count rate per photopeak window (side-band continuum, no stripping) — low-energy windows "
             "still carry Compton leakage from higher lines", x=0.01, ha="left", fontsize=11, color=INK2)
fig.tight_layout(); fig.savefig(out / "4_window_maps.png", dpi=150); plt.close(fig)

# ---------- 5. consistency: counts vs dose ----------
fig, axs = plt.subplots(1, 2, figsize=(13, 4.8))
tot_cps = spec.sum(1) / T
_, cs_net = net_window(661.7)
_, co_net = net_window(1332.5)
frac_cs = np.clip(cs_net, 0, None) / (np.clip(cs_net, 0, None) + np.clip(co_net, 0, None) * 3 + 1)
sc = axs[0].scatter(h10, tot_cps, s=4, c=np.log10(np.clip(cs_net / T, 0.1, None)), cmap=SEQ, linewidths=0)
fig.colorbar(sc, ax=axs[0], label="log10 Cs-137 net cps")
axs[0].set_xscale("log"); axs[0].set_yscale("log")
axs[0].set_xlabel("H*(10) rate [µSv/h]"); axs[0].set_ylabel("total count rate [cps]")
axs[0].set_title("Count rate vs dose: two branches = two nuclides")

# per-point counts in windows show Poisson noise level at background
_, cs = net_window(661.7)
bg = cold
axs[1].hist(cs[bg], bins=60, color=S1, edgecolor=SURF, linewidth=0.5, label="Cs-137 window, cold points")
_, co = net_window(1173.2)
axs[1].hist(co[bg], bins=60, color=S2, edgecolor=SURF, linewidth=0.5, alpha=0.85, label="Co-60 1173 window, cold points")
axs[1].axvline(0, color=INK2, lw=0.8)
axs[1].set_xlabel("net counts in 180 s"); axs[1].set_ylabel("points")
axs[1].set_title("Per-point net counts at background: Poisson noise floor"); axs[1].legend()
fig.tight_layout(); fig.savefig(out / "5_counts_vs_dose.png", dpi=150); plt.close(fig)

# ---------- 6. single-point spectra ----------
fig, ax = plt.subplots(figsize=(14, 4.8))
picks = {"background point (median H10)": (np.argsort(h10)[len(h10) // 2], MUTED),
         "brightest Cs-137 point": (np.argmax(net_window(661.7)[1]), S1),
         "brightest Co-60 point": (np.argmax(net_window(1332.5)[1]), S2),
         "max H10 point": (np.argmax(h10), INK)}
for lab, (i, c) in picks.items():
    ax.semilogy(E, np.clip(spec[i], 0.5, None), color=c, lw=1,
                label=f"{lab}: ({ix[i]}, {iy[i]}) m, {h10[i]:.2f} µSv/h")
ax.set_xlim(0, 3072); ax.set_xlabel("energy [keV]"); ax.set_ylabel("counts / 3 keV in 180 s")
ax.set_title("Individual 180 s spectra — what one grid point actually sees"); ax.legend(loc="upper right")
fig.tight_layout(); fig.savefig(out / "6_point_spectra.png", dpi=150); plt.close(fig)

print("written to", out)
