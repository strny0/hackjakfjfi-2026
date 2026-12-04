#import "template.typ": *
#show: report.with(
  title: "Task 1: Scanning XRF map of a painting fragment",
  subtitle: "About 3 mm of a painting, 53 × 100 points with a 30 µm polycapillary beam, 1024-channel spectra, NIST SRM 1412 reference",
)

== Motivation chain
#chain(
  why: [XRF scanning tells conservators what a painting is made of without taking a sample. Element maps point to pigments, and the order of the layers shows how the painting was made.],
  problem: [A scan is 5 300 spectra. Each element gives several lines, lines of different elements overlap (Ar K from air vs Ag L), and scatter peaks look like elements. The mentor wants the materials, not just plots. His example: a blue background painted first, then a thin white layer on top for lighter tones.],
  ours: [A calibrated, fitted pipeline: element maps with uncertainties, every artefact peak labelled, and a proposed layer stack. For layer order we use the ratio of a soft and a hard line of the same element: the soft line is absorbed more when the element lies deeper.],
)

== What the data already shows
#figure(image("figures/t1_spectrum.png", width: 100%),
  caption: [Sum spectrum after calibrating on SRM 1412 (26.7 eV/channel). Ca and Cu are strongest, then Ag L and Fe; Au L, Pb L and Ag K are weaker. Mo scatter peaks place the tube as a Mo anode.])
#figure(image("figures/t1_maps.png", width: 100%),
  caption: [Element maps from the same scan. A repeating diamond relief appears in every map. The low/high-energy Ag ratio (right) changes with the depth of the silver and with surface tilt; separating the two is part of the analysis.])

Working hypothesis, to be tested: a Ca ground (chalk or gypsum), Fe (an ochre or a red bole), silver and gold metal leaf, and a Cu pigment (azurite or malachite) on top. The diamond relief could be canvas weave or tooled decoration. Ar K at 2.96 keV comes from air and lies on top of Ag L at 2.98 keV, so the Ag L map needs a fit, not a window.

== Assessment
#verdict(competition: 3, wow: 2, clarity: 2,
  note: [The mentor named the goal (materials and how the painting was made) but there is no scoring rubric, and no ground truth for the layer order.])

*Competition.* Medium. 4 of the 15 teams in the survey declared this task. The data is small, and with AI any team can calibrate, fit lines and name pigments.

*Edge.* Weak. The ideas below are what any team's AI will suggest, and the layer order cannot be checked against a reference, so judges compare plausible stories. What we can prove: the energy calibration and element list against the SRM 1412 certificate, and a fit whose residuals show nothing is left unexplained.
- A layer stack for the fragment, with each layer backed by several lines of its elements and a line-ratio depth argument. This is the mentor's stated goal.
- Depth and relief from soft/hard line ratios, rendered as a rotatable surface. The task author published the relief idea (#doi("10.1016/j.apradiso.2011.11.012", "Trojek 2012")), and his group used Kα/Kβ and Lα/Lβ ratios to tell pigment layers apart in illuminated manuscripts (#doi("10.1016/j.apradiso.2009.09.054", "Trojek et al. 2010")).
- NMF phase maps (#doi("10.1039/C4JA00387J", "Alfeld & Janssens 2015")) and χ² residual maps that show what the model misses.

*Questions for the mentor.*
+ How will results be judged: identified pigments, layer order, map quality or quantification?
+ Tube anode, voltage, filters and geometry. Was SRM 1412 measured with the same optics?
+ Is there a photo of the fragment, and what is the painting (period, panel or canvas)?
+ Is the layer order known (for example from a cross-section), so that results can be checked?
+ Our recording starts at 06:00. Was the data format explained before that?

== Key sources
- Alfeld & Janssens 2015, processing strategies for megapixel XRF: #doi("10.1039/C4JA00387J", "10.1039/C4JA00387J")
- Trojek 2012, relief reconstruction from scanning XRF: #doi("10.1016/j.apradiso.2011.11.012", "10.1016/j.apradiso.2011.11.012")
- Trojek et al. 2010, pigment layers from Kα/Kβ and Lα/Lβ ratios: #doi("10.1016/j.apradiso.2009.09.054", "10.1016/j.apradiso.2009.09.054")
- PyMca, fast per-pixel linear fit: #link("https://github.com/vasole/pymca")[github.com/vasole/pymca]
- Mentor interview: `knowledge-base/tema1_summary.md`. Notes and full paper list: `docs/research/1/`
