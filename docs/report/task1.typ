#import "template.typ": *
#show: report.with(
  title: "Task 1: Scanning XRF map of an unknown object",
  subtitle: "53 × 100 pixel micro-XRF scan, 1024-channel spectra, NIST SRM 1412 reference",
)

== Motivation chain
#chain(
  why: [XRF scanning tells conservators and archaeologists what an object is made of without touching it. One map can separate base metal, plating and corrosion.],
  problem: [A scan is 5 300 spectra. Peaks overlap (Ar K vs Ag L, Pb L vs As K), scatter peaks look like elements, and raw counts change with surface relief as much as with composition. The assignment asks for "as much information as possible" and gives no rubric.],
  ours: [A calibrated, fitted pipeline: element maps with uncertainties, every artefact peak labelled, and a material interpretation. The extra is using the ratio of a soft and a hard line of the same element to read surface relief.],
)

== What the data already shows
#figure(image("figures/t1_spectrum.png", width: 100%),
  caption: [Sum spectrum after calibrating on SRM 1412 (26.7 eV/channel). Strong Cu, Ag K and L, weaker Au L and Pb L. Mo scatter peaks place the tube as a Mo anode.])
#figure(image("figures/t1_maps.png", width: 100%),
  caption: [Element maps from the same scan. A repeating diamond relief appears in every map. Cu and Ag K come from the bulk; Au L may be gilding. The low/high-energy ratio (right) follows surface tilt, because soft X-rays are absorbed on the way out.])

Our working hypothesis: a textured silver/copper-alloy object, possibly gilded. Ar K at 2.96 keV comes from air and lies on top of Ag L at 2.98 keV, so the Ag L map needs a fit, not a window.

== Assessment
#verdict(competition: 2, wow: 4, clarity: 1,
  note: [Few teams have XRF background. Open scope is a risk (no target to hit) and a chance (anything solid counts).])

*Competition.* Low to medium. The data is small and loads in a few lines, so beginners may try it. Doing it right needs spectroscopy knowledge, and most will stop at window maps.

*Wow.*
- Identify the object and back it with evidence from several elements.
- 3D relief from soft/hard line ratios, rendered as a rotatable surface. The task author published this idea (#doi("10.1016/j.apradiso.2011.11.012", "Trojek 2012")); depth from Kα/Kβ ratios is in #doi("10.2116/analsci.24.851", "Trojek 2008") and #link("https://arxiv.org/abs/2306.14526")[Gójska 2023].
- NMF phase maps (#doi("10.1039/C4JA00387J", "Alfeld & Janssens 2015")) and χ² residual maps that show what the model misses.

*Questions for the mentor.*
+ How will results be judged: correct identification, map quality, or quantification?
+ Tube anode, voltage, filters and geometry. Was SRM 1412 measured with the same optics?
+ Is quantification expected, or are relative maps enough?
+ Is there a photo of the object, and will its identity be revealed?

== Key sources
- Alfeld & Janssens 2015, processing strategies for megapixel XRF: #doi("10.1039/C4JA00387J", "10.1039/C4JA00387J")
- Trojek 2012, relief reconstruction from scanning XRF: #doi("10.1016/j.apradiso.2011.11.012", "10.1016/j.apradiso.2011.11.012")
- Trojek & Trojková 2023, curved-surface errors in micro-XRF of metal artefacts: #doi("10.3390/ma16031133", "10.3390/ma16031133")
- PyMca, fast per-pixel linear fit: #link("https://github.com/vasole/pymca")[github.com/vasole/pymca]
- Notes and full list: `docs/research/1/findings.md`, `docs/research/1/papers/README.md`
