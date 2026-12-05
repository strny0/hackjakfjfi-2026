# Nuclides present in the survey

Dataset: `../../assignments/4/Dataset.zip` (10201 points, 180 s each, grid 101 x 101, step 1 m).

| Nuclide | Verdict | max z (3x3, weakest window) | z per window | Where (m from SW corner) |
|---|---|---|---|---|
| Co-57 | **not present** | 3.1 | 3.1 | - |
| Co-60 | **present** | 22.2 | 22.7, 22.2 | (51, 50) |
| Cs-137 | **present** | 1006.3 | 1006.3 | (61, 27) |
| Ir-192 | **not present** | 2.5 | 2.9, 2.5 | - |

## How we decided

1. Summary spectrum (sum of all points) and mean hot (H10 >= P90) minus cold (H10 <= P50) spectrum, see `summary_spectrum.png`. Natural background cancels in the difference.
2. Energy windows mu +- 2 sigma, sigma from 7 % FWHM at 662 keV scaled with sqrt(E) (checked on the Cs-137 peak: centroid 667.1 keV, FWHM 6.7 %). Lines closer than the resolution share one window (Ir-192 296/308/316, Co-57 122/136). Linear continuum from side bands (1 sigma gap, 2 sigma wide).
3. The plain window test on hot - cold is *not* enough: the Ir-192 468 keV window shows a big positive "peak" and the Ir-192 296-316 keV and Co-57 windows significantly negative ones, all caused by the non-linear Cs-137 continuum (Compton edge at 477 keV, scattered photons below 200 keV).
4. Verdict: per-point net counts, natural background removed by the median of the cleanest 2 % points (lowest H10), then stripping of already found nuclides from the highest energy down. Stripping ratios = least squares of the fast spatial part (value minus 9x9 m median) around the brightest points of the stronger nuclide, so the slow field of other, far sources does not enter the ratio. Present = 3x3-summed significance > 5 in every window of the nuclide at the same place (Bonferroni limit for 10201 points is 4.4).
5. Counts in the CSV are all multiples of 6; we treat the variance as 6 x N (simulation scaled from a shorter time, our hypothesis).

Stripping ratios:

- Co-57: 122.1/136.5 keV <- Co-60: 0.0812; 122.1/136.5 keV <- Cs-137: 0.0051
- Co-60: none (highest-energy nuclide, nothing to strip)
- Cs-137: 661.7 keV <- Co-60: -0.0469
- Ir-192: 296/308.5/316.5 keV <- Co-60: -0.0254; 296/308.5/316.5 keV <- Cs-137: -0.0460; 468.1 keV <- Co-60: -0.0069; 468.1 keV <- Cs-137: 0.0479

## Limits

- If an absent-declared nuclide sat exactly on top of a Cs-137/Co-60 source, part of it would be absorbed into the stripping ratio (it is measured at the brightest points of that source). The ratios we got are small (see above), and the significance maps show no blob, so we dont think it happened here.
- The Cs-137 peak centroid is a few keV above 661.7 keV (gain ~0.8 % off the readme calibration); the mu +- 2 sigma windows still contain ~95 % of the peak, so we kept the readme calibration.
- Natural lines (K-40, U and Th series) are not evaluated, as the assignment allows.
