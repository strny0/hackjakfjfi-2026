# HackFJFI 2026: Research Brief and Recommendation for the Four Assignments

**Pick Task 4 ("Show me the hotspots") if your team includes at least one person who can build web apps. It gives the best ratio of wow-effect to feasibility.** Its 100 points are spelled out (40 analysis, 30 AR, 30 open-source re-runnability), so judges can score them objectively. Most of the 30 re-runnability points come from discipline, not from research. The analysis part also has a scientifically impressive ceiling: full-spectrum NNLS unmixing plus fitting point sources by maximum likelihood. If nobody on the team does web or GIS work, pick **Task 1 (MA-XRF)** instead. Its dataset is small, the physics fits FJFI judges, and the "what is this object?" reveal is a natural wow moment. Task 3 is the safest but has the most competition, and Task 2 has the highest risk of a stalled start.

## TL;DR
- **Best overall bet: Task 4.** The rubric is explicit. Several known methods give a scientific edge: full-spectrum NNLS unmixing, Poisson point-source fitting, and contours drawn from the fitted physical field. Browser-only AR is feasible if you avoid relying on WebXR on iOS.
- **Best for a physics-heavy team with no web developer: Task 1.** The 53×100 grid at 0.03 mm covers only about 3.0 × 1.6 mm. The object is therefore a tiny detail (chip, coin or jewellery detail, paint fragment, mineral grain, banknote feature), and that changes how you should interpret it. Energy calibration from the SRM glass, PyMca-style fitting, and NMF unmixing can all be done in a day.
- **Task 3 is the low-risk, well-defined choice.** The SynthRAD2023/2025 methodology gives you a ready-made standard, and TotalSegmentator per-organ errors plus a registration-sensitivity Monte Carlo give you wow features. Task 2 has very soft criteria and a strong Czech research context, but reverse-engineering the binary format and the undocumented HAWK spectrum-splicing algorithm could eat your hackathon.

---

## Comparative recommendation

| Criterion | Task 1 MA-XRF | Task 2 Hawk TEPC | Task 3 sCT validation | Task 4 Hotspots |
|---|---|---|---|---|
| Scoring transparency | Open-ended (judges' taste) | Soft: clarity, practicality, creativity | Correctness, speed, registration, interpretation | Explicit 40/30/30 + hidden dataset |
| Data/format risk | Low (plain count columns) | **High** (binary files, legacy DOS tools, undocumented splice) | Low–medium (NIfTI/DICOM, misalignment) | Low–medium (GeoTIFF + spectra; CRS axis-order pitfall) |
| Scientific depth available | High | High | Medium–high | High |
| Wow ceiling | High ("identify the object") | High (3D globe + GLE context) | Medium (many teams do similar dashboards) | **Very high** (AR on site + source inversion) |
| Competition risk | Medium | Low (niche) | **High** (popular ML/medical topic) | Medium |
| Skill mix needed | Spectroscopy, Python | Physics, reverse engineering, viz | Medical imaging, Python, optimisation | GIS, spectroscopy, web/JS |
| Overall ratio (my score /10) | 8 | 6 | 7 | **8.5** |

**Decision rule.**
- If you have 3–5 people, including one front-end/JS developer, choose **Task 4**.
- If you are 2–3 physicists who are comfortable with Python and numpy, choose **Task 1**.
- If someone already knows SimpleITK and has a GPU laptop, **Task 3** is a guaranteed solid result, but you must out-execute everyone else on speed and clinical interpretation.
- Choose **Task 2** only if someone can decode the binary format within the first 3–4 hours, or if the organisers provide a parser.

---

## TASK 1 — Scanning MA-XRF analysis

### 1. Key scientific challenge
The goal is to turn 5,300 noisy 3-second spectra with an unknown energy scale into trustworthy element maps and then an interpretation. The hard parts are:
- **Calibration.** Use the 60 s spectrum of the NIST SRM 1412 glass.
- **Deconvolution.** Overlaps such as Pb L vs As K, Ba L vs Ti K, and S K vs Pb M must be separated, and escape/sum/pile-up peaks must not be mistaken for elements.
- **Low counts per pixel.** Each pixel has few counts, so you need spatial or spectral pooling.
- **Scale.** At 0.03 mm pitch, the scan covers only **3.0 mm × 1.59 mm**. This is effectively micro-XRF of a small detail, not a whole painting. Expect fine structures such as bond wires, solder, alloy grains, pigment particles and security inks.

**Calibration practicalities.**
- The SRM 1412a certificate lists certified mass fractions for Al, Sb, As, Ba, B, Cd, Ca, Cr, Fe, K, Pb, Li, Mg, Si, Ag, Na, Sr and Zn.\[1\] That gives calibration lines across the whole range: K/Ca K (~3.3–3.7 keV), Fe/Zn K (6.4/8.6 keV), Pb L (10.5/12.6 keV), Sr K (14.2 keV) and, with a 40 keV range, Ba/Cd/Sb K.
- **Caution:** the 1985 SRM 1412 and the newer SRM 1412a are different materials. The 1412a certificate gives, for example, Ba at only 0.102 wt% and Al at 4.63 wt%.\[2\]\[3\] Use only the certificate the organisers provide.

### 2. Most relevant papers and resources

| Resource | Link | Takeaway |
|---|---|---|
| Preisler, Andolina, Busacca, Caliri, Miliani, Romano (CNR-ISPC), "Deep learning for enhanced spectral analysis of MA-XRF datasets of paintings", *Science Advances* 10(39):eadp6234, 2024 | https://iris.cnr.it/retrieve/c361dde3-9255-4388-8acc-dce7b0d1906b/sciadv.adp6234.pdf | A network trained only on 500,000 synthetic spectra representing 57 pigments and compounds gives fast, accurate element maps on two Raphael panels (Capodimonte, Naples) and outperforms classical deconvolution. This is the state of the art you can cite. |
| Jones et al., NN classification of pigment XRF spectra trained on FP-synthetic data, *Heritage Science* 2022 | https://www.nature.com/articles/s40494-022-00716-3 | Fundamental-parameters simulations can produce training data free of tube effects. Transfer learning on half of the real reference spectra improves accuracy.\[4\] |
| Vermeulen, …, Alfeld, Walton, "XRFast", *JAAS* | (cited in arXiv 2207.12651 and 2304.14078) | Open-source unsupervised sparse dictionary learning that finds maps of *correlated elements*, i.e. pigment/material "endmembers".\[5\]\[6\] |
| ganX: generate synthetic MA-XRF from RGB images | https://arxiv.org/pdf/2304.14078 | Python library that builds synthetic data cubes by Monte Carlo.\[6\] Useful for validating your pipeline against a known ground truth. |
| "Can Deep Learning Assist Automatic Identification of Layered Pigments From XRF Data?" | https://arxiv.org/html/2207.12651 | 16,224 simulated three-layer spectra plus fine-tuning on 20% of real mock-up spectra. Picks up underlying and low-concentration pigments.\[7\] |
| Vision Transformer virtual recolouring from XRF datacubes (MLST 2025) | https://arxiv.org/pdf/2410.08826 | A deep embedding of spectra feeds a ViT that maps XRF cube → RGB.\[8\]\[9\] This is the inverse of the "fuse with RGB" idea. |
| ML for painting conservation review, *npj Heritage Science* 2025 | https://www.nature.com/articles/s40494-025-01924-3.pdf | Taxonomy of supervised and unsupervised methods for pigment identification and unmixing, including physics-based autoencoders.\[10\]\[11\] |
| Daubechies group, fast automatic deconvolution (ADMM/FISTA) and least-squares pigment mapping | https://art-ict.github.io/artict/files/Book%20of%20abstracts.pdf | Fit without choosing an element list by hand, because manual element lists can change the maps completely.\[12\]\[13\] |
| PyMca FAQ and batch/FP quantification | https://pymca.sourceforge.net/faq.html | Fundamental-parameter quantification with a tube needs a tube description that reproduces your calibrated standards.\[14\] |
| XProc (Pieter Tack, Ghent) | https://github.com/PieterTack/XProc | Scripted PyMca batch fitting with standard-based quantification.\[15\] A good template for a re-runnable pipeline. |

### 3. Wow-effect features (24–48 h)

| Feature | What it shows judges | Difficulty |
|---|---|---|
| **Automatic energy calibration**: detect peaks in the SRM spectrum, match them to the certificate's element lines with RANSAC/least-squares, report residuals in eV, and refine with the sum spectrum of the object | Rigour and reproducibility | Easy (3–4 h) |
| **Full per-pixel fitting**: Gaussian peaks with tailing, Si escape peaks (−1.74 keV), pile-up/sum peaks, SNIP background; NNLS for speed (5,300 spectra fit in seconds) | Correct handling of artefacts | Medium (6–8 h) |
| **Poisson-aware denoising**: fit on 3×3 spatial bins or use PCA/NASVD-style reconstruction, and show significance maps (net counts / √background) rather than raw maps | Statistical honesty on 3 s spectra | Easy–medium |
| **NMF / k-means "material phases"** with an interactive linked view: click a cluster and see its mean spectrum, with labelled lines | Unsupervised discovery of alloys, pigments, solder | Medium (4–6 h) |
| **Semi-quantitative composition** via FP with the SRM as standard (thick-sample assumption, with stated limits) | Goes beyond "maps" | Hard (8–12 h); state uncertainties |
| **"What is this object?" classifier**: rule-based on element co-occurrence (Au+Ni+Cu+Sn → electronics; Cu+Zn±Ni → coin alloy; Ti/Pb/Hg/Ca → paint; Fe+Ti+Ca±Sr → mineral) with a confidence score | The reveal moment | Easy to build, hard to get right |
| **RGB composite / 3D spectral cube viewer** (Plotly/napari) and a correlation-plot "scatter-brushing" tool | Visual impact | Easy–medium |

### 4. Open-source tools
PyMca (fitting, FP, batch), fisx and xraylib (fundamental parameters and line energies), XProc, scikit-learn (NMF/PCA/k-means), scipy.optimize.nnls, HyperSpy, napari/Plotly for viewers, ganX for synthetic test cubes.

---

## TASK 2 — Aviation microdosimetry with the HAWK TEPC

### 1. Key scientific challenge
The job is to turn raw two-MCA pulse-height spectra into a correct single yd(y) spectrum. Splice the high-gain spectrum (0–25.6 keV/µm, 0.1 keV/µm bins) and the low-gain spectrum (0–1024 keV/µm on FW-AD1) without double counting. Then calibrate the y-scale with the ²⁴⁴Cm source and detect or correct gain drift. Finally compute D, H*(10), Q̄, y_F, y_D and the high-LET dose along the GPS track.

**What the literature actually documents (and does not).**
- **Gain ranges.** The CONCORD paper (Meier et al., *J. Space Weather Space Clim.* 6, A24, 2016) states that "The HAWK system uses two linear Multi-Channel Analyzers (MCAs) working in parallel with different gains". The low-gain range reaches 1024 keV/µm at 1 keV/µm resolution (HAWK 1, IRSN) or 1535 keV/µm at 1.5 keV/µm (HAWK 2, DLR).\[16\]
- **Low/high-LET split.** CONCORD sets the split at **10 keV/µm** according to the Q(L) relationship. Q is applied event by event via the ICRP 103 Q(L), which keeps the ICRP 60 function, with LET ≈ y.\[16\]\[17\] Your assignment defines "high-LET" as >25.6 keV/µm. That is the top of the high-gain ADC, not the conventional boundary, so report both.
- **Threshold.** Events below **0.3 keV/µm** are not recorded. HAWK 1 does not correct for this loss; HAWK 2 extrapolates the spectrum to zero. IRSN uses calibration factors **N_low = 1.1** (⁶⁰Co/¹³⁷Cs) and **N_high = 0.8** (²⁴¹Am-Be).\[16\]
- **No modern paper gives the splice algorithm.** I found no 2010–2026 paper that describes the FWT software's splicing method or in-flight drift correction; papers describe only pre- and post-flight ²⁴⁴Cm checks. The only explicit recipe is Green et al. (RMC Canada, 1999): "The two overlapping segments are joined such that the integral count up to a given value of y is equal in both the high-gain and low-gain segments."\[18\]
- **Green et al. details.** They set the first four noisy high-gain channels to the yn(y) of the fifth. They found that replacing ICRU-40 q(y) with ICRP-60 Q(L) lowers H by only **3%**.\[18\] Dose is D = 0.204/d² · Σ yᵢ n(yᵢ).\[18\]
- **Alpha-peak position is inconsistent across sources.** Green et al. predicted 137 keV/µm but measured a peak near **152.5 keV/µm** (FWHM ≈ 20 keV/µm), with the proton edge at about 142.5 keV/µm.\[18\] CONCORD quotes the alpha energy as 5.9 MeV and a CSU thesis quotes 5.8 MeV.\[17\]\[19\] Your assignment says **129 keV/µm**. Treat the organisers' value as authoritative and show the sensitivity: they state that 1 keV/µm ≈ 15% in dose.
- **Detector details.** Kákona's CTU thesis gives the FW-AD1 datasheet: 256/1024 channels, a 125 mm Benjamin-type sphere, 2.1 mm A-150 wall, propane at 7 torr, about 50 h endurance and 5 kg.\[20\]

### 2. Most relevant papers and resources

| Resource | Link | Takeaway |
|---|---|---|
| Meier, Trompier, Ambrožová, Kubančák, Matthiä, Ploc et al., CONCORD, *JSWSC* 2016, DOI 10.1051/swsc/2016017 | https://www.swsc-journal.org/component/article?access=doi&doi=10.1051%2Fswsc%2F2016017 | The canonical description of HAWK processing: two MCAs, 10 keV/µm split, ICRP Q(L), 0.3 keV/µm threshold, ²⁴⁴Cm calibration. Falcon flights at Rc 4.03 and 1.31 GV.\[16\] |
| Green et al., "Commercial Aircrew Radiation Dosimetry using a TEPC" (CNS 1999) | https://proceedings.cns-snc.ca/index.php/pcns/article/download/3386/3385 | The only explicit **equal-integral splice** and alpha-peak drift check.\[18\] Use it as your documented baseline algorithm. |
| Ploc et al. 2026, REFLECT2 flight / ESADOS model, *Radiat. Eff. Defects Solids*, DOI 10.1080/10420150.2026.2647390 | https://www.tandfonline.com/doi/pdf/10.1080/10420150.2026.2647390 | TEPC HAWK with ²⁴⁴Cm on an Embraer Legacy flight at 12.25 km (4 Dec 2020). The high-LET component is compared with bubble detectors, Pandora, CARI-7 and PHITS.\[21\] Directly relevant to the organisers' group. |
| Ploc et al., WRMISS talk, "Developing an independent source of space weather data" | https://wrmiss.org/workshops/twentyeighth/Ploc.pdf | Calibrates Liulin/AIRDOS against HAWK using H*(10) = D_low·K1 + D_high·K2. Reports HAWK H*(10) = 8.8 ± 0.3 µSv/h on the EURADOS/CRREAT flight.\[22\] |
| Kákona, PhD thesis, CTU/NPI 2020 | https://www.ujf.cas.cz/export/sites/ujf/.content/files/CRREAT/kakona_thesis.pdf | HAWK datasheet parameters and the Czech flight-measurement context (Liulin database, CR10).\[20\] |
| Sato et al., PARMA/EXPACS | https://phits.jaea.go.jp/expacs/data/Sato-RR170-p244-2008.pdf | Analytical model: a route dose takes 10 s on a PC versus about one month of Monte Carlo on 24 CPUs.\[23\] Ideal for a live comparison. |
| CARI-7A (FAA) | https://www.nationalacademies.org/cdn/materials/a0559c00-656b-491c-a1e5-2e44b159dda3 | Atmospheric response database from MCNPX 2.7.0 with GCR ions H–Fe; includes Forbush and storm effects.\[24\] |
| Amentum Aviation Radiation API | https://apis.guru/apis/amentum.space/aviation_radiation | REST endpoints for CARI7 and PARMA, including great-circle route dose.\[25\] The quickest way to get a model overlay. |
| GLE77 (11 Nov 2025) data summary (NOAA repository) | https://repository.library.noaa.gov/view/noaa/73513/noaa_73513_DS1.pdf | Strongest GLE in integral intensity since GLE42 (1989). Fourth strongest of the neutron-monitor era.\[26\] |
| Sato et al. 2026, WASAVIES during GLE77, *Space Weather* | https://agupubs.onlinelibrary.wiley.com/doi/10.1029/2026SW004949 | First autonomous global SEP dose nowcast; unusually hard spectrum. Datasets are public.\[27\]\[28\]\[29\] |
| Baird et al. 2026, airborne observations during GLE77, *Space Weather* | https://agupubs.onlinelibrary.wiley.com/doi/10.1029/2026SW005279 | Measured maxima of 15 µSv/h (LHR–JFK) and 11 µSv/h (LHR–EWR). Models implied >75 µSv/h at some altitudes and latitudes.\[30\]\[31\] |

### 3. Wow-effect features

| Feature | Difficulty |
|---|---|
| **Modern parser + CLI/GUI** that replaces hwk2dat.exe/spect2.exe, with unit tests checking that it reproduces the legacy outputs bit-for-bit | Medium–hard (depends on format; the critical path) |
| **Splicing done properly**: estimate the gain ratio and offset by least-squares in the overlap region (e.g. 5–25 keV/µm), splice with Green's equal-integral criterion, rebin to log-uniform bins (e.g. 50 per decade), and show a before/after plot with the junction artefact gone | Medium (4–6 h) |
| **Gain-drift detector**: track the alpha peak (when exposed) or the proton-edge position in rolling windows, use change-point detection (e.g. `ruptures`) on y_F and edge position, correlate with temperature/HV housekeeping, and apply a piecewise gain correction with an uncertainty band | Medium–hard |
| **Dose dashboard**: D, H*(10), Q̄, y_F, y_D, cumulative high-LET dose (>10 and >25.6 keV/µm), with propagated uncertainties | Easy once spectra are correct |
| **3D globe flight replay** (CesiumJS or deck.gl): track coloured by dose rate, vertical cutoff rigidity overlay, side panel with the live yd(y) spectrum evolving | Medium (4–6 h) |
| **Model overlay**: CARI-7/PARMA through the Amentum API or offline EXPACS along the same track, with measured/model ratio vs Rc and altitude | Medium |
| **Space-weather context**: pull NMDB neutron-monitor data for flight dates and flag Forbush decreases. Include a "what-if GLE77" scenario showing what the route would have received | Medium; high wow |

### 4. Open-source tools
numpy/scipy, `ruptures` (change points), PyOD/IsolationForest (anomalies), pandas/xarray, CesiumJS/deck.gl/kepler.gl, EXPACS (JAEA, free), Amentum API, NMDB/NEST data.

---

## TASK 3 — Validating MRI-derived synthetic CT against planning CT

### 1. Key scientific challenge
You need metrics that measure **synthesis error, not registration error**, and that mean something clinically.
- **Registration dominates the result.** A 1–2 mm misalignment at bone/air edges inflates MAE heavily. The 2026 arXiv paper "When Misalignment Becomes Supervision" points out a difference between the challenges: SynthRAD2025 applies deformable multimodal registration during evaluation, whereas SynthRAD2023 used rigid alignment only.\[32\] Metric values are therefore protocol-dependent.
- **Image metrics are a weak surrogate for dose.** The SynthRAD2025 report found strong image–segmentation correlations (ρ = 0.78–0.79) but only moderate image–dose correlations. Its conclusion is that "image quality is insufficient as a dosimetric surrogate".\[33\]

### 2. Most relevant papers and resources

| Resource | Link | Takeaway |
|---|---|---|
| SynthRAD2025 challenge report (arXiv 2605.13555) | https://arxiv.org/abs/2605.13555v1 | 2,362 patients from 5 centres.\[34\] MRI→CT top MAE **64.8 ± 21.3 HU**, PSNR ~30 dB, MS-SSIM ~0.936, Dice 0.79, photon γ(2%/2 mm) >98%, proton γ ≈ 85%.\[33\] The weakest methods exceeded 100 HU MAE.\[35\] |
| SynthRAD2025 metrics page | https://synthrad2025.grand-challenge.org/metrics-ranking/ | 11 metrics: MAE, PSNR, MS-SSIM; mDice, HD95 (TotalSegmentator); photon/proton MAE_dose, DVH, gamma (dose >10% of max).\[36\] Copy this structure. |
| Unofficial reimplementation `synthrad2025_eval` | https://github.com/guveniscan/synthrad2025_eval | Reproduces the metrics; TotalSegmentator at 3 mm on CPU; dose via pyRadPlan with *synthetic* PTVs.\[37\] Third-party, so treat the dose numbers as approximate. |
| "When Misalignment Becomes Supervision" (arXiv 2609.29387) | https://arxiv.org/pdf/2609.29387 | Registration protocol changes the benchmark behaviour, which justifies your sensitivity analysis.\[32\] |
| "Why Registration Quality Matters: IMPACT-based registration" (arXiv 2510.21358) | https://arxiv.org/pdf/2510.21358 | Better registration of the training pairs changes MAE and MS-SSIM per region (HN, TH, AB).\[38\] |
| FireANTs, *Nature Communications* 2026 | https://www.nature.com/articles/s41467-026-72508-3 | GPU registration up to 7× faster than ANTs on CPU and 442× faster on GPU (560× on lung CT), per the Nature Communications paper; batched registration down to ~250 ms per pair. |
| sCT clinical implementation position paper, *Radiother. Oncol.* 198 (2024) 110387 | https://www.thegreenjournal.com/article/S0167-8140(24)00657-1/fulltext | Commissioning and QA framework: retrospective validation → prospective → periodic QA; patient-specific QA by dose recalculation on CT.\[39\]\[40\] |
| Lee et al. 2026, sCT artefacts in MR-only brain RT, *JACMP* | https://pmc.ncbi.nlm.nih.gov/articles/PMC13433486/ | Commissioning and per-patient QA checklists.\[41\] Separates workflow-related from algorithm-related artefacts, which is good for the "clinical interpretation" criterion.\[42\]\[43\] |
| Commercial sCT for glioblastoma, clinical implementation (2024) | https://pubmed.ncbi.nlm.nih.gov/38818305 | DVH-point and gamma analyses used to set local QA thresholds.\[44\] |

### 3. Wow-effect features

| Feature | Difficulty |
|---|---|
| **Fast, robust rigid registration**: SimpleITK, Mattes MI, `CenteredTransformInitializer` (MOMENTS = centre of mass), 3-level pyramid (4-2-1), 1–5% random sampling, body-mask ROI. Typically seconds per pair on CPU. Benchmark against ITK-Elastix and optionally FireANTs on GPU | Easy–medium (3–4 h) |
| **Registration-sensitivity Monte Carlo**: perturb the optimum by ±1–2 mm / ±1°, recompute MAE/SSIM, and report metric ± registration uncertainty and the fraction of MAE explained by misalignment | Medium (3 h); strong scientific wow |
| **Tissue-stratified errors**: MAE/ME/SD per class (air/lung, soft tissue, bone thresholds on pCT), bone Dice at fixed HU thresholds, Bland–Altman plots | Easy |
| **Per-organ error table via TotalSegmentator** (as SynthRAD does): "mandible MAE 140 HU, brain 25 HU…" | Medium (GPU helps) |
| **Dose proxy without a TPS**: HU→relative stopping power (piecewise-linear calibration), cumulative water-equivalent path length along beam's-eye rays, and maps of **proton range error (mm)**. Clinicians understand mm of range immediately | Medium–hard (6 h); highest clinical wow |
| **Interactive HTML report** (single self-contained file): synced sCT/pCT/difference viewers, histograms, traffic-light flags against SynthRAD reference values (e.g. MAE >100 HU = worst-ranked territory) | Medium |
| **Vectorised metrics with timing table** (numpy/torch, masked MS-SSIM via `pytorch-msssim`), showing total runtime per patient | Easy |

### 4. Open-source tools
SimpleITK, ITK-Elastix, ANTsPy, FireANTs, TotalSegmentator, pytorch-msssim, MONAI (metrics), pyRadPlan / matRad (dose), Plotly/Jinja2 (HTML), WeasyPrint (PDF).

---

## TASK 4 — "Show me the hotspots": NaI(Tl) brownfield survey

### 1. Key scientific challenge
You need to separate four artificial nuclides from K/U/Th background with a 2"×2" NaI that has poor energy resolution, then do it robustly on a hidden dataset.

**Line overlaps to handle:**
- Co-57: 122/136 keV
- Cs-137: 662 keV
- Co-60: 1173/1332 keV
- Ir-192: 296–317 and 468 keV, plus 604/612 keV. The 604/612 lines merge with Cs-137 at 662 and Bi-214 at 609 at NaI resolution.
- K-40 (1461 keV) sits next to Co-60 at 1332 keV.

The 1024 × 3 keV range (~3.07 MeV) covers Tl-208 at 2614 keV, which is useful as a Th anchor and for gain-drift checks.

**Contours.** The 100 µSv/h polygon around a point source may be only a few metres across, so naive smoothing kills its IoU.

**CRS warning.** EPSG:3045 is "ETRS89 / UTM zone 33N (N-E)", with axes in Northing, Easting order per the EPSG registry, which points to EPSG:25833 for the east-north variant. Set `always_xy=True` in pyproj, or reproject to EPSG:25833, to avoid swapped GeoJSON.

### 2. Most relevant papers and resources

| Resource | Link | Takeaway |
|---|---|---|
| IAEA-TECDOC-1363, *Guidelines for radioelement mapping using gamma ray spectrometry data* | https://www-pub.iaea.org/MTCD/Publications/PDF/te_1363_web.pdf | Standard window-stripping: stripping ratios α, β, γ and the Compton-continuum definitions.\[45\] Implement it as the baseline the judges expect. |
| Caciolli et al., "A new FSA approach for in situ γ-ray spectroscopy" (FSA + NNLS + gain-drift) | https://www.researchgate.net/publication/258555297_A_new_FSA_approach_for_in_situ_gamma-ray_spectroscopy | Full-spectrum analysis with a non-negativity constraint and energy-calibration adjustment avoids non-physical results.\[46\] This is the core of your unmixing. |
| Airborne multivariate interpolation with FSA-NNLS (arXiv 1306.4834) | https://arxiv.org/pdf/1306.4834 | FSA-NNLS in operational airborne surveys, plus spatial interpolation.\[47\] |
| NMF vs NASVD for aerial gamma background (IEEE TNS, arXiv 2002.10440) | https://arxiv.org/pdf/2002.10440 | NMF components are physically interpretable emission spectra; NASVD components contain negative fluxes.\[48\] |
| GAMMA_FLOW: matrix factorisation for multi-label spectra (arXiv 2511.09326) | https://arxiv.org/pdf/2511.09326 | Recent lightweight NMF-based multi-nuclide identification framework. |
| Hellfeld et al., "Free-moving quantitative gamma-ray imaging", *Sci. Rep.* 2021 | https://www.nature.com/articles/s41598-021-99588-z | Point Source Likelihood (PSL): Poisson ML for position and activity, likelihood-ratio confidence regions. Activity recovered within 2σ of ground truth.\[49\]\[50\] |
| Mapping minimum detectable activities in 3-D scenes (arXiv 2208.03321) | https://arxiv.org/html/2208.03321v1 | Turns PSL into an **MDA map** ("where could a source still hide?"), a strong uncertainty-visualisation idea.\[51\] |
| DSTO "Radiological Source Localisation" | https://apps.dtic.mil/sti/tr/pdf/ADA471550.pdf | Inverse-square deterministic solution, MLE, Cramér–Rao bounds on position and activity.\[52\] |
| InterSpec (Sandia, LGPL) | https://github.com/sandialabs/interspec | Peak-based nuclide ID, activity and shielding fitting, dose calculator. Use it to validate your identifications (it is not full-spectrum).\[53\]\[54\] |
| Location-based WebXR (gps-plus-slam-js) | https://github.com/cs-util-com/location-based-webxr | Three.js + GPS + WebXR sensor fusion. Claims sub-metre stability after about 15 s of walking.\[55\]\[56\] Android/Chrome only in practice. |
| "AR in the browser: experiments behind AR Spatially" (Dec 2025) | https://medium.com/@spatiallyar/ar-in-the-browser-experiments-and-decisions-behind-ar-spatially-21579ce8590a | Field report: WebXR is inconsistent on Android, iOS WebXR support is "essentially nonexistent", and the iOS compass API is unstable.\[57\] Plan a fallback. |

### 3. Wow-effect features

| Feature | Points targeted | Difficulty |
|---|---|---|
| **Config-driven pipeline** (`hotspots run config.yaml`): reproducible conda/uv env or Docker, CI test on a synthetic dataset, outputs GeoJSON/GeoTIFF/HTML | 30 (open source) | Easy–medium; do it first |
| **Summary-spectrum ID + per-pixel FSA-NNLS**: templates for Co-57, Co-60, Cs-137, Ir-192, K, U, Th plus a scatter/background component, with per-pixel gain-drift refinement; net count-rate maps per nuclide with uncertainty maps; IAEA window stripping as a cross-check | 40 (analysis) | Medium (8 h). Templates come from your own summary spectrum (high-count pixels near each hotspot) or from Gaussian lines with a Compton shoulder |
| **Contours that maximise IoU**: interpolate log(H*) (contouring in log space prevents ring artefacts), upsample, use marching squares at 1/10/100 µSv/h, apply only light topology-preserving smoothing, and validate IoU by cross-validation on synthetic fields | 40 | Medium |
| **Physics-based source inversion**: fit N point sources with C(x) = b + Σ Aₖ ε e^(−μr)/(4πr²), r = √(d² + h²) for detector height h, optionally adding soil burial depth. Poisson MLE gives position ± ellipse, activity (MBq) and depth per nuclide. Re-render the analytic field to sharpen the 100 µSv/h contour | 40 + wow | Hard (8–10 h) |
| **Safe-stay-time map**: minutes until a chosen dose budget (e.g. the 1 mSv/year public limit or 20 mSv/year occupational limit recommended in ICRP Publication 103) at each pixel; walking-path dose estimator (click a route on the map, integrate H*) | Wow | Easy once the map exists |
| **Tabletop 3D**: MapLibre/Cesium terrain + orthophoto with dose drapes and extruded per-nuclide columns; `<model-viewer>` export so phones can place it on a table via native Scene Viewer / AR Quick Look, with no install | 30 (AR) partial | Medium |
| **On-site AR (robust variant)**: camera video background + Three.js. Heading from DeviceOrientation (`webkitCompassHeading` on iOS, after a permission prompt), position from Geolocation, contours drawn as large ground-hugging coloured ribbons. Add a manual "align north" slider because the compass is unreliable. Use location-based WebXR fusion as a progressive enhancement on Android | 30 (AR) | Medium–hard (10 h); test on both OSes early |

### 4. Open-source tools
rasterio, GDAL, pyproj, shapely, scikit-image (`find_contours`), scipy.optimize (nnls, least_squares), PyKrige / scikit-learn GaussianProcessRegressor, becquerel (LBNL spectra), InterSpec, MapLibre GL JS, CesiumJS, deck.gl, Three.js, A-Frame/AR.js (location-based), `<model-viewer>`.

---

## Caveats
- **Very recent sources.** Several key sources are 2026 publications or preprints (SynthRAD2025 report, misalignment paper, FireANTs in Nat. Commun., GLE77 papers). Numbers may change in final versions, and arXiv items are not yet peer-reviewed.
- **HAWK processing is partly undocumented in the open literature.** The equal-integral splice comes from a 1999 conference paper on a predecessor instrument. Alpha-peak positions differ across sources (129 keV/µm in your assignment, ~152.5 measured by Green et al.), and the "high-LET" boundary differs (10 vs 25.6 keV/µm). Present your choices explicitly and quantify their impact.
- **REFLECT2 numbers.** The HAWK values (7.14 ± 3.10, 4.25 ± 3.12, 2.90 ± 0.34) were seen only in a snippet without column headers.\[58\] Do not quote them as specific quantities without checking.
- **Third-party evaluation code.** The `synthrad2025_eval` repository is unofficial. Its dose metrics use synthetic plans because clinical PTVs are private.\[37\]
- **Web AR claims.** The sub-metre claim of gps-plus-slam-js is the authors' own, not independently validated. Raw phone GPS is coarser than the 1 m survey grid: GPS.gov states that GPS-enabled smartphones are typically accurate to within a 4.9 m radius under open sky, and worse near buildings and trees, so design AR content that tolerates metre-level offsets.
- **Task 1 standard.** SRM 1412 (1985) and SRM 1412a have different compositions.\[2\]\[3\] The quantitative step depends on using the exact certificate supplied.

## Sources

1. [NIST1412A Multicomponent Glass (disk form) Sigma-Aldrich](https://www.sigmaaldrich.com/US/en/product/sial/nist1412a)
2. [SRM 1412a Page 1 of 4 National Institute of Standards & Technology](https://tsapps.nist.gov/srmext/certificates/1412a.pdf)
3. [Shop NIST](https://shop.nist.gov/ccrz__CCPage?pageKey=SRMArchive&cclcl=en_US)
4. [Neural network-based classification of X-ray fluorescence spectra of artists’ pigments: an approach leveraging a synthetic dataset created using the fundamental parameters method](https://www.nature.com/articles/s40494-022-00716-3)
5. [Untitled Document](https://arxiv.org/html/2207.12651)
6. [GANX - GENERATE ARTIFICIALLY NEW XRF a python library to generate MA-XRF raw](https://arxiv.org/pdf/2304.14078)
7. [Can Deep Learning Assist Automatic Identification of Layered Pigments From XRF Data?](https://arxiv.org/pdf/2207.12651)
8. [Towards virtual painting recolouring using vision transformer on x-ray fluorescence datacubes - IOPscience](https://iopscience.iop.org/article/10.1088/2632-2153/adb937)
9. [Towards virtual painting recolouring using Vision Transformer on X-Ray Fluorescence datacubes](https://arxiv.org/pdf/2410.08826)
10. [(PDF) Machine learning for painting conservation: a state-of-the-art review](https://www.researchgate.net/publication/395238124_Machine_learning_for_painting_conservation_a_state-of-the-art_review)
11. [npj](https://www.nature.com/articles/s40494-025-01924-3.pdf)
12. [(PDF) Digital Image Processing of The Ghent Altarpiece: Supporting the painting's study and conservation treatment](https://www.researchgate.net/publication/278737400_Digital_Image_Processing_of_The_Ghent_Altarpiece_Supporting_the_painting's_study_and_conservation_treatment)
13. [Book of Abstracts Computational approaches for technical ...](https://art-ict.github.io/artict/files/Book%20of%20abstracts.pdf)
14. [PyMca Faq](https://pymca.sourceforge.net/faq.html)
15. [GitHub - PieterTack/XProc · GitHub](https://github.com/PieterTack/XProc)
16. [CONCORD: comparison of cosmic radiation detectors in ...](https://www.swsc-journal.org/articles/swsc/pdf/2016/01/swsc150069.pdf)
17. [CONCORD: comparison of cosmic radiation detectors in the radiation field at aviation altitudes](https://elib.dlr.de/104333/1/ME-SBA-2016-Meier-Matthi%C3%A4-Wirtz-CONCORD-swsc150069.pdf)
18. [Commercial Aircrew Radiation Dosimetry using a Tissue ...](https://proceedings.cns-snc.ca/index.php/pcns/article/download/3386/3385)
19. [Final Draft Thesis](https://api.mountainscholar.org/server/api/core/bitstreams/24117f91-3a3c-49c2-8c38-c9ad5822d913/content)
20. <https://www.ujf.cas.cz/export/sites/ujf/.content/files/CRREAT/kakona_thesis.pdf>
21. [Full article: Experimental verification of the ESADOS heliocentric potential model using airborne measurements from the REFLECT2 flight](https://doi.org/10.1080/10420150.2026.2647390)
22. [Developing an Independent Source of Space Weather Data](https://wrmiss.org/workshops/twentyeighth/Ploc.pdf)
23. [PHITS-based Analytical Radiation Model in the Atmosphere](https://phits.jaea.go.jp/expacs/data/Sato-RR170-p244-2008.pdf)
24. [Federal Aviation Administration 0 0 CARI-7: Software for Calculating Cosmic](https://www.nationalacademies.org/cdn/materials/a0559c00-656b-491c-a1e5-2e44b159dda3)
25. [Aviation Radiation API API](https://apis.guru/apis/amentum.space/aviation_radiation)
26. [Ground level enhancement GLE #77 on 11 November 2025: a data summary](https://repository.library.noaa.gov/view/noaa/73513/noaa_73513_DS1.pdf)
27. [Estimation of Global Increase of Radiation Dose Rates During the Ground Level Enhancement on 11–12 November 2025 Using WASAVIES](https://agupubs.onlinelibrary.wiley.com/doi/epdf/10.1029/2026SW004949)
28. [Estimation of Global Increase of Radiation Dose Rates during the Ground Level Enhancement on 11-12 November 2025 using WASAVIES](https://essopenarchive.org/doi/full/10.22541/essoar.177014353.39295970/v1)
29. [Estimation of Global Increase of Radiation Dose Rates During the Ground Level Enhancement on 11–12 November 2025 Using WASAVIES - Sato - 2026 - Space Weather - Wiley Online Library](https://agupubs.onlinelibrary.wiley.com/doi/10.1029/2026SW004949)
30. [Conclusion Aircraft Radiation Environment during GLE 77](https://cpaess.ucar.edu/sites/default/files/poster-2026-sww/Hands-Alex.pdf)
31. [Observations of Atmospheric Radiation Increases During GLE 77 From New Airborne and Ground Level Instruments - Baird - 2026 - Space Weather - Wiley Online Library](https://agupubs.onlinelibrary.wiley.com/doi/10.1029/2026SW005279)
32. [When Misalignment Becomes Supervision: Structured Label Noise in Supervised Synthetic CT Generation](https://arxiv.org/pdf/2609.29387)
33. [\[2605.13555v1\] Generating synthetic computed tomography for radiotherapy: SynthRAD2025 challenge report](https://arxiv.org/abs/2605.13555v1)
34. [Generating synthetic computed tomography for radiotherapy: SynthRAD2025 challenge report](https://arxiv.org/pdf/2605.13555)
35. [Generating synthetic computed tomography for radiotherapy: SynthRAD2025 challenge report](https://arxiv.org/html/2605.13555)
36. [Metrics & Ranking - SynthRAD2025 - Grand Challenge](https://synthrad2025.grand-challenge.org/metrics-ranking/)
37. [GitHub - guveniscan/synthrad2025\_eval: SynthRAD2025 Task 2: all 11 challenge metrics (image, segmentation, photon/proton dose), mimicking the official evaluation · GitHub](https://github.com/guveniscan/synthrad2025_eval)
38. [Why Registration Quality Matters: Enhancing sCT Synthesis with IMPACT-Based Registration](https://arxiv.org/pdf/2510.21358)
39. [Challenges and opportunities in the development and clinical implementation of artificial intelligence based synthetic computed tomography for magnetic resonance only radiotherapy - Radiotherapy and Oncology](<https://www.thegreenjournal.com/article/S0167-8140(24)00657-1/fulltext>)
40. [Radiotherapy and Oncology 198 (2024) 110387 Available online 15 June 2024](https://www.sciencedirect.com/science/article/pii/S0167814024006571/pdf)
41. [Synthetic CT artifacts in MR‐only brain radiotherapy: Clinical implementation experience - Lee - 2026 - Journal of Applied Clinical Medical Physics - Wiley Online Library](https://aapm.onlinelibrary.wiley.com/doi/10.1002/acm2.70733?af=R)
42. [Synthetic CT artifacts in MR‐only brain radiotherapy: Clinical implementation experience - PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC13433486/)
43. [Synthetic CT artifacts in MR-only brain radiotherapy: Clinical implementation experience - PubMed](https://pubmed.ncbi.nlm.nih.gov/42547918/)
44. [Clinical implementation of a commercial synthetic computed tomography solution for radiotherapy treatment of glioblastoma - PubMed](https://pubmed.ncbi.nlm.nih.gov/38818305)
45. [IAEA-TECDOC-1363 Guidelines for radioelement mapping using gamma ray](https://www-pub.iaea.org/MTCD/Publications/PDF/te_1363_web.pdf)
46. [(PDF) A new FSA approach for in situ \$\\gamma\$-ray spectroscopy](https://www.researchgate.net/publication/258555297_A_new_FSA_approach_for_in_situ_gamma-ray_spectroscopy)
47. [1 A multivariate spatial interpolation of airborne γ-ray data 1](https://arxiv.org/pdf/1306.4834)
48. [IEEE TRANSACTIONS ON NUCLEAR SCIENCE](https://arxiv.org/pdf/2002.10440)
49. [Free-moving Quantitative Gamma-ray Imaging](https://arxiv.org/pdf/2107.04080)
50. [Free-moving Quantitative Gamma-ray Imaging](https://www.nature.com/articles/s41598-021-99588-z)
51. [Mapping the Minimum Detectable Activities of Gamma-Ray Sources in a 3-D Scene](https://arxiv.org/html/2208.03321v1)
52. [Radiological Source Localisation - DTIC](https://apps.dtic.mil/sti/tr/pdf/ADA471550.pdf)
53. [GitHub - sandialabs/InterSpec: spectral radiation analysis software · GitHub](https://github.com/sandialabs/interspec)
54. [P R E S E N T E D B Y Sandia National Laboratories is a multimission](https://sandialabs.github.io/InterSpec/tutorials/intro_course_Sep2020/20200915_InterSpec_intro_part1.pdf)
55. [GitHub - cs-util-com/location-based-webxr: Three.js + GPS + WebXR sensor fusion that keeps 3D content pinned to real-world coordinates as the user walks · GitHub](https://github.com/cs-util-com/location-based-webxr)
56. [GitHub - alissaafarber/location-based-webxr: Three.js + GPS + WebXR sensor fusion that keeps 3D content pinned to real-world coordinates as the user walks · GitHub](https://github.com/alissaafarber/location-based-webxr)
57. [AR in the Browser: experiments and decisions behind AR Spatially](https://medium.com/@spatiallyar/ar-in-the-browser-experiments-and-decisions-behind-ar-spatially-21579ce8590a)
58. [Radiation Eﬀects and Defects in Solids](https://www.tandfonline.com/doi/pdf/10.1080/10420150.2026.2647390)
