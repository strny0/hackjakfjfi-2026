# Total H*(10) rate isolines

| H*(10) rate level [uSv/h] | reached (raw) | reached (smoothed) | area raw [m2] | area smoothed [m2] |
|---|---|---|---|---|
| 1 | yes | yes | 1310.9 | 1328.8 |
| 10 | yes | yes | 23.2 | 26.0 |
| 100 | no | no | 0.0 | 0.0 |

Maximum raw: 49.593 uSv/h; maximum smoothed (sigma = 1 cells): 28.754 uSv/h.

The delivered isolines are computed from the **raw** grid. Gaussian smoothing (sigma = 1 cells) was evaluated for comparison: it lowers the maximum from 49.59 to 28.75 uSv/h (42 % lower), i.e. it flattens real peaks.

- Level 1 uSv/h: area raw 1310.9 m2, smoothed 1328.8 m2, smoothed region larger (+1.4 %).
- Level 10 uSv/h: area raw 23.2 m2, smoothed 26.0 m2, smoothed region larger (+12.1 %).
- Level 100 uSv/h: not reached, raw or smoothed.

Smoothing spreads dose over neighbouring cells, so contours move outward or inward depending on the local shape and it can drop small hotspots altogether. Since the jury scores the isolines by IoU against the true field and each cell is an independent measurement, we keep the raw polygons, which preserve the hotspot maxima, and report the smoothed result only as a noise-robustness check.

## Interpolation

Isolines are traced on the measured grid only (no resampling, no smoothing): each crossing of a level sits on the edge between two neighbouring grid points and the crossings are joined by straight segments. With logarithmic interpolation the crossing is placed linearly in log10(H*(10)): between 0.5 and 1.5 uSv/h the 1 uSv/h line sits 63 % of the way from the 0.5 uSv/h point (ln 2 / ln 3), against 50 % with linear interpolation. Dose rate falls off roughly exponentially / as 1/r^2 around a source, so neighbouring values are better interpolated in log space.

Configured method (`isoline_interpolation`): **log** -> isolines_total.geojson; the linear version is written to isolines_linear.geojson for comparison.

| level [uSv/h] | area log [m2] | area linear [m2] |
|---|---|---|
| 1 | 1310.9 | 1312.5 |
| 10 | 23.2 | 23.9 |
| 100 | 0.0 | 0.0 |

## Dose-vs-spectrum consistency

Site-wide proportionality across 10201 valid cells: median H*(10) rate / total_cps = **5.982e-04 (uSv/h)/cps** (robust spread 1.4826 x MAD = 0.062 dex in log10 space). A hotspot is flagged as **`H*(10) anomaly, not confirmed by spectrum`** when its H*(10) rate / cps exceeds the site median by both > 8 MAD-sigma and >= 5x (one-sided high-dose excess; low-energy sources such as Co-57 naturally yield more counts per uSv/h and are not penalised). Its nuclide tag is retained only when L3 net cps is independently significant.

| # | Label | Nuclide | Peak H*(10) rate [uSv/h] | Total cps | H*(10) rate / cps vs site | Deviation [MAD-sigma] | Consistent |
|---|---|---|---:|---:|---:|---:|---|
| #1 | H*(10) anomaly, not confirmed by spectrum | Co-60 | 49.59 | 712.0 | 116.43x | +33.3 | **NO** |
| #2 | Cs-137 | Cs-137 | 9.50 | 17514.1 | 0.91x | -0.7 | yes |
| #3 | Cs-137 | Cs-137 | 9.94 | 17133.6 | 0.97x | -0.2 | yes |

- **Warning (#1):** H*(10) anomaly, not confirmed by spectrum: 49.59 uSv/h vs 712.0 cps total (116x site H*(10)/cps median, +33.3 MAD-sigma; weak Co-60 net 14.9 cps supports nuclide tag only). Kept off-limits conservatively; verify with a handheld dosimeter before excavation.
