# Total H*(10) rate isolines

Method (`isoline_interpolation: log`): bilinear interpolation of log10(H10) of the raw grid, no smoothing, drawn on a 0.25 m step. Bilinear interpolation (of the values or of their log10) passes through the measured values and never overshoots them, so the maximum stays the measured maximum and no hotspot is invented.

| H*(10) rate level [uSv/h] | reached | area [m2] | measured nodes above |
|---|---|---|---|
| 1 | yes | 1311.9 | 1311 |
| 10 | yes | 23.3 | 22 |
| 100 | **no** | 0.0 | 0 |

Maximum: 49.593 uSv/h. Levels not reached: 100 uSv/h.

## Why no smoothing

| smoothing sigma [m] | max [uSv/h] | nodes >= 1 | nodes >= 10 | nodes >= 100 |
|---|---|---|---|---|
| 0 | 49.59 | 1311 | 22 | 0 |
| 1 | 28.75 | 1333 | 24 | 0 |
| 2 | 15.99 | 1376 | 24 | 0 |

A point source seen from the detector height h = 1.05 m falls off as h^2 / (d^2 + h^2) with the horizontal distance d (1 m: 0.524, 2 m: 0.216, 3 m: 0.109 of the peak), so a hotspot is only a few grid points wide and smoothing lowers its maximum (table above). Smoothing would make the closed area smaller, the wrong direction for a safety map, so the raw grid is used. A hotspot smaller than the grid step between two points cannot be recovered by any method.

## Check of the polygons

| level [uSv/h] | measured nodes above but outside | polygons without a measured node above |
|---|---|---|
| 1 | 0 | 0 |
| 10 | 0 | 0 |

## Linear or logarithmic interpolation

Dose rate around a source falls off steeply (1/r^2), so the value between two grid points is closer to a straight line in log10(H*(10)) than in H*(10). Between 0.5 and 1.5 uSv/h the 1 uSv/h crossing sits 63 % of the way from the 0.5 uSv/h point with log interpolation (ln 2 / ln 3) and 50 % with linear: log interpolation draws the zones a little tighter. The linear version is written to `isolines_linear.geojson` for comparison.

| level [uSv/h] | area log [m2] | area linear [m2] |
|---|---|---|
| 1 | 1311.9 | 1313.6 |
| 10 | 23.3 | 24.2 |
| 100 | 0.0 | 0.0 |

## Dose-vs-spectrum consistency

Site-wide proportionality across 10201 valid cells: median H*(10) rate / total_cps = **5.982e-04 (uSv/h)/cps** (robust spread 1.4826 x MAD = 0.062 dex in log10 space). A hotspot is flagged as **`H*(10) anomaly, not confirmed by spectrum`** when its H*(10) rate / cps exceeds the site median by both > 8 MAD-sigma and >= 5x (one-sided high-dose excess; low-energy sources such as Co-57 naturally yield more counts per uSv/h and are not penalised). Its nuclide tag is retained only when L3 net cps is independently significant.

| # | Label | Nuclide | Peak H*(10) rate [uSv/h] | Total cps | H*(10) rate / cps vs site | Deviation [MAD-sigma] | Consistent |
|---|---|---|---:|---:|---:|---:|---|
| #1 | H*(10) anomaly, not confirmed by spectrum | Co-60 | 49.59 | 712.0 | 116.43x | +33.3 | **NO** |
| #2 | Cs-137 | Cs-137 | 9.50 | 17514.1 | 0.91x | -0.7 | yes |
| #3 | Cs-137 | Cs-137 | 9.94 | 17133.6 | 0.97x | -0.2 | yes |

- **Warning (#1):** H*(10) anomaly, not confirmed by spectrum: 49.59 uSv/h vs 712.0 cps total (116x site H*(10)/cps median, +33.3 MAD-sigma; weak Co-60 net 9.4 cps supports nuclide tag only). Kept off-limits conservatively; verify with a handheld dosimeter before excavation.
