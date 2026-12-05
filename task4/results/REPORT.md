# Survey summary: hackathon

**Input:** `Hackathon_data.csv` | **Grid:** 101 x 101 cells | **Cell size:** 1 x 1 m | **Live time:** 180 s

## Off-limits zone

- **Off-limits level:** 10 uSv/h
- **Total area above off-limits:** 23.3 m2 (smoothed check: 26.2 m2)
- **Peak H*(10) rate:** 49.59 uSv/h (raw), 28.75 uSv/h (smoothed)
- **Isoline levels reached:** 1, 10 uSv/h | **Not reached:** 100 uSv/h

## Off-limits boundary uncertainty

| Band | Definition | Area [m2] | Cells |
|---|---|---|---|
| Inner: high-confidence off-limits (k = 2) | Lower k = 2 bound > 10 uSv/h (eroded by 1 cell) | 3.7 | 4 |
| Nominal | Raw 10 uSv/h contour | 23.3 | - |
| Outer: possibly off-limits (k = 2) | Upper k = 2 bound >= 10 uSv/h (dilated by 1 cell) | 151.4 | 154 (150 straddling) |

Assumptions: per-cell Poisson counting uncertainty from total spectrum counts (median 0.90% at count quantum q=6) combined in quadrature with 15% (1-sigma) dosimeter calibration/response uncertainty (IEC 60846-1 field H*(10) rate assumption) at k = 2, plus 1-cell (1 m) positional erosion/dilation. **Recommendation:** use the **outer** (*possibly off-limits (k = 2)*) boundary for the operational site safety plan so hotspots near the threshold are conservatively enclosed.

## Hotspots

| ID | Lat, Lon (WGS84) | Peak H*(10) rate [uSv/h] | Off-limits area [m2] | Nuclide (net cps, site L2 sig.) | Dose-vs-spectrum | Depth |
|---|---|---|---|---|---|---|
| 1 | 50.096588, 14.415267 | 49.59 | 23.3 | Co-60? (unconfirmed, 9.4 cps, site L2 22.2 sigma) | ANOMALY (116x, +33.3 MAD-sigma) | not_estimated:extended |
| 2 | 50.096391, 14.415423 | 9.50 | 0.0 | Cs-137 (4006.8 cps, site L2 1006.3 sigma) | consistent (0.91x) | not_estimated:extended |
| 3 | 50.096407, 14.415073 | 9.94 | 0.0 | Cs-137 (4002.5 cps, site L2 1006.3 sigma) | consistent (0.97x) | not_estimated:extended |

## Decay projection

Site natural background floor: **0.197 uSv/h** (median H*(10) rate of 5101 cold cells, bottom 50% H*(10) rate); only the net excess (peak - floor) decays.

| Hotspot | Nuclide | Half-life | Now [uSv/h] | +1 y [uSv/h] | +5 y [uSv/h] | +30 y [uSv/h] | Below 10 uSv/h |
|---|---|---|---|---|---|---|---|
| #1 | Co-60? (unconfirmed) | 5.271 y | 49.59 | - | - | - | not projected: nuclide not confirmed by spectrum |
| #2 | Cs-137 | 30.08 y | 9.50 | 9.29 | 8.49 | 4.86 | below nominally; inside outer k=2 band |
| #3 | Cs-137 | 30.08 y | 9.94 | 9.72 | 8.88 | 5.08 | below nominally; inside outer k=2 band |

Caveat: pure physical radioactive decay of net peak H*(10) rate above the constant natural background floor only; ignores weathering, migration, shielding changes, or source removal.

## Nuclides and detection coverage

| Nuclide | Detected | L2 significance | Threshold (global / local) | Not proven clean (MDL) |
|---|---|---|---|---|
| Co-57 | no | 3.1 sigma | 5.0 sigma | n/a (absent) |
| Co-60 | yes | 22.2 sigma | 5.0 sigma | 96.4% |
| Cs-137 | yes | 1006.3 sigma | 5.0 sigma | 11.2% |
| Ir-192 | no | 2.5 sigma | 5.0 sigma | n/a (absent) |

*Not proven clean (MDL)* is the percentage of surveyed cells where the L3 net count rate is below the cell Currie detection limit L_D (k = 1.645, alpha = beta = 0.05), evaluated on the raw L3 map (`*_cps.tif`) and its propagated error (`*_err.tif`). *L2 significance* is the largest 3x3-summed z of the weakest window of the nuclide; *threshold* is the z every window must exceed at the same point.

## Uncertainty budget

| Quantity | Source | Type (A/B) | Value (1 sigma) | How it propagates / where it shows |
|---|---|---|---|---|
| H*(10) rate | Dosimeter calibration & energy/angular response (IEC 60846-1) | B | 15% rel. | Uniform scale on H*(10) rate; combined in quadrature with counting noise (k = 2) in offlimits_band.geojson |
| Per-cell spectra (counting proxy for H*(10) rate) | Poisson counting statistics (total counts, quantum q = 6; dosimeter per-reading statistics not given in the CSV) | A | 0.90% median rel. | Per-cell random error; combined in quadrature in offlimits_band.geojson and propagated into L3 `*_err.tif` & `*-mdl.png` |
| Survey reading position | Survey GNSS / positioning of each grid reading | B | not given in dataset | Shifts sample coordinates before gridding; proxied by +/-1-cell (1 m) erosion/dilation in offlimits_band.geojson |
| Grid discretisation | Grid cell size (1 x 1 m) & contour interpolation | B | +/-0.5 m half-cell (0.29 m rect. 1-sigma) | Quantises hotspot peak coordinates and contour vertices in isolines_total.geojson & hotspots.geojson |
| Peak H*(10) rate & contour bias | Smoothing choice (raw vs Gaussian sigma = 1 cell) | B | -42% peak (49.59 -> 28.75 uSv/h); off-limits 23.3 vs 26.2 m2 | Raw grid kept for isolines_total.geojson to preserve peaks; smoothed check reported in isolines.md |
| Off-limits boundary (>10 uSv/h) | Combined dose (k = 2) + 1-cell positional band | A+B | inner 3.7 / nom. 23.3 / outer 151.4 m2 (k = 2 band) | Sets safety-zone margin in offlimits_band.geojson & AR `offlimits-band` layer; outer boundary recommended |
| Nuclide identification | Photopeak windows, stripping, 3x3 spatial z > 5 in every window (Currie L_D) | A | single-cell Currie L_D 1.56-7.42 cps (k = 1.645) | Controls detection verdicts & not-proven-clean masks in nuclides.md, nuclides.json & `app/*-mdl.png` |
| Decay projection | Evaluated nuclear half-lives (NNDC ENSDF / DDEP) | B | <= 0.3% rel. (negligible) | Negligible in Decay projection table; dominated by calibration error and unmodelled weathering/migration |
| AR display position | Phone compass heading + GNSS (+ optional landmarks; task4/docs calibration SOTA/plan & REALMAP.md) | B | heading >= 8 deg (10-30 deg near steel), GPS ~3 m (AR(1), tau = 20 s); landmarks 0.3-0.4 m (assumed, not field-measured) | Shifts/rotates AR ground overlay (lever arm d * sigma_theta); dominates dig placement until locked with >= 2 landmarks |

For the off-limits line, the **15%** Type B dosimeter calibration/response uncertainty dominates over the **0.90%** median per-cell Poisson counting uncertainty (and, combined with the 1-cell positional buffer, expands the nominal 23.3 m2 zone to 151.4 m2). For the AR dig position in the field, phone heading and GNSS errors (compass >= 8 deg, 10-30 deg near steel, and ~3 m correlated GPS; assumed, not field-measured) dominate over all pipeline dose and gridding uncertainties until locked with >= 2 surveyed landmarks.

## Result files

- [nuclides.md](nuclides.md) / [nuclides.json](nuclides.json) - nuclide identification: verdicts, stripping ratios, calibration check
- [isolines.md](isolines.md) / [isolines_total.geojson](isolines_total.geojson) - total H*(10) rate isolines (configured interpolation), smoothing and polygon checks; the other interpolation in isolines_<other>.geojson
- [offlimits_band.geojson](offlimits_band.geojson) - uncertainty polygons: inner (`high-confidence off-limits (k = 2)`) and outer (`possibly off-limits (k = 2)`)
- [hotspots.geojson](hotspots.geojson) - hotspot locations, consistency flags, and burial-depth estimates
- [rough.png](rough.png) / [summary_spectrum.png](summary_spectrum.png) - survey overview and hot-minus-cold spectrum
- [maps/](maps/) - per-nuclide GeoTIFFs (`*_cps.tif`, `*_err.tif`) and contours
- [spectra/](spectra/) - ANSI N42.42-2012 XML spectra per hotspot (foreground + background, InterSpec-ready)
- [app/](app/) / [manifest.json](manifest.json) - AR web-app rasters (including `*-mdl.png`) and manifest
