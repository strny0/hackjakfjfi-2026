# Nuclides present in the survey

10201 points, 180 s each, grid 101 x 101, step 1 m.

| Nuclide | Verdict | max z (3x3, weakest window) | z per window | Where (m from SW corner) |
|---|---|---|---|---|
| Co-57 | **not present** | 3.1 | 3.1 | - |
| Co-60 | **present** | 22.2 | 22.7, 22.2 | (51, 50) |
| Cs-137 | **present** | 1006.3 | 1006.3 | (61, 27) |
| Ir-192 | **not present** | 2.5 | 2.9, 2.5 | - |

## How we decided

1. Summary spectrum (sum of all points) and mean hot (H10 >= P90) minus cold (H10 <= P50) spectrum, see `summary_spectrum.png`. Natural background cancels in the difference.
2. Energy windows mu +- 2 sigma, sigma from 7 % FWHM at 662 keV scaled with E^0.5. Checked on the 661.7 keV peak: centroid 667.1 keV, FWHM 6.7 %; the windows keep 94.6 % of the peak. Lines whose windows overlap share one window. Linear continuum from side bands (1 sigma gap, 2 sigma wide).
3. A plain window test on the hot-minus-cold spectrum is not enough near a strong source: the curved continuum (Compton edge, scattered photons) makes positive and negative "peaks" in windows of absent nuclides (column `hot_cold_window_z` in nuclides.json).
4. Verdict: per-point net counts, natural background removed by the median of the cleanest 2 % points (lowest H10), then stripping of already found nuclides from the highest energy down. Stripping ratios = least squares of the fast spatial part (value minus 9 m median) over the 50 brightest points of the stronger nuclide, so the slow field of other, far sources does not enter the ratio. Present = 3x3-summed significance > 5 in every window of the nuclide at the same place (Bonferroni limit for 10201 points is 4.4).
5. Counts are all multiples of 6; the variance is 6 x N.

Stripping ratios:

- Co-57: 122.1/136.5 keV <- Co-60: 0.0812; 122.1/136.5 keV <- Cs-137: 0.0051
- Co-60: none (nothing stronger found before it)
- Cs-137: 661.7 keV <- Co-60: -0.0469
- Ir-192: 296/308.5/316.5 keV <- Co-60: -0.0254; 296/308.5/316.5 keV <- Cs-137: -0.0460; 468.1 keV <- Co-60: -0.0069; 468.1 keV <- Cs-137: 0.0479

## Limits

- An absent-declared nuclide sitting exactly on top of a present source would be partly absorbed into the stripping ratio (measured at the brightest points of that source).
- One constant ratio cannot follow the change of the scattered fraction with distance, so small rings of residual stay around strong sources; the rule "every window at the same point" keeps them from becoming a false detection.
- Natural lines (K-40, U and Th series) are not evaluated, as the assignment allows.

## Dose-vs-spectrum consistency

Site-wide proportionality across 10201 valid cells: median H*(10) rate / total_cps = **5.982e-04 (µSv/h)/cps** (robust spread 1.4826 x MAD = 0.062 dex in log10 space). A hotspot is flagged as **`H*(10) anomaly, not confirmed by spectrum`** when its H*(10) rate / cps exceeds the site median by both > 8 MAD-sigma and >= 5x (one-sided high-dose excess; low-energy sources such as Co-57 naturally yield more counts per µSv/h and are not penalised). Its nuclide tag is retained only when L3 net cps is independently significant.

| # | Label | Nuclide | Peak H*(10) rate [µSv/h] | Total cps | H*(10) rate / cps vs site | Deviation [MAD-sigma] | Consistent |
|---|---|---|---:|---:|---:|---:|---|
| #1 | H*(10) anomaly, not confirmed by spectrum | Co-60 | 49.59 | 712.0 | 116.43x | +33.3 | **NO** |
| #2 | Cs-137 | Cs-137 | 9.50 | 17514.1 | 0.91x | -0.7 | yes |
| #3 | Cs-137 | Cs-137 | 9.94 | 17133.6 | 0.97x | -0.2 | yes |

- **Warning (#1):** H*(10) anomaly, not confirmed by spectrum: 49.59 µSv/h vs 712.0 cps total (116x site H*(10)/cps median, +33.3 MAD-sigma; weak Co-60 net 9.4 cps supports nuclide tag only). Kept off-limits conservatively; verify with a handheld dosimeter before excavation.
