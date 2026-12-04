# Show Me The Hotspots!
**Autoři:** Ing. Václav Štěpán, Ph.D.; Ing. Martin Kaschner

## Assignment
Turn raw data from a gamma-spectrometric survey into an augmented reality visualization. Build it as an open-source, reusable tool that the next survey team can run on their own data:

1. visually inspect the GeoTIFF and build isolines of the $\dot{H}^*(10)$ rate at $1$, $10$ and $100\ \mu\text{Sv/h}$
2. sum all spectra into a summary spectrum, find photopeaks and decide which radionuclides are present
3. compute the net count rate in each photopeak window at every grid point (with continuum removal) and map the result
4. show the results overlaid on terrain and an orthophoto in 3D
5. show the results on site using AR, with placement and orientation locked to GPS and compass

-- AI SLOP FOLLOWS --


---

## Motivation

- The authors (Štěpán, Kaschner, CTU FNSPE Department of Dosimetry) belong to a CTU and Charles University group that runs four reference sites in the Czech Republic for UAV gamma-spectrometric surveys. The sites exist to intercompare UAS radiometric systems, data processing methods and software.
- The group already has a Python workflow for analysing ground and UAV scintillation spectra (Monte Carlo response matrices and unfolding, published in Acta Polytechnica, 2026). The physics backend therefore exists. What is probably missing is a simple, shareable path from raw survey data to something a person can look at and act on (to confirm).
- In the Czech Republic, aerial and UAV monitoring is part of the radiation-emergency framework (SÚJB methodology; SÚRO airborne and UAV monitoring). In an emergency or a legacy-site survey (for example the Třebsko uranium anomaly), the people walking the terrain need to know where the 1/10/100 µSv/h zones are around them, not only on a map back at the office (to confirm).
- "The next survey team can run it on their own data" suggests the users are other survey teams, students in training, and possibly the companies the reference sites serve. They need a tool that works without the authors' help (to confirm).
- The pain we would remove: manual GIS work after every flight, the gap between a dose-rate map and the actual terrain, and no in-field view of the hotspots (to confirm).

## The most important part of the expected solution

**Hypothesis:** what matters most is an end-to-end, reusable pipeline that is physically sound: raw survey data in, isolines and per-nuclide net-count maps out, the same products shown in 3D and in AR. The title and steps 4–5 suggest that AR is the showpiece. But these authors are spectrometry and dosimetry experts, so a flashy AR scene built on wrong peaks or naive continuum removal would likely lose their trust. Our bet: get spectrometric correctness right, make the pipeline reproducible, and treat AR as the visible payoff (to confirm).

**Minimum credible demo**
- One command (or notebook) that runs the whole chain on the provided dataset and writes isolines, a summed spectrum with labelled nuclides, and net-count maps per nuclide.
- A 3D web view with those layers on terrain and orthophoto, switchable per nuclide.
- A phone AR view showing the isolines anchored by GPS and compass, either outdoors or relocated to the demo venue, with the placement accuracy shown honestly.
- A README that lets a new team run it on their own data.

**Likely pitfalls**
- Using a gross count rate in a photopeak window without removing the continuum, or ignoring Compton contributions from higher-energy lines (for example Cs-137 at 662 keV sitting on the continuum from K-40 and Tl-208). The net map then just copies the total dose-rate map.
- Too few counts per individual spectrum. Without significance masking or spatial aggregation, net-count maps become noise that looks like hotspots.
- Misattributing nearby peaks at scintillator resolution (Bi-214 at 609 keV vs Cs-137 at 662 keV vs Cs-134 at 605 keV).
- An AR overlay that drifts or points the wrong way because of compass error, with no way to correct it in the field, or an AR stack that only runs on one demo phone.

## Wow factor candidates

1. **Walk outside with a phone and see the isolines on the ground**, coloured by level, with a live "you are in the X µSv/h zone" readout. This is the literal payoff of the assignment and directly useful to people working in the field.
2. **One command from raw survey to a deployable web and AR scene** (`hotspots run survey/ --out site/`). This answers the "next survey team" requirement in a way they can try on the spot.
3. **A web 3D map with nuclide selection**: switch between Cs-137, K-40, U-series and Th-series net maps and the H\*(10) isolines over terrain. It shows anthropogenic and natural contributions separately, which a dose-rate map alone cannot.
4. **Click a point on the map to see its local spectrum**, with fitted peaks and the removed continuum overlaid. Spectroscopists can then audit our analysis directly, which builds trust with these judges.
5. **Validation against their reference sites or HPGe ground truth**: a small table comparing our identified nuclides and relative intensities with the known site values. It speaks to their stated goal of intercomparing processing tools.
6. **An AR alignment aid**: a one-tap heading correction against a visible landmark, plus an on-screen accuracy estimate. It shows we understand the limits of GPS and compass instead of hiding them.

## Questions for the mentors (ask now)

1. **[top]** Who would use this tool first: your own UAV group, other survey teams, emergency responders, or students? What do they do today after a flight?
2. **[top]** Of the five steps, which one must work well for you to call the result a success? Is AR the centrepiece or a bonus?
3. **[top]** What would a disappointing solution look like to you? What naive approach have you seen before that you want us to avoid?
4. **[top]** How and where will the AR be demoed and judged: outdoors at the surveyed site, outdoors near the venue with relocated data, or indoors?
5. **[top]** Which of our wow ideas would you value most: field AR, a one-command pipeline, a nuclide-selectable 3D map, a spectrum-on-click view, or validation against your reference sites?
6. What is your current processing workflow missing? Is it visualization, field use, reusability, or something else?
7. How much spectrometric rigour do you expect for continuum removal: simple windows, SNIP, or full stripping? Would you rather see a simple method done transparently or an advanced one?
8. Is there a known answer for this dataset (nuclides present, where the hotspots are) that you will compare against?
9. What does "reusable" mean to you: a pip-installable package, a CLI, a notebook, a web app? Who maintains it after the hackathon?
10. What placement accuracy in AR would you consider useful in the field: a few metres, sub-metre, or "roughly the right direction"?
11. Which phones or devices does your team actually carry in the field, and must the AR work without mobile data?
12. Do the 1/10/100 µSv/h levels match this dataset, or are they meant as standard emergency thresholds the tool should support?
13. Are there constraints on the stack, such as open-source only, no Unity, no Google Cloud keys, or Python preferred to match your workflow?
14. Could your group use our tool in a real survey, an exercise, or teaching after the hackathon? What would it take?

## Deferred until the data description

The organizers will provide the dataset description later. Only these data questions could change what the solution should be, not just how we build it:
- Is the dataset a real survey (which site?) or synthetic with planted sources? This decides whether we hunt point sources or map diffuse contamination.
- Is the GeoTIFF already final H\*(10) at 1 m, or must we derive it from the spectra? This decides whether step 1 is display only or physics.
- Will a second dataset be available to show reusability on unseen data?

## Sources

- https://ojs.cvut.cz/ojs/index.php/ap/article/view/11511
- https://indico.fjfi.cvut.cz/event/376/contributions/6595/
- https://indico.fjfi.cvut.cz/event/292/contributions/4675
- https://sujb.gov.cz/fileadmin/sujb/docs/dokumenty/metodiky/Letecke_monitorovani_v_ruznych_fazich_radiacni_havarie.pdf
- https://www.suro.cz/files/2021-03/SURO%20introduction.pdf
- https://reference-global.com/article/10.2478/nuka-2026-0002
- https://conferences.iaea.org/event/146/contributions/5143
- https://research.rug.nl/en/publications/footprint-and-height-corrections-for-uav-borne-gamma-ray-spectrom/
- https://www-pub.iaea.org/MTCD/Publications/PDF/te_1363_web/PDF/print%20version.pdf
- https://ar-js-org.github.io/AR.js-Docs/locar.js/part1
- https://developer.android.com/develop/xr/jetpack-xr-sdk/arcore/geospatial
- https://developer.apple.com/forums/thread/767133
