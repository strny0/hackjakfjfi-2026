# Task 3 sCT validation: annotated bibliography

The PDFs in this folder are gitignored. Every file was downloaded from an open-access publisher, arXiv or the authors' own site, and checked with `file`.

I opened and read each source listed here. Where the journal DOI could not be confirmed from the PDF itself, the entry cites the arXiv ID. "(unverified)" marks anything I did not confirm directly.

## A. Challenge benchmarks (metric conventions and reference numbers)

### 1. Huijben et al. 2024: SynthRAD2023 challenge report
Huijben EMC, Terpstra ML, Galapon A Jr, Pai S, Thummerer A, et al. "Generating Synthetic Computed Tomography for Radiotherapy: SynthRAD2023 Challenge Report." *Medical Image Analysis* (2024).
- arXiv:2403.08447. OA (arXiv). File: `huijben2024_synthrad2023-report.pdf`.
- Image metrics are computed inside a body mask. The mask comes from thresholding plus morphology, then is dilated 20 voxels in-plane and 2 voxels in SI.
- **MAE**: mean |sCT − CT| over the mask.
- **PSNR**: 10·log10(Q²/MSE_mask) with Q = 4024. Both images are first clipped to [−1024, 3000] HU.
- **SSIM**: N = 7 window, c1 = (0.01L)², c2 = (0.03L)², L = 4024. Images are clipped, shifted by +1024, then the SSIM map is averaged inside the mask.
- Baselines for Task 1 (MRI to CT):
  - The top team reached MAE 58.83±13.41 HU, PSNR 29.61±1.79 dB, SSIM 0.885±0.029 and photon gamma 2%/2mm 98.23%.
  - The *stratified bulk-density* baseline reached MAE 69.45±16.33 HU, PSNR 28.42 dB, SSIM 0.854. Its classes on CT are:

    | Class | HU range | Assigned HU |
    |---|---|---|
    | air | < −210 | −968 |
    | adipose | [−210, −20) | −86 |
    | soft tissue | [−20, 120) | 42 |
    | marrow | [120, 555) | 198 |
    | cortical bone | ≥ 555 | 949 |

  - The *water* baseline reached MAE 332.93±89.53 HU, PSNR 17.95 dB, SSIM 0.552.
- "No significant correlation was found between image similarity metrics and dose accuracy."
  - Image metrics correlate strongly with each other (|ρ| 0.88–0.96).
  - Image metrics correlate weakly with dose (|ρ| ≤ 0.47).
- Use for our task: exact metric definitions, plus baselines to place our MAE on a "random / trivial / state of the art" scale.

### 2. Rogowski et al. 2026: SynthRAD2025 challenge report
Rogowski V, Terpstra ML, Wahl N, Kamp F, van der Bijl E, et al. "Generating synthetic computed tomography for radiotherapy: SynthRAD2025 challenge report."
- arXiv:2605.13555 (2026). Formatted for *Medical Image Analysis*; publication status unverified. OA (arXiv). File: `rogowski2026_synthrad2025-report.pdf`.
- Dataset: 2,362 patients (head and neck, thorax, abdomen), resampled to 1×1×3 mm.
- Metrics are computed inside a dilated body mask against a *deformably* registered reference CT. They are MAE, PSNR (Q = [−1024, 3000]) and MS-SSIM (M = 5, N = 7, C3 = C2/2, L = 4024).
- Task 1 (MRI to CT) top result: MAE 64.8±21.3 HU, PSNR about 30 dB, MS-SSIM about 0.936, photon gamma above 98%, proton gamma about 85%.
- Task 2 (CBCT to CT) top result: MAE 48.3±13.4 HU, MS-SSIM up to 0.968.
- Errors concentrate at air–tissue and bone interfaces and propagate along beam paths. Protons are more sensitive to them.
- Use for our task: 2025 reference values per region, and evidence that image metrics alone do not predict dose (especially for protons).

### 3. Thummerer et al. 2023: SynthRAD2023 dataset
Thummerer A, van der Bijl E, Galapon A Jr, Verhoeff JJC, Langendijk JA, Both S, van den Berg CAT, Maspero M. "SynthRAD2023 Grand Challenge dataset: generating synthetic CT for radiotherapy."
- arXiv:2303.16320. Data: doi:10.5281/zenodo.7260705. OA. File: `thummerer2023_synthrad2023-dataset.pdf`.
- Data is NIfTI (.nii.gz), brain and pelvis.
- CT was rigidly registered to MR/CBCT with Elastix.
- The body outline is built by thresholding plus ITK hole filling, then dilated by a 20-voxel margin.
- Use for our task: a precedent for rigid Elastix alignment and a dilated body mask as the evaluation region.

### 4. Thummerer et al. 2025: SynthRAD2025 dataset
Thummerer A, et al. "SynthRAD2025 Grand Challenge dataset: generating synthetic CTs for radiotherapy." *Med Phys* 2025.
- doi:10.1002/mp.17981. arXiv:2502.17609. Data: doi:10.5281/zenodo.14918089. OA. File: `thummerer2025_synthrad2025-dataset.pdf`.
- Data is MetaImage `.mha`, int16, 1×1×3 mm. Defaced regions are filled with −1024.
- Rigid Elastix registration.
- The mask comes from histogram thresholding plus erosion and dilation. Volumes are cropped to the mask bounding box plus 10 px.
- Known issues:
  - arm position differences;
  - metal artefacts;
  - thresholding can include the couch or exclude the lungs;
  - limited-FOV MRI;
  - masks cut off in the SI direction.
- Use for our task: a checklist of failure modes our mask and crop step must handle (couch, FOV truncation, metal).

## B. Clinical QA / commissioning guidance

### 5. Villegas et al. 2024: ESTRO position paper on AI sCT
Villegas F, Dal Bello R, et al. "Challenges and opportunities in the development and clinical implementation of artificial intelligence based synthetic computed tomography for magnetic resonance only radiotherapy." *Radiother Oncol* 198 (2024) 110387.
- doi:10.1016/j.radonc.2024.110387. OA (CC BY). File: `villegas2024_sct-position-paper.pdf`.
- MAE "highly penalises spatial inaccuracies resulting from sCT to CT registration and may average out large differences in small volumes (e.g bone)".
- ME is more clinically relevant because it relates to beam attenuation, but positive and negative errors cancel out.
- Literature MAE (Table 1S) depends strongly on site: median 83 HU for head and neck (highest) and 34 HU for pelvis (lowest).
- Report at least MAE or ME, report dose metrics whenever available, and use 3D global gamma.
- Positioning agreement on CBCT for brain was within ±2 mm and 0.7°; for head and neck within ±3 mm.
- Use for our task: site-dependent MAE anchors for the verdict, and the argument for reporting ME alongside MAE.

### 6. Spadea et al. 2021: DL-based sCT review
Spadea MF, Maspero M, Zaffino P, Seco J. "Deep learning-based synthetic-CT generation in radiotherapy and PET: a review." *Med Phys* 48(11):6537–6566 (2021).
- doi:10.1002/mp.15150. arXiv:2102.02734. OA (arXiv). File: `spadea2021_dl-sct-review.pdf`.
- Image metrics require aligned images.
- MAE and ME capture random and systematic error.
- Results depend on the ROI (whole volume, body or cropped), which makes cross-study comparison unreliable.
- Defines proton range shift RS = R80_CT − R80_sCT. Gamma criteria vary across studies.
- Use for our task: justification for stating our ROI explicitly; an optional proton range idea.

### 7. Chourak et al. 2022: voxel-wise population QA
Chourak H, Barateau A, Tahri S, et al. "Quality assurance for MRI-only radiation therapy: A voxel-wise population-based methodology for image and dose assessment of synthetic CT generation methods." *Front Oncol* 12:968689 (2022).
- doi:10.3389/fonc.2022.968689. OA. File: `chourak2022_voxelwise-sct-qa.pdf`.
- Computes voxel-wise MAE, ME and MAPE maps across a population, plus per-organ errors.
- Uses Elastix rigid registration followed by Demons. Results depend on registration accuracy.
- Uses local gamma 1%/1 mm.
- States that no clinical tolerances for sCT image metrics are established.
- Use for our task: per-organ and per-tissue error maps as a bonus; supports labelling our thresholds as team-chosen.

### 8. Maspero et al. 2018: pelvis cGAN sCT
Maspero M, Savenije MHF, Dinkla AM, et al. "Dose evaluation of fast synthetic-CT generation using a generative adversarial network for general pelvis MR-only radiotherapy."
- arXiv:1802.06468. Published in Phys Med Biol 2018 (unverified). OA. File: `maspero2018_pelvis-gan-sct.pdf`.
- MAE and ME are computed in the *intersection of body contours*. The contours come from thresholding CT and sCT at −500 HU.
- Results over 59 patients: MAE 61±9 HU, ME 2±8 HU.
- Gamma pass rates: above 97% at 3%/3mm and above 91% at 2%/2mm. All DVH points were within ±2.5%.
- Use for our task: the simplest defensible body mask (−500 HU threshold, intersection of both images), and pelvis reference numbers.

### 9. Kazemifar et al. 2019: brain DL sCT dosimetry
Kazemifar S, McGuire S, Timmerman R, et al. "MRI-only brain radiotherapy: assessing the dosimetric accuracy of synthetic CT images generated using a deep learning approach."
- arXiv:1904.05789. OA. File: `kazemifar2019_brain-sct-dosimetry.pdf`.
- MAE over the whole external body contour: 47.2±11.0 HU.
- Dice for bone (≥ 200 HU) was 80±6%; Dice for air (< −200 HU) was 70±7%.
- 3D gamma pass rates: 99.2% at 2%/2mm and 94.6% at 1%/1mm.
- Notes that HU metrics "are highly dependent on HU value, FOV, and resolution".
- Use for our task: simple air and bone thresholds for per-tissue errors and bone/air Dice.

### 10. Sherwani & Gopalakrishnan 2024: systematic review
Sherwani MK, Gopalakrishnan S. "A systematic literature review: deep learning techniques for synthetic medical image generation and their applications in radiotherapy." *Front Radiol* 4:1385742 (2024).
- doi:10.3389/fradi.2024.1385742. OA. File: `sherwani2024_dl-synthetic-image-review.pdf`.
- Table 1 lists the standard metrics with formulas: MAE, PSNR, SSIM, DSC, dose difference, gamma and DVH.
- Use for our task: a secondary citation for standard metric formulas.

## C. Metric theory and pitfalls

### 11. Wang et al. 2004: SSIM
Wang Z, Bovik AC, Sheikh HR, Simoncelli EP. "Image Quality Assessment: From Error Visibility to Structural Similarity." *IEEE TIP* 13(4):600–612 (2004).
- doi:10.1109/TIP.2003.819861. OA (author copy). File: `wang2004_ssim.pdf`.
- Defines SSIM as luminance × contrast × structure, with C1 = (K1·L)², C2 = (K2·L)², K1 = 0.01, K2 = 0.03, where L is the dynamic range.
- Use for our task: the primary citation for SSIM and the meaning of `data_range`.

### 12. Wang, Simoncelli, Bovik 2003: MS-SSIM
"Multi-scale structural similarity for image quality assessment." Asilomar Conference on Signals, Systems and Computers (2003).
- OA (author copy). File: `wang2003_ms-ssim.pdf`.
- Five scales with exponents 0.0448, 0.2856, 0.3001, 0.2363, 0.1333. Luminance is used only at the coarsest scale.
- Use for our task: an optional MS-SSIM bonus. Note that the SynthRAD2025 code applies luminance at every scale, which differs from this paper.

### 13. Dohmen et al. 2025: similarity metrics for image translation
Dohmen M, Klemens MA, Baltruschat IM, Truong T, Lenga M. "Similarity and Quality Metrics for MR Image-to-Image Translation." *Sci Rep* 15:3853 (2025).
- doi:10.1038/s41598-025-87358-0. arXiv:2405.08431. OA. File: `dohmen2025_similarity-quality-metrics.pdf`.
- A large data range L makes C1 and C2 large, which pushes SSIM toward 1 so it barely discriminates.
- Shifting or scaling intensities changes the luminance term.
- L should be fixed from both images or from the whole dataset, not chosen per image.
- PSNR is very sensitive to normalisation, and misalignment affects most metrics.
- The paper's claim that skimage defaults to L = 2 is out of date. Current skimage raises an error for float input without `data_range`, checked against the v0.26 source.
- Use for our task: justification for a fixed [−1024, 3000] range, and for also reporting a narrower-window SSIM.

## D. Registration tools

### 14. Klein et al. 2010: elastix
Klein S, Staring M, Murphy K, Viergever MA, Pluim JPW. "elastix: A Toolbox for Intensity-Based Medical Image Registration." *IEEE TMI* 29(1):196–205 (2010).
- doi:10.1109/TMI.2009.2035616. OA (author site). File: `klein2010_elastix.pdf`.
- Mean squared difference "is only suited for two images with equal intensities, i.e., for images from the same modality".
- Normalised correlation assumes an affine intensity relation. MI suits both same-modality and multimodal pairs.
- Rules of thumb:
  - MI is a good default; NC or SSD can be slightly better for monomodal problems.
  - Use ASGD with random sampling. About 2000 samples are usually enough.
  - Use a multiresolution Gaussian pyramid.
- Use for our task: justification for MSE or NCC (sCT and pCT are both in HU) with MI as a fallback, and for sampling and pyramid settings.

### 15. Ntatsis et al. 2023: itk-elastix
Ntatsis K, Dekker N, van der Valk V, Birdsong T, Zukić D, Klein S, Staring M, McCormick M. "itk-elastix: Medical image registration in Python." Proc. SciPy 2023, pp. 101–105.
- OA. File: `ntatsis2023_itk-elastix.pdf`.
- A pip-installable Python wrapper that works on NumPy arrays and ITK images. Its example uses `GetDefaultParameterMap` and `elastix_registration_method`.
- Supports masks. `transformix` warps masks with nearest-neighbour interpolation to keep them binary.
- Use for our task: a one-line route to the exact SynthRAD rigid parameter file.

### 16. Lowekamp et al. 2013: SimpleITK design
Lowekamp BC, Chen DT, Ibáñez L, Blezek D. "The Design of SimpleITK." *Front Neuroinform* 7:45 (2013).
- doi:10.3389/fninf.2013.00045. OA. File: `lowekamp2013_simpleitk.pdf`.
- A simplified wrapper around ITK for Python and other languages.
- Exposes ITK's modular registration framework (transform, interpolator, optimizer, metric, multiresolution) and many I/O formats through a single `sitk.ReadImage` call.
- Use for our task: the citation for our I/O, resampling and registration library.

### 17. Sandkühler et al. 2018: AirLab
Sandkühler R, Jud C, Andermatt S, Cattin PC. "AIRLab: Autograd Image Registration Laboratory."
- arXiv:1806.09907. OA. File: `sandkuhler2018_airlab.pdf`.
- A PyTorch-based registration toolbox with autograd and GPU support.
- Use for our task: only if we want GPU rigid registration. It is not needed for 5 patients.

### 18. Jena et al. 2024: FireANTs
Jena R, Chaudhari P, Gee JC. "FireANTs: Adaptive Riemannian Optimization for Multi-Scale Diffeomorphic Matching."
- arXiv:2404.01249. OA. File: `jena2024_fireants.pdf`.
- Reports runtimes about 2.5× faster than ANTs on CPU and up to 1200× faster on GPU.
- Use for our task: a speed talking point. The judges' "optimisation" criterion is met more cheaply by cropping and downsampling.

## Tools and documentation (opened, not PDFs)

- **SynthRAD2023 metrics** (official evaluation code): https://github.com/SynthRAD2023/metrics, file `functions/image_metrics.py`.
  - `dynamic_range = [-1024, 3000]`.
  - MAE over the binarised mask.
  - PSNR on clipped, masked voxels with `data_range = 4024`.
  - SSIM:
    - clip both images;
    - set voxels outside the mask to −1024;
    - shift by +1024;
    - run `skimage.metrics.structural_similarity(..., data_range=4024, full=True)` with defaults (win 7, uniform window, K1 0.01, K2 0.03);
    - average the map inside the mask after cropping a 3-voxel border.
- **SynthRAD2025 metrics**: https://github.com/SynthRAD2025/metrics.
  - Sets voxels outside the mask to −1024 before computing MAE and PSNR.
  - Masked MS-SSIM: 5 levels, 2×2×2 mean downsampling, edge padding to at least 97 voxels per dimension.
  - Quirk: the luminance term is weighted at every scale.
- **SynthRAD2025 preprocessing**: https://github.com/SynthRAD2025/preprocessing (also https://github.com/SynthRAD2023/preprocessing).
  - `segment_outline` body mask:
    - threshold at `p2.5 + 0.30·(p97.5 − p2.5)`;
    - 2D erosion and dilation with a (1,10,10) kernel;
    - keep the largest connected component;
    - 3D closing with radius 8;
    - fill holes in 3D, then per slice.
  - `postprocess_outline`: in-plane dilation with radius 10.
  - `configs/param_rigid_general.txt` (elastix):
    - EulerTransform with an NCC + Mattes MI multi-metric, optimised with AdaptiveStochasticGradientDescent;
    - CenterOfGravity initialisation;
    - 4 resolutions with pyramid 8/4/2/1;
    - iterations 1000/1000/300/150;
    - grid sampler with 3000 samples;
    - linear interpolation.
- **SimpleITK ImageRegistrationMethod** (Doxygen): https://simpleitk.org/doxygen/latest/html/classitk_1_1simple_1_1ImageRegistrationMethod.html.
  - Sampling strategies are NONE, REGULAR and RANDOM. RANDOM is only reproducible with a seed.
  - A metric mask combined with sampling works by rejection. For a small ROI, crop to its bounding box instead.
- **SimpleITK CenteredTransformInitializer**: https://simpleitk.org/doxygen/latest/html/classitk_1_1simple_1_1CenteredTransformInitializerFilter.html. Offers GEOMETRY (centre of the image box) or MOMENTS (centre of mass).
- **itk-elastix examples**: https://github.com/InsightSoftwareConsortium/ITKElastix, notebooks `ITK_Example01_SimpleRegistration`, `ITK_Example04_InitialTransformAndMultiThreading` and `ITK_UnitTestExample4_MaskedRegistration`. These show `fixed_mask=`, `number_of_threads=` and `log_to_console=`.
- **scikit-image metrics** (source `src/_skimage2/metrics/_structural_similarity.py` and `simple_metrics.py`): https://github.com/scikit-image/scikit-image.
  - `structural_similarity(im1, im2, *, data_range, win_size=7, gaussian_weights=False, K1=0.01, K2=0.03, use_sample_covariance=True, full=False)`.
  - There is no mask argument. A border of (win−1)/2 voxels is unreliable.
  - Float input requires an explicit `data_range`.
  - Always pass `data_range` to `peak_signal_noise_ratio` as well.

## Seen only in search snippets (not opened; do not cite without checking)
- Boulanger et al. 2021, *Phys Med*, review of MRI-only sCT: median MAE about 76 HU for brain and H&N, about 40 HU for pelvis (unverified).
- Florkow et al. 2019, SPIE: registration errors in training data raise bone MAE by up to 36 HU (unverified).
- Edmund & Nyholm 2017, review of substitute CT: the PDF endpoint returned HTML, so it was not downloaded.
