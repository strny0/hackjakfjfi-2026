# Hackathon Topic 3: Mentor Briefing Summary

Source: `tema3_ces_upraveno.txt` (cleaned transcript, Czech, ~11 min). Speakers: Stepan Pressl, Assigner (mentor), Teammate.
Timestamps below point to the transcript.

## The problem

- Before something new is built on an old industrial site (brownfield), the site is checked for leftover contamination. Chemical contamination includes asbestos, dioxins and heavy metals (00:54). Radioactive contamination is also common (02:40).
- Typical radioactive sources:
  - **Radium** in concrete and other building materials (02:40).
  - **Power-plant fly ash** pressed into building blocks in the 1970s–80s, which "svítí jak rána" (02:51–03:17).
  - **Sealed radionuclide sources** from industrial gauges, e.g. density gauges on liquid tanks (03:18–03:40).
- Scenario: the old buildings are demolished and only rubble is left. Excavators level and backfill the site, and then something new is built, for example a kindergarten (03:47–04:05).
- Health risk depends on the nuclide: radium → lung cancer, americium → other cancers (04:14–04:22).
- Natural background is everywhere (granite, pitchblende, uranium/thorium decay series). For scale, the mentor measured **~0.07 µSv/h** in the room and said **1 µSv/h** would already be notable (01:17).

## Our goal

A pipeline from measurement data to an on-site AR view (04:22–05:27):

1. **Input:** GPS-tagged field measurements (dose rate + gamma spectra) from the repository (10:29).
2. **Dose-rate map:** Turn the measured points into a map of dose rate (05:08).
3. **Radionuclide maps:** Use the spectra to identify individual radionuclides and map each one separately (05:13).
4. **AR view:** Show the maps back on the site through the camera of a tablet or phone (05:24–05:35).

**Target user:** a non-expert on site, such as an excavator operator or warehouse worker. They should simply see: "where it's red, dig it out" (05:40–06:13).

## What to focus on

- **2D map + GPS is a solved problem.** The mentor said "To umíme, to nepotřebujeme" (07:15). A map handed to the operator can be misread: he turns the wrong way and digs the wrong spot (05:40).
- **The open question is whether AR actually works in practice** for a non-expert (07:15–07:34). A negative result is acceptable if it is tested properly: "možná se ukáže, že to je blbost / že to funguje."
- **Anchoring is the key technical requirement:** "není to jenom mít 3D model, ale mít ten 3D model správně ukotvenej do skutečnejch souřadnic" (08:19–08:26). As the user walks around, the marker must stay on the same physical spot (08:06–08:18).

## Constraints and preferences

| Topic | Mentor's answer | Time |
|---|---|---|
| Device | Tablet preferred (larger screen); phone acceptable | 09:00–09:07 |
| VR headset | No, unsafe on site (user can fall, headset breaks); AR is the way | 09:35 |
| Interface | Web page; a data file loaded into our own system is also acceptable | 08:55, 10:13 |
| Delivery | One device; open via QR code or emailed link | 09:09–09:27 |
| User experience | "Tohle jste tady včera naměřili a já to tady teď vidím v realitě" | 09:20 |
| Anchoring | Camera + GPS | 08:38–08:43 |
| Testing location | NTK indoors works for the model; outdoors is better for GPS | 08:27–08:37 |
| Reference data | In the repository | 10:29 |
| Questions | Discord | 10:33 |

## Suggested implementation

### 1. Data analysis (Python)
- Load the repository data (positions, dose rate, spectra).
- Interpolate dose rate onto a grid (IDW or kriging), then apply colour thresholds relative to background (~0.07 µSv/h) and elevated levels (≥ ~1 µSv/h).
- Identify nuclides from spectral peaks, e.g. Am-241 at 59.5 keV and the radium series via Bi-214 at 609 keV. Make one map layer per nuclide.
- Export GeoJSON (or a similar format), with one layer for dose rate and one for each nuclide.

### 2. AR client
- **Web (matches the "send a link or QR code" requirement):** WebXR, or AR.js / LocAR.js for location-based AR, or 8th Wall / Niantic for better tracking. No install needed.
- **Native (better anchoring):** ARCore Geospatial API (Android) or ARKit location anchors (iOS). These are much more stable than raw GPS, which is only accurate to a few metres.
- **Fallback if GPS jitter is too high:** Calibrate against one known reference point, or a printed marker / QR code placed on site.

### 3. Visualisation
- Semi-transparent coloured ground patches or vertical pins over hotspots.
- A legend with dose-rate units.
- A toggle between dose rate and individual radionuclides.

### 4. Demo / validation
- Walk around NTK (or outdoors) with a tablet and show that the red spot stays fixed in place while you move.
- Possibly let someone unfamiliar with the project try it. That directly tests the mentor's open question.

## Open questions for the mentor (Discord)

- Exact format of the reference data: coordinates, units, spectrum format, calibration.
- Expected nuclides in the dataset and the thresholds to use for "red."
- Whether a web app is a must, or native is fine if it anchors better.
- Judging criteria: how much weight goes to the analysis versus the AR usability test.

## Unclear passages in the transcript

These are marked `[?…?]` / `[nesrozumitelné]` in the transcript. Check them against the recording if they matter: 01:33, 02:22–02:31, 04:22 ("měřičem hustoty", i.e. which instrument the input comes from), 06:41, 06:55–07:10, 10:29.
