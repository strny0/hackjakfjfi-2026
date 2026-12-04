#import "template.typ": *
#show: report.with(
  title: "Task 3: Validating synthetic CT quality",
  subtitle: "5 thorax patients, planning CT (pCT) vs synthetic CT (sCT), 512 × 512 × 178 voxels at 0.98 × 0.98 × 5 mm",
)

== Motivation chain
#chain(
  why: [MRI-only and adaptive radiotherapy replace the planning CT with a synthetic CT generated from MRI or cone-beam CT. That saves a scan and dose to the patient, but the dose plan is only as good as the sCT's Hounsfield units.],
  problem: [No accepted tolerance exists for sCT image metrics (#doi("10.1016/j.radonc.2024.110387", "ESTRO position paper, 2024")). One mean error number hides local failures, and a missing piece of anatomy can look like air.],
  ours: [A fast, rigid-only check that reports error maps and SynthRAD metrics inside the body ∩ valid field-of-view mask, plus a coverage test, and gives each patient a PASS/WARN/FAIL verdict with its reason.],
)

== What the data already shows
#figure(image("figures/t3_cases.png", width: 92%),
  caption: [Worst axial slice per case, before any registration. Case 1: the tumour in the left lung is altered and organ borders are warped (red/blue edge pairs). Case 5: the sCT lacks both sides of the body. Blue means the sCT is too low.])

- *The sCT is a deformed copy of the pCT.* Rigid registration must not absorb the local warps: they are the error we are asked to measure.
- *Whole slices are missing.* Every sCT has 38–62 empty axial slices at its two ends (19–31 cm of anatomy that the pCT contains), and cases 3–5 are also cropped in-plane. Filled with −1000 HU, this looks like air and dominates the unregistered MAE (270–689 HU).
- *The fix:* evaluate inside body ∩ valid field of view, and report coverage as a separate verdict. Otherwise the ranking of the five patients is driven by cropping, not image quality.

== Assessment
#verdict(competition: 4, wow: 1, clarity: 4,
  note: [A clear specification with fixed deliverables. Standard Python tools solve most of it, so it is the easiest task to automate end to end.])

*Competition.* Medium to high. Only 3 of the 15 teams in the survey declared this task, the fewest, but an AI can produce a complete solution quickly, which makes it the natural late switch. The deliverables are explicit (metrics CSV, difference maps, a 1–2 page write-up), the tooling is mainstream, and medical imaging is an attractive topic. Many solutions will look alike.

*Edge.* Minimal: the output is a table, and AI-built solutions will converge on the same metrics. Options:
- Separate "quality inside the field of view" from "completeness".
- Sensitivity analysis: change in MAE for a 1–2 mm shift, which separates sCT error from alignment error.
- A one-command HTML report with linked slice viewers, and the fastest runtime (runtime is measured on the judges' machine).

*Questions for the mentor.*
+ Are the deformations and crops intentional test cases, and should missing anatomy count against the sCT?
+ The grids are identical. Is a near-identity registration the expected result?
+ What machine measures runtime, and is GPU use allowed?
+ Case 4 has no structure set. Is the per-tumour bonus judged on the other four only?

== Key sources
- Villegas et al. 2024, ESTRO position paper on sCT validation: #doi("10.1016/j.radonc.2024.110387", "10.1016/j.radonc.2024.110387")
- SynthRAD2023 metric code (MAE, PSNR, SSIM, range [−1024, 3000] HU): #link("https://github.com/SynthRAD2023/metrics")[github.com/SynthRAD2023/metrics]
- Thummerer et al. 2025, SynthRAD2025 dataset (thorax included): #doi("10.1002/mp.17981", "10.1002/mp.17981")
- Wang et al. 2004, SSIM: #doi("10.1109/TIP.2003.819861", "10.1109/TIP.2003.819861")
- Lowekamp et al. 2013, SimpleITK: #doi("10.3389/fninf.2013.00045", "10.3389/fninf.2013.00045")
- Pipeline, masks and thresholds: `docs/research/3/findings.md`
