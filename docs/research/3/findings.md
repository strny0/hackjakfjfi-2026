# Task 3: Validating synthetic CT quality (research findings)

Full sources are in `papers/README.md`; tags such as [Huijben24] refer to its entries. "(unverified)" means I did not confirm it in an opened source. "(team choice)" means a value we chose.

## 0. What the data is

- There are 5 thorax cases, from a TCIA lung PET/CT dataset with GTV contours.
- pCT and sCT are on the same grid:
  - 512×512×178 voxels at 0.977×0.977×5 mm;
  - same origin, identity direction;
  - HU range −1000 to 3071.
- The sCT is a non-rigidly deformed copy of the pCT:
  - local warps at the heart and lung borders;
  - the tumour is altered in case 1;
  - the field of view is box-cropped to −1000 in cases 3, 4 and 5.
- The unregistered MAE (270–689 HU) and ME (−260 to −687 HU) are dominated by that truncation. Missing tissue reads as negative ME.
- So the realistic sCT failure modes here are **local geometric warps** and **missing anatomy**, not a global HU bias. The method must expose both.

## 1. Recommended pipeline

1. **Load**
   - Read each series with `sitk.ImageSeriesReader` and cast to float32.
   - The sCT metadata is stripped, so assert that size, spacing and origin match the pCT.
   - Check the slice order: `IMG*.dcm` names can sort IMG10 before IMG2 (unverified for these files). Correlate a few slices against the pCT to confirm.
   - Read the RTSTRUCT/SEG GTV for the per-tumour bonus. It exists for cases 1, 2, 3 and 5.
2. **Body mask from the pCT**
   - Threshold at HU > −500 [Maspero18], or use the SynthRAD percentile rule `p2.5 + 0.3·(p97.5 − p2.5)`.
   - Binary opening, in-plane radius 5–10 voxels, to separate the couch; then keep the largest connected component.
   - Fill holes slice by slice. Thorax-specific: without this the lungs (about −850 HU) fall outside the mask. Thummerer25 lists "excludes lungs" as a known mask failure.
3. **sCT-valid field of view**
   - The crop fills with −1000, which looks like air. Air in the pCT may also be exactly −1000, because the data floor is −1000.
   - Recommended: `valid` = per-axial-slice bounding box of sCT voxels > −1000 (team choice). This matches the reported box/lateral crop.
   - Cross-check by flagging voxels where sCT = −1000 exactly but pCT > −500. Report that count.
   - Evaluation mask E = body(pCT) ∩ valid.
   - **FOV coverage** = |body ∩ valid| / |body|, reported per patient.
4. **Crop** to the bounding box of E plus about 10 voxels [Thummerer25] before registration and SSIM.
5. **Rigid registration** (SimpleITK `ImageRegistrationMethod`; the sCT moves onto the pCT)
   - `Euler3DTransform`, initialised to the identity because the frames are identical.
     - Do **not** use the MOMENTS or CenterOfGravity start used for unaligned data: the truncation shifts the centre of mass, which would bias the start.
     - Put the rotation centre at the centre of E.
   - Metric: `MeanSquares` or `Correlation`, which suit same-modality HU data [Klein10]. Mattes MI is the fallback.
   - Restrict the metric to E with `SetMetricFixedMask`, plus the cropping above, so truncated regions cannot drive the alignment.
   - Pyramid: shrink [4, 2, 1], smoothing [2, 1, 0]. Sampling: RANDOM at 10–20% with a **fixed seed**.
   - Optimiser: `RegularStepGradientDescent` with `SetOptimizerScalesFromPhysicalShift()`.
   - Log tx/ty/tz (mm), rx/ry/rz (degrees), and the metrics before vs after registration.
   - Alternative: itk-elastix with SynthRAD's `param_rigid_general.txt` [Ntatsis23].
6. **Resample** once with linear interpolation, default −1000. Resample masks with nearest neighbour. Recompute E after the transform.
7. **Metrics** in E (section 3), by tissue class and in the GTV.
8. **Report**
   - Difference map `sCT − pCT`: diverging colormap centred at 0 with symmetric limits, e.g. ±300 HU (team choice), in three views.
   - Outline of E and of the truncated region; checkerboard before and after registration; histogram of d.
   - Terminal table, a CSV with the per-patient mean, and an HTML report.

## 2. Should rigid registration compensate for the synthetic deformations?

**No; it cannot, and it must not.**

- A 6-degree-of-freedom transform can only remove global misplacement.
- The local warps at the heart, lung borders and tumour are exactly the sCT errors we are asked to quantify.
  - Deformable registration would absorb them and hide the error. SynthRAD2025's evaluation on a deformably registered CT is optimistic for this reason [Rogowski26].
  - MAE strongly penalises misregistration [Villegas24]. A correct rigid step therefore removes only true global offsets, so the remaining MAE reflects the sCT itself.
- Since the grids are already identical, expect a near-identity result (well under about 1 mm and 0.5°; team expectation, unverified).
  - A large result signals that the optimiser is fitting a local warp or the truncation edge. Report it and fall back to the identity.
- Report the metrics at the identity next to the registered metrics.
- **Bonus sensitivity analysis:** perturb by ±1–2 mm and ±1° and plot the change in MAE. This separates "sCT error" from "alignment error".
- If the assignment's "register on the region where change is visible" is read literally as a ROI around the tumour or heart, state the choice. Note that it optimises alignment where the sCT is worst, which can lower the reported error.

## 3. Metric definitions and parameters (official SynthRAD2023 `image_metrics.py`)

d = sCT − pCT; E is the evaluation mask.

- **ME** = mean(d in E), **SD** = std(d in E), **MAE** = mean(|d| in E). All in raw HU [Villegas24, Spadea21].
- **PSNR** = 10·log10(Q² / MSE_E), with Q = 3000 − (−1024) = 4024.
  - Clip both images to [−1024, 3000] first, then call `peak_signal_noise_ratio(gt[E], pred[E], data_range=4024)`.
  - Recommendation: keep [−1024, 3000]. It matches the benchmark, and our data floor of −1000 sits inside it.
  - Clipping at 3000 only affects voxels between 3000 and 3071 HU (metal or very dense material).
  - Never derive the data range per image from max − min [Dohmen25].
- **SSIM**
  - Clip, set voxels outside E to −1024, add 1024.
  - `structural_similarity(gt, pred, data_range=4024, full=True)`, 3D, skimage defaults: 7³ uniform window, K1 = 0.01, K2 = 0.03, sample covariance.
  - Take the mean of the map over E after removing a 3-voxel border.
  - Caveats:
    - With 5 mm slices the 7-voxel window spans 35 mm in z but only 6.8 mm in-plane, so the window is anisotropic.
    - As a secondary sensitivity check, also report 2D per-slice SSIM averaged over slices (team choice).
    - Also report SSIM in a soft-tissue window such as [−160, 240] (team choice). A large L pushes SSIM toward 1 [Dohmen25].
- **Tissue classes on the pCT:** air/lung < −200 HU, bone ≥ 200 HU, soft tissue in between [Kazemifar19]. Or the 5 SynthRAD stratified classes [Huijben24]. Report MAE/ME per class and Dice of the bone masks.
- **Local error** (team choice; MAE "may average out large differences in small volumes" [Villegas24]):
  - percentage of E with |d| > 100 HU;
  - volume of the largest connected error blob;
  - MAE inside the GTV, and inside the GTV plus 10 mm.
- **Also report** the metrics over the whole body without the FOV restriction. This shows the effect of truncation.

## 4. Verdict thresholds (team choice, anchored to published numbers)

There are no clinical tolerances for sCT image metrics [Chourak22]; dose is the clinical endpoint [Villegas24]. Anchors:

- **SynthRAD2023 MRI-to-CT:** best MAE 58.8 HU; bulk-density baseline 69.5 HU; water baseline 333 HU [Huijben24].
- **SynthRAD2025** (includes thorax): best MAE 64.8 HU for MRI-to-CT and 48.3 HU for CBCT-to-CT [Rogowski26].
- **Literature medians:** H&N 83 HU, pelvis 34 HU [Villegas24].
- Our sCT is a deformed copy of the pCT, so MAE inside E will likely be well below these values. That makes the local and coverage criteria more decisive.

| Verdict | Criteria |
|---|---|
| **PASS** | FOV coverage ≥ 98%, MAE ≤ 70 HU, \|ME\| ≤ 20 HU, SSIM ≥ 0.85, less than 2% of E with \|d\| > 100 HU, GTV MAE ≤ 70 HU |
| **WARN** | Coverage 90–98%, or MAE 70–100 HU, or a localised error blob or GTV error |
| **FAIL** | Coverage < 90% (missing anatomy breaks dose calculation through changed attenuation), or MAE > 100 HU, or \|ME\| > 40 HU, or SSIM < 0.75 |

Expected outcome: cases 3, 4 and 5 FAIL on coverage, even if their image quality inside E is good. Report both aspects separately: "quality inside the FOV" and "completeness".

Limitation to state: image metrics correlate weakly with dose (|ρ| ≤ 0.47 [Huijben24]). In SynthRAD2025, proton gamma was only about 85% at MAE of about 65 HU [Rogowski26].

## 5. Pitfalls

- **Air inflation.** The whole volume is mostly air at −1000 in both images. Unmasked MAE and SSIM look excellent. Show the whole-volume and E values side by side.
- **Truncation filled with −1000.** It is indistinguishable from air. Without the valid-FOV mask it dominates MAE (the 270–689 HU baseline). Without coverage reporting it is silently ignored.
- **Lungs outside the mask.** A −500 HU threshold without slice-wise hole filling drops the lungs.
- **Couch.** The CT has a couch; remove it with opening plus the largest connected component.
- **SSIM/PSNR range.** Fix the range at 4024 for every patient. Float input without `data_range` raises an error in current skimage.
- **PSNR conventions vary** (peak value, region); state ours.
- **Centre-of-mass initialisation** with truncated data, and deformable registration, both bias the result (section 2).
- **Sign convention.** d = sCT − pCT, so negative means missing or too-light tissue. Put this on every figure.

## 6. Speed (runtime is judged on the same machine)

- Use float32 and crop to E's bounding box first.
- The grid is identical, so no resampling is needed before registration.
- Registration on a pyramid with 10–20% sampling takes seconds per case (unverified; measure it).
- Use `sitk.ProcessObject.SetGlobalDefaultNumberOfThreads`, and process patients in parallel with `concurrent.futures`.
- Compute SSIM only on the cropped volume.
- No GPU is needed (AirLab, FireANTs are overkill for 5 rigid registrations).
- Print the time per stage.

## 7. What the judges will check

1. The mask and intensity range are justified: SynthRAD conventions, plus the explicit FOV and coverage handling.
2. Rigid-only registration is justified:
   - identity start;
   - mean squared difference or correlation restricted to E;
   - fixed seed;
   - logged transform;
   - before/after comparison and sensitivity analysis.
3. Difference maps make the deformations visible: heart and lung borders, the case 1 tumour, the truncation box.
4. The verdict separates quality inside the FOV from completeness.
5. Limitations are stated: image metrics are not dose; thresholds are team-chosen; anisotropic SSIM.
6. One command produces the terminal table, CSV, figures and HTML.
