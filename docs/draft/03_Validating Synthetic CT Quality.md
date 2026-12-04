# Validating Synthetic CT Quality
**Autoři:** Alafogiannis Panagiotis, MSc.; Ing. Daniel Adamčík

## Assignment
In radiotherapy, a planning CT (pCT) is the standard image used to plan a patient's treatment, since its Hounsfield Unit (HU) values are needed to calculate radiation dose. Recent AI methods can generate a synthetic CT (sCT) from other imaging, such as MRI, which could reduce the need for an extra CT scan. Before an sCT can be trusted, we have to check how closely it matches the real CT. Your challenge is to build a Python tool that does this check automatically.

1. Rigid Image Registration (RIR)
2. Qualitative Validation
3. Quantitative Validation
4. Clear Result Reporting

-- AI SLOP FOLLOWS --


---

## Motivation

- Radiotherapy dose is calculated on a planning CT (pCT), because the dose engine needs HU values to get electron (or proton stopping-power) densities. MRI shows soft tissue and tumours better, but its intensities carry no density information.
- **MR-only radiotherapy** replaces the pCT with an AI-generated synthetic CT (sCT) made from the MRI. That removes one scan, the extra imaging dose, and the MR–CT registration error that propagates into every fraction.
- The obstacle is trust. A 2024 position paper calls the lack of consensus on sCT commissioning and QA the main barrier to wider adoption of MRI-only radiotherapy. Clinics validate sCT models in two phases: first commissioning on retrospective pCT/sCT pairs, then per-patient QA.
- Today this check is often done by hand: register, scroll through slices, compute a few numbers in a script or TPS, and paste them into a document. A tool that does it automatically, the same way every time, removes that manual work and makes results comparable between models and between patients.
- Likely users: medical physicists commissioning or monitoring an sCT model, and researchers comparing sCT models (e.g. SynthRAD-style benchmarking) (to confirm).
- Authors: Daniel Adamčík appears as an FJFI ČVUT radiological-physics student working on proton-beam Monte Carlo (PHITS) in 2024. We found nothing public on Panagiotis Alafogiannis. Whether they build their own sCT model, work with a clinic, or need this for research is unknown (to confirm).
- Proton therapy is far more sensitive to HU errors than photon therapy (SynthRAD2025: photon gamma >98%, proton gamma ~85% for MRI-to-CT). Given Adamčík's proton background, protons may be the real motivation (to confirm).

## The most important part of the expected solution

**Core hypothesis:** a trustworthy, automatic pCT-vs-sCT comparison. The rigid registration must be correct and verifiable, and the metrics must be computed in a standard, defensible way (body mask, fixed HU range, SynthRAD conventions), so that a physicist would sign off on the numbers. A pretty report on top of a wrong registration or an unmasked MAE is worthless to them.

**Minimum credible demo**
- One command: pCT + sCT in, report out, on several patients.
- Registration with a visible check (checkerboard/overlay before and after) and a recorded transform.
- MAE, ME, PSNR and SSIM inside the body mask, plus error by HU band (air / soft tissue / bone).
- Difference maps in three planes, and a short summary that flags the worst cases and regions.
- Cohort table across patients, so the tool works for model commissioning, not just a single case.

**Likely pitfalls**
- Computing metrics over the whole volume, where air dominates. MAE then looks great and PSNR depends on the chosen data range. You need a body mask and a fixed, stated HU clip ([−1024, 3000] in SynthRAD).
- Letting registration hide sCT errors: deformable registration, or using the sCT-optimised metric as the only proof of alignment. Rigid only, and verify independently.
- Couch, immobilisation devices, FOV truncation and gas/bladder differences counted as sCT errors when they are not the model's fault.
- Treating image similarity as clinical acceptability. SynthRAD2025 found image metrics correlate only moderately with dose metrics. Bone and air interfaces matter more than the average.

## Wow factor candidates

1. **Interactive slice viewer** (pCT / sCT / difference, synced scrolling, window presets): this is how physicists actually inspect images, and it beats static PNGs in a live demo.
2. **Unreliable-region map**: cluster the large |sCT − pCT| voxels into labelled 3D regions (e.g. "bone underestimated near femoral head") instead of one global MAE, which points straight at where the model fails.
3. **Traffic-light verdict with configurable thresholds**, per patient and per metric: it turns numbers into a QA decision and fits a commissioning or per-patient QA workflow.
4. **One-click clinical-style PDF/HTML report** with a patient summary page, cohort boxplots and an outlier list: it looks like something a clinic could file today.
5. **Dose-proxy analysis without a TPS**: e.g. water-equivalent path length / proton range differences along beam directions, computed from both CTs. This is cheap to compute and matches the proton angle (only if they care about protons).
6. **Registration robustness check**: perturb the start position and show the result converges, plus an automatic flag when it fails. This addresses the trust question directly.

## Questions for the mentors (ask now)

1. **[top]** What problem made you write this assignment? Are you commissioning an sCT model, comparing models, or doing per-patient QA?
2. **[top]** Who would use the tool, and at what point in their workflow? A physicist before treatment, or a researcher evaluating a model?
3. **[top]** Of the four steps (registration, qualitative, quantitative, reporting), which matters most to you, and which may be simpler?
4. **[top]** What would make you say "this is great"? What would make you say "this is useless"?
5. **[top]** Should the tool give a pass/fail decision, or only present numbers and images for a human to judge?
6. Is your interest photons, protons, or both? Does the HU accuracy of bone and air matter more than the average?
7. Do you care more about a single patient in depth or about a cohort-level view across many patients?
8. What do you use today for this check, and what is painful or missing in it?
9. Are image metrics enough, or do you see dose-based evaluation as essential for a convincing result?
10. Which of these would you value most: interactive viewer, unreliable-region map, traffic-light verdict, clinical-style report, proton-range proxy?
11. How should we show that the registration is correct? What would convince you?
12. How will the result be demoed and judged: will you run the tool yourselves, or judge from our presentation and report?
13. Is there a reference result or existing analysis we should match or beat?

## Deferred until the data description

Data details (format, contents, number of cases) will come later from the organizers. Only these could change what we build, not just how:
- Will dose distributions or RT plans be provided for pCT and sCT? (Decides whether dose metrics are in scope at all.)
- Will structure sets or organ masks be provided? (Decides whether per-organ analysis is possible.)
- Are the pairs already aligned, or are they from separate sessions? (Decides how much the registration step matters.)

## Sources

- SynthRAD2025 challenge report: https://arxiv.org/pdf/2605.13555
- SynthRAD2023 forum, PSNR/SSIM range [−1024, 3000]: https://grand-challenge.org/forums/forum/synthrad2023-643/topic/updated-calcuation-of-evaluation-metrics-1528
- SynthRAD2023 dataset paper: https://arxiv.org/pdf/2303.16320
- sCT commissioning and validation, CNS MR-only (2024): https://link.springer.com/article/10.1186/s13014-024-02422-9
- Position paper on sCT commissioning/QA, Radiother Oncol 2024;198:110387 (cited via search results, no URL checked)
- Patient-specific QA strategies for sCT, abdomen (2023): https://pmc.ncbi.nlm.nih.gov/articles/PMC10366576
- FJFI radiological physics student conference 2024 (Adamčík abstract): https://kdaiz.fjfi.cvut.cz/images/konferenceRF/2024/Sbornik_final.pdf
