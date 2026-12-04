# Level 2 — nuclide identification (hackathon)

## Verdict

| Nuclide | Verdict | Main line [keV] | Peak-fit significance | Threshold | Side-band significance | Centroid offset [keV] | Hot set | Second line net |
|---|---|---|---|---|---|---|---|---|
| Co-57 | absent | 122.1 | 2.4 σ | 5.0 σ | 81.6 σ | -11.9 | global | 136.5 keV: -2621 ± 34 |
| Co-60 | **present** | 1173.2 | 49.9 σ | 5.0 σ | 38.8 σ | -4.7 | global | 1332.5 keV: 100.9 ± 2.9 |
| Cs-137 | **present** | 661.7 | 87.6 σ | 5.0 σ | 4991.9 σ | +5.7 | global | – |
| Ir-192 | absent | 316.5 | 2.9 σ | 5.0 σ | -155.7 σ | +21.0 | global | 468.1 keV: 8420 ± 25 |

A nuclide is **present** when, in at least one hot-minus-cold difference spectrum, its main line passes all of: (a) peak-fit significance ≥ the calibrated threshold (max of 5 σ and the largest value at control energies) — this is the decision statistic shown in the table; (b) side-band window net ≥ 3 σ (independent confirmation by the window method); (c) fitted centroid within ±0.5 FWHM of the line energy; (d) peak not significantly broader than 1.5× the detector FWHM; (e) where the nuclide has another line with ≥ 5 % emission probability, positive net counts in that second line. Verdicts marked *forced* come from the `force` entry of the config.

## Method

1. **Summary spectrum.** All valid points are summed (top panel of `summary_spectrum.png`). Natural lines (K-40, U-238 and Th-232 series) dominate it, so presence is decided on difference spectra, not on the sum.
2. **Global hot vs cold.** Hot = points with H*(10) ≥ P90 (1021 points); cold = H*(10) ≤ P50 (5101 points). Difference = mean hot spectrum − mean cold spectrum per point, which removes the natural background common to both.
3. **Per-nuclide local hot set** (finds weak, localised sources that the H*(10) selection dilutes). Each spectrum's counts are split at random into two independent Poisson halves (binomial thinning, fixed seed). On half A the main-line peak amplitude (below) is mapped at every point, smoothed with a Gaussian of σ = 1 m, and the half-maximum region around its maximum becomes that nuclide's hot set. The test is then done on half B (hot set minus the cold set without those points). Because selection and test use independent counts, picking the brightest noise fluctuation cannot create a false detection.
4. **Windows.** FWHM(E) = 0.07·662·√(E/662) keV (NaI). Peak window = E ± 1.25·FWHM; one-FWHM side windows on both sides; the continuum under the peak is the straight line through the side-window means. σ is Poisson-propagated from the hot and cold sums. Count quantum: every count value in this dataset is a multiple of 6 (detected as the greatest common divisor of all counts), i.e. one detected event is recorded as 6 counts, so all variances are 6 × counts (side-band, peak-fit and control significances alike), and the split-sample thinning acts on events (counts / quantum).
5. **Peak-shape test.** A linear side-band continuum fails where the continuum is curved: the multiply-scattered hump around 100–150 keV, the backscatter peak near 200 keV and Compton edges (e.g. Cs-137 edge at 477 keV under Ir-192 468 keV). With millions of counts these shape errors are worth hundreds of σ. Therefore the main line is also fitted over E ± 2.5 FWHM with a Gaussian of the known width on a quadratic continuum (linear least squares); a quadratic absorbs a broad hump, a narrow photopeak does not. The amplitude error is multiplied by √χ²_red when the fit is poor, so an un-modelled continuum shape inflates the error instead of making a peak (for a weak peak on a smooth continuum χ²_red ≈ 1 and nothing is inflated). The decision amplitude is taken at the best Gaussian position within ±0.15 FWHM of the line (≈ ±7 keV at 662 keV: tolerates the few-keV calibration offsets seen in the data, about three independent positions). A separate scan over ±1 FWHM gives the centroid, which must lie within ±0.5 FWHM: a continuum or edge excess is broad or off-centre and fails. Lines of the same nuclide that fall inside the fit region but are resolved from the main line (> 1 FWHM away, e.g. Co-60 1332 keV in the 1173 keV fit) get their own Gaussian, so they are not mistaken for continuum.
5b. **Width test.** At the fitted centroid the Gaussian width is scanned from 0.5× to 4× the expected FWHM. If the best χ² is at a width > 1.5× and is better than the expected width by Δχ² > 9 (3σ), the excess is a broad continuum structure (scattered-photon hump, backscatter peak) and not a photopeak. This catches a hump centred exactly on a candidate line, which the centroid test cannot. Measured widths on the provided data: Cs-137 1.0×, Co-60 1.0×; the Co-57 and Ir-192 windows give 4× (the scattered hump).
6. **Calibrated threshold (null distribution).** The same peak-fit statistic (same centroid freedom, so the same look-elsewhere effect) is evaluated in the same difference spectrum at 23 control energies where no peak is expected: 0.5-FWHM steps over the whole spectrum, excluding ±1.5 FWHM around every natural and candidate line and around the backscatter peak and Compton edge of every candidate line. A candidate needs a peak-fit significance above both 5 σ and the largest control value; when continuum systematics make the statistic run high, the bar rises with it. Control energies: 406, 744, 768, 793, 819, 1584, 1620, 1882, 1921, 1960, 2000, 2040, 2081, 2122, 2164, 2206, 2248, 2291, 2334, 2377, 2421, 2465, 2787 keV.
7. **Interferences.** Cs-137 662 vs Bi-214 609 / Tl-208 583, Co-60 1173 vs Bi-214 1120/1238, Co-60 1332 vs K-40 1461 and Ir-192 vs Pb-214 295/352 are natural lines and cancel in the difference spectrum; the residual natural content is checked below.

## Windows

| Nuclide | Line [keV] | FWHM [keV] | Peak window [keV] | Side windows [keV] |
|---|---|---|---|---|
| Co-57 | 122.1 | 19.9 | 97–147 | 77–97, 147–167 |
| Co-57 | 136.5 | 21.0 | 110–163 | 89–110, 163–184 |
| Co-60 | 1173.2 | 61.7 | 1096–1250 | 1034–1096, 1250–1312 |
| Co-60 | 1332.5 | 65.7 | 1250–1415 | 1185–1250, 1415–1480 |
| Cs-137 | 661.7 | 46.3 | 604–720 | 557–604, 720–766 |
| Ir-192 | 316.5 | 32.0 | 276–357 | 244–276, 357–389 |
| Ir-192 | 468.1 | 39.0 | 419–517 | 380–419, 517–556 |
| Ir-192 | 296 | 31.0 | 257–335 | 226–257, 335–366 |
| Ir-192 | 308.5 | 31.6 | 269–348 | 237–269, 348–380 |

## Results per hot set

| Nuclide | Hot set | Points | Peak-fit σ | Threshold (largest control z @ energy) | Side-band σ | Centroid offset [keV] | Width [× FWHM] | Passes |
|---|---|---|---|---|---|---|---|---|
| Co-57 | global | 1021 | 2.4 | 5.0 (2.0 @ 819 keV) | 81.6 | -11.9 | 4.00 | no |
| Co-57 | local | 88 | 1.6 | 5.0 (2.3 @ 2291 keV) | 34.6 | -16.9 | 4.00 | no |
| Co-60 | global | 1021 | 49.9 | 5.0 (2.0 @ 819 keV) | 38.8 | -4.7 | 1.00 | yes |
| Co-60 | local | 79 | 34.7 | 5.0 (3.8 @ 819 keV) | 24.5 | -4.7 | 1.00 | yes |
| Cs-137 | global | 1021 | 87.6 | 5.0 (2.0 @ 819 keV) | 4991.9 | +5.7 | 1.00 | yes |
| Cs-137 | local | 164 | 61.3 | 5.0 (1.6 @ 2334 keV) | 2680.1 | +5.7 | 1.00 | yes |
| Ir-192 | global | 1021 | 2.9 | 5.0 (2.0 @ 819 keV) | -155.7 | +21.0 | 4.00 | no |
| Ir-192 | local | 74 | 2.4 | 5.0 (1.1 @ 1620 keV) | -70.6 | +24.0 | 4.00 | no |

## Sanity check: natural lines in the global difference spectrum

Natural-only lines should give no peak in hot − cold. A clear positive peak here would mean hot and cold points differ in natural content (soil), and residual natural lines could leak into candidate windows. Large side-band values with a small peak-fit value come from the continuum of strong man-made lines (e.g. Co-60 under K-40), not from a natural peak.

| Natural line | Side-band σ | Peak-fit σ |
|---|---|---|
| K-40 1461 | -62.0 | -0.1 |
| Tl-208 2614 | -2.3 | -1.2 |
