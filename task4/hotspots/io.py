"""Survey input: locate files, detect the grid, load H10 and spectra."""
from __future__ import annotations

import logging
import zipfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

from .config import Config

log = logging.getLogger(__name__)
N_CH = 1024
CH_WIDTH_KEV = 3.0

_LIVE_TIME_COLS = ("live_time_s", "live_time", "livetime_s", "livetime",
                   "real_time_s", "real_time", "acq_time_s", "dwell_s")
_TOTAL_COUNT_COLS = ("total_counts", "total_count", "tot_counts", "counts", "sum_counts")
_TOTAL_RATE_COLS = ("total_cps", "tot_cps", "cps", "count_rate")
# Plausible 2" NaI sensitivity band [cps per uSv/h] for background sanity check
_NAI_SENS_MIN = 50.0
_NAI_SENS_MAX = 50_000.0


@dataclass
class Grid:
    """Regular grid of cell centres; xs/ys ascending (EPSG:3045 metres)."""
    xs: np.ndarray
    ys: np.ndarray
    dx: float
    dy: float

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        """(xmin, ymin, xmax, ymax) of cell edges."""
        return (self.xs[0] - self.dx / 2, self.ys[0] - self.dy / 2,
                self.xs[-1] + self.dx / 2, self.ys[-1] + self.dy / 2)

    @property
    def center(self) -> tuple[float, float]:
        xmin, ymin, xmax, ymax = self.bounds
        return ((xmin + xmax) / 2, (ymin + ymax) / 2)


@dataclass
class Survey:
    grid: Grid
    h10: np.ndarray      # (ny, nx) Sv/h, NaN where missing
    spectra: np.ndarray  # (ny, nx, 1024) float32 counts
    e_lo: np.ndarray     # (1024,) keV lower channel edges
    detector_height_m: float | None = None  # median Z above ground, if provided in CSV
    live_time_s: float | None = None        # median live time [s], if CSV has a live-time column
    live_time_cv: float = 0.0               # relative std of CSV live-time column, if present
    total_counts: np.ndarray | None = None  # (ny, nx) total counts or cps column, if present
    total_counts_is_rate: bool = False      # True when total_counts column is a count rate (cps)

    @property
    def e_mid(self) -> np.ndarray:
        return self.e_lo + CH_WIDTH_KEV / 2


def _axis(v: np.ndarray) -> tuple[np.ndarray, float]:
    """Cell-centre axis spanning v with spacing = median positive diff."""
    u = np.unique(np.round(v, 3))
    d = np.diff(u)
    step = float(np.round(np.median(d[d > 0]), 3)) if (d > 0).any() else 1.0
    n = int(round((u[-1] - u[0]) / step)) + 1
    return u[0] + step * np.arange(n), step


def detect_grid(x: np.ndarray, y: np.ndarray) -> Grid:
    """Infer the regular grid from coordinates; gaps stay in the axes."""
    xs, dx = _axis(np.asarray(x, float))
    ys, dy = _axis(np.asarray(y, float))
    return Grid(xs=xs, ys=ys, dx=dx, dy=dy)


def resolve_input(cfg: Config) -> tuple[Path, Path | None]:
    """Return (csv, geotiff or None); a zip is extracted into data/<name>/."""
    src = Path(cfg.input)
    if src.suffix.lower() == ".zip":
        st = src.stat()  # key on the zip itself so another zip never reuses stale data
        dest = Path(cfg.base_dir) / "data" / f"{src.stem}-{st.st_size}-{st.st_mtime_ns}"
        if not any(dest.glob("*.csv")):
            dest.mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(src) as z:
                z.extractall(dest)
        src = dest
    if src.is_dir():
        csvs = sorted(src.rglob("*.csv"))
        if not csvs:
            raise FileNotFoundError(f"no CSV found in {src}")
        tifs = sorted(src.rglob("*.tif")) + sorted(src.rglob("*.tiff"))
        return csvs[0], (tifs[0] if tifs else None)
    tifs = sorted(src.parent.glob("*.tif"))
    return src, (tifs[0] if tifs else None)


def load_survey(csv_path: Path) -> Survey:
    """Read the survey CSV into dense (ny, nx) arrays; missing cells are NaN."""
    ch_cols = [f"ch_{k}" for k in range(N_CH)]
    dtypes = {c: np.float32 for c in ch_cols}
    df = pd.read_csv(csv_path, dtype=dtypes)
    grid = detect_grid(df["X"].to_numpy(), df["Y"].to_numpy())
    ix = np.rint((df["X"].to_numpy() - grid.xs[0]) / grid.dx).astype(int)
    iy = np.rint((df["Y"].to_numpy() - grid.ys[0]) / grid.dy).astype(int)
    ny, nx = len(grid.ys), len(grid.xs)
    h10 = np.full((ny, nx), np.nan)
    spectra = np.full((ny, nx, N_CH), np.nan, dtype=np.float32)
    h10[iy, ix] = df["H10"].to_numpy()
    spectra[iy, ix] = df[ch_cols].to_numpy(dtype=np.float32)
    det_h: float | None = None
    if "Z" in df.columns:
        z_vals = pd.to_numeric(df["Z"], errors="coerce").to_numpy(dtype=float)
        z_ok = z_vals[np.isfinite(z_vals) & (z_vals > 0)]
        if z_ok.size:
            det_h = float(np.median(z_ok))

    col_lower = {c.strip().lower(): c for c in df.columns}
    lt_val: float | None = None
    lt_cv = 0.0
    for key in _LIVE_TIME_COLS:
        if key in col_lower:
            vals = pd.to_numeric(df[col_lower[key]], errors="coerce").to_numpy(dtype=float)
            ok = vals[np.isfinite(vals) & (vals > 0)]
            if ok.size:
                lt_val = float(np.median(ok))
                lt_cv = float(np.std(ok) / lt_val) if lt_val > 0 else 0.0
            break

    tot_arr: np.ndarray | None = None
    tot_is_rate = False
    for key in _TOTAL_COUNT_COLS:
        if key in col_lower:
            tot_arr = np.full((ny, nx), np.nan)
            tot_arr[iy, ix] = pd.to_numeric(df[col_lower[key]], errors="coerce").to_numpy(dtype=float)
            break
    if tot_arr is None:
        for key in _TOTAL_RATE_COLS:
            if key in col_lower:
                tot_arr = np.full((ny, nx), np.nan)
                tot_arr[iy, ix] = pd.to_numeric(df[col_lower[key]], errors="coerce").to_numpy(dtype=float)
                tot_is_rate = True
                break

    return Survey(grid=grid, h10=h10, spectra=spectra,
                  e_lo=CH_WIDTH_KEV * np.arange(N_CH), detector_height_m=det_h,
                  live_time_s=lt_val, live_time_cv=lt_cv,
                  total_counts=tot_arr, total_counts_is_rate=tot_is_rate)


def validate_live_time(survey: Survey, cfg: Config) -> tuple[float, list[str]]:
    """Resolve and sanity-check live_time_s against CSV columns or spectrum totals.

    Returns (effective_live_time_s, warnings). Warnings are also logged via `log.warning`.
    """
    warnings: list[str] = []
    eff_lt = float(cfg.live_time_s)

    if survey.live_time_s is not None:
        if survey.live_time_cv > 0.05:
            warnings.append(
                f"CSV live-time column varies across cells (CV={survey.live_time_cv:.1%}); "
                f"using median {survey.live_time_s:g} s"
            )
        if abs(survey.live_time_s - eff_lt) / max(eff_lt, 1e-12) > 0.05:
            warnings.append(
                f"CSV live-time column ({survey.live_time_s:g} s) differs from configured "
                f"live_time_s ({eff_lt:g} s); using CSV value {survey.live_time_s:g} s"
            )
        eff_lt = float(survey.live_time_s)

    valid = np.isfinite(survey.h10) & np.isfinite(survey.spectra).all(-1)
    if valid.any():
        spec_sum = survey.spectra.sum(-1, dtype=float)
        if survey.total_counts is not None:
            m = valid & np.isfinite(survey.total_counts) & (survey.total_counts > 0) & (spec_sum > 0)
            if m.any():
                if survey.total_counts_is_rate:
                    implied_lt = float(np.median(spec_sum[m] / survey.total_counts[m]))
                    if abs(implied_lt - eff_lt) / max(eff_lt, 1e-12) > 0.15:
                        warnings.append(
                            f"Spectrum sum / total-cps column implies live_time_s ≈ {implied_lt:.1f} s "
                            f"(vs {eff_lt:g} s); check live_time_s"
                        )
                else:
                    ratio = float(np.median(spec_sum[m] / survey.total_counts[m]))
                    if abs(ratio - 1.0) > 0.10:
                        warnings.append(
                            f"Spectrum sum differs from total-count column (median ratio {ratio:.3f}); "
                            "check spectrum units or dead-time scaling"
                        )
        elif survey.live_time_s is None:
            # No live-time or total-count column: sanity-check implied cps/(uSv/h) sensitivity
            h_uSv = survey.h10 * 1e6
            m = valid & (h_uSv > 0) & (spec_sum > 0)
            if m.any():
                med_sens = float(np.median((spec_sum[m] / eff_lt) / h_uSv[m]))
                if med_sens < _NAI_SENS_MIN or med_sens > _NAI_SENS_MAX:
                    warnings.append(
                        f"Implied median spectrometer sensitivity {med_sens:.1f} cps/(uSv/h) at "
                        f"live_time_s={eff_lt:g} s is outside plausible NaI range "
                        f"[{_NAI_SENS_MIN:g}, {_NAI_SENS_MAX:g}]; verify live_time_s"
                    )

    for w in warnings:
        log.warning("live_time_s check: %s", w)
    return eff_lt, warnings
