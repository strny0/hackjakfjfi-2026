#import "template.typ": *
#show: report.with(
  title: "Task 4: Show me the hotspots",
  subtitle: "Gamma survey on a 101 × 101 m grid (1 m step), NaI spectra + H*(10), then on-site augmented reality",
)

== Motivation chain
#chain(
  why: [On a contaminated brownfield with unknown sources, a field team must find and remove hotspots quickly. The people digging are often not radiation experts.],
  problem: [Survey analysis methods are established (#link("https://www-pub.iaea.org/MTCD/Publications/PDF/te_1363_web/PDF/print%20version.pdf")[IAEA TECDOC-1363]), and the mentor calls a 2D map with GPS solved. Getting the result onto the ground is not: a worker reading a map can turn the wrong way and dig in the wrong spot. Phone GPS can be off by 7–13 m near buildings (#doi("10.1371/journal.pone.0219890", "PLOS One 2019")), and the compass by about 12°.],
  ours: [A re-runnable analysis pipeline (isolines, nuclide verdicts, net count-rate maps) feeding a browser AR app that draws the isolines on the ground, with a one-tap calibration on a reference point and a measured anchoring error. The mentor's open question is whether AR works for a non-expert at all; a properly tested negative result is accepted.],
)

== What the data already shows
#figure(image("figures/t4_hotspots.png", width: 100%),
  caption: [Left: three hotspots; the maximum is 49.6 µSv/h, so the 100 µSv/h level must be reported as not reached (L1 allows this). Right: mean spectra. The Cs-137 hotspot's Compton continuum fills the Ir-192 (468 keV) and Co-57 (122 keV) windows, so gross-window maps report false positives.])

- *Present:* Cs-137 (two hotspots, also visible in the coldest 20 % of points) and Co-60 (central hotspot, 1173 + 1332 keV).
- *Likely absent:* Ir-192 and Co-57. The gross windows light up, but only through Compton scatter and backscatter. A false "present" is penalised like a miss, so we decide with stripping and a fixed 3σ rule (#link("https://nvlpubs.nist.gov/nistpubs/sp958-lide/164-166.pdf")[Currie 1968]).
- *Every count is a multiple of 6.* The noise is $sqrt(6 N)$, not $sqrt(N)$, so a 3σ rule built on $sqrt(N)$ is really about 1.2σ.
- *The 49.6 µSv/h Co-60 maximum has almost no counts behind it.* There are 128 k counts per spectrum against about 2.6 M in the Cs-137 areas (99th percentile), roughly 1/40 of what physics predicts per µSv/h. We don't know why.
- *The GeoTIFF is stored south-up.* A pipeline that assumes north-up mirrors the map. On this dataset the error is silent: the Co-60 maximum lies on the exact centre row, so flipping does not move it.

We built six simulated variants with known answers (Ir-192 or Co-57 present, a weak Ir-192, 100 µSv/h reached, north-up, a source at the edge) and ran our methods on them (`docs/research/4/variants.md`). Each simple method fails on at least one variant: gross windows report Ir-192 and Co-57 everywhere, stripping on the hottest 1 % misses weak added sources, and a per-point side-band scan reports a false Ir-192 in the real data. A pipeline tuned on the one public dataset can fail quietly on the hidden one.

== Assessment
#verdict(competition: 4, wow: 5, clarity: 5,
  note: [Explicit points rubric (analysis 40, AR 30, open source and re-runability 30), a hidden test dataset, and a flashy AR demo. The field test is work no AI can do for a team.])

*Competition.* Medium to high. 4 of the 15 teams in the survey declared this task, and it is the most likely pick for the 8 undeclared ones. AR is attractive, the rubric is explicit (including a 5-point tabletop 3D view and an on-site video), and the work splits easily across a team.

*Edge.* AI makes the analysis and an AR overlay easy, so several teams will show one. What it cannot do is go outside:
- A measured anchoring error (metres, with a method), from a test with a non-expert on site. This answers the mentor's open question, and it must happen in Saturday daylight (sunset around 16:00).
- Correct verdicts on the two trap nuclides, with the stripping shown visually.
- One command that re-runs everything on the hidden dataset, including the AR scene.

*Questions for the mentor.*
+ Is the isoline IoU computed on rasters or on the GeoJSON polygons (EPSG:3045)?
+ The hidden dataset has the same format. Will its GeoTIFF also be south-up?
+ How should a non-expert test be documented for the AR score (video, error measurement)?
+ Why does the Co-60 maximum have so few counts for its dose, and why are all counts multiples of 6?

== Key sources
- IAEA TECDOC-1363, airborne/ground gamma survey methods (stripping, eq. 10.2): #link("https://www-pub.iaea.org/MTCD/Publications/PDF/te_1363_web/PDF/print%20version.pdf")[IAEA PDF]
- Klusoň et al. 2026, the mentors' survey methods: #doi("10.14311/AP.2026.66.0421", "10.14311/AP.2026.66.0421")
- Currie 1968, detection limits (NIST reprint): #link("https://nvlpubs.nist.gov/nistpubs/sp958-lide/164-166.pdf")[NIST PDF]
- Hansen et al. 2021, AR for subsurface utilities needs RTK-grade anchoring: #doi("10.1109/TVCG.2021.3106479", "10.1109/TVCG.2021.3106479")
- Smartphone GPS accuracy in multipath: #doi("10.1371/journal.pone.0219890", "10.1371/journal.pone.0219890")
- Stack: #link("https://github.com/AR-js-org/locar.js")[LocAR.js] + three.js, #link("https://github.com/sandialabs/InterSpec")[InterSpec] for spectrum checks
- Pipeline and AR design: `docs/research/4/findings.md`
