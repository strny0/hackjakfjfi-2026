"""Survey input: locate files, detect the grid, load H10 and spectra."""
from __future__ import annotations

import zipfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

from .config import Config

N_CH = 1024
CH_WIDTH_KEV = 3.0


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
    return Survey(grid=grid, h10=h10, spectra=spectra,
                  e_lo=CH_WIDTH_KEV * np.arange(N_CH), detector_height_m=det_h)
