# Survey summary: hackathon

**Input:** `Hackathon_data.csv` | **Grid:** 101 x 101 cells | **Cell size:** 1 x 1 m | **Live time:** 180 s

## Off-limits zone

- **Off-limits level:** 10 uSv/h
- **Total area above off-limits:** 23.9 m2 (smoothed check: 26.5 m2)
- **Peak H*(10):** 49.59 uSv/h (raw), 28.75 uSv/h (smoothed)
- **Isoline levels reached:** 1, 10 uSv/h | **Not reached:** 100 uSv/h

## Hotspots

| ID | Lat, Lon (WGS84) | Peak H*(10) [uSv/h] | Off-limits area [m2] | Nuclide (net cps, L2 sig.) | Dose-vs-spectrum | Depth |
|---|---|---|---|---|---|---|
| 1 | 50.096588, 14.415267 | 49.59 | 23.9 | Co-60 (14.9 cps, 49.9 sigma) | ANOMALY (116x, +33.3 sigma) | not_estimated:extended |
| 2 | 50.096391, 14.415423 | 9.50 | 0.0 | Cs-137 (4098.6 cps, 254.1 sigma) | consistent (0.91x) | not_estimated:extended |
| 3 | 50.096407, 14.415073 | 9.94 | 0.0 | Cs-137 (4102.3 cps, 254.1 sigma) | consistent (0.97x) | not_estimated:extended |

## Decay projection

| Hotspot | Nuclide | Half-life | Now [uSv/h] | +1 y [uSv/h] | +5 y [uSv/h] | +30 y [uSv/h] | Below 10 uSv/h |
|---|---|---|---|---|---|---|---|
| #1 | Co-60 | 5.271 y | 49.59 | - | - | - | not projected: nuclide not confirmed by spectrum |
| #2 | Cs-137 | 30.08 y | 9.50 | 9.29 | 8.47 | 4.76 | already below |
| #3 | Cs-137 | 30.08 y | 9.94 | 9.72 | 8.86 | 4.98 | already below |

Caveat: pure physical radioactive decay of peak H*(10) only; does not account for natural background floor, weathering, environmental migration, or source removal.

## Nuclides and detection coverage

| Nuclide | Detected | L2 significance | Threshold | Not proven clean (MDL) | Null-cal FP (nom / cal) |
|---|---|---|---|---|---|
| Co-57 | no | 1.2 sigma | 5.0 sigma | n/a (absent) | 1/100 (1.0%) / 1/100 (1.0%) |
| Co-60 | yes | 49.9 sigma | 5.0 sigma | 86.2% | 0/100 (0.0%) / 0/100 (0.0%) |
| Cs-137 | yes | 254.1 sigma | 5.0 sigma | 27.6% | 0/100 (0.0%) / 0/100 (0.0%) |
| Ir-192 | no | 0.7 sigma | 5.0 sigma | n/a (absent) | 0/100 (0.0%) / 0/100 (0.0%) |

*Not proven clean (MDL)* is the percentage of surveyed cells where the L3 net count rate is below the cell Currie detection limit L_D (k = 1.645, alpha = beta = 0.05). *Null-cal FP (nom / cal)* is the empirical false-positive rate across local-hot null-calibration trials at the nominal vs calibrated threshold.

## Result files

- [nuclides.md](nuclides.md) / [nuclides.json](nuclides.json) - nuclide identification, Currie limits, null calibration, low-energy excess
- [isolines.md](isolines.md) / [isolines_total.geojson](isolines_total.geojson) - total H*(10) isolines and smoothing check
- [hotspots.geojson](hotspots.geojson) - hotspot locations, consistency flags, and burial-depth estimates
- [rough.png](rough.png) / [summary_spectrum.png](summary_spectrum.png) - survey overview and hot-minus-cold spectrum
- [maps/](maps/) - per-nuclide GeoTIFFs (`*_cps.tif`, `*_err.tif`) and contours
- [spectra/](spectra/) - ANSI N42.42-2012 XML spectra per hotspot (foreground + background, InterSpec-ready)
- [app/](app/) / [manifest.json](manifest.json) - AR web-app rasters (including `*-mdl.png`) and manifest
