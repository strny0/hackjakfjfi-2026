# Task 4: simulated survey variants and gap check

This is a diagnostic to see where a pipeline tuned on the visible dataset breaks on the hidden one. It is not a solution.

- Generator: `examples/prototype/t4_make_variants.py` (seeded, about 5 s). It writes `examples/prototype/out/t4_variants/<name>/` with the same four files as `Dataset.zip` plus `truth.json`, and `calibration.json` with the fitted numbers.
- Check: `examples/prototype/t4_variants_check.py` writes `out/t4_variants/check.json` and prints the tables below.
- The output is in `out/`, which is git-ignored (about 170 MB).

## What the real data showed while calibrating (new facts)

1. **Every count in the CSV is a multiple of 6** (gcd over all 10.4 M values). The spectra behave like 30 s Poisson draws scaled ×6. The real σ is √(6N), not √N, so a "3σ" rule built on √N is really about 1.2σ. Our earlier notes assumed √N.
2. **The Co-60 dose spike has almost no counts behind it.** H\*(10) rises from 3 to 49.6 µSv/h across the centre, but the total counts stay flat at about 127 k per spectrum. Measured counts per µSv/h: Cs-137 is 351 k, Co-60 is 4 k. Physics predicts about 171 k for Co-60, so the observed value is about 1/40 of that. The Co-60 photopeaks are real but small: about 800 net counts per 7×7 box at 1173 keV. In the organisers' simulator, dose and spectra are evidently not tied together for this source. The cause is unknown, so this is a question for the mentor.
3. **The Cs-137 hotspots are extended, not point sources.** They have a flat top of 8–10 µSv/h over about 8 m, and an r⁻² fit gives h_eff ≈ 5–6 m. Co-60 fits as point-like (h_eff = 1.40 m against a 1.05 m detector height).
4. **The GeoTIFF and CSV H10 are independent noise draws** (each about 3.9 % relative). They are not copies of each other, and their maxima differ (TIF 45.7 vs CSV 49.6 µSv/h).
5. **The TIF geotransform puts each grid point at a pixel corner** (origin = first point, `AREA_OR_POINT=Area`). Pixel centres therefore sit 0.5 m E and 0.5 m N of the CSV points.
6. **The calibration fits agree with the assignment.** FWHM at 662 keV is 45.0 keV (6.8 %); at 1173 keV it is 57.6 keV, and at 1332 keV 67.6 keV. The fitted centroids are 667.4, 1171.7 and 1327.7 keV (channel-centre convention). The deviations of up to 5.7 keV are below 0.15 FWHM.

## Variants

All positions are in EPSG:3045, and "grid (i, j)" means column from the west and row from the south. Each added source is point-like with H(r) = H0·h²/(r² + h²), where h = 1.40 m (the Co-60 dose profile). H0 is the peak H\*(10) excess.

| Variant | Change | Truth: nuclides | Levels 1/10/100 (points ≥ level) | Orientation |
|---|---|---|---|---|
| (original) | – | Cs, Co-60 | 1311 / 22 / 0 | south-up |
| `ir192_present` | Ir-192, H0 = 5 µSv/h, grid (22, 78) | Cs, Co-60, Ir | 1349 / 22 / 0 | south-up |
| `co57_present` | Co-57, H0 = 3 µSv/h, grid (80, 75) | Cs, Co-60, Co-57 | 1333 / 22 / 0 | south-up |
| `high_dose` | Cs-137, H0 = 300 µSv/h, grid (82, 15) | Cs, Co-60 | 3278 / 214 / 9 | south-up |
| `north_up` | TIF rows flipped, transform e = −1, same pixel footprints | Cs, Co-60 | 1311 / 22 / 0 | north-up |
| `edge_source` | Cs-137, H0 = 40 µSv/h, 2 m outside the west edge (row 62) | Cs, Co-60 | 1456 / 25 / 0 | south-up |
| `weak_ir192` | Ir-192, H0 = 0.003 µSv/h at the `ir192_present` spot | Cs, Co-60, Ir | 1311 / 22 / 0 | south-up |

The point counts use the measured H10 plus the noiseless added excess.

## Gap table

The methods are as follows:

- **naive**: a gross ±1 FWHM window, hottest 3×3 box against the median box, at 3σ.
- **strip**: hot set (top 1 % H10) minus k × cold set (bottom 20 %), with k scaled on 1650–2900 keV. The net peak is taken over a linear side-band continuum. All lines of a nuclide must exceed 3σ.
- **scan**: the per-point side-band net, summed over 5×5 boxes, with a 21×21 trend removed and σ = √(6N). The main line must exceed 4.5σ and the second line 2σ in the same box.

| Check | Original | ir192 | co57 | high_dose | north_up | edge | weak_ir192 |
|---|---|---|---|---|---|---|---|
| naive: Co-57 / Ir-192 verdicts | **FP / FP** | FP / ok | ok / FP | FP / FP | FP / FP | FP / FP | FP / ok\* |
| strip: all 4 verdicts | ok | **Ir missed** | **Co-57 missed** | ok | ok | ok | **Ir missed** |
| scan: all 4 verdicts | **Ir FP** (z 8.4, between the Cs spots) | **Co-57 FP** at the Ir spot (z 209) | Ir FP | Ir FP (z 14) | Ir FP | Ir FP | ok\*: z = 4.2 at the truth spot (below 4.5); the call comes from the FP spot |
| Cs-137, Co-60 (all methods) | ok | ok | ok | ok | ok | ok | ok |
| 100 µSv/h reached? raw CSV / TIF / Gauss σ = 1 | no / no / no | no | no | **11 / 10 / 10 pts** (truth 9) | no | no | no |
| Open contour paths (1, 10 µSv/h) | 0, 0 | 0, 0 | 0, 0 | 1, 0 | 0, 0 | **1, 1** | 0, 0 |
| TIF orientation: correlation with CSV, naive "row 0 = north" / via transform | 0.34 / 0.995 | 0.39 / 0.99 | 0.37 / 0.99 | **−0.22** / 0.997 | 0.998 / 0.995 | 0.33 / 0.99 | 0.34 / 0.995 |

\* Correct by accident.

**What holds:**

- Cs-137 and Co-60 are found by every method.
- Isoline point counts are stable between the raw CSV, the raw TIF and σ = 1 smoothing. Smoothing grows the 1 µSv/h area by about 2 % and moves the 100 µSv/h count from 11 to 10.
- Reading the TIF through its geotransform works for both orientations.

**What breaks:**

- **The naive gross window calls every absent nuclide present**, everywhere.
- **Strip with an H10-selected hot set misses any new nuclide that is not among the hottest 1 % of points.** Its continuum also comes out strongly negative: z = −100 for Ir-192, because the 468 keV window sits on the Cs-137 Compton edge at 477 keV, and z = −19 for Co-57, which sits on the Cs backscatter. A linear side-band continuum is wrong at these count levels.
- **Side-band per-point scans give false positives.** The Ir-192 window picks up the shape of the Cs-137 continuum, and an Ir-192 source makes Co-57 light up through its own continuum.
- **Naive orientation fails silently on the original.** The Co-60 maximum sits on the exact centre row (row 50 of 101), so a Y-flip leaves the hotspot "in the right place", and only the Cs spots move. `high_dose` exposes it (r = −0.22).
- **Edge sources produce open contour paths.** Polygons must be closed along the grid boundary.

## Approximations (all in the generator)

- **Additive sources.** Each variant is the real file plus an added source, with counts drawn as 6·Poisson(λ/6). The H10 excess carries 3.9 % Gaussian relative noise, drawn independently for the CSV and the TIF.
- **Counts per dose.** K is fitted on Cs-137 only. The energy dependence is ε(E)/h\*(10)(E), with ε = 1 − exp(−μL) head-on through 5.08 cm of NaI. μ comes from xraylib up to 800 keV and is extrapolated log-log above that. The h\*(10)/Φ values are from the ICRP 74 table as remembered (**unverified**). The resulting counts per µSv/h are 0.35 M for Cs-137, 0.71 M for Ir-192 and 2.3 M for Co-57. Co-60 is not consistent with the real data (fact 2).
- **Line response.**
  - Photopeaks are Gaussian, with FWHM² = a + bE fitted on 662/1173/1332 keV.
  - For lines at or above 280 keV, the continuum is the measured Cs-137 excess continuum (extended source plus soil scatter), warped piecewise-linearly so that the backscatter peak and the Compton edge land in the right places.
  - Below 280 keV, the continuum is a flat plateau with an erfc edge plus a backscatter Gaussian.
  - Peak-to-total is a remembered lab curve for a 2" NaI (0.90 at 122 keV, 0.45 at 662 keV, **unverified**), scaled to the field P/T measured at 662 keV (0.25).
  - Not modelled: X-rays (Pt/Os K for Ir-192, 14 keV for Co-57), summing, and dead time. The `high_dose` peak of 105 M counts per 180 s (about 585 kcps) is unrealistic for a real NaI.
- **Line data.** Ir-192 lines below 3 % intensity are dropped, except 205 keV. Yields are rounded from nuclear data tables (**not re-checked**).
- **Shape.** Every added source is point-like (h_eff = 1.40 m). The hidden set may contain extended sources like the Cs-137 ones.
- **SpecUtils/InterSpec.** These were not used: they are not installed, and the SpecUtils Python bindings only do file I/O, with no response simulation (**unverified beyond the package description**).

## Recommendations for the pipeline

1. **Use σ = √(q·N) with q measured from the data** (the gcd of the counts, 6 here), and never assume √N. Put q in the config or detect it automatically.
2. **Choose the hot set per nuclide, not by H10.** For example, use the points where that nuclide's window excess is highest. Then strip the Cs-137 and Co-60 continua with templates or spill-down ratios measured from the data (or NNLS), not with linear side bands, which fail on Compton edges and backscatter peaks.
3. **Calibrate the absent/present threshold on these variants** (with look-elsewhere correction for map scans). Report the minimum detectable H0 for each nuclide. Currently a 0.003 µSv/h Ir-192 point source gives z ≈ 4 at its location.
4. **Always georeference through the transform and assert the orientation.** Compare the TIF to the CSV grid and fail loudly if r < 0.9. Document the 0.5 m pixel-corner offset, and build isolines from the CSV point grid with an explicit point-to-pixel convention.
5. **Pad the grid before contouring and close polygons at the boundary.** Do not tie levels or the H10 colour scale to the visible max of 49.6 µSv/h. Ask the mentor whether the hidden Co-60-like sources also have dose without counts, because that decides whether H10 can be used to select hotspots at all.
