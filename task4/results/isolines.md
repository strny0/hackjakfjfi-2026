# Total dose-rate isolines (H*(10))

| level [uSv/h] | reached (raw) | reached (smoothed) | area raw [m2] | area smoothed [m2] |
|---|---|---|---|---|
| 1 | yes | yes | 1312.5 | 1330.1 |
| 10 | yes | yes | 23.9 | 26.5 |
| 100 | no | no | 0.0 | 0.0 |

Maximum raw: 49.593 uSv/h; maximum smoothed (sigma = 1 cells): 28.754 uSv/h.

The delivered isolines are computed from the **raw** grid. Gaussian smoothing (sigma = 1 cells) was evaluated for comparison: it lowers the maximum from 49.59 to 28.75 uSv/h (42 % lower), i.e. it flattens real peaks.

- Level 1 uSv/h: area raw 1312.5 m2, smoothed 1330.1 m2, smoothed region larger (+1.3 %).
- Level 10 uSv/h: area raw 23.9 m2, smoothed 26.5 m2, smoothed region larger (+11.0 %).
- Level 100 uSv/h: not reached, raw or smoothed.

Smoothing spreads dose over neighbouring cells, so contours move outward or inward depending on the local shape and it can drop small hotspots altogether. Since the jury scores the isolines by IoU against the true field and each cell is an independent measurement, we keep the raw polygons, which preserve the hotspot maxima, and report the smoothed result only as a noise-robustness check.
