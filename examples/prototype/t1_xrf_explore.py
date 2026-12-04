"""Task 1 exploration: load the XRF scan cube, find peaks, calibrate energy on NIST SRM 1412.

Run: uv run t1_xrf_explore.py   (expects data/xrf/Sken/<1..5300> extracted from Sken.zip)
"""

from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from scipy.signal import find_peaks

ROOT = Path(__file__).parent
SCAN_DIR = ROOT / "data/xrf/Sken"
NIST = ROOT / "../../assignments/1/NIST1412_60s"
OUT = ROOT / "out/t1"
ROWS, COLS = 53, 100


def load_cube() -> np.ndarray:
    """Return counts as (rows, cols, channels); spectra are numbered row by row from 1."""
    spectra = [np.loadtxt(SCAN_DIR / str(i)) for i in range(1, ROWS * COLS + 1)]
    return np.asarray(spectra).reshape(ROWS, COLS, -1)


def peaks(spectrum: np.ndarray, prominence: float) -> np.ndarray:
    idx, _ = find_peaks(spectrum, prominence=prominence, width=2)
    return idx


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    nist = np.loadtxt(NIST)
    cube = load_cube()
    total = cube.sum(axis=(0, 1))
    print(f"cube {cube.shape}, counts/pixel median {np.median(cube.sum(2)):.0f}, "
          f"min {cube.sum(2).min():.0f}, max {cube.sum(2).max():.0f}")
    print(f"NIST channels {nist.size}, total counts {nist.sum():.0f}")
    np.save(OUT / "cube.npy", cube)

    for name, spec, prom in [("NIST", nist, nist.max() * 0.01), ("scan sum", total, total.max() * 0.003)]:
        p = peaks(spec, prom)
        print(f"\n{name}: peak channels (counts)")
        print("  " + ", ".join(f"{c}({spec[c]:.0f})" for c in p))

    fig, axes = plt.subplots(2, 1, figsize=(14, 8))
    for ax, (name, spec) in zip(axes, [("NIST SRM 1412, 60 s", nist), ("scan, sum of 5300 pixels", total)]):
        ax.semilogy(spec + 1)
        ax.set_title(name)
        ax.set_xlabel("channel")
        ax.grid(alpha=0.3)
    fig.tight_layout()
    fig.savefig(OUT / "spectra_channels.png", dpi=110)


if __name__ == "__main__":
    main()
