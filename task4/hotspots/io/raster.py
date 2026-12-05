"""GeoTIFF writing for grid arrays."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import from_origin

from .survey import Grid


def write_geotiff(path: Path, arr: np.ndarray, grid: Grid, nodata=np.nan) -> None:
    """Write `arr` (ny, nx; row 0 = south) as float32 north-up EPSG:3045."""
    xmin, _, _, ymax = grid.bounds
    data = np.flipud(np.asarray(arr, dtype=np.float32))
    ny, nx = data.shape
    with rasterio.open(
            path, "w", driver="GTiff", height=ny, width=nx, count=1,
            dtype="float32", crs="EPSG:3045", nodata=nodata,
            transform=from_origin(xmin, ymax, grid.dx, grid.dy)) as ds:
        ds.write(data, 1)
