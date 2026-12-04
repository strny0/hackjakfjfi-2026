# Task 1 (Scanning XRF data analysis): annotated bibliography

This bibliography covers Task 1, "Analysis of Data from Scanning X-Ray Fluorescence Analysis" (prof. T. Trojek, FNSPE CTU, Department of Dosimetry). Every entry below was opened at least to the level its status line states. PDFs are stored next to this file and are gitignored (`docs/research/**/papers/*.pdf`).

Each entry has one of these status lines:
- **PDF saved**: open access, and the file is in this folder.
- **web page only**: the full text or abstract was read online, but the PDF download was blocked (Cloudflare or 403).
- **paywalled**: only the abstract or metadata was read, through the Europe PMC, Crossref or Semantic Scholar APIs.
- **metadata only**: the title and bibliographic record were seen. Treat these as leads, not evidence.

Anything marked "(unverified)" was not confirmed in a primary source.

Line energies quoted here were computed locally with xraylib 4.3.0 (`LineEnergy`, `ComptonEnergy`, `EdgeEnergy`). They are not taken from the papers.

---

## A. Trojek and the CTU group (the task author)

**A1. Trojek, T.; Trojková, D. (2023). "Uncertainty of Quantitative X-ray Fluorescence Micro-Analysis of Metallic Artifacts Caused by Their Curved Shapes." *Materials* 16(3), 1133.**
- DOI: 10.3390/ma16031133 (PMC9919644, CC BY)
- Status: web page only. The full text was read; the PDF is blocked by Cloudflare.

Takeaways:
- This paper describes the **CTU tabletop micro-XRF scanner**, which is probably the instrument behind our data (unverified):
  - Amptek SDD, 25 mm² × 0.5 mm, with a 1/2 mil Be window.
  - Air-cooled Mo-anode tube, 50 W (50 kV, 1 mA).
  - XOS polycapillary optics with a 15 µm focal spot (FWHM at 17.4 keV) and a 4 mm working distance.
  - Beam perpendicular to the sample; detector at about 45° and about 1 cm from the analysed point; measurement in air.
- Curved surfaces and edges change the measured intensities through the varying detector distance, take-off angle and absorption path. For minor elements on irregular shapes, the relative uncertainty reaches roughly 5–10 %.
- Intensity ratios of lines with similar energy (Cu/Zn, Mn/Fe) partly cancel the geometric effects. Absolute intensities do not.
- Spectra with less than about 10 % of the expected intensity (an off-focus or edge pixel) were discarded. Their example scan used a 0.1 mm step and 2 s per spot.

Use for our task: it gives the expected artefacts (Mo scatter, Ar from air, Si-escape peaks) and the argument for working with **intensity ratios or normalised maps** instead of raw counts near edges.

**A2. Trojek, T.; Čechák, T.; Musílek, L. (2008). "Kα/Kβ Ratios of Fluorescence X-rays as an Information Source on the Depth Distribution of Iron in a Low Z Matrix." *Analytical Sciences* 24(7), 851–854.**
- DOI: 10.2116/analsci.24.851
- File: `trojek2008_ka-kb-iron-depth.pdf`
- Status: PDF saved (J-STAGE).

Takeaways:
- Kα is attenuated more strongly than Kβ in any low-Z covering layer. A buried element therefore shows a **lower Kα/Kβ ratio**; a thin surface layer shows a high ratio.
- Measured on thick Fe, Fe foils and Prussian blue, each under sheets of paper. The Kα count rate and the Kα/Kβ ratio together give effective thicknesses.
- Limitation from the paper's conclusions: a single ratio cannot tell "Fe mixed with light elements" from "pure Fe at some depth". Telling them apart needs a second measurement under different conditions.

Use for our task: the physics basis for a Kα/Kβ (and Lα/Lβ) ratio map as a **qualitative depth hint**. Present it as relative, not as µm.

**A3. Trojek, T.; Čechák, T.; Musílek, L. (2010). "Recognition of pigment layers in illuminated manuscripts by means of Kα/Kβ and Lα/Lβ ratios of characteristic X-rays." *Applied Radiation and Isotopes* 68(4–5), 871–874.**
- DOI: 10.1016/j.apradiso.2009.09.054
- Status: paywalled; abstract read via Europe PMC.

Takeaways:
- Extends A2 to L lines (Lα/Lβ), applied to cinnabar (Hg) in illuminated manuscripts.
- Ratio changes reveal which pigment layer lies on top.

Use for our task: justifies computing Pb Lα/Lβ (or Hg, Au) ratio maps if L-line elements are present.

**A4. Trojek, T. (2012). "Reconstruction of the relief of an investigated object with scanning X-ray fluorescence microanalysis and Monte Carlo simulations of surface effects." *Applied Radiation and Isotopes* 70(7), 1206–1209.**
- DOI: 10.1016/j.apradiso.2011.11.012
- Status: paywalled; abstract read via Europe PMC.

Takeaways:
- In scanning micro-XRF, the surface relief changes the measured intensities. Monte Carlo simulation of these surface effects is used to reconstruct the relief of the object.

Use for our task: relief is a real artefact source at 30 µm pixels. Our own inference (not from the abstract) is that maps of the scattered tube lines (Mo Rayleigh and Compton) can serve as a topography/density proxy and for normalisation.

**A5. Trojek, T.; Trojková, D.; Mikysek, P. (2022). "Determination of uranium and thorium surface distribution in geological samples: comparison of tabletop macro- and micro-XRF scanning." *Radiation Protection Dosimetry* 198(9–11), 654–660.**
- DOI: 10.1093/rpd/ncac114
- Status: paywalled; abstract read via Europe PMC.

Takeaways:
- The same CTU group compares tabletop macro- and micro-XRF scanners.
- A NIST 610 glass was used as the reference material, which parallels our use of a glass SRM as the standard.

Use for our task: a precedent for semi-quantifying micro-XRF maps against a glass reference.

**A6. Trojek, T. (2020). "Iterative Monte Carlo procedure for quantitative X-ray fluorescence analysis of copper alloys with a covering layer." *Radiation Physics and Chemistry* (2020).**
- DOI: 10.1016/j.radphyschem.2019.04.044
- Status: paywalled; abstract read via the Semantic Scholar API.

Takeaways:
- MCNP simulations are iterated, varying the sample composition and layer, until the simulated count rates match the measured ones.
- The robustness of the procedure was tested for experimental conditions that are not known exactly.

Use for our task: the "expert-grade" quantification route. For a hackathon it is too heavy; cite it as the gold standard we approximate with FP or sensitivity factors.

**A7. Čechák, T.; Trojek, T.; Růžek, D.; Šefců, R.; Průšová, P. (2022). "X-ray Fluorescence Analysis of Pigments in Gothic Frescoes, Coats of Arms, and Polychromy on Sculptures on the Triforium of St. Vitus Cathedral." *Materials* 15(14), 5033.**
- DOI: 10.3390/ma15145033 (PMC9324467)
- Status: web page only (abstract via Europe PMC).

Takeaways:
- Portable XRF on pigments; element co-occurrence is interpreted as pigments.

Use for our task: shows the interpretation style this group uses (element sets mapped to materials).

**A8. Metadata only: other Trojek works.** These are titles and records from Crossref or library catalogues. They were not read, so do not cite their content.
- Trojek, T.; Trojková, D. (2015). "Several approaches to the investigation of paintings with the use of portable X-ray fluorescence analysis." *Radiat. Phys. Chem.* 116, 321–325. DOI 10.1016/j.radphyschem.2015.01.002.
- Musílek, L.; Prokeš, R.; Trojek, T. (2022). "Overview of methods for determining the depth distribution of elements in X-ray fluorescence analysis." *Radiat. Phys. Chem.* 110388. DOI 10.1016/j.radphyschem.2022.110388. Semantic Scholar lists a green-OA SSRN preprint (10.2139/ssrn.4055842); the download was blocked.
- Trojek, T.; Novotný, P. (2025). "Comparison of benchtop devices for X-ray fluorescence imaging based on scanning and full-field techniques." *Radiat. Phys. Chem.* 113062. DOI 10.1016/j.radphyschem.2025.113062. This is probably the closest description of the instrument family (unverified).
- Trojek, T.; Dušková, A. (2024). "Quantitative X-ray fluorescence micro-analysis of wood samples and visualization of tree rings." *Radiat. Phys. Chem.* 111603. DOI 10.1016/j.radphyschem.2024.111603.
- Musílek, L.; Čechák, T.; Trojek, T. (2024). "X-ray fluorescence analysis in the study of paintings – an overview." *Radiat. Eff. Defects Solids*. DOI 10.1080/10420150.2024.2332215.
- Trojek, T. et al. (2026). "An XRF scanning setup for identification and localization of uranium in swipe samples." *Radiat. Phys. Chem.* 114697. DOI 10.1016/j.radphyschem.2026.114697.
- Prokeš, R.; Trojek, T. (2019). "Calibration of a tabletop confocal microbeam XRF spectrometer for quantitative depth profiles evaluation." *Radiat. Prot. Dosim.* DOI 10.1093/rpd/ncz216.
- Mikysek, P.; Trojek, T.; et al. (2023). "Detection and visualization of micron-scale U-Ca phosphates..." *Geochemistry*. DOI 10.1016/j.chemer.2023.126006.

Use for our task: the 2025 benchtop comparison and the 2024 wood micro-XRF paper are worth asking the mentor about. They likely show the author's own processing workflow (unverified).

---

## B. Spectrum evaluation: calibration, peak shape, fitting, artefacts

**B1. Van Espen, P. (2014). "Evaluation of XRF Spectra: from basics to advanced systems." Lecture slides, Joint ICTP-IAEA School on Novel Experimental Methodologies for Synchrotron Radiation Applications, Trieste, 20 Nov 2014.**
- URL: https://indico.ictp.it/event/a13226/session/3/contribution/58/material/slides/0.pdf
- File: `vanespen2014_ictp-evaluation-of-xrf-spectra-slides.pdf`
- Status: PDF saved.

Takeaways:
- Energy calibration: `E(i) = Zero + Gain·i`.
- Resolution model: `FWHM² = Noise² + 2.35²·ε·F·E`, with ε = 3.85 eV per electron–hole pair and Fano factor F ≈ 0.114. Fitting all peaks with only Zero, Gain, Noise and Fano makes overlap fitting stable.
- AXIL-style nonlinear least squares on Gaussians plus a continuum. Refinements add escape peaks (known position and probability), sum peaks, and tail/step functions.
- Model errors to watch for: **Compton peaks follow neither the energy nor the resolution calibration** (they are wider), and spurious diffraction peaks exist. Peaks are not perfect Gaussians.
- Quality is judged by the χ² of the fit and by parameter uncertainties, under Poisson statistics.

Use for our task: the reference recipe for our own fitter. Constrain all peak positions and widths through 4 global parameters, and judge the fit by χ².

**B2. Van Espen, P. (2014). "Tutorial on XRF Data Analysis — From Axil over WinAxil to bAxil." ICTP-IAEA School slides, 21 Nov 2014.**
- URL: https://indico.ictp.it/event/a13226/session/4/contribution/24/material/slides/0.pdf
- File: `vanespen2014_ictp-axil-tutorial-slides.pdf`
- Status: PDF saved.

Takeaways:
- Gives the history and workflow of AXIL, the reference ED-XRF fitting code.
- Contrasts quantification routes: empirical methods (extensive calibration with standards) versus fundamental parameters.
- Shows batch processing as a design goal.

Use for our task: background for the slide that explains "why fitting, not ROI".

**B3. Alfeld, M.; Janssens, K. (2015). "Strategies for processing mega-pixel X-ray fluorescence hyperspectral data: a case study on a version of Caravaggio's painting Supper at Emmaus." *J. Anal. At. Spectrom.* 30, 777–789.**
- DOI: 10.1039/C4JA00387J
- File: `alfeld2015_megapixel-xrf-processing-strategies.pdf`
- Status: PDF saved (green OA, University of Antwerp repository).

Takeaways:
- Build the fit model from the **sum spectrum**, then add elements found in the **Maximum Pixel Spectrum** (each channel takes its maximum over all pixels). The MPS revealed Cr and Co that the sum spectrum hid.
- Fit the sum spectrum with nonlinear least squares, then hold the nonlinear parameters fixed and process every pixel with **linear least squares** (fast, no drift).
- Inspect **χ² maps** and areas of strongly negative fit results; local sum spectra of those areas show missing elements. Self-absorption of Pb Lγ above the Pb L3 edge also produces high-χ² hot spots.
- ROI imaging was unsuitable for the complex dataset; full deconvolution was needed. PCA on raw data helps find minor components, but it is hard to read because non-negativity is lost.
- Comparison of AXIL, PyMca, GeoPIXE and datamuncher: fit quality is comparable, but L-line grouping differs (PyMca groups lines by vacancy using FP; AXIL groups them by Siegbahn name). PyMca's non-negative constraint biases averages upward.

Use for our task: **the blueprint for our pipeline** (sum spectrum plus MPS, global nonlinear fit, per-pixel linear fit, χ² and residual maps).

**B4. Solé, V. A.; Papillon, E.; Cotte, M.; Walter, P.; Susini, J. (2007). "A multiplatform code for the analysis of energy-dispersive X-ray fluorescence spectra." *Spectrochim. Acta B* 62(1), 63–68.**
- DOI: 10.1016/j.sab.2006.12.002
- Status: paywalled; metadata via Crossref.

Takeaways:
- This is the canonical PyMca citation. For content, see the PyMca documentation in section F.

Use for our task: cite it if we use PyMca or its algorithms.

**B5. Keenan, M. R.; Kotula, P. G. (2004). "Accounting for Poisson noise in the multivariate analysis of ToF-SIMS spectrum images." *Surf. Interface Anal.* 36(3), 203–212.**
- DOI: 10.1002/sia.1657
- Status: paywalled; abstract read via Crossref.

Takeaways:
- Counting data have Poisson noise, which is heteroscedastic. Plain PCA is then dominated by intense channels.
- Scale the data by the mean spectrum and the mean image before PCA or other factor analysis. HyperSpy's `normalize_poissonian_noise=True` implements this scaling.

Use for our task: apply it before any PCA or NMF on our 5300 × 1024 matrix.

---

## C. Multivariate analysis, machine learning, denoising

**C1. Łach, B.; Fiutowski, T.; Koperny, S.; et al.; Dąbrowski, W. (2021). "Application of Factorisation Methods to Analysis of Elemental Distribution Maps Acquired with a Full-Field XRF Imaging Spectrometer." *Sensors* 21(23), 7965.**
- DOI: 10.3390/s21237965 (PMC8659817, CC BY)
- Status: web page only. The full text was read; the PDF is blocked.

Takeaways:
- Compares ROI, NMF and PCA maps, using HyperSpy (which wraps scikit-learn) on a GEM detector with 18 % FWHM at 5.9 keV.
- NMF and PCA separated Cu from Zn and Hg from Pb where ROI maps were identical. NMF found Fe that was invisible in the cumulative spectrum.
- Escape peaks correlate with their parent line, so factorisation groups them together. An ROI on Cu was in fact the Pb Lα escape peak.
- NMF was more robust than PCA. PCA components can have negative values and lower contrast.
- The number of components must be chosen by trial: too few loses elements, too many fits artefacts. The authors recommend starting from ROIs and iterating ROI, NMF and PCA.

Use for our task: a direct template for an "NMF + ROI cross-check" figure, including the warning that factorisation is **not quantitative**.

**C2. Vermeulen, M.; McGeachy, A.; Xu, B.; Chopp, H.; Katsaggelos, A.; Meyers, R.; Alfeld, M.; Walton, M. (2022). "XRFast a new software package for processing of MA-XRF datasets using machine learning." *J. Anal. At. Spectrom.* 37, 2130.**
- DOI: 10.1039/d2ja00114d
- File: `vermeulen2022_xrfast-dictionary-learning-maxrf.pdf`
- Status: PDF saved (NSF public access copy, https://par.nsf.gov/servlets/purl/10443687).

Takeaways:
- An open-source, unsupervised dictionary-learning tool written in Julia. It learns an overcomplete dictionary from tens of thousands of spectra, which reduces the need for prior knowledge.
- It produces **correlated element maps** that correspond to pigments or mixtures. It identified smalt (Co + As + Bi + Ni + K), vermilion/lead-white mixtures and conservation materials.
- It found element correlations that plain element maps missed.

Use for our task: the model for a "materials, not elements" view via co-occurrence. Note that the draft mislabelled this source as "NMF/PCA/clustering".

**C3. Xu, B. J.; Wu, Y.; Hao, P.; Vermeulen, M.; McGeachy, A.; Smith, K.; Eremin, K.; Rayner, G.; Verri, G.; Willomitzer, F.; Alfeld, M.; Tumblin, J.; Katsaggelos, A.; Walton, M. (2022). "Can deep learning assist automatic identification of layered pigments from XRF data?" *J. Anal. At. Spectrom.* 37, 2672.**
- File: `xu2022_deep-learning-layered-pigments.pdf`
- Status: PDF saved (NSF public access, https://par.nsf.gov/servlets/purl/10443685).

Takeaways:
- A deep-learning model identifies pigments from **single-pixel** spectra, including layered pigments.
- It was trained on 16,224 simulated three-layer spectra, then fine-tuned on about 1,320 mock-up spectra.
- Applied to Gauguin's *Poèmes Barbares* and Cézanne's *The Bathers*.

Use for our task: shows that simulation-trained models are feasible. With only 5,300 spectra and no labels it is out of scope for us, but worth one slide line as "future work".

**C4. Yan, S.; Huang, J.-J.; Verinaz-Jadan, H.; Daly, N.; Higgitt, C.; Dragotti, P. L. (2022). "A Fast Automatic Method for Deconvoluting Macro X-ray Fluorescence Data Collected from Easel Paintings." arXiv:2210.17496.**
- URL: https://arxiv.org/abs/2210.17496
- File: `yan2022_fad-fast-automatic-deconvolution-maxrf.pdf`
- Status: PDF saved.

Takeaways:
- Proposes FAD, solved with ADMM or FISTA. It improves on the earlier AFRID method (finite-rate-of-innovation, pixel-wise, slow).
- FAD produces element maps automatically **without user input**, uses spatial dependency, and runs much faster.
- Notes that standard deconvolution (PyMca and similar) needs manual element lists, which can bias the results.

Use for our task: supports the claim that "automatic element identification plus a spatially regularised fit" is current research. It also offers sparsity and spatial-regularisation ideas for denoising 3 s pixels.

**C5. Verinaz-Jadan, H.; Yan, S.; Higgitt, C.; Dragotti, P. L. (2024). "Adversarial Deep-Unfolding Network for MA-XRF Super-Resolution on Old Master Paintings Using Minimal Training Data." arXiv:2409.09483.**
- File: `verinaz2024_maxrf-superresolution.pdf`
- Status: PDF saved.

Takeaways:
- An unsupervised, LISTA-inspired adversarial network. It combines low-resolution MA-XRF with one high-resolution RGB image.
- Addresses the trade-off between acquisition time and resolution.

Use for our task: relevant only if a photo of the object exists. Otherwise it is a "future work" citation.

**C6. Tung, P. K. M.; Halim, A. Y.; Wang, H.; Rich, A.; Marjo, C.; Regenauer-Lieb, K. (2022). "Deep-XFCT: Deep learning 3D-mineral liberation analysis with micro X-ray fluorescence and computed tomography." arXiv:2205.13102.**
- File: `tung2022_deep-xfct-kmeans-micro-xrf-ct.pdf`
- Status: PDF saved.

Takeaways:
- **k-means clustering on µXRF element maps** produced phase labels (feldspar versus quartz) that were used to train a CT segmentation network.
- Low-Z element maps (Na, Mg) were noisy and needed denoising before clustering.

Use for our task: precedent for k-means on fitted element maps (not raw spectra) to get a phase map of a small object.

---

## D. Depth from line ratios

**D1. Gójska, A. M.; Miśta-Jakubowska, E. A.; Kozioł, K.; Wasilewski, A.; Diduszko, R. (2023). "The K-X-ray intensity ratios as a tool of examination and thickness measurements of coating layers." arXiv:2306.14526.**
- File: `gojska2023_ka-kb-coating-thickness.pdf`
- Status: PDF saved.

Takeaways:
- ED-XRF measurements plus FLUKA simulations on Cu coated with sputtered Ag.
- The ratios IKα(Cu)/IKα(Ag), IKβ/IKα(Ag) and IKβ/IKα(Cu) all depend strongly on coating thickness.
- Application: estimating the thickness of surface Ag enrichment on archaeological silver.
- Cites Trojek's iterative Monte Carlo work.

Use for our task: if the object is a metal with a coating or plating, **substrate-to-coating Kα ratios** give a thickness hint.

**D2. Cesareo, R.; Ridolfi, S.; Brunetti, A.; Lopes, R.; Gigante, G. (2018). "First results on the use of a EDXRF scanner for 3D imaging of paintings." *Acta IMEKO* 7(3), 8–12.**
- DOI: 10.21014/acta_imeko.v7i3.549
- Status: web page only. The abstract was read via Crossref; the PDF is blocked by Cloudflare.

Takeaways:
- A portable EDXRF scanner measures altered Kα/Kβ and Lα/Lβ ratios to locate elements in depth. It is an alternative to synchrotron confocal 3D XRF.
- **Correction to our draft:** this paper is by Cesareo et al., not Trojek.

Use for our task: a second, independent citation for ratio-based depth mapping in scanning mode.

---

## E. Reference material

**E1. National Bureau of Standards (1985). Certificate of Analysis, Standard Reference Material 1412, Multicomponent Glass. Certificate dated August 2, 1985.**
- URL: https://tsapps.nist.gov/srmext/certificates/archives/1412.pdf
- File: `nist_srm1412-certificate-archive.pdf`
- Status: PDF saved. This is a scanned certificate; the values were checked visually.

Takeaways:
- Certified oxide values (wt %) with uncertainties:

  | Oxide | wt % | ± | Oxide | wt % | ± |
  |---|---|---|---|---|---|
  | SiO2 | 42.38 | 0.18 | B2O3 | 4.53 | 0.17 |
  | Al2O3 | 7.52 | 0.24 | BaO | 4.67 | 0.16 |
  | CaO | 4.53 | 0.10 | ZnO | 4.48 | 0.12 |
  | SrO | 4.55 | 0.09 | PbO | 4.40 | 0.17 |
  | Na2O | 4.69 | 0.07 | CdO | 4.38 | 0.08 |
  | K2O | 4.14 | 0.10 | | | |

- Values in parentheses are **not certified**: MgO (4.69), Li2O (4.50), Fe2O3 (0.031).
- Element mass fractions, converted with xraylib atomic weights: K 3.44 %, Ca 3.24 %, Zn 3.60 %, Sr 3.85 %, Cd 3.83 %, Ba 4.18 %, Pb 4.09 %, Si 19.81 %, Al 3.98 %, Fe 0.022 % (uncertified).

Use for our task: the energy-calibration and sensitivity standard. The lines it provides cover 3–32 keV: K, Ca, Zn, Sr and Cd K lines, Ba L and K lines, and Pb L lines.

**E2. NIST (2019). Certificate of Analysis, SRM 1412a, Multicomponent Glass.**
- URL: https://tsapps.nist.gov/srmext/certificates/1412A.pdf
- File: `nist_srm1412a-certificate.pdf`
- Status: PDF saved.

Takeaways:
- The **composition is completely different** from SRM 1412 (for example Pb about 0.018 %, Ba about 0.10 %). Do not mix up the two certificates.
- Recommends an XRF analysed area of at least 50 mm² because of microscale heterogeneity of Ba, Fe and Zn. Whether this also applies to the original SRM 1412 is unverified, but it is a relevant warning for a micro-beam measurement of the standard.

Use for our task: the warning slide, and a micro-beam caveat on the reference spectrum.

---

## F. Software and tool documentation

**F1. PyMca5** (V. A. Solé, ESRF).
- GitHub: https://github.com/vasole/pymca
- Docs: https://www.silx.org/doc/PyMca/dev/index.html
- PyPI release read: 5.9.7 (2026-09-23)
- Opened:
  - the docs index and tutorials page;
  - the strip-background page;
  - the quantification training source `doc/source/training/quantification/index.rst` (on GitHub);
  - the source `src/PyMca5/PyMcaPhysics/xrf/FastXRFLinearFit.py`.

Takeaways:
- `FastXRFLinearFit.fitMultipleSpectra(...)` fits every pixel by linear least squares, with the nonlinear parameters fixed from a sum-spectrum fit configuration.
  - `weight`: 0 means no weights; 1 means an average Poisson weight taken from the sum spectrum; 2 means individual Poisson weights per pixel (slow).
  - `refit=True`: pixels with negative peak areas are refit with that peak removed from the model. After the maximum number of iterations, the remaining negative areas are set to zero.
  - Concentrations are optional.
- Background options:
  - Strip background: start with a width of about 70 % of the peak FWHM and about 4000 iterations, and smooth first.
  - SNIP is the option for batch work.
  - Anchors keep pile-up and sum discontinuities from being stripped wrongly. The documentation's example avoided a false Pb detection this way.
- Quantification can use an internal standard ("From matrix composition"), or fundamental parameters with the **flux adjusted until a known standard's concentration is reproduced**. That is exactly our SRM 1412 use case.
- The tutorial warns that the experimental setup (tube, filters, geometry, detector) must be entered even for mapping, because line ratios inside a family depend on it.
- PyMca describes the scatter peaks poorly. Limit the fit range below the Rayleigh/Compton region, or model those peaks separately.

Use for our task: either use PyMca directly (fastest path to a defensible fit and FP semi-quantification) or copy its two-stage algorithm into our own code.

**F2. SIRIUS beamline (SOLEIL), A. Hemmerle, "Data analysis on SIRIUS: XRF with PyMca – calibration."**
- URL: https://arnaudhemmerle.github.io/data-analysis-on-sirius/chapters/xrf/pymca/calibration.html
- Status: web page.

Takeaways:
- A step-by-step energy calibration from known peaks: E = A + B·ch, optionally with a quadratic term.
- Use clean, isolated fluorescence lines, not scatter, escape or sum peaks.
- Then check the residuals of the calibration.

Use for our task: the procedure for calibrating from the SRM 1412 spectrum.

**F3. PyXRF** (NSLS-II, BNL).
- GitHub: https://github.com/NSLS2/PyXRF (BSD-3; release v1.0.31, 2025-02-10; repository active in 2026)
- Docs: https://nsls-ii.github.io/PyXRF/ (including `summed_spectrum_fit.html`)
- Paper: Yan, H.; Xu, W.; Yu, D.; Héroux, A.; Lee, W.; Li, L.; Campbell, S.; Chu, Y. (2017), "PyXRF: Python-based X-ray fluorescence analysis package", Proc. SPIE (X-Ray Nanoimaging: Instruments and Methods III), DOI 10.1117/12.2272585. Paywalled; metadata via Crossref.

Takeaways:
- Workflow: automatic element finding, then a nonlinear fit of the summed spectrum, then a fast per-pixel fit with multiprocessing.
- Built on scikit-beam (PyPI 0.0.27).
- Derived from the MAPS approach (S. Vogt, APS).

Use for our task: an alternative to PyMca. Its "find elements automatically" step is a useful cross-check of our own peak identification.

**F4. xraylib** (T. Schoonjans).
- GitHub: https://github.com/tschoonj/xraylib
- API page: https://github.com/tschoonj/xraylib/wiki/The-xraylib-API-list-of-all-functions
- Release used: 4.3.0 (installed locally from PyPI and used for the line energies in this folder).
- Paper: Schoonjans, T.; Brunetti, A.; Golosio, B.; Sanchez del Rio, M.; Solé, V. A.; Ferrero, C.; Vincze, L. (2011), "The xraylib library for X-ray–matter interactions. Recent developments", *Spectrochim. Acta B* 66(11–12), 776–784, DOI 10.1016/j.sab.2011.09.011.

Takeaways:
- `LineEnergy(Z, line)` and `RadRate` give line energies and radiative rates.
- `CS_FluorLine_Kissel(Z, line, E)` gives fluorescence production cross sections (K, L and M lines).
- `CS_Total_CP(compound, E)` gives attenuation coefficients.
- `ComptonEnergy(E0, theta)` gives the Compton-shifted energy.
- `CompoundParser` parses chemical formulas.

Use for our task: line tables for peak identification, and a do-it-yourself FP sensitivity model if we skip PyMca.

**F5. HyperSpy and exspy.**
- HyperSpy docs via Context7 (`/hyperspy/hyperspy`); exspy 0.4.0 on PyPI.

Takeaways:
- `s.decomposition(normalize_poissonian_noise=True, algorithm="SVD" | "NMF" | ...)` provides Poisson-scaled factorisation (B5); this option cannot be combined with `centre`.
- `s.plot_scree_plot(n=20, vline=True)` helps choose the number of components.
- `s.get_decomposition_model(k)` reconstructs a denoised cube from the first k components.

Use for our task: the fastest route to PCA/NMF and PCA denoising of the 53 × 100 × 1024 cube.

**F6. Other tools.** Only GitHub or PyPI metadata was checked for these; not tested.
- fisx (https://github.com/vasole/fisx, MIT, v1.3.2): the C++/Python FP physics library behind PyMca.
- XMI-MSIM 8.1: Monte Carlo ED-XRF spectrum simulation. Useful to simulate a synthetic test cube.
- XRF-Maps (APS, C++, v2.2.1): MAPS successor.
- pybaselines 1.2.1: includes SNIP baseline. Its SNIP doc page was seen in search only (unverified).
- datamuncher: qualitative-only per its SourceForge wiki, as cited in B3.

---

## G. Leads not opened (do not cite without checking)

- Alfeld, M.; de Viguerie, L. (2017). Review of spectroscopic imaging of paintings. *Spectrochim. Acta B* 136, 81–105. DOI 10.1016/j.sab.2017.08.003. Crossref metadata only.
- Ryan, C. G. et al. (1988). The SNIP algorithm. *Nucl. Instrum. Methods B* 34, 396–402. Seen only as a citation in secondary sources.
- Morháč, M.; Matoušek, V. (2008). *Appl. Spectrosc.* 62(1), 91–106. Seen only as a citation in secondary sources.
- Alfeld, M. et al. (2013). The Bruker M6 Jetstream mobile macro-XRF scanner. *J. Anal. At. Spectrom.* 28, 760–767. DOI 10.1039/C3JA30341A. Search snippet only.
- The IAEA TCS-51 page on escape and sum peaks (https://www-pub.iaea.org/MTCD/publications/PDF/TCS-51/html/topics/216.html) returned HTTP 402 and was not read. Use B1 for escape and sum peaks instead.
