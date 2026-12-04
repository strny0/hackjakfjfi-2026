"""Task 2: run the vendor DOS tools (HWK2DAT.EXE, SPECT2.EXE) headless under emu2 and save their outputs.

The outputs are ground truth for our own binary decoder (subtask 5) and the answer to subtask 4.

emu2 (https://github.com/dmsc/emu2) is a console-only DOS emulator that needs no root:
    git clone --depth 1 https://github.com/dmsc/emu2.git && make -C emu2
Point EMU2 at the binary (default: ./emu2 on PATH).

Run: EMU2=/path/to/emu2 uv run t2_vendor_tools.py [--per-minute]

Writes to out/t2_vendor/:
    <stem>.hw2            HWK2DAT output (per-record log, CRLF as produced)
    <stem>_t.sp2          SPECT2 tabular spectrum over the whole file
    <stem>_l.sp2          SPECT2 line spectrum over the whole file
    <stem>_records.csv    HWK2DAT records parsed into SI-ish units (nGy, nSv)
    <stem>_spectrum.csv   accumulated spectrum: 256 high-gain + 1024 low-gain counts
    <stem>_minute_spectra.csv  (with --per-minute) one SPECT2 run per record minute
    task1_vs_hwk2dat.diff unified diff of assignments/2/task1 against HWK2DAT(E0001011.200)
"""

import argparse
import difflib
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).parent
ASSIGN = ROOT / "../../assignments/2"
OUT = ROOT / "out/t2_vendor"
FILES = ["E0001011.200", "E1906211.222", "D2103241.243"]
EMU2 = os.environ.get("EMU2", "emu2")
PREFIX = {"p": 1e-3, "n": 1.0, "u": 1e3, "m": 1e6}  # HWK2DAT prints pG/nG/uG, pS/nS/uS


def run_dos(workdir: Path, *args: str) -> str:
    """Run a DOS program under emu2 in workdir (mapped to C:) and return its stdout as text."""
    res = subprocess.run([EMU2, *args], cwd=workdir, capture_output=True, timeout=300)
    return res.stdout.decode("cp437")


def parse_records(hw2: str) -> pd.DataFrame:
    """Parse HWK2DAT record lines (they start with ', '). The last record is cut by 'Ready to Close'."""
    rows = []
    for line in hw2.splitlines():
        f = [x.strip() for x in line.split(",")]
        if not line.startswith(", ") or len(f) != 39:
            continue
        rows.append({
            "time": f[1], "date": f[2], "elapsed": f[3], "hv_v": float(f[4]), "current_ua": float(f[6]),
            "temp_c": float(f[8]), "gps1": f[10], "gps2": f[11], "lat": f[14], "ns": f[15],
            "lon": f[16], "ew": f[17], "alt_m": f[18], "err": f[20],
            "total_cpm": int(f[21]), "gamma_cpm": int(f[22]),
            "dose_ngy": float(f[23]) * PREFIX[f[24][0]],
            "gamma_dose_ngy": float(f[25]) * PREFIX[f[26][0]],
            "dose_eq_nsv": float(f[27]) * PREFIX[f[28][0]],
            "q": float(f[29]), "deadtime": float(f[30]),
            "mpeak_status": f[31], "mpeak_est": f[32], "mpeak_counts": f[33], "mpeak_adj": f[34],
        })
    return pd.DataFrame(rows)


def parse_spectrum(sp2_lines: str) -> tuple[np.ndarray, np.ndarray, int]:
    """Parse SPECT2 'l' output into (high-gain[256], low-gain[1024], minutes accumulated)."""
    hi, lo, block, minutes = [], [], None, 0
    for line in sp2_lines.splitlines():
        if line.startswith("Accumulated"):
            minutes = int(line.split()[1])
        elif line.startswith("Magnified Spectrum"):
            block = hi
        elif line.startswith("Spectrum 0 to"):
            block = lo
        elif block is not None and line.strip():
            block.extend(int(x) for x in line.split())
    return np.array(hi), np.array(lo), minutes


def window(df: pd.DataFrame) -> tuple[str, str, str, str]:
    """SPECT2 start/end date+time (minute resolution) covering all records."""
    t = pd.to_datetime(df.date + " " + df.time, format="%d%b%y %H:%M:%S")
    lo, hi = t.min().floor("min"), t.max().ceil("min") + pd.Timedelta(minutes=2)
    fmt = lambda x: (x.strftime("%d%b%y").lower(), x.strftime("%H:%M"))
    return (*fmt(lo), *fmt(hi))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--per-minute", action="store_true", help="one SPECT2 run per record minute")
    args = ap.parse_args()
    if not shutil.which(EMU2):
        sys.exit(f"emu2 not found ({EMU2}); build it (see docstring) and set EMU2=/path/to/emu2")
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        for name in ["HWK2DAT.EXE", "SPECT2.EXE", *FILES]:
            shutil.copy(ASSIGN / name, work / name)
        for name in FILES:
            stem = name.split(".")[0]
            hw2 = run_dos(work, "HWK2DAT.EXE", name)
            (OUT / f"{stem}.hw2").write_text(hw2, newline="")
            df = parse_records(hw2)
            print(f"{name}: HWK2DAT {len(hw2.splitlines())} lines, {len(df)} complete records"
                  + ("" if len(df) else " -> " + " ".join(hw2.split("*****")[-1].split())[:80]))
            if df.empty:
                # The tool rejects the file; still record what SPECT2 says for completeness.
                sp = run_dos(work, "SPECT2.EXE", "t", "24mar21", "00:00", "25mar21", "23:59", name)
                (OUT / f"{stem}_t.sp2").write_text(sp, newline="")
                continue
            df.to_csv(OUT / f"{stem}_records.csv", index=False)
            win = window(df)
            for fmt in "tl":
                sp = run_dos(work, "SPECT2.EXE", fmt, *win, name)
                (OUT / f"{stem}_{fmt}.sp2").write_text(sp, newline="")
            hi, lo, minutes = parse_spectrum(sp)
            pd.DataFrame({"channel": np.arange(1024), "hi_counts": np.pad(hi, (0, 1024 - len(hi))),
                          "lo_counts": lo}).to_csv(OUT / f"{stem}_spectrum.csv", index=False)
            print(f"  SPECT2 {' '.join(win)}: {minutes} min, hi {len(hi)} ch (sum {hi.sum()}), "
                  f"lo {len(lo)} ch (sum {lo.sum()})")
            if args.per_minute:
                per_minute(work, name, stem, df, hi, lo)
    diff_task1()


def per_minute(work: Path, name: str, stem: str, df: pd.DataFrame, hi: np.ndarray, lo: np.ndarray) -> None:
    """One SPECT2 run per record minute (start == end) gives per-record spectra."""
    rows = []
    for _, r in df.iterrows():
        d, hm = r.date.lower(), r.time.rsplit(":", 1)[0]
        h, l, m = parse_spectrum(run_dos(work, "SPECT2.EXE", "l", d, hm, d, hm, name))
        rows.append([r.date, r.time, m, *h, *l])
    cols = ["date", "time", "minutes"] + [f"hi{i}" for i in range(256)] + [f"lo{i}" for i in range(1024)]
    ms = pd.DataFrame(rows, columns=cols)
    ms.to_csv(OUT / f"{stem}_minute_spectra.csv", index=False)
    h = ms.filter(regex=r"^hi\d").to_numpy(float)
    l = ms.filter(regex=r"^lo\d").to_numpy(float)
    print(f"  per-minute: {len(ms)} runs, minutes/run {sorted(ms.minutes.unique())}, "
          f"sum of per-minute hi == accumulated hi: {np.array_equal(h.sum(0), hi)}")
    # Ground-truth links between HWK2DAT records and SPECT2 spectra.
    print(f"  total_cpm == sum(hi): {np.array_equal(df.total_cpm, h.sum(1))}, "
          f"sum(lo) == sum(hi): {np.array_equal(l.sum(1), h.sum(1))}, "
          f"gamma_cpm == sum(hi[:100]) (y < 10 keV/um): {np.array_equal(df.gamma_cpm, h[:, :100].sum(1))}")
    # Dose as k * sum(y n): hi channels at 0.1 keV/um, lo channels from 25.6 keV/um up. Bin edges unknown.
    for w in (1.0, 1.5):
        jc = int(np.ceil(25.6 / w))
        f = (h * (np.arange(256) + 1) * 0.1).sum(1) + (l[:, jc:] * (np.arange(jc, 1024) + 1) * w).sum(1)
        k = (f @ df.dose_ngy) / (f @ f)
        rel = np.sqrt(np.mean((1 - k * f / df.dose_ngy) ** 2))
        print(f"  dose ~ k*sum(y n), lo-gain {w} keV/um/ch: k = {k:.4e} nGy per keV/um, rel rms {rel:.4f}")


def diff_task1() -> None:
    a = (ASSIGN / "task1").read_text(encoding="utf-8").replace("\r", "").splitlines()
    b = (OUT / "E0001011.hw2").read_text(encoding="cp437").replace("\r", "").splitlines()
    d = list(difflib.unified_diff(a, b, "assignments/2/task1", "HWK2DAT E0001011.200", lineterm="", n=0))
    (OUT / "task1_vs_hwk2dat.diff").write_text("\n".join(d) + "\n")
    hdr = [x for x in d if x[:1] in "+-" and x[:3] not in ("+++", "---") and "[" in x[:3]]
    print(f"task1 vs HWK2DAT(E0001011.200): {len(a)} vs {len(b)} lines; differing header lines:")
    for x in hdr:
        print("   ", x)


if __name__ == "__main__":
    main()
