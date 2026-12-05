# Level 2 — nuclide identification (hackathon)

## Verdict

| Nuclide | Verdict | Main line [keV] | Peak-fit significance | Threshold | Side-band significance | Centroid offset [keV] | Hot set | Second line net [counts/cell] |
|---|---|---|---|---|---|---|---|---|
| Co-57 | not detected | 122.1 | 1.2 σ | 5.0 σ | 79.9 σ | -11.3 | global | 136.5 keV: -2621 ± 34 |
| Co-60 | **present** | 1173.2 | 49.9 σ | 5.0 σ | 43.1 σ | -4.9 | global | 1332.5 keV: 112.8 ± 2.8 |
| Cs-137 | **present** | 661.7 | 254.1 σ | 5.0 σ | 1197.1 σ | +5.0 | local | – |
| Ir-192 | not detected | 316.5 | 0.7 σ | 5.0 σ | -136.1 σ | +25.9 | global | 468.1 keV: 8311 ± 26 |

A nuclide is **present** when, in at least one hot-minus-cold difference spectrum, its main line passes all of: (a) peak-fit significance ≥ the calibrated threshold (max of 5 σ, the largest value at peak-free control energies, and — for local hot sets — the largest null-injected spatial-scan z at the candidate energy) — this is the decision statistic shown in the table; (b) side-band window net ≥ 3 σ (independent confirmation by the window method); (c) fitted centroid within ±0.5 FWHM of the line energy; (d) peak not significantly broader than 1.5× the detector FWHM; (e) where the nuclide has another line with ≥ 5 % emission probability, positive net counts in that second line. Verdicts of *not detected* mean no photopeak passed these criteria, not guaranteed absence; see the Currie detection limits below and the injection-recovery detection power in `REPORT.md`. *Second line net [counts/cell]* is the linear side-band net count per cell in the reported hot set: a positive value on a *not detected* nuclide (e.g. Ir-192 468.1 keV sitting on the 477.3 keV Cs-137 Compton edge) can reflect continuum-edge interference rather than a photopeak, which is rejected by the main-line Gaussian peak-fit and width tests (Method §5). Verdicts marked *forced* come from the `force` entry of the config.

## Method

1. **Summary spectrum.** All valid points are summed (top panel of `summary_spectrum.png`). Natural lines (K-40, U-238 and Th-232 series) dominate it, so presence is decided on difference spectra, not on the sum.
2. **Global hot vs cold.** Hot = points with H*(10) rate ≥ P90 (1021 points); cold = H*(10) rate ≤ P50 (5101 points). Difference = mean hot spectrum − mean cold spectrum per point, which removes the natural background common to both.
3. **Per-nuclide local hot set** (finds weak, localised sources that the H*(10) rate selection dilutes). For each nuclide, the quadratic-continuum-subtracted multiplet peak amplitude and its Poisson variance are mapped at every point, cold-median subtracted, and stripped (non-negatively via NNLS) of any globally confirmed nuclides whose hot-minus-ring template leaks significantly into the target window (skipping co-located photopeaks). Both map and variance are smoothed with a Gaussian of σ = 1 m to form the net peak significance (SNR) map, and a symmetric disk around the SNR maximum becomes that nuclide's local hot set; the same globally confirmed leaking templates are stripped (non-negatively, with propagated variance) from the local difference spectrum itself. Look-elsewhere bias is calibrated both across peak-free control energies and via null-injected Poisson spatial scans directly at each candidate energy (preserving per-cell continua and confirmed-source leaks).
4. **Windows.** FWHM(E) = 0.06796·662·(E/662)^0.5 keV (NaI, calibrated from strong natural and survey peaks). Peak window = E ± 1.25·FWHM; one-FWHM side windows on both sides; the continuum under the peak is the straight line through the side-window means. σ is Poisson-propagated from the hot and cold sums. Count quantum: every count value in this dataset is a multiple of 6 (detected as the greatest common divisor of all counts), i.e. one detected event is recorded as 6 counts, so all variances are 6 × counts (side-band, peak-fit and control significances alike).
5. **Peak-shape test.** A linear side-band continuum fails where the continuum is curved: the multiply-scattered hump around 100–150 keV, the backscatter peak near 200 keV and Compton edges (e.g. Cs-137 edge at 477 keV under Ir-192 468 keV). With millions of counts these shape errors are worth hundreds of σ. Therefore the main line is also fitted over E ± 2.5 FWHM with a Gaussian of the known width on a quadratic continuum (linear least squares); a quadratic absorbs a broad hump, a narrow photopeak does not. The amplitude error is multiplied by √χ²_red when the fit is poor, so an un-modelled continuum shape inflates the error instead of making a peak (for a weak peak on a smooth continuum χ²_red ≈ 1 and nothing is inflated). The decision amplitude is taken at the best Gaussian position within ±0.15 FWHM of the line (≈ ±7 keV at 662 keV: tolerates the few-keV calibration offsets seen in the data, about three independent positions). A separate scan over ±1 FWHM gives the centroid, which must lie within ±0.5 FWHM: a continuum or edge excess is broad or off-centre and fails. Lines of the same nuclide that fall inside the fit region but are resolved from the main line (> 1 FWHM away, e.g. Co-60 1332 keV in the 1173 keV fit) get their own Gaussian, so they are not mistaken for continuum.
5b. **Width test.** At the fitted centroid the Gaussian width is scanned from 0.5× to 4× the expected FWHM. If the best χ² is at a width > 1.5× and is better than the expected width by Δχ² > 9 (3σ), the excess is a broad continuum structure (scattered-photon hump, backscatter peak) and not a photopeak. This catches a hump centred exactly on a candidate line, which the centroid test cannot. Measured widths on the provided data: Cs-137 1.0×, Co-60 1.0×; the Co-57 and Ir-192 windows give 4× (the scattered hump).
6. **Calibrated threshold (null distribution).** The same peak-fit statistic (same centroid freedom, so the same look-elsewhere effect) is evaluated in the same difference spectrum at 20 control energies where no peak is expected: 0.5-FWHM steps over the whole spectrum, excluding ±1.5 FWHM around every natural and candidate line and around the backscatter peak and Compton edge of every candidate line. A candidate needs a peak-fit significance above both 5 σ and the largest control value (and, for local hot sets, the largest null-injected spatial-scan z at its own energy); when continuum systematics or spatial look-elsewhere make the statistic run high, the bar rises with it. Control energies: 1579, 1614, 1649, 1905, 1943, 1982, 2021, 2060, 2100, 2140, 2180, 2221, 2262, 2304, 2346, 2388, 2431, 2474, 2787, 2833 keV.
7. **Interferences.** Cs-137 662 vs Bi-214 609 / Tl-208 583, Co-60 1173 vs Bi-214 1120/1238, Co-60 1332 vs K-40 1461 and Ir-192 vs Pb-214 295/352 are natural lines and cancel in the difference spectrum; the residual natural content is checked below.

## Windows

| Nuclide | Line [keV] | FWHM [keV] | Peak window [keV] | Side windows [keV] |
|---|---|---|---|---|
| Co-57 | 122.1 | 19.3 | 98–146 | 79–98, 146–166 |
| Co-57 | 136.5 | 20.4 | 111–162 | 91–111, 162–182 |
| Co-60 | 1173.2 | 59.9 | 1098–1248 | 1038–1098, 1248–1308 |
| Co-60 | 1332.5 | 63.8 | 1253–1412 | 1189–1253, 1412–1476 |
| Cs-137 | 661.7 | 45.0 | 605–718 | 560–605, 718–763 |
| Ir-192 | 316.5 | 31.1 | 278–355 | 247–278, 355–386 |
| Ir-192 | 468.1 | 37.8 | 421–515 | 383–421, 515–553 |
| Ir-192 | 296 | 30.1 | 258–334 | 228–258, 334–364 |
| Ir-192 | 308.5 | 30.7 | 270–347 | 239–270, 347–378 |

## Results per hot set

| Nuclide | Hot set | Points | Peak-fit σ | Threshold (max null/control z @ energy) | Side-band σ | Centroid offset [keV] | Width [× FWHM] | Passes |
|---|---|---|---|---|---|---|---|---|
| Co-57 | global | 1021 | 1.2 | 5.0 (1.0 @ 1614 keV) | 79.9 | -11.3 | 4.00 | no |
| Co-57 | local | 13 | 1.5 | 5.1 (5.1 @ 122 keV) | 11.5 | -8.3 | 4.00 | no |
| Co-60 | global | 1021 | 49.9 | 5.0 (1.0 @ 1614 keV) | 43.1 | -4.9 | 1.02 | yes |
| Co-60 | local | 13 | 26.4 | 5.0 (4.3 @ 1173 keV) | 21.0 | -2.9 | 1.02 | yes |
| Cs-137 | global | 1021 | 227.7 | 5.0 (1.0 @ 1614 keV) | 4998.3 | +5.0 | 1.02 | yes |
| Cs-137 | local | 13 | 254.1 | 5.0 (4.4 @ 662 keV) | 1197.1 | +5.0 | 1.02 | yes |
| Ir-192 | global | 1021 | 0.7 | 5.0 (1.0 @ 1614 keV) | -136.1 | +25.9 | 4.00 | no |
| Ir-192 | local | 13 | 2.7 | 5.0 (4.2 @ 316 keV) | -6.5 | +12.9 | 0.65 | no |

## Empirical false-positive rate (null calibration)

Each candidate energy is calibrated with 100 null-injected spatial scans (preserving per-cell natural background, linear continuum excess, and confirmed-source leak templates, with zero candidate photopeak). The table reports the null spatial-scan peak-fit σ distribution and the empirical false-positive rate at both the nominal 5 σ cut and the calibrated local threshold.

| Nuclide | Null trials | Median σ | p95 σ | p99 σ | Max σ | Empirical FP @ 5 σ | Calibrated threshold σ | Empirical FP @ threshold |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Co-57 | 100 | 3.13 | 4.20 | 4.57 | 5.14 | 1/100 (1.0 %) | 5.14 | 1/100 (1.0 %) |
| Co-60 | 100 | 3.00 | 3.99 | 4.11 | 4.33 | 0/100 (0.0 %) | 5.00 | 0/100 (0.0 %) |
| Cs-137 | 100 | 2.90 | 3.86 | 4.01 | 4.39 | 0/100 (0.0 %) | 5.00 | 0/100 (0.0 %) |
| Ir-192 | 100 | 3.05 | 3.96 | 4.12 | 4.22 | 0/100 (0.0 %) | 5.00 | 0/100 (0.0 %) |

## Detection limits (Currie)

Decision thresholds $L_C$ and detection limits $L_D$ (Currie 1968 / ISO 11929) in net cps for live time 180 s, propagating the real count-quantum variance ($\mathrm{Var}(N) = 6\,N$) through the linear peak-fit / L3 filter ($L_C = k_\alpha \sigma_0$, $L_D = L_C + \tfrac{1}{2}k_\beta^2 c + k_\beta\sqrt{\sigma_0^2 + c L_C + \tfrac{1}{4}k_\beta^2 c^2}$ with $c = q_{\text{eff}} \sum w_i^2 g_i$). Both the standard Currie 95% convention ($k_\alpha = k_\beta = 1.645$, $\alpha = \beta = 0.05$) and the pipeline's 5 σ cut ($k_\alpha = 5$ with 95% detection power $k_\beta = 1.645$ and symmetric $k_\beta = 5$) are reported.

**(a) Global hot-minus-cold test** (mean net cps over 1021 hot vs 5101 cold points; $H_0$ variance keeps the hot continuum excess while removing the candidate's own photopeak):

| Nuclide | Main line [keV] | σ₀ [cps] | Currie 95% L_C [cps] | Currie 95% L_D [cps] | 5σ L_C [cps] | 5σ L_D (β=0.05) [cps] | 5σ L_D (sym) [cps] |
|---|---:|---:|---:|---:|---:|---:|---:|
| Co-57 | 122.1 | 0.1734 | 0.2852 | 0.5707 | 0.8670 | 1.1526 | 1.7357 |
| Co-60 | 1173.2 | 0.0136 | 0.0223 | 0.0448 | 0.0679 | 0.0906 | 0.1374 |
| Cs-137 | 661.7 | 0.0511 | 0.0840 | 0.1681 | 0.2553 | 0.3396 | 0.5118 |
| Ir-192 | 316.5 | 0.1621 | 0.2667 | 0.5335 | 0.8105 | 1.0775 | 1.6227 |

**(b) Single grid cell of the L3 map** (median cold-background cell, before spatial smoothing; `MDA H*(10) rate` converts $L_D$ via the site median $H^*(10)\text{ rate}/\text{total cps} =$ 5.982e-04 (µSv/h)/cps divided by a field 2" NaI peak-to-total fraction $f_{\text{peak}}$):

| Nuclide | L3 lines [keV] | σ₀ [cps] | Currie 95% L_C [cps] | Currie 95% L_D [cps] | 5σ L_C [cps] | 5σ L_D (β=0.05) [cps] | 5σ L_D (sym) [cps] | MDA H*(10) rate 95% / 5σ (β=0.05) [µSv/h] | Dose conv. |
|---|---|---:|---:|---:|---:|---:|---:|---|---|
| Co-57 | 122.1 | 1.927 | 3.171 | 6.509 | 9.637 | 13.139 | 20.829 | – | no |
| Co-60 | 1173.2+1332.5 | 0.554 | 0.912 | 2.036 | 2.771 | 4.073 | 7.503 | 0.0061 / 0.0122 | approximate |
| Cs-137 | 661.7 | 1.104 | 1.815 | 3.799 | 5.518 | 7.658 | 12.586 | 0.0091 / 0.0183 | yes |
| Ir-192 | 316.5 | 1.118 | 1.838 | 3.846 | 5.588 | 7.753 | 12.734 | 0.0109 / 0.0221 | approximate |

**When H*(10) rate conversion is defensible:**
- *Global hot-minus-cold (`no`):* global $L_D$ is a mean over all 1021 hot points; a localised 1 m source is diluted by its footprint / 1021, so converting global mean cps to a 1 m source dose rate is not defensible without assuming source extent.
- *Single-cell L3, 500–800 keV (`yes`, e.g. Cs-137):* matches the site median $H^*(10)\text{ rate}/\text{total cps}$ energy regime (within ~25% for an unshielded surface/1 m source); invalid for buried or heavily shielded sources.
- *Single-cell L3, 250–500 or 800–2000 keV (`approximate`, e.g. Ir-192, Co-60):* order-of-magnitude only (factor ~2–3) because true NaI $H^*(10)\text{ rate}/\text{total cps}$ varies strongly with photon energy (~0.4× site median at 316 keV, ~1.8× at 1.25 MeV); invalid for buried/shielded sources or dose/spectrum anomalies.
- *Single-cell L3, < 250 keV (`no`, e.g. Co-57 at 122 keV):* omitted because NaI $H^*(10)\text{ rate}/\text{total cps}$ is ~7–8× lower than the site median, soil/container attenuation is severe, and 100–150 keV sits in the higher-energy Compton scatter hump.

## Sanity check: natural lines in the global difference spectrum

Natural-only lines should give no peak in hot − cold. A clear positive peak here would mean hot and cold points differ in natural content (soil), and residual natural lines could leak into candidate windows. Large side-band values with a small peak-fit value come from the continuum of strong man-made lines (e.g. Co-60 under K-40), not from a natural peak.

| Natural line | Side-band σ | Peak-fit σ |
|---|---|---|
| K-40 1461 | -59.0 | -0.2 |
| Tl-208 2614 | -2.0 | -0.5 |

## Low-energy (100–150 keV) scatter check

The cold-subtracted 100–150 keV count-rate excess is mapped to `maps/excess_100_150_kev_cps.tif` (cold median 71.6 cps, smoothed max 1842.6 cps).

| Metric (100–150 keV excess vs Cs-137 L3 map) | Value |
|---|---:|
| Pearson r | 0.9981 |
| Spearman rho | 0.9911 |
| Variance explained (R²) | 0.9962 |
| Peak-to-peak offset | 0.00 m |
| Max positive residual after linear Cs-137 subtraction | 67.8 cps |

Spatial correlation is very strong (r = 0.9981, R² = 0.9962, peak offset 0.00 m): the 100–150 keV excess is dominated by multiple-scatter / backscatter continuum tracking the Cs-137 footprint, with no spatially resolved independent Co-57 source above the residual (67.8 cps max positive residual) and L2 detection power (see `REPORT.md`); a weak co-located Co-57 component below those limits cannot be ruled out.

## Dose-vs-spectrum consistency

Site-wide proportionality across 10201 valid cells: median H*(10) rate / total_cps = **5.982e-04 (µSv/h)/cps** (robust spread 1.4826 x MAD = 0.062 dex in log10 space). A hotspot is flagged as **`H*(10) anomaly, not confirmed by spectrum`** when its H*(10) rate / cps exceeds the site median by both > 8 MAD-sigma and >= 5x (one-sided high-dose excess; low-energy sources such as Co-57 naturally yield more counts per µSv/h and are not penalised) **and** no present nuclide has a significant L3 net signal there (>= 5 sigma above the local background ring). The median is dominated by background and Cs-137, so a confirmed high-energy source such as Co-60 can exceed it; it keeps its nuclide label. Photon energy explains only a few-fold excess, so at >= 10x a confirmed hotspot gets a second note, *H*(10) not explained by the spectrum* (column *Dose explained*).

| # | Label | Nuclide | Peak H*(10) rate [µSv/h] | Total cps | H*(10) rate / cps vs site | Deviation [MAD-sigma] | Consistent | Dose explained |
|---|---|---|---:|---:|---:|---:|---|---|
| #1 | Co-60 | Co-60 | 49.59 | 712.0 | 116.43x | +33.3 | yes | **NO** |
| #2 | Cs-137 | Cs-137 | 9.50 | 17514.1 | 0.91x | -0.7 | yes | yes |
| #3 | Cs-137 | Cs-137 | 9.94 | 17133.6 | 0.97x | -0.2 | yes | yes |

- **Note (#1, Co-60):** H*(10) not explained by the spectrum: 49.59 µSv/h on 712.0 cps total is 116x the site H*(10)/cps median, while photon energy explains at most ~10x for a confirmed nuclide (Co-60 ~2-3x Cs-137). The nuclide label stands; the off-limits zone follows H*(10) directly, so this spot stays off-limits. Verify with a handheld dosimeter before excavation.
