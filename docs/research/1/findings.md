# Task 1: Scanning XRF data analysis, research findings

This summarises the sources in `papers/README.md`; source IDs below (A1, B3, ...) refer to that file. Line energies were computed with xraylib 4.3.0. Anything marked "(unverified)" is not confirmed by a source.

## What the data almost certainly is

- **Scan:** 53 × 100 pixels at 30 µm, about 1.6 × 3.0 mm. This is micro-XRF on a small object, not macro-XRF of a painting.
- **Instrument:** most likely the CTU tabletop scanner (A1, unverified for this dataset):
  - Mo-anode tube, 50 kV;
  - polycapillary optics with about a 15 µm spot;
  - Amptek SDD at about 45°;
  - measurement in air.
- **Expected non-sample peaks:**
  - Mo Kα and Kβ Rayleigh peaks at 17.48 and 19.61 keV.
  - Mo Compton peaks at about 16.5 and 18.5 keV, assuming a scattering angle near 135° (inferred from the geometry). Compton peaks are wider and do not follow the calibration or FWHM laws (B1).
  - Ar Kα at 2.96 keV from air.
  - Si-escape peaks at parent − 1.74 keV, for example 15.74 keV from Mo Kα and 8.81 keV from Pb Lα.
  - Sum peaks at Eᵢ + Eⱼ, for example 2 × Ca Kα = 7.38 keV, which sits almost on Ni Kα at 7.48 keV.
  - Possible system peaks from instrument parts (unverified; ask the mentor).
- **Excitation limits:**
  - Mo Kα (17.48 keV) excites K shells up to Sr (K edge 16.1 keV) and Pb L3 (13.04 keV).
  - Cd K (edge 26.7 keV) and Ba K (edge 37.4 keV) are excited only by bremsstrahlung, so expect weak Cd Kα (23.17 keV) and Ba Kα (32.19 keV).
  - Ba will mostly show through its L lines.
- **The reference is SRM 1412 (1985), not SRM 1412a, which has a different composition (E1, E2).**
  - Certified elements visible in air: K, Ca, Zn, Sr, Cd, Ba, Pb (about 3.2–4.2 wt % each as elements), plus weak Si and Al.
  - Li, B, Na and Mg cannot be measured by air-path EDXRF (our inference), and MgO, Li2O and Fe2O3 are not certified anyway.

## Recommended pipeline (method → source)

1. **Load and sanity-check.** Build a 53 × 100 × 1024 cube and check the scan order (snake or raster) with a total-counts map. Compute the **sum spectrum** and the **Maximum Pixel Spectrum** (MPS). The MPS reveals localised elements that the sum spectrum hides (B3).
2. **Energy calibration** from the SRM 1412 spectrum (F2, B1).
   - Model: `E = Zero + Gain·ch`. Add a quadratic term only if the residuals demand it.
   - Use isolated lines: K Kα 3.31, Ca Kα 3.69, Zn Kα 8.64, Pb Lα 10.55, Pb Lβ 12.61, Sr Kα 14.17, Cd Kα 23.17 keV (if visible), and Mo Kα Rayleigh 17.48 keV, which is elastic.
   - **Never use Compton, escape or sum peaks** for calibration.
   - Verify on the scan's sum spectrum through the Mo Rayleigh and Ar positions, then report the residuals in eV.
3. **Resolution model.** Fit `FWHM² = Noise² + 2.35²·3.85 eV·F·E`, with F ≈ 0.114 (B1). After this, peak positions and widths depend on only 4 global parameters, which is what makes fitting overlapping lines stable.
4. **Peak identification with evidence.** For each candidate element, require its **whole line family** at the right ratios:
   - K lines: Kα + Kβ.
   - L lines: Lα + Lβ + Lγ.
   - Ratios come from xraylib `RadRate`, but treat them as approximate because absorption changes them (F1, B3).

   Before accepting a peak as an element, label it as escape, sum, scatter, Ar or system if it fits one of those. Cross-check against PyXRF's automatic element finder (F3).
5. **Key overlaps; never decide these by ROI windows (B3, C1):**
   - Pb Lα 10.551 vs As Kα 10.544 keV. These are inseparable, so decide from Pb Lβ 12.61 versus As Kβ 11.73 keV.
   - Ba Lα 4.466 vs Ti Kα 4.511 keV, and Ba Lβ1 4.83 vs Ti Kβ 4.93 keV.
   - Pb Mα 2.35 vs S Kα 2.31 keV.
   - Ar Kα 2.96 vs Ag Lα 2.98 keV.
   - Sr Kα escape 12.43 vs Pb Lβ 12.61 keV.
   - Cd Lα 3.13 vs Ar Kβ 3.19 and K Kα 3.31 keV.
6. **Global nonlinear fit** of the sum spectrum: Gaussians on the calibrated grid, with escape and sum peaks tied to their parents and a SNIP background (B1, F1).
   - Limit the range to about 1.5–16 keV, or model the scatter peaks separately; PyMca describes them poorly (F1, B3).
   - Fastest defensible path: PyMca with a config file. A NumPy/SciPy fitter is the alternative.
7. **Per-pixel fast fit.** Keep the nonlinear parameters fixed and solve a **linear least-squares** problem per pixel with Poisson weights. PyMca `FastXRFLinearFit` does this, including refitting pixels with negative areas (F1).
   - NNLS (`scipy.optimize.nnls`) is a simple equivalent.
   - Alfeld warns that non-negativity biases averages upward, so keep the unconstrained result for diagnostics (B3).
   - 5,300 × 1,024 is small, so this takes seconds.
8. **Quality maps.** Produce maps of reduced χ² and of residuals. Areas with high χ² or strongly negative areas indicate missing elements or self-absorption; inspect their local sum spectra and iterate the model (B3). Showing this loop is strong evidence of rigour.
9. **Maps.** Report count rate (counts/s, with 3 s live time per pixel) for each element. Add Poisson uncertainty and a detection-limit mask (for example 3σ of the background).
   - Normalising by the Mo Compton or Rayleigh map reduces relief and density effects. This is our inference, motivated by A1 and A4.
10. **Semi-quantification** with SRM 1412. Present the result as semi-quantitative, with stated limits.
    - **Sensitivity factors:** `S = I_std / (t_std · w_std)` with t_std = 60 s, then `w ≈ I / (3 s · S)`. This is valid only for a glass-like light matrix.
    - **For a metal or heavy matrix, use fundamental parameters:** in PyMca, tune the flux until SRM 1412 is reproduced, then quantify the pixels (F1). xraylib `CS_FluorLine_Kissel` and `CS_Total_CP` can do the same in custom code (F4).
    - The full expert route is the iterative Monte Carlo method (A6).
    - Element mass fractions of the standard (E1): K 3.44, Ca 3.24, Zn 3.60, Sr 3.85, Cd 3.83, Ba 4.18, Pb 4.09 wt %.
11. **Multivariate analysis.** Run PCA or NMF with Poisson scaling (B5; HyperSpy `normalize_poissonian_noise=True`, F5) and choose the number of components from a scree plot.
    - NMF components are directly readable as spectra and group escape peaks with their parents (C1).
    - Then run k-means on the **fitted element maps** to get a phase map (C6), and look at correlation scatter plots between elements (C2).
    - Factorisation is not quantitative; always cross-check against the fitted maps (C1).
12. **Depth hints.** Compute Kα/Kβ maps for Fe, Cu, Zn and similar elements, and Lα/Lβ maps for Pb. A lower Kα/Kβ ratio means the element sits under a covering layer (A2, A3, D2). For a plated metal, use substrate-to-coating Kα ratios (D1). Report this only qualitatively.
    - Information depth varies strongly by line. In glass (ρ about 2.5), the 1/e attenuation length is about 9 µm for K Kα, about 58 µm for Fe Kα, about 250 µm for Pb Lα and about 2.4 mm for Cd Kα (xraylib).
13. **Interpretation from co-occurrence.** Group elements that map together, and interpret each group as a material, for example:
    - Cu + Zn (± Pb, Sn): brass or bronze;
    - Pb + Sn: solder;
    - Ag on Cu: plating or enrichment;
    - Ba + Ti or Pb glass: enamel or glass;
    - Fe + Mn: earth pigments or iron.

    These are standard XRF interpretations, not sourced here (unverified). Check them against the object's appearance, if a photo exists.

## Main pitfalls

- Making element maps from ROI windows on overlapping lines. Pb would be reported as As, and Ba as Ti (B3, C1).
- Reporting escape, sum, scatter, Ar or Compton peaks as elements, or using them for calibration (B1, F2).
- Treating raw counts as concentrations. Curved surfaces and edges alone cause 5–10 % errors, and off-focus pixels can lose up to 90 % of the intensity (A1).
- Applying sensitivity factors from glass to a paint or metal sample; the matrix effects are huge.
- Ignoring the 20× difference in live time between the standard and the pixels. Also, a micro-beam spot on a glass standard may sample microheterogeneity (E2; unverified for SRM 1412).
- Confusing SRM 1412 with SRM 1412a, or using the uncertified MgO, Li2O and Fe2O3 values (E1, E2).
- Trusting PCA sign conventions, or picking the NMF rank without justification (C1).

## What an XRF-expert judge will likely check

- A calibration plot with residuals, and a FWHM(E) curve that agrees with Fano theory.
- A labelled sum spectrum or MPS showing the fitted model, the residuals, and every artefact peak labelled.
- Explicit handling of Pb/As, Ba/Ti and Pb/S, with the deciding line named.
- χ² or residual maps, honest uncertainties and detection limits. The phrase is "semi-quantitative" with stated assumptions, not "concentration".
- A reproducible script or notebook, from raw spectra to every figure.
- Awareness of depth, relief and matrix effects, which are the author's own research themes (A1, A2, A4, A6).

## Questions to ask the mentor

- Confirm the tube anode, voltage and current, any filters and the geometry, and whether the SRM 1412 spectrum was measured with the same optics.
- Is the 3 s live time already dead-time corrected?
- Is there a photo of the object?
- Is there known system contamination (instrument lines)?
- Does he expect FP quantification, or are relative maps enough?

## Data cross-check from `examples/prototype/t1_xrf_explore.py` (obs)

The scan's sum spectrum shows Ag (L and K), Cu (strong), Au L, Pb L, Fe, Ca, Ar (air) and Mo Rayleigh/Compton scatter. The mentor interview (`knowledge-base/tema1_summary.md`) says the sample is a ~3 mm painting fragment, so read these as a paint stack: Ca ground, Fe ochre or bole, Ag/Au metal leaf, Cu pigment, Pb white. It is not glass, so the glass-matrix sensitivity factors above do not apply; use fundamental parameters with a layered model.
