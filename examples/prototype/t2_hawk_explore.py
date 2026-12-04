"""Task 2 exploration: parse the HWK2DAT text dump (`task1`) into a table and plot track + dose rates.

Run: uv run t2_hawk_explore.py
"""

import csv
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

ROOT = Path(__file__).parent
TASK1 = ROOT / "../../assignments/2/task1"
OUT = ROOT / "out/t2"
def parse(path: Path) -> pd.DataFrame:
    """Rows have a variable number of fields (GPS block present or not), so anchor on unit tokens."""
    rows = []
    for line in path.read_text(errors="replace").splitlines():
        if not line[:1].isdigit():
            continue
        f = [x.strip() for x in next(csv.reader([line]))]
        # The dump switches units (nGy -> µGy, nSv -> µSv) when values grow, e.g. during the GLE.
        gy = [k for k, x in enumerate(f) if x in ("nGy", "µGy")]
        sv = [k for k, x in enumerate(f) if x in ("nSv", "µSv")]
        if len(gy) < 2 or not sv:
            continue
        i, j = gy[0], sv[0]
        scale = {"nGy": 1.0, "µGy": 1e3, "nSv": 1.0, "µSv": 1e3}
        gps = f[9] == "OkGPS" and len(f) > 18
        rows.append({"local_time": f[0], "date": f[1], "elapsed": f[2], "hv": f[3], "current": f[5],
                     "temp": f[7], "gps_status": f[9], "lat": f[13] if gps else None,
                     "ns": f[14] if gps else None, "lon": f[15] if gps else None,
                     "ew": f[16] if gps else None, "alt": f[17] if gps else None,
                     "err": f[i - 6], "total_cpm": f[i - 5], "gamma_cpm": f[i - 4],
                     "dose_ngy": float(f[i - 1]) * scale[f[i]],
                     "gamma_dose_ngy": float(f[gy[1] - 1]) * scale[f[gy[1]]],
                     "dose_eq_nsv": float(f[j - 1]) * scale[f[j]],
                     "q": f[j + 1]})
    df = pd.DataFrame(rows)
    num = ["hv", "current", "temp", "lat", "lon", "alt", "total_cpm", "gamma_cpm", "dose_ngy",
           "gamma_dose_ngy", "dose_eq_nsv", "q"]
    df[num] = df[num].apply(pd.to_numeric, errors="coerce")
    df["lat"] = df.lat.where(df.ns != "S", -df.lat)
    df["lon"] = df.lon.where(df.ew != "W", -df.lon)
    df["time"] = pd.to_datetime(df.date + " " + df.local_time, format="%d%b%y %H:%M:%S")
    return df


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    df = parse(TASK1)
    dt_h = df.time.diff().dt.total_seconds().fillna(60) / 3600
    print(f"rows {len(df)}, {df.time.min()} .. {df.time.max()}, median interval "
          f"{df.time.diff().median()}")
    print(f"GPS ok rows {(df.gps_status == 'OkGPS').sum()}, missing/zero lat {((df.lat == 0) | df.lat.isna()).sum()}")
    print(f"HV range {df.hv.min()}..{df.hv.max()} V, temp {df.temp.min()}..{df.temp.max()} C, "
          f"error codes {df.err.value_counts().head(5).to_dict()}")
    print(f"Q range {df.q.min()}..{df.q.max()}; total dose {df.dose_ngy.sum() / 1000:.2f} µGy, "
          f"dose eq {df.dose_eq_nsv.sum() / 1000:.2f} µSv (per-record sums)")
    jumps = df.lon.diff().abs() > 5
    print(f"suspicious GPS jumps (>5° lon between records): {int(jumps.sum())}")

    fig, axs = plt.subplots(3, 1, figsize=(13, 10), sharex=True)
    axs[0].plot(df.time, df.alt)
    axs[0].set_ylabel("altitude [m]")
    axs[1].semilogy(df.time, df.dose_ngy / dt_h / 1000, label="D rate [µGy/h]")
    axs[1].semilogy(df.time, df.dose_eq_nsv / dt_h / 1000, label="H rate [µSv/h]")
    axs[1].legend()
    axs[2].plot(df.time, df.hv, label="HV [V]")
    axs[2].plot(df.time, df.temp * 10, label="temp ×10 [C]")
    axs[2].legend()
    fig.savefig(OUT / "timeseries.png", dpi=90)
    fig, ax = plt.subplots(figsize=(9, 6))
    ok = df.lat.notna() & (df.lat != 0)
    sc = ax.scatter(df.lon[ok], df.lat[ok], c=np.log10(df.dose_eq_nsv[ok]), s=6)
    fig.colorbar(sc, label="log10 dose eq per record [nSv]")
    fig.savefig(OUT / "track.png", dpi=90)
    df.to_csv(OUT / "task1_parsed.csv", index=False)


if __name__ == "__main__":
    main()
