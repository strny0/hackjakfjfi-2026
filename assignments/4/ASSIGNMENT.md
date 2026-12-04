# HackFJFI 2026 Task 4

**Show Me the Hotspots!**

**Visualizing results of a gamma-spectrometric survey using augmented reality**

## Long story short

We can't see ionizing radiation, but we can measure and visualize its effects. The goal of this task is to provide a tool for presenting data from a gamma-spectrometric survey using augmented reality.

## Introduction

Our story starts at a brownfield, near the ruins of a once-famous factory where, word has it, radionuclide sources were used abundantly, but all the details are lost in time. Your colleagues spent days surveying the site in detail, mapping a 100 × 100 m area with a portable 2" NaI(Tl) spectrometer. The ambient dose equivalent rate (Ḣ*(10)) and an energy spectrum were recorded for three minutes at each point of a 1 m grid. The dataset is ready, and it's clear that the results are a bit out of the ordinary.

Now you stand there with a representative of the developer, the construction crew foreman and a safety inspector, and they speak with one voice: "Show us the hotspots! Show us where it is safe to work and what's off limits for now!"

Your task is to turn the raw data into an augmented reality visualization that everyone can understand. Anyone with a GPS phone or tablet should be able to walk the site and see where the
measured values are high and which radionuclide causes them. Build it as an **open-source, reusable**
tool that the next survey team can run on their own data.

## What you get

`Dataset.zip` contains:

| File                    | Content                                                                                   |
| :---------------------- | :---------------------------------------------------------------------------------------- |
| `Complete_dose_map.tif` | GeoTIFF, single band: raw H*(10) rate at the grid points, in Sv/h                         |
| `Hackathon_data.csv`    | CSV data                                                                                  |
| `readme.txt`            | Describing the CSV file structure                                                         |

### Data details

- **Coordinates:** `X` and `Y` are easting and northing in metres, **EPSG:3045** (ETRS89 / UTM zone 33N).
  The GeoTIFF uses the same CRS.
- **Units:** `H10` and the GeoTIFF are in **Sv/h** (1 µSv/h = 10⁻⁶ Sv/h). Spectra are counts per channel.
- **Energy calibration:** column `ch_N` (N = 0 … 1023) covers **3N to 3N + 3 keV**. The first channel
  is 0–3 keV, the calibration gives the lower edge, and there is no offset. The spectrum covers 0–3072 keV.
- **Height:** all measurements were taken 1.05 m above the surface.
- **Grid:** the points form a regular grid. Take its spacing from the data, do not hard-code it.
- **Detector:** 2" × 2" NaI(Tl), energy resolution ~7 % FWHM at 662 keV.

## What you build

An open-source toolchain made of two parts that talk to each other through plain files.

The first part analyses the input files and writes its outputs as plain files in well-documented formats (GeoJSON, GeoTIFF, KMZ). A Jupyter notebook with Python code and Markdown comment cells is highly recommended.

The second part shows the data to the user in an AR environment on a GPS-equipped phone or tablet on site.

This split lets a team work in parallel: the physicists work on the spectra while the coders build
the AR side. Agree on the file formats in `results/` early (see [What to submit](#what-to-submit)).

For displaying the results you may use freely available third-party software (for example an
existing AR or GIS app that can show GeoJSON or GeoTIFF layers). A solution that needs **no additional
software** beyond your own (for example a web app running in the phone's browser) is preferred, and
the jury takes this into account in Levels 4 and 5.

## Levels

Solve them in order or in parallel. Each level has a **milestone** you can show and a
**deliverable** we can check. Points add up to 100: **40 for analysis, 30 for AR, 30 for open
source, documentation and re-runability**.

### Analysis (40 pts)

#### Level 0 — Rough overview *(5 pts)*

Load the data and visually inspect the GeoTIFF on a 2D web map, in QGIS or in a tool of your choice,
over an OpenStreetMap or aerial basemap.

- **Milestone:** you have a rough idea of the data to be processed.
- **Deliverable:** `results/rough.png`, a screenshot of the H*(10) raster sitting on the map at the right place.

#### Level 1 — Contour lines *(10 pts)*

Build isolines of the H*(10) rate ("isodoses") at **1, 10 and 100 µSv/h (or any you find suitable)**, for each level that is
present in the data, and state which levels are not reached. Interpolate and smooth if it helps, but
**justify the choice**. Smoothing reduces noise, but it also lowers hot-spot maxima, so a contour
present in the raw data can shrink or disappear after smoothing.

- **Milestone:** a map with the isolines over the raster.
- **Deliverable:** `results/isolines_total.geojson` (polygons, property `level_uSv_h`). KMZ or GeoTIFF are acceptable as well.

#### Level 2 — What's there that should not be? *(10 pts)*

Sum all spectra into a **summary spectrum** for the whole area. Find the photopeaks, define
**energy windows** and decide which radionuclides are present. [InterSpec](https://github.com/sandialabs/InterSpec)
(free, open source) is a good companion here.

Candidates (each one may or may not be present in the data):

| Nuclide | Main gamma lines (keV)            |
| :------ | :-------------------------------- |
| Co-57   | 122.1, 136.5                      |
| Co-60   | 1173.2, 1332.5                    |
| Cs-137  | 661.7                             |
| Ir-192  | 296.0, 308.5, 316.5, 468.1        |

The simulated field includes natural background, so you will also see lines of natural radionuclides such as K-40 and the U-238 and Th-232 decay series. They need not be reported or evaluated.

- **Milestone:** a plot of the summary spectrum with identified peaks labelled.
- **Deliverables:** `results/summary_spectrum.png`, and `results/nuclides.md` with your verdict on the presence of each nuclide and comments on the evaluation approach used.

#### Level 3 — Un-mixing the field *(15 pts)*

For each identified radionuclide, compute the **net count rate** in its photopeak window at every grid
point. Preferably, remove the continuum under the peak (using windows on each side, or your own method) and map
the result.

- **Milestone:** one map per nuclide.
- **Deliverables:** `results/maps/<nuclide>_cps.geojson`, KMZ or GeoTIFF, visualized with levels of your choice.

### Augmented reality (30 pts)

#### Level 4 — Tabletop 3D demonstration *(5 pts)*

Find a way to show the results (GeoTIFF, GeoJSON or KMZ files) overlaid on terrain and an orthophoto in 3D.

- **Milestone:** a lab demonstration.
- **Deliverable:** `results/tabletop.mp4` recording of the tabletop demonstration.

#### Level 5 — AR on the real site *(25 pts)*

Provide a way to show the results on site using AR, with placement and orientation locked to GPS and compass.
The user should be able to walk around the real site and look at the measured data: the GeoTIFF, the contours and the per-radionuclide contours or maps.

You may relocate the data to a more convenient place (see [Demonstration](#demonstration)).

### Open source, documentation and re-runability (30 pts)

The solution should be reusable, preferably enabling us to test it by **running it ourselves on a second, unseen
dataset**.

| Part | Points | What we want |
| --- | --- | --- |
| Open source | 5 | licences as in [Rules](#rules), clean repository (no secrets, no large generated files committed, credits for reused code) |
| Documentation | 10 | A stranger can install and run everything from your README alone; methods for each level explained, with figures |
| Re-runability | 15 | One command runs the whole analysis from a config file; the hidden dataset works without code edits; the AR viewer loads the new results without a rebuild |

Nuclide identification may stay a manual step (e.g. in InterSpec). On the hidden dataset your
pipeline then simply processes the windows of the nuclides listed in the config, and we check the
resulting maps and isolines. Automatic identification is optional.

## What to submit

A public Git repository with:

```text
README.md          install, run, use; methods for each level you solved
LICENSE            MIT for code; CC BY-SA 4.0 for docs and results (see Rules)
AI_USE.md          declaration of AI use (see Rules)
config.*           all dataset-specific settings (input paths, levels, relocation transform)
requirements.txt   or environment.yml / Dockerfile, with pinned versions
results/           deliverables of Levels 0–4 for the provided dataset
demo/              link to the on-site video of Level 5 (see Demonstration)
```

Keep `results/tabletop.mp4` short and small; if it is large, put it online and link it from `demo/` instead.

**Results shall be in the original coordinates**, even if you relocated
the site for the demo. That keeps grading against the ground truth simple.

## How we evaluate

| Part | Points | How we check |
| --- | --- | --- |
| L0 Rough overview | 5 | the raster sits at the right place on the map |
| L1 Contour lines | 10 | overlap (IoU) of your polygons with the ground-truth isolines; justification of smoothing |
| L2 What's there that should not be? | 10 | present/absent verdicts vs truth (a wrong "present" costs as much as a miss); sensible windows and approach |
| L3 Un-mixing the field | 15 | per-nuclide maps vs truth (hot-spot positions, shape); continuum subtraction |
| **Analysis** | **40** | |
| L4 Tabletop 3D demonstration | 5 | results shown in 3D over terrain and orthophoto, in the right place |
| L5 AR on the real site | 25 | placement and orientation locked to GPS and compass and stable while walking; all layers (GeoTIFF, contours, per-nuclide maps) viewable; usability |
| **Augmented reality** | **30** | |
| Open source | 5 | licence, repository hygiene |
| Documentation | 10 | we follow your README and nothing else |
| Re-runability | 15 | hidden dataset: runs, gives correct results, shows up in the AR viewer |
| **Open source, docs, re-runability** | **30** | |
| **Total** | **100** | |

**How we run your code:** we clone your repository onto a clean machine, follow only
your README, point your config at the second dataset and run your pipeline. Then we load the new
results into your AR viewer. The second dataset has the same format and the same candidate list;
the sources, their positions and their activities may differ. Every step that needs a code edit or a
question to your team costs points.

## Demonstration

You may **move the simulated data** to any more convenient place (rigid shift and rotation only,
**no scaling** for on-site use). Put the transform in your config.

- **Level 4, table-top:** show the results live in the presentation room, in 3D over terrain and
  orthophoto. A miniature of the site on a table in AR or a 3D terrain viewer are both fine. Record
  it as `results/tabletop.mp4`.
- **Level 5, on site:** record a walk-through video on site, either at the original site or at a
  relocated one (your choice). Show the phone screen and, ideally, a second camera showing where you
  stand. Link the video from `demo/`.

## Hints

**Physics**

- Natural background in Czechia is typically ~0.05–0.2 µSv/h. Anything at 1 µSv/h or above is well above it.
- NaI(Tl) peaks are broad (FWHM grows roughly with √E). A window of about ±1–1.5 FWHM around the peak is a good start.
- Every gamma line leaves a Compton continuum below its peak. Counts in a low-energy window therefore
  include counts from all higher-energy lines, and you have to subtract them ("stripping") before mapping.
- Co-60 at 1332 keV and K-40 at 1461 keV are only ~130 keV apart, and NaI peaks are wide there.
- Natural lines sit close to candidate lines: Tl-208 (583 keV) and Bi-214 (609 keV) next to Cs-137
  (662 keV); Bi-214 (1120 and 1238 keV) on both sides of Co-60 (1173 keV).
- Counts are Poisson: σ ≈ √N. Low-count windows at single points are noisy, which is a reason to smooth or aggregate, but think about the cost.
- A weak nuclide can hide in the all-area sum. Compare the summed spectrum of the "hot" points with that of the "cold" points.
- Strictly speaking, lines of constant dose *rate* are isolines of H*(10) rate. "Isodose" is used loosely here.

**Geo**

- EPSG:3045 (ETRS89 / UTM zone 33N) is metric UTM. GPS and GeoJSON (RFC 7946) use WGS 84 lon/lat (EPSG:4326). Use `pyproj` / `proj4js`.
- Watch the axis order: EPSG:3045 officially lists northing before easting. In `pyproj`, create
  transformers with `always_xy=True`, so that you always pass (easting, northing) and get (lon, lat) back.
- Useful tools: `numpy`, `pandas`, `rasterio`/GDAL, `scipy.ndimage`, `scikit-image`, `matplotlib` or `shapely`, Leaflet/OpenLayers, QGIS.

**Re-runability**

- Pin dependency versions. A `run.sh`, a `Makefile` or `python -m yourtool --config config.yaml` is enough.
- Before the deadline, have a teammate who did not write the code install and run it from the README
  on a fresh machine or in a clean container.
- Make a fake "second dataset" yourself (e.g. move or remove a hotspot) and check that nothing breaks.

## Rules

- **Data licence:** the provided datasets are released under **CC BY-SA 4.0**.
- **Your licences:** release your **code** under **MIT**. Your
  **results and documentation** are derived from the data, so they must be released under **CC BY-SA 4.0**.
- **AI tools** are allowed, but you must declare **exactly which tools you used, for what and how**,
  in `AI_USE.md`, in line with the Czech Technical University (ČVUT) framework rules for the use of
  artificial intelligence.

## Disclaimer

No animals were harmed during preparation of the dataset. The data are simulated, and the events do not represent a real site or measurement. Any resemblance is purely coincidental.

## Acknowledgements

V rámci přípravy dat bylo použito nástrojů vyvinutých v rámci projektu POSTŘEH.
Projekt „Pozemní a letecké výcvikové středisko pro týmy radiační havarijní připravenosti“ (POSTŘEH) byl podpořen Ministerstvem vnitra z programu Otevřené výzvy v bezpečnostním výzkumu 2023–2029 (OPSEC).

## Declaration of use of artificial intelligence tools

AI tools (ChatGPT, Claude Code) were used for code assistance and text editing.

## Contacts & mentors

| Mentor | E-mail |
| --- | --- |
| Václav Štěpán | <stepavac@cvut.cz> |
| Martin Kaschner | <kaschmar@cvut.cz> |
