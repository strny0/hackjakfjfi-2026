# Survey summary: hackathon

**Input:** `Hackathon_data.csv` | **Grid:** 101 x 101 cells | **Cell size:** 1 x 1 m | **Live time:** 180 s

## Off-limits zone

- **Off-limits level:** 10 uSv/h
- **Total area above off-limits:** 23.2 m2 (smoothed check: 26.0 m2)
- **Peak H*(10) rate:** 49.59 uSv/h (raw), 28.75 uSv/h (smoothed)
- **Isoline levels reached:** 1, 10 uSv/h | **Not reached:** 100 uSv/h

## Off-limits boundary uncertainty

| Band | Definition | Area [m2] | Cells |
|---|---|---|---|
| Inner: high-confidence off-limits (k = 2) | Lower k = 2 bound > 10 uSv/h (eroded by 1 cell) | 3.4 | 4 |
| Nominal | Raw 10 uSv/h contour | 23.2 | - |
| Outer: possibly off-limits (k = 2) | Upper k = 2 bound >= 10 uSv/h (dilated by 1 cell) | 152.3 | 154 (150 straddling) |

Assumptions: per-cell Poisson counting uncertainty from total spectrum counts (median 0.90% at count quantum q=6) combined in quadrature with 15% (1-sigma) dosimeter calibration/response uncertainty (IEC 60846-1 field H*(10) rate assumption) at k = 2, plus 1-cell (1 m) positional erosion/dilation. **Recommendation:** use the **outer** (*possibly off-limits (k = 2)*) boundary for the operational site safety plan so hotspots near the threshold are conservatively enclosed.

## Hotspots

| ID | Lat, Lon (WGS84) | Peak H*(10) rate [uSv/h] | Off-limits area [m2] | Nuclide (net cps, site L2 sig.) | Dose-vs-spectrum | Depth |
|---|---|---|---|---|---|---|
| 1 | 50.096588, 14.415267 | 49.59 | 23.2 | Co-60 (14.9 cps, site L2 49.9 sigma) | nuclide confirmed; H*(10) not explained by spectrum, 116x | not_estimated:extended |
| 2 | 50.096391, 14.415423 | 9.50 | 0.0 | Cs-137 (4098.6 cps, site L2 254.1 sigma) | consistent (0.91x) | not_estimated:extended |
| 3 | 50.096407, 14.415073 | 9.94 | 0.0 | Cs-137 (4102.3 cps, site L2 254.1 sigma) | consistent (0.97x) | not_estimated:extended |

- **Note (#1, Co-60):** H*(10) not explained by the spectrum: 49.59 uSv/h on 712.0 cps total is 116x the site H*(10)/cps median, while photon energy explains at most ~10x for a confirmed nuclide (Co-60 ~2-3x Cs-137). The nuclide label stands; the off-limits zone follows H*(10) directly, so this spot stays off-limits.

## Decay projection

Site natural background floor: **0.197 uSv/h** (median H*(10) rate of 5101 cold cells, bottom 50% H*(10) rate); only the net excess (peak - floor) decays.

| Hotspot | Nuclide | Half-life | Now [uSv/h] | +1 y [uSv/h] | +5 y [uSv/h] | +30 y [uSv/h] | Below 10 uSv/h |
|---|---|---|---|---|---|---|---|
| #1 | Co-60 | 5.271 y | 49.59 | 43.51 | 25.79 | 1.15 | +12.3 y |
| #2 | Cs-137 | 30.08 y | 9.50 | 9.29 | 8.49 | 4.86 | below nominally; inside outer k=2 band |
| #3 | Cs-137 | 30.08 y | 9.94 | 9.72 | 8.88 | 5.08 | below nominally; inside outer k=2 band |

Caveat: pure physical radioactive decay of net peak H*(10) rate above the constant natural background floor only; ignores weathering, migration, shielding changes, or source removal.

## Nuclides and detection coverage

| Nuclide | Detected | L2 significance | Threshold (global / local) | Not proven clean (MDL) | Null-cal FP (nom / cal) |
|---|---|---|---|---|---|
| Co-57 | no | 1.2 sigma | 5.0 / 5.1 sigma | n/a (absent) | 1/100 (1.0%) / 1/100 (1.0%) |
| Co-60 | yes | 49.9 sigma | 5.0 / 5.0 sigma | 86.2% | 0/100 (0.0%) / 0/100 (0.0%) |
| Cs-137 | yes | 254.1 sigma | 5.0 / 5.0 sigma | 27.6% | 0/100 (0.0%) / 0/100 (0.0%) |
| Ir-192 | no | 0.7 sigma | 5.0 / 5.0 sigma | n/a (absent) | 0/100 (0.0%) / 0/100 (0.0%) |

*Not proven clean (MDL)* is the percentage of surveyed cells where the L3 net count rate is below the cell Currie detection limit L_D (k = 1.645, alpha = beta = 0.05), evaluated on the Gaussian-smoothed (sigma = 1 cell) L3 map and its propagated error (`*_err.tif`). The single-cell L_D reported in `nuclides.md` is the unsmoothed single-cell value, which is therefore ~2-3x higher. *Null-cal FP (nom / cal)* is the empirical false-positive rate across local-hot null-calibration trials at the nominal vs calibrated threshold.

## Detection power (injection-recovery)

Synthetic point sources (candidate photopeak lines with NNDC branching ratios, Lorentzian profile `h^2 / (r^2 + h^2)` at detector height `h = 1.05 m`) injected at random surveyed cells and tested with the full L2 local detection decision at each candidate's calibrated threshold (30 Poisson spatial-scan trials per amplitude). Power is in net main-line photopeak cps in the cell above the source.

| Absent nuclide | Main line [keV] | Threshold | 50% power [net cps] | 95% power [net cps] | 95% power H*(10) rate at 1 m [uSv/h] | Dose conv. |
|---|---|---|---|---|---|---|
| Co-57 | 122.1 | 5.1 sigma | 8.04 | 14.27 | - | no |
| Ir-192 | 316.5 | 5.0 sigma | 3.03 | 7.93 | ~0.023 | approximate |

- **Co-57 absent means:** a point source giving >= 14.3 net main-line peak cps in the cell above it (H*(10) rate conversion omitted: not defensible at 122.1 keV) would have been found with 95% probability.
- **Ir-192 absent means:** a point source giving >= 7.9 net main-line peak cps in the cell above it (~0.023 uSv/h at 1 m, approx.) would have been found with 95% probability.

## Uncertainty budget

| Quantity | Source | Type (A/B) | Value (1 sigma) | How it propagates / where it shows |
|---|---|---|---|---|
| H*(10) rate | Dosimeter calibration & energy/angular response (IEC 60846-1) | B | 15% rel. | Uniform scale on H*(10) rate; combined in quadrature with counting noise (k = 2) in offlimits_band.geojson |
| Per-cell spectra (counting proxy for H*(10) rate) | Poisson counting statistics (total counts, quantum q = 6; dosimeter per-reading statistics not given in the CSV) | A | 0.90% median rel. | Per-cell random error; combined in quadrature in offlimits_band.geojson and propagated into L3 `*_err.tif` & `*-mdl.png` |
| Survey reading position | Survey GNSS / positioning of each grid reading | B | not given in dataset | Shifts sample coordinates before gridding; proxied by +/-1-cell (1 m) erosion/dilation in offlimits_band.geojson |
| Grid discretisation | Grid cell size (1 x 1 m) & contour interpolation | B | +/-0.5 m half-cell (0.29 m rect. 1-sigma) | Quantises hotspot peak coordinates and contour vertices in isolines_total.geojson & hotspots.geojson |
| Peak H*(10) rate & contour bias | Smoothing choice (raw vs Gaussian sigma = 1 cell) | B | -42% peak (49.59 -> 28.75 uSv/h); off-limits 23.2 vs 26.0 m2 | Raw grid kept for isolines_total.geojson to preserve peaks; smoothed check reported in isolines.md |
| Off-limits boundary (>10 uSv/h) | Combined dose (k = 2) + 1-cell positional band | A+B | inner 3.4 / nom. 23.2 / outer 152.3 m2 (k = 2 band) | Sets safety-zone margin in offlimits_band.geojson & AR `offlimits-band` layer; outer boundary recommended |
| Nuclide identification | Spectral peak fit & local-hot scan (Currie L_D, null calibration) | A | single-cell Currie L_D 2.04-6.51 cps (k = 1.645); null-cal FP 0.0-1.0% (n = 100) | Controls detection verdicts & not-proven-clean masks in nuclides.md, nuclides.json & `app/*-mdl.png` |
| Decay projection | Evaluated nuclear half-lives (NNDC ENSDF / DDEP) | B | <= 0.3% rel. (negligible) | Negligible in Decay projection table; dominated by calibration error and unmodelled weathering/migration |
| AR display position | Phone compass heading + GNSS (+ optional landmarks; task4/docs calibration SOTA/plan & REALMAP.md) | B | heading >= 8 deg (10-30 deg near steel), GPS ~3 m (AR(1), tau = 20 s); landmarks 0.3-0.4 m (assumed, not field-measured) | Shifts/rotates AR ground overlay (lever arm d * sigma_theta); dominates dig placement until locked with >= 2 landmarks |

For the off-limits line, the **15%** Type B dosimeter calibration/response uncertainty dominates over the **0.90%** median per-cell Poisson counting uncertainty (and, combined with the 1-cell positional buffer, expands the nominal 23.2 m2 zone to 152.3 m2). For the AR dig position in the field, phone heading and GNSS errors (compass >= 8 deg, 10-30 deg near steel, and ~3 m correlated GPS; assumed, not field-measured) dominate over all pipeline dose and gridding uncertainties until locked with >= 2 surveyed landmarks.

## Result files

- [nuclides.md](nuclides.md) / [nuclides.json](nuclides.json) - nuclide identification, Currie limits, null calibration, low-energy excess
- [isolines.md](isolines.md) / [isolines_total.geojson](isolines_total.geojson) - total H*(10) rate isolines and smoothing check
- [offlimits_band.geojson](offlimits_band.geojson) - uncertainty polygons: inner (`high-confidence off-limits (k = 2)`) and outer (`possibly off-limits (k = 2)`)
- [hotspots.geojson](hotspots.geojson) - hotspot locations, consistency flags, and burial-depth estimates
- [rough.png](rough.png) / [summary_spectrum.png](summary_spectrum.png) - survey overview and hot-minus-cold spectrum
- [maps/](maps/) - per-nuclide GeoTIFFs (`*_cps.tif`, `*_err.tif`) and contours
- [spectra/](spectra/) - ANSI N42.42-2012 XML spectra per hotspot (foreground + background, InterSpec-ready)
- [app/](app/) / [manifest.json](manifest.json) - AR web-app rasters (including `*-mdl.png`) and manifest
