# Survey summary: hackathon

**Input:** `Hackathon_data.csv` | **Grid:** 101 x 101 cells | **Cell size:** 1 x 1 m | **Live time:** 180 s

## Off-limits zone

- **Off-limits level:** 10 uSv/h
- **Total area above off-limits:** 23.9 m2 (smoothed check: 26.5 m2)
- **Peak H*(10):** 49.59 uSv/h (raw), 28.75 uSv/h (smoothed)
- **Isoline levels reached:** 1, 10 uSv/h | **Not reached:** 100 uSv/h

## Off-limits boundary uncertainty

| Band | Definition | Area [m2] | Cells |
|---|---|---|---|
| Inner (certainly off-limits) | Lower 2-sigma bound > 10 uSv/h (eroded by 1 cell) | 3.5 | 4 |
| Nominal | Raw 10 uSv/h contour | 23.9 | - |
| Outer (possibly off-limits) | Upper 2-sigma bound >= 10 uSv/h (dilated by 1 cell) | 153.4 | 154 (150 straddling) |

Assumptions: per-cell Poisson counting uncertainty from total spectrum counts (median 0.90% at count quantum q=6) combined in quadrature with 15% (1-sigma) dosimeter calibration/response uncertainty (IEC 60846-1 field H*(10) assumption) at k = 2, plus 1-cell (1 m) positional erosion/dilation. **Recommendation:** use the **outer** (possibly off-limits) boundary for the operational site safety plan so hotspots near the threshold are conservatively enclosed.

## Hotspots

| ID | Lat, Lon (WGS84) | Peak H*(10) [uSv/h] | Off-limits area [m2] | Nuclide (net cps, L2 sig.) | Dose-vs-spectrum | Depth |
|---|---|---|---|---|---|---|
| 1 | 50.096588, 14.415267 | 49.59 | 23.9 | Co-60 (14.9 cps, 49.9 sigma) | ANOMALY (116x, +33.3 sigma) | not_estimated:extended |
| 2 | 50.096391, 14.415423 | 9.50 | 0.0 | Cs-137 (4098.6 cps, 254.1 sigma) | consistent (0.91x) | not_estimated:extended |
| 3 | 50.096407, 14.415073 | 9.94 | 0.0 | Cs-137 (4102.3 cps, 254.1 sigma) | consistent (0.97x) | not_estimated:extended |

## Decay projection

Site natural background floor: **0.197 uSv/h** (median H*(10) of 5101 cold cells, bottom 50% H*(10)); only the net excess (peak - floor) decays.

| Hotspot | Nuclide | Half-life | Now [uSv/h] | +1 y [uSv/h] | +5 y [uSv/h] | +30 y [uSv/h] | Below 10 uSv/h |
|---|---|---|---|---|---|---|---|
| #1 | Co-60? (unconfirmed) | 5.271 y | 49.59 | - | - | - | not projected: nuclide not confirmed by spectrum |
| #2 | Cs-137 | 30.08 y | 9.50 | 9.29 | 8.49 | 4.86 | already below |
| #3 | Cs-137 | 30.08 y | 9.94 | 9.72 | 8.88 | 5.08 | already below |

Caveat: pure physical radioactive decay of net peak H*(10) above the constant natural background floor only; ignores weathering, migration, shielding changes, or source removal.

## Nuclides and detection coverage

| Nuclide | Detected | L2 significance | Threshold | Not proven clean (MDL) | Null-cal FP (nom / cal) |
|---|---|---|---|---|---|
| Co-57 | no | 1.2 sigma | 5.0 sigma | n/a (absent) | 1/100 (1.0%) / 1/100 (1.0%) |
| Co-60 | yes | 49.9 sigma | 5.0 sigma | 86.2% | 0/100 (0.0%) / 0/100 (0.0%) |
| Cs-137 | yes | 254.1 sigma | 5.0 sigma | 27.6% | 0/100 (0.0%) / 0/100 (0.0%) |
| Ir-192 | no | 0.7 sigma | 5.0 sigma | n/a (absent) | 0/100 (0.0%) / 0/100 (0.0%) |

*Not proven clean (MDL)* is the percentage of surveyed cells where the L3 net count rate is below the cell Currie detection limit L_D (k = 1.645, alpha = beta = 0.05). *Null-cal FP (nom / cal)* is the empirical false-positive rate across local-hot null-calibration trials at the nominal vs calibrated threshold.

## Detection power (injection-recovery)

Synthetic point sources (candidate photopeak lines with NNDC branching ratios, Lorentzian profile `h^2 / (r^2 + h^2)` at detector height `h = 1.05 m`) injected at random surveyed cells and tested with the full L2 local detection decision at each candidate's calibrated threshold (30 Poisson spatial-scan trials per amplitude). Power is in net main-line photopeak cps in the cell above the source.

| Absent nuclide | Main line [keV] | Threshold | 50% power [net cps] | 95% power [net cps] | 95% power H*(10) at 1 m [uSv/h] | Dose conv. |
|---|---|---|---|---|---|---|
| Co-57 | 122.1 | 5.1 sigma | 8.04 | 14.27 | - | no |
| Ir-192 | 316.5 | 5.0 sigma | 3.03 | 7.93 | ~0.023 | approximate |

- **Co-57 absent means:** a point source giving >= 14.3 net main-line peak cps in the cell above it (H*(10) conversion omitted: not defensible at 122.1 keV) would have been found with 95% probability.
- **Ir-192 absent means:** a point source giving >= 7.9 net main-line peak cps in the cell above it (~0.023 uSv/h at 1 m, approx.) would have been found with 95% probability.

## Result files

- [nuclides.md](nuclides.md) / [nuclides.json](nuclides.json) - nuclide identification, Currie limits, null calibration, low-energy excess
- [isolines.md](isolines.md) / [isolines_total.geojson](isolines_total.geojson) - total H*(10) isolines and smoothing check
- [offlimits_band.geojson](offlimits_band.geojson) - inner (certainly off-limits) and outer (possibly off-limits) uncertainty polygons
- [hotspots.geojson](hotspots.geojson) - hotspot locations, consistency flags, and burial-depth estimates
- [rough.png](rough.png) / [summary_spectrum.png](summary_spectrum.png) - survey overview and hot-minus-cold spectrum
- [maps/](maps/) - per-nuclide GeoTIFFs (`*_cps.tif`, `*_err.tif`) and contours
- [spectra/](spectra/) - ANSI N42.42-2012 XML spectra per hotspot (foreground + background, InterSpec-ready)
- [app/](app/) / [manifest.json](manifest.json) - AR web-app rasters (including `*-mdl.png`) and manifest
