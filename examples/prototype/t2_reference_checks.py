"""Task 2: check the GLE 69 timing in `task1` against public neutron-monitor data (NMDB).

Question: is the `task1` "Local Time" column UTC? The GLE 69 onset (20 Jan 2005) is known in UTC
from ground-level neutron monitors, so the time offset that aligns the log's dose spike with the
monitors' increase answers it.

Data: NMDB NEST (https://www.nmdb.eu/nest/), 1-min, efficiency-corrected, 2005-01-20 04:00-12:00 UTC.
The raw download is cached in out/t2_ref/; delete it to re-fetch.
We acknowledge the NMDB database (www.nmdb.eu) and the PIs of the individual neutron monitors.

Run: uv run t2_reference_checks.py
"""

import html
import io
import re
import urllib.request
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

from t2_hawk_explore import TASK1, parse

ROOT = Path(__file__).parent
OUT = ROOT / "out/t2_ref"
RAW = OUT / "nmdb_2005-01-20_1min.txt"
STATIONS = ["OULU", "KIEL", "APTY", "INVK", "NAIN", "THUL", "SOPO", "TERA"]
NEST = ("https://www.nmdb.eu/nest/draw_graph.php?formchk=1" + "".join(f"&stations[]={s}" for s in STATIONS)
        + "&tabchoice=revori&dtype=corr_for_efficiency&tresolution=1&force=1&yunits=0&date_choice=bydate"
        "&start_day=20&start_month=1&start_year=2005&start_hour=4&start_min=0"
        "&end_day=20&end_month=1&end_year=2005&end_hour=12&end_min=0&output=ascii")
BASE = ("2005-01-20 04:00", "2005-01-20 06:30")  # quiet pre-event baseline (UTC)


def load_nmdb() -> pd.DataFrame:
    if not RAW.exists():
        req = urllib.request.Request(NEST, headers={"User-Agent": "Mozilla/5.0 (research script)"})
        page = urllib.request.urlopen(req, timeout=60).read().decode()
        RAW.write_text(html.unescape(re.search(r"<code>(.*?)</code>", page, re.S | re.I).group(1)))
    lines = RAW.read_text().splitlines()
    cols = next(l for l in lines if l.strip() and l[0] not in "#2")  # station-name header row
    body = "\n".join(l for l in lines if l[:4] == "2005")
    df = pd.read_csv(io.StringIO(body), sep=";", header=None, names=["time", *cols.split()],
                     na_values=["null", "   null"], skipinitialspace=True)
    df["time"] = pd.to_datetime(df.time)
    return df.set_index("time")


def onset_peak(t: pd.Series, y: pd.Series, base_mask: pd.Series, k: float = 4.0, run: int = 3):
    """Onset: first of `run` consecutive points above baseline mean + k*sigma. Peak: max of 5-pt median."""
    mu, sd = y[base_mask].mean(), y[base_mask].std()
    above = (y > mu + k * sd).rolling(run).sum() == run
    onset = t[above.idxmax() - run + 1] if above.any() else pd.NaT
    sm = y.rolling(5, center=True, min_periods=1).median()
    return onset, t[sm.idxmax()], 100 * (sm.max() / mu - 1)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    nm = load_nmdb()
    log = parse(TASK1).reset_index(drop=True)
    dt_h = log.time.diff().dt.total_seconds().bfill() / 3600
    log["h_rate"] = log.dose_eq_nsv / dt_h / 1e3  # µSv/h
    log["d_rate"] = log.dose_ngy / dt_h / 1e3  # µGy/h

    rows = []
    for s in STATIONS:
        y = nm[s].dropna().reset_index()
        on, pk, inc = onset_peak(y.time, y[s], y.time.between(*BASE))
        rows.append({"series": s, "onset_utc": on, "peak_utc": pk, "peak_increase_pct": round(inc)})
    lb = log.time.between("2005-01-20 05:00", "2005-01-20 06:30") & (log.alt > 10000)
    for col in ("h_rate", "d_rate", "total_cpm"):
        on, pk, inc = onset_peak(log.time, log[col], lb)
        rows.append({"series": f"task1 {col} (clock as logged)", "onset_utc": on, "peak_utc": pk,
                     "peak_increase_pct": round(inc)})
    tab = pd.DataFrame(rows)
    tab.to_csv(OUT / "gle69_timing.csv", index=False)
    print(tab.to_string(index=False))

    # Offset scan: correlate the log's count-rate increase with each station's increase, clock shifted by dt.
    ref = nm[["OULU", "APTY", "KIEL", "NAIN", "INVK"]].apply(lambda c: c / c.loc[BASE[0]:BASE[1]].mean() - 1)
    ref = ref.mean(axis=1)
    lg = log.set_index("time").total_cpm
    scan = []
    for m in range(-360, 361):
        shifted = lg.copy()
        shifted.index = shifted.index + pd.Timedelta(minutes=m)
        r = ref.reindex(shifted.index, method="nearest", tolerance=pd.Timedelta("1min"))
        ok = r.notna()
        scan.append((m, np.corrcoef(shifted[ok], r[ok])[0, 1] if ok.sum() > 30 else np.nan))
    scan = pd.DataFrame(scan, columns=["shift_min", "corr"])
    scan.to_csv(OUT / "offset_scan.csv", index=False)
    best = scan.loc[scan["corr"].idxmax()]
    print(f"best clock shift (log + shift = UTC): {best.shift_min:+.0f} min, r = {best['corr']:.3f}; "
          f"r at 0 = {scan.set_index('shift_min').loc[0, 'corr']:.3f}, "
          f"r at -60 (log = CET) = {scan.set_index('shift_min').loc[-60, 'corr']:.3f}")

    fig, (a, b, c) = plt.subplots(3, 1, figsize=(10, 9), sharex=False,
                                  gridspec_kw={"height_ratios": [3, 2, 1.4]})
    win = slice("2005-01-20 06:00", "2005-01-20 09:00")
    for s in ["OULU", "APTY", "KIEL", "NAIN", "INVK", "THUL"]:
        y = nm[s].loc[win]
        a.plot(y.index, 100 * (y / nm[s].loc[BASE[0]:BASE[1]].mean() - 1), lw=1, label=s)
    a.set_ylabel("NM increase over baseline [%]")
    a.legend(ncol=3, fontsize=8)
    a.set_title("GLE 69 (20 Jan 2005): neutron monitors (UTC) vs task1 log (clock as logged)")
    lw = log.set_index("time").loc[win]
    b.semilogy(lw.index, lw.h_rate, color="k", label="task1 H rate [µSv/h]")
    b.semilogy(lw.index, lw.d_rate, color="0.5", label="task1 D rate [µGy/h]")
    b.set_ylabel("task1 rate")
    b.legend(fontsize=8)
    for ax in (a, b):
        ax.axvline(pd.Timestamp("2005-01-20 06:48"), color="r", ls=":", lw=1)
        ax.set_xlim(pd.Timestamp("2005-01-20 06:00"), pd.Timestamp("2005-01-20 09:00"))
    c.plot(scan.shift_min / 60, scan["corr"])
    c.set_xlabel("clock shift applied to task1 [h]  (0 = log time is UTC)")
    c.set_ylabel("corr with NM mean")
    fig.tight_layout()
    fig.savefig(OUT / "gle69_timing.png", dpi=110)


if __name__ == "__main__":
    main()
