# Aviation Microdosimetry
**Autor:** Ing. David John

## Assignment
Develop software for processing and analysing data from the Hawk TEPC detector to monitor cosmic radiation and aviation radiation exposure, in particular:

1. raw data processing and correction
2. GPS and radiation data visualisation
3. dose rate and dose equivalent calculation
4. lineal energy spectrum evaluation
5. automation of data evaluation

## Output
Working software, source code, documentation and graphical results.

-- AI SLOP FOLLOWS --


---

## Motivation

- **Real-world problem:** aircrew are among the most exposed occupational groups. EU law (Euratom Basic Safety Standards) requires that their cosmic-radiation dose be assessed. In the Czech Republic this assessment uses the CARI model, and the codes need validating against in-flight measurements.
- **Who is asking:** the author (Ing. David John, FNSPE CTU) has co-authored work with the Department of Radiation Dosimetry at the Nuclear Physics Institute (NPI CAS). This group has flown Liulin dosimeters on aircraft since 2001 and has compared its own AIRDOS dosimeter with a HAWK TEPC (model FW-AD1) and with CARI-7. The assignment probably comes from this group's in-flight measurement programme (to confirm).
- **Why a TEPC:** a TEPC is the reference instrument for aircraft fields. It measures microdosimetric (lineal energy) spectra, so it can give dose equivalent and mean quality factor directly, including the neutron and high-LET part that silicon detectors miss.
- **Pain removed:** the evaluation is probably done by hand or with one-off scripts and the vendor's software: unpacking files, matching spectra with GPS, correcting, converting to dose, and plotting for each flight (to confirm). The group would get a repeatable, documented pipeline that turns a campaign of flights into dose rates, spectra and maps.
- **Likely users:** the authors' group, for research and publications; possibly students who inherit the instrument; and, further away, input for checking aircrew-dose models (to confirm).
- **Culture fit:** their AIRDOS work is open-source with Python data processing published on GitHub. An open, scriptable and reproducible tool is likely to fit their style (to confirm).

## The most important part of the expected solution

**Core hypothesis:** a correct, automated pipeline from raw Hawk data to physically trustworthy dose rate and dose equivalent rate along the flight track. For each time bin and each flight it outputs: absorbed dose rate D, dose equivalent rate H, mean Q, and a correctly normalised lineal energy spectrum (y·d(y)), together with the GPS position. The numbers matter more than the interface. A pretty dashboard with a wrong calibration or a wrong Q convention would fail with these judges.

**Minimum credible demo**
- One command processes a folder of flights into per-flight summaries (route dose in µSv, mean Q, maximum dose rate) and per-bin CSV output.
- For one flight: a map of the track coloured by dose equivalent rate, a time series of altitude and dose rate, and the y·d(y) spectrum for cruise compared with takeoff and landing.
- A short validation: our numbers against a reference (the vendor's H*(10), their earlier evaluations, or CARI-7) with the difference stated.
- A README that documents every correction and conversion with its assumptions.

**Likely pitfalls**
- Stitching the gain ranges and calibrating lineal energy (proton edge) carelessly. Bumps at the joins or a shifted edge change the dose and Q by 10–30 %.
- Mixing up the conventions: Q(y) from ICRU 40 vs Q(L) from ICRP 60 with y ≈ L; frequency vs dose distributions; normalising per linear bin vs per log bin.
- Treating the dose below the noise threshold carelessly. The low-y region (electrons and muons) carries real dose and needs an explicit extrapolation choice.
- Comparing incompatible quantities: the TEPC measures something close to H*(10), while CARI-7 gives effective dose E. Ignoring the difference looks naive.

## Wow factor candidates

1. **Interactive flight map** with the track coloured by H-dot, plus a linked time slider that shows the spectrum at that moment. This makes their data explorable instead of static plots.
2. **Comparison with CARI-7 along the route:** compute the model dose rate for every GPS point and overlay it with the measurement. CARI-7 is the model they already use and validate.
3. **Dose rate against altitude and geomagnetic cutoff rigidity** across all flights, showing the known physics (altitude and latitude dependence) appearing in their own data. Shows physical understanding, not only software skill.
4. **Spectrum split into components** (electrons and muons, protons, alphas, heavy recoils) by lineal energy region, with the low/high-LET share over the flight. This is the information only a TEPC can give.
5. **Batch evaluation of a whole campaign with one command**, producing a report for each flight (HTML/PDF) and a campaign summary table. Removes their manual evaluation step.
6. **Uncertainty bands** (counting statistics plus calibration) on all dose rates and route doses. Researchers notice when this is missing.

## Questions for the mentors (ask now)

1. **[top]** What do you do with Hawk data today, and what is the most painful or slowest step you want this software to remove?
2. **[top]** Of the five goals (processing, GPS visualisation, dose calculation, spectrum evaluation, automation), which one must work best? Which would you drop if time ran out?
3. **[top]** What does a great solution look like to you? If you could use our tool on Monday, what would you run it on and what would you want to see?
4. **[top]** How will you judge correctness? Is there a reference (vendor H*(10), your own earlier evaluation, CARI-7) we should match, and what deviation is acceptable?
5. **[top]** Which of these would you value most: an interactive dose map, a CARI-7 comparison along the route, a dependence on altitude and cutoff rigidity, campaign-wide batch reports?
6. Who is the end user: you as researchers, students running campaigns, airline or regulatory people? How much expertise can we assume?
7. Is this tool meant for publications (exact, documented methods) or for quick-look monitoring (fast, robust, approximate)?
8. Which dose quantity and convention do you expect as the main result (D, H with ICRU 40 Q(y) or ICRP 60 Q(L), H*(10))?
9. Is comparison with model codes (CARI-7, EPCARD, AVIDOS) in scope, or a bonus?
10. Do you want any link to geophysical context (cutoff rigidity, solar activity, neutron monitors), or is that beyond this task?
11. What would make you reject a solution even if it looks good (e.g. a wrong calibration, no documentation, results that can't be reproduced)?
12. Do you prefer a CLI/library you can script, a GUI, or a web dashboard? Any language or platform constraints for later use?
13. What did previous attempts or existing tools (vendor software, your own scripts) lack?
14. What should the 5-minute final presentation show to convince you: physics results, a live demo, or the architecture?

## Deferred until the data description

Details of the data (format, gain ranges, GPS, calibration files) will come from the organisers later. Only these three would change what we build, not only how we build it:
- Is it one flight or a whole campaign of many flights? This decides how much weight goes on batch automation versus single-flight analysis.
- Is the data raw pulse-height spectra or spectra the vendor software has already processed? This decides whether calibration and corrections are the core of the task or a minor step.
- Is GPS included with timestamps that can be synchronised? Without it, the map-based visualisation and the route comparison with model codes are not possible.

## Sources

- Kákona et al., "AIRDOS — open-source PIN diode airborne dosimeter", JINST 16 T03006 (2021), with D. John as co-author: https://www.ujf.cas.cz/export/sites/ujf/.content/files/CRREAT/Airdos-open-source-pindiode-airborne-dosimeter.pdf
- Ploc et al., public database of Liulin measurements on board aircraft: https://research.chalmers.se/en/publication/191364
- Sihver et al., "Radiation Environment at Aviation Altitudes and in Space" (2015): https://research.chalmers.se/en/publication/219766
- Taylor et al., portable Hawk TEPC for in-flight exposure, Radiat. Prot. Dosim. 99 (2002): https://www.mssl.ucl.ac.uk/cosrad/Website/Publications/rpdp2002991_4435.pdf
- Taylor et al., microdosimetric spectra on commercial flights: https://www.mssl.ucl.ac.uk/cosrad/Website/Publications/gctpaper3_NRE.pdf
- Bianchi et al., proton-edge calibration of a TEPC (2021): https://documentserver.uhasselt.be/handle/1942/33575
- Q(y) vs Q(L) conventions for d(y) spectra: https://arxiv.org/pdf/2509.13158
- EURADOS Report 2012-03, comparison of aircrew dose codes: https://eurados.sckcen.be/sites/eurados/files/uploads/Report-Publications/Reports/2012/EURADOS%20Report%202012-03.pdf
- FAA CARI-7 page (the page returned 403 when fetched; cited from search results): https://www.faa.gov/data_research/research/med_humanfacs/aeromedical/radiobiology/cari7
