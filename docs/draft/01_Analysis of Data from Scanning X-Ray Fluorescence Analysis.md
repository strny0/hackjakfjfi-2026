# Analysis of Data from Scanning X-Ray Fluorescence Analysis
**Autor:** prof. Ing. Tomáš Trojek, Ph.D.

## Assignment
An unknown sample was measured with a scanning X-ray fluorescence instrument. Get as much information about this object as possible from the measured data, in particular:

1. which chemical elements are present
2. how the individual elements are distributed across the area

---

## Laboratory XRF for Surface Scanning
**Example:** Analysis of a painting

* **Photograph:** *(obrázek malby dvou ryb)*
* **Distribution of titanium in the painting:** titanium is present here as titanium white *(tepelná mapa / distribuce prvku od Min. po Max.)*

-- AI SLOP FOLLOWS --

---

## Motivation

- The author's department has used XRF for decades to study Czech cultural heritage: frescoes, panel paintings, manuscripts, metalwork, and glass beads. Some of this work was done with the National Gallery Prague, for example on 14th–15th century Bohemian panel paintings.
- Scanning (macro) XRF produces thousands of spectra per object. Turning them into a reliable element list and clean element maps is slow, expert-only work. Each map needs peak identification, overlap handling, and artifact rejection.
- The draft's example (a painting, with titanium white mapped via Ti) shows the intended use: see which materials are where, without taking a sample from the object.
- The likely end users are the authors' lab and the conservators and art historians they work with. They need answers such as "which pigments, where, any later overpainting or retouching" (to confirm).
- The pain removed is probably the manual, per-element workflow in generic tools (PyMca, vendor software), which needs an XRF expert at the keyboard (to confirm).
- The phrase "unknown sample" suggests the authors know the true answer and want to see how far a team can get from the data alone (to confirm).
- The author has also published on depth profiling of paint layers (Kα/Kβ and Lα/Lβ ratios, confocal XRF). Layer information may be part of "as much information as possible" (to confirm).

## The most important part of the expected solution

**Core hypothesis:** a correct, defensible element list plus clean per-element maps, produced from the measured spectra in a mostly automatic way. "Correct" means:
- no artifact reported as an element (escape, sum, or scatter peaks, or peaks from the instrument itself);
- overlapping lines resolved by fitting, not by simple energy windows;
- every claimed element backed by evidence in the spectrum.

Interpretation (materials, pigments, layers) is probably the second layer of value. It only counts if the first layer is right.

**Minimum credible demo**
- An element list with a confidence level for each element and a spectrum plot showing the fitted lines that justify it.
- Maps for every detected element, normalized and on a common color scale, overlaid on or next to a photo of the object if one exists.
- A short interpretation: which elements occur together, what material or pigment that suggests, and what stands out spatially.
- A script or notebook that reproduces the maps from the raw data.

**Likely pitfalls**
- Simple energy-window maps where lines overlap give wrong maps. Examples: Pb Lα vs As Kα (about 10.5 keV), Pb Mα vs S Kα, Ba Lα vs Ti Kα. A naive pipeline "finds" arsenic wherever lead is.
- Escape peaks, sum peaks, X-ray tube scatter (Rayleigh/Compton), Ar from air, and system peaks (e.g. Fe, Cu, Ni from instrument parts) can all be mistaken for sample elements.
- An element that is missing from a map is not necessarily absent. A covering layer (e.g. lead white) can absorb it, and surface height changes alter the measured intensity regardless of composition.
- Raw count maps are not concentrations. Claiming quantitative results without matrix correction would undermine credibility with radiation physicists.

## Wow factor candidates

1. **Interactive viewer:** click any pixel or draw a region and see its spectrum with labeled fitted lines, next to the element maps. This matches how XRF experts actually check results, and conservators could use it too.
2. **Evidence-based auto-identification:** every element comes with a confidence score, and every rejected peak is labeled as escape, sum, scatter, or system peak. This shows the domain traps were handled, which these examiners will check first.
3. **"Materials, not elements" maps:** NMF or clustering on the spectra, plus pigment hypotheses from element co-occurrence (e.g. Pb + Cr suggests chrome yellow; Ti suggests 20th-century titanium white). This answers the question conservators actually ask.
4. **Depth/layer hints:** maps of Kα/Kβ or Lα/Lβ ratios that flag where an element lies under another layer. This connects directly to the author's own depth-profiling research.
5. **Validation against known truth:** a simulated spectral cube with known composition (built with xraylib) that the pipeline must recover, or a cross-check against a PyMca fit on one region. This proves the result is correct, not just colorful.
6. **One-click report:** an auto-generated HTML/PDF with the element list, maps, RGB element overlays, and interpretation. This makes the result useful to non-physicists right away.

## Questions for the mentors (ask now)

1. **[top]** Who should use the result in practice: your lab, conservators, students? What do they do today with this kind of data, and where does it hurt most?
2. **[top]** What would a great solution look like to you? What would make you say "I want to use this in the lab"?
3. **[top]** Does the "unknown sample" have a known true answer that you will compare our results against?
4. **[top]** How far does "as much information as possible" go? Only elements and maps, or also materials or pigments, layer order, dating hints, or hidden features?
5. **[top]** What is a typical mistake you would expect a team to make? What would make you distrust a result immediately?
6. Do you prefer a careful analysis of this one object or a reusable tool that works on future scans?
7. Is using existing fitting tools (PyMca, PyXRF) fine, or do you want to see our own processing?
8. Are qualitative maps enough, or do you expect any quantitative or semi-quantitative statements?
9. What existing tools or workflows do you use now, and what is missing or annoying in them?
10. How will the final demo work: slides, live demo, written report? How much time do we get?
11. Which of these would you value most: an interactive viewer, auto-identification with confidence, material/pigment maps, depth hints, or validation against known truth?
12. Is depth or layer information (e.g. Kα/Kβ ratios) a realistic goal with this data, or a distraction?
13. Would interpretation for conservators (pigments, overpainting, dating) count, or is the focus purely physical?
14. What would count as a failed solution, even if it looks polished?

## Deferred until the data description

Data details (format, calibration, instrument settings) are expected later from the organizers. Only these three data questions would change the expected solution itself:
- Do we get raw per-pixel spectra or only processed maps? This decides whether spectral fitting is in scope at all.
- Will there be a photo of the object or reference measurements of known materials? This decides whether interpretation and validation are possible.
- Is it one scan of one object, or several scans and objects? This decides whether to build a one-off analysis or a general tool.

## Sources

- https://katalog.lib.cas.cz/KNAV/EdsRecord/edsair,edsair.doi...........57550402ebc0285669e23b499fdc34df (Musílek, Trojek, Čechák: XRF of Czech heritage)
- https://katalog.lib.cas.cz/KNAV/EdsRecord/edsair,edsair.doi...........ede152dbbfdc4a55e1d091b9922733cb (XRF of Czech fine and applied art)
- https://katalog.lib.cas.cz/KNAV/EdsRecord/edsair,edsair.doi...........ed95318524329b25f573681d1ca86382 (portable confocal XRF for paintings, National Gallery Prague)
- https://vufind.lboro.ac.uk/PrimoRecord/cdi_proquest_miscellaneous_1825481890 (Trojek & Trojková 2015: macro-XRF and depth profiling of paintings)
- https://acta.imeko.org/index.php/acta-imeko/article/view/IMEKO-ACTA-07%20%282018%29-03-03/2286 (Kα/Kβ and Lα/Lβ ratios for depth)
- https://pubs.rsc.org/en/Content/ArticleLanding/2013/JA/C3JA30341A (mobile macro-XRF scanner for paintings)
- https://par.nsf.gov/servlets/purl/10443687 (NMF/PCA/clustering on MA-XRF data cubes)
- https://www-pub.iaea.org/MTCD/publications/PDF/TCS-51/html/topics/216.html (escape and sum peaks)
- https://github.com/NSLS-II/PyXRF and https://sourceforge.net/p/pymca/mailman/message/36761177 (existing fitting tools)
