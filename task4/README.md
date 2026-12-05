# Show Me the Hotspots: gamma survey analysis and on-site AR

HackFJFI 2026, Task 4. A Python pipeline turns a gamma-spectrometric survey (1 m grid, H\*(10) rate plus a
1024-channel NaI(Tl) spectrum per point) into dose maps, isolines, nuclide verdicts and per-nuclide count-rate
maps. A browser app (no install, no build step) shows those files over a 3D globe or in AR on a phone, and
guides a person to the hotspots. The two parts only talk through plain files in `results/`, so the viewer
loads new results without a rebuild.

**One-page summary of the results:** [`results/REPORT.md`](results/REPORT.md) (off-limits area, hotspots with nuclide,
dose-vs-spectrum check and depth, detection coverage per nuclide). The pipeline writes it on every run.

![Dose rate over the aerial basemap (Level 0)](results/rough.png)

![Simulator tabletop view with isolines and hotspots](docs/img/sim-real-tabletop.png)

Contents: [Quick start](#quick-start) | [Hidden dataset](#running-on-a-new-dataset) | [Outputs](#outputs) |
[Viewer](#viewing-the-results) | [AR](#ar-on-site) | [Relocation](#relocating-the-site) | [Methods](#methods-per-level) |
[Limits](#known-limits) | [Tests](#tests) | [Layout](#repository-layout) | [Licences](#licences-credits-and-ai-use)

## Quick start

Prerequisites: **Python 3.12 or newer** (developed on 3.14, Windows 11; a fresh clone was also installed, run and tested on Python 3.12.13). Git. Node.js is **not**
needed to run anything. The versions in `requirements.txt` are pinned and were installed and tested on Python 3.14 / Windows. On another OS or
Python version, if `pip` cannot find a pinned wheel, install the same packages without the `==` pin.

Run everything from the `task4/` folder.

```sh
git clone <repository-url>
cd <repository>/task4

python -m venv .venv
# Linux / macOS:
source .venv/bin/activate
# Windows (PowerShell):  .venv\Scripts\Activate.ps1
# Windows (Git Bash):    source .venv/Scripts/activate

pip install -r requirements.txt
```

No `pip install -e .` is needed: `python -m hotspots` works from `task4/`.

On a minimal Linux image (e.g. Docker `python:3.12-slim`) the `rasterio` wheel also needs the system library
libexpat: `apt-get install -y libexpat1`. Desktop Linux, macOS and Windows already have it. Checked in a clean
`python:3.12-slim` container: the run reproduced `results/REPORT.md` byte for byte.

**One command for the provided data** (reads `../assignments/4/Dataset.zip`, writes `results/`, about 7–15 seconds depending on the machine):

```sh
python -m hotspots run --config config.yaml
```

The committed `results/` is the output of this command, so the viewer works without running it. A fresh run
reproduces it: in a fresh clone, only the `generated` timestamp in `manifest.json` changed (line endings aside).
Level 0 downloads aerial tiles (Esri World Imagery) for `rough.png`; offline, the plot is written without a
basemap and the run continues.

## Running on a new dataset

The input must have the same format as the provided one: a CSV with the columns `X`, `Y`, `Z`, `H10`, `ch_0` ... `ch_1023`
(see `readme.txt` inside `assignments/4/Dataset.zip`), given as a zip (the CSV inside it is found automatically), a directory or the CSV
itself. The grid spacing, the extent and the north-up or south-up orientation are read from the data, nothing is hard-coded.
The pipeline needs **no code edit**:

```sh
python -m hotspots run --config config.yaml --input /path/to/Dataset2.zip --out results_hidden
```

- `--input` and `--out` are relative to the current directory and override `input:` and `out_dir:` in the config.
  Alternatively, edit `input:` and `out_dir:` in `config.yaml` (paths there are relative to the config file).
- `--config` selects another config file. `python -m hotspots run --help` lists all options.
- Use `--out results_hidden` for a first test so the committed `results/` is not overwritten.

### Config reference (`config.yaml`)

All keys are optional except `name`, `input` and `out_dir`. Unknown keys are rejected with an error.
The defaults live in `hotspots/config.py`.

| Key | Default | Meaning |
|---|---|---|
| `input`, `out_dir` | none | dataset (zip, directory or CSV) and output folder |
| `isoline_levels_uSv_h` | `[1, 10, 100]` | isoline levels; levels never reached are listed in `results/isolines.md` |
| `isoline_interpolation`, `isoline_fine_step_m` | `log`, 0.25 | L1: bilinear interpolation in log10(H\*(10)) (`log`) or in H\*(10) (`linear`), drawn on this step (m); the other method is written too |
| `nuclides` | Co-57, Co-60, Cs-137, Ir-192 | candidate nuclides and their lines in keV (first line = main line) |
| `force` | none | manual verdict per nuclide, `Co-60: true` or `Ir-192: false`, overrides the automatic verdict |
| `live_time_s`, `fwhm_rel_662`, `fwhm_power` | 180, 0.07, 0.5 | detector: live time, FWHM at 662 keV (relative), FWHM growth with energy |
| `peak_k_sigma`, `side_gap_sigma`, `side_width_sigma` | 2, 1, 2 | photopeak window μ ± k σ, gap and width of the two side bands (in σ) |
| `significance_sigma` | 5.0 | presence: 3×3-summed z in every window of the nuclide at one point |
| `hot_percentile`, `cold_percentile`, `bg_percentile` | 90, 50, 2 | hot and cold sets for the hot-minus-cold spectrum; the cleanest points (lowest H\*(10)) as the natural-background reference |
| `strip_pure_n`, `strip_highpass_m` | 50, 9 | stripping ratios: number of brightest points of the stronger nuclide, median-filter size (m) removing the slow field of far sources |
| `smoothing_sigma_cells` | 1.0 | Gaussian smoothing of the dose map for the L1 smoothing check and hotspot detection (cells) |
| `hotspot_threshold_uSv_h`, `hotspot_min_separation_m`, `off_limits_uSv_h` | 1, 5, 10 | hotspot detection and the "off limits" level shown in the app; `off_limits_uSv_h` must be one of `isoline_levels_uSv_h` |
| `sites`, `default_site` | `original` | AR placement, see [Relocation](#relocating-the-site) |

### Nuclides and manual verdicts (InterSpec)

The pipeline decides present or absent for each candidate in `nuclides:` automatically (Level 2) and then maps
every one of them. Nuclide identification may also stay manual: check the summary spectrum in
[InterSpec](https://github.com/sandialabs/InterSpec) and, if you disagree with the pipeline, set the verdict
in the config. A forced verdict replaces the automatic one in all later steps and is marked "forced" in
`nuclides.md`:

```yaml
nuclides:                 # candidates and their gamma lines [keV]; the first line is the main line
  Co-57: [122.1, 136.5]
  Co-60: [1173.2, 1332.5]
  Cs-137: [661.7]
  Ir-192: [316.5, 468.1, 296.0, 308.5]
force:
  Cs-137: true            # present, whatever the test says
  Ir-192: false           # absent
```

If you list `nuclides:` yourself, it replaces the default list completely. Present nuclides get contours and
hotspot labels, absent ones get an empty contour file (their rasters are still written).

## Outputs

Everything is written to `out_dir` (`results/` by default). `results/manifest.json` is the index the viewer reads.

| File | Format | CRS | Content |
|---|---|---|---|
| `REPORT.md` | Markdown | WGS 84 for positions | one-page summary: off-limits area and uncertainty band, hotspot table, decay projection, nuclide detection coverage, uncertainty budget, links to the detailed files |
| `rough.png` | PNG | Web Mercator axes | L0: H\*(10) raster over an aerial basemap |
| `isolines_total.geojson` | GeoJSON polygons, properties `level_uSv_h`, `area_m2`, `measured_nodes_above`, `interpolation` | WGS 84 lon/lat (RFC 7946) | L1: area at or above each reached level, raw grid with bilinear interpolation in log10(H\*(10)) (config `isoline_interpolation`); levels not reached in the collection's `properties` |
| `isolines_linear.geojson` | same schema | WGS 84 lon/lat | L1 comparison: the same isolines with linear interpolation (`isolines_log.geojson` when the config method is `linear`); app layer "Isolines (linear interp.)", off by default |
| `offlimits_band.geojson` | GeoJSON polygons, property `band` (`inner`/`outer`) | WGS 84 | L1: off-limits line uncertainty at k = 2 (counting statistics + calibration + 1-cell positional erosion/dilation): high-confidence off-limits (k = 2) / possibly off-limits (k = 2) polygons |
| `isolines.md` | Markdown | | L1: levels reached and not reached, why no smoothing (numbers), check of the polygons against the measured points, log versus linear areas |
| `summary_spectrum.png` | PNG | | L2: summary spectrum, hot minus cold spectrum, labelled peaks |
| `nuclides.md`, `nuclides.json` | Markdown, JSON | | L2: verdict per nuclide (z per window, where), stripping ratios, calibration check, method |
| `maps/<nuclide>_cps.tif` | GeoTIFF, float32 | EPSG:3045 | L3: net count rate (cps) in the nuclide's photopeak window(s), per point, unsmoothed |
| `maps/<nuclide>_err.tif` | GeoTIFF, float32 | EPSG:3045 | L3: its 1-sigma error |
| `maps/<nuclide>_cps.geojson` | GeoJSON polygons, properties `level_cps`, `is_detection_limit` | WGS 84 | L3: contours of the 3×3 mean at the Currie detection limit L_D and at every decade above it (empty if absent) |
| `maps/<nuclide>_cps.png`, `maps/nuclide_maps.png` | PNG | | L3: figures of the maps |
| `hotspots.geojson` | GeoJSON points | WGS 84 | detected hotspots: nuclide, peak H\*(10) rate, radius, dose-vs-spectrum consistency flags/ratios, burial-depth estimates |
| `spectra/hotspot_NN_<nuclide>.n42` | ANSI N42.42-2012 XML | | per hotspot: summed hot-cell spectrum (Foreground) and summed cold-cell spectrum (Background) with live times, for InterSpec or other gamma-spectroscopy software (not yet opened in InterSpec by the team) |
| `app/*.png`, `app/dose_grid.json` | PNG, JSON | | layers prepared for the viewer (including `<nuclide>-mdl.png` "not proven clean" Currie L_D hatch layers for present nuclides) |
| `manifest.json` | JSON | EPSG:3045 | grid bounds, layer list, legends, hotspots, relocation sites |

Each GeoTIFF has the grid of the input data and is written north-up. The provided GeoTIFF is stored south-up; the
pipeline handles both orientations. GeoJSON files contain WGS 84 coordinates, as RFC 7946 requires, so they
open directly in QGIS or geojson.io. Results are always in the **original** coordinates, even when the viewer relocates the data.

The tabletop recording is `results/tabletop.mp4` (Level 4, 40 s, recorded from the public site with `tools/record-tabletop.mjs`).

## Viewing the results

The viewer is plain ES modules in `web/`. There is nothing to build. It loads three.js, JSZip and Cesium from the
jsDelivr CDN, so the device needs internet access (ČÚZK and OpenStreetMap tiles are fetched too).
Pick a mode on the start screen: **Simulator** (desktop, walk with WASD, tabletop view with `T`), **AR (phone)**.

### 1. Your own server (recommended for new results)

```sh
python -m hotspots serve --config config.yaml --results results_hidden
```

- Open the printed URL (default `https://<your-LAN-IP>:8443/`, redirects to `/web/`). The console also prints a QR
  code for the phone. Phone and computer must be on the same Wi-Fi.
- HTTPS is the default and **needed for WebXR, GPS and the compass**. The certificate is self-signed (created
  on first start in `task4/.certs/`), so the browser shows a warning: choose "Advanced", then "Proceed".
- `--results DIR` is the folder with `manifest.json` (default: `out_dir` of the config). `--port N` changes
  the port, `--http` serves plain HTTP (fine on the same computer, `http://localhost:8443/web/`).
- Behind a reverse proxy: `--host 127.0.0.1 --http`. Serving from WSL: `--public-host <Windows LAN IP>`.
- Phone attached by USB (no certificate prompt): `adb reverse tcp:8443 tcp:8443`, then open `https://localhost:8443`
  on the phone. More in `docs/dev-loop.md`.

### 2. The public site and "Open zip"

Open https://kam-bagr.jastr.dev/web/ (it shows the results of the provided dataset). To look at **your**
results there without running a server, pack the output folder into a zip with `manifest.json` at the root:

```sh
python -m hotspots pack --out results_hidden
# or choose the output path explicitly:
python -m hotspots pack --out results_hidden --zip results_hidden.zip
```

Then on the start screen open **Advanced**, press **Open zip...** and choose the `.zip` file (manual zipping of
the folder or its contents also works as long as `manifest.json`, `app/` and `maps/` are included). The zip is
read in the browser, nothing is uploaded. REALMAP mode cannot use a zip.

### 3. `?results=` URL parameter

`https://kam-bagr.jastr.dev/web/?results=<URL>` loads a results folder (a URL ending in `/`) or a
`manifest.json` URL directly. The same field is **Advanced > Results > Load**. The server holding the results must
allow cross-origin requests (or be the same origin as the viewer). The default is `../results/`, relative to `web/`.

Automation parameters: `?mode=sim|ar|basic`, `?site=<id>`, `?view=tabletop`, `?nosw` (skip the service worker).

## AR on site

Open the viewer on the phone, choose **AR (phone)**, pick the **Site** (see below) and press **Start AR**.
Allow camera, location and motion. The "AR mode" line on the start screen tells which of two variants is used.

**Android, Chrome: WebXR (recommended).** Needs "Google Play Services for AR" and HTTPS. ARCore tracks the
phone, the app fuses it with GPS and compass:

1. After Start, the overlay appears at once from GPS and the compass. The accuracy pill (top left) shows
   `± m` and the source: `compass`.
2. Walk about 50 m on a path that is not a straight line. The source changes to `walk` and the error shrinks.
3. For the best result, **mark points**: tap **Mark point**, aim the cross at a spot on the ground you can find on
   the map (manhole cover, kerb corner), tap **Mark here**, then tap that spot on the map or a listed known point.
   Two points at least 5 m apart lock the placement (`landmarks`, lock icon). Residuals are in the calibration sheet
   (tap the pill). If the compass is disturbed, wave the phone in a figure 8, away from metal.
4. The layers button toggles dose map, contours, per-nuclide maps, dig pits and labels. The hotspot card guides you to
   the next hotspot (arrow, distance, "Dig here" inside the pit).

"Dig here" appears only when the position error at the hotspot fits inside the pit. Inside the off-limits zone the card
says "Controlled area" instead, and on Android the phone vibrates when you step in. The **Before digging** panel lists
the stay time, a stop rule and the position error at the dig spot. Optional aids in the layers menu, all off by default:

| Layer | What it does |
|---|---|
| Stake-out pegs | numbered orange posts every ~3 m on the off-limits line, so the crew can mark the zone with real stakes |
| Low-dose route | green ground line to the target with the lowest integrated dose; avoids the off-limits zone and shows µSv for the route vs a straight line |
| Map clicks | Geiger-style clicks whose rate follows the **mapped** dose where you stand (from the survey map, not a detector) |
| Voice guidance | speaks hotspot, distance and direction ("Hotspot 2, caesium 137, 10 metres, slightly right") and the dig / off-limits cues |

**Hand-over to the dig crew:** whoever enters the readings creates a session in `/web/plan.html` and hands it to the
excavator crew as a QR code. The crew's phones mark hotspots done or skipped and log readings, and `/web/ops.html`
shows the live status. See `docs/handover.md`.

**iPhone, iPad and older Android: `ar-basic` fallback.** Safari has no WebXR, so the app shows the overlay over
the live camera using GPS and the device compass only, with a manual **Align** (drag to shift and rotate). It is less
stable while walking. Force it on any device with `?mode=basic`.

**Indoor demo, no GPS needed:** `https://kam-bagr.jastr.dev/web/?site=room` (or **Site > Room test (indoor)**).
The whole data area is shrunk to 3 m. Put two tape marks A and B 2 m apart on the floor, then mark them with
**Mark point** and the known points `A` and `B`. Desktop test: `?xrsim=1&site=room`. Table-top miniature for a meeting room: `?site=room&roomsize=1&roomab=0.6` (data area 1 m, marks 0.6 m apart).
Details: `docs/dev-loop.md`.

**Here (my location):** under **Site** choose `Here (my location)` while standing where the data should appear. The app
takes a GPS fix (waits up to 10 s for 15 m or better), centres the data there and lets you set a rotation. **Copy**
gives a `here:` line for `sites:` in `config.yaml`.

Field-test procedure and the anchoring-error measurement: `docs/field-test.md`. The L5 on-site video is linked from `demo/README.md`.

## Relocating the site

The viewer places the data by the transform of the chosen **site** from the `sites:` block of the config
(it is copied into `manifest.json`). A site is a rigid shift plus rotation: `lat`, `lon` (where the **centre** of
the data area goes) and `rotation_deg` (clockwise). There is **no scaling**. An empty entry, `original: {}`,
means the real position. Results files are never changed by this, they stay in EPSG:3045.

```yaml
sites:
  original: {}
  ntk: {lat: 50.1038874, lon: 14.3889236, rotation_deg: -90.9}   # hotspot peaks moved next to NTK, Dejvice (rigid, ≤ 2.4 m off the chosen points)
  here: {lat: 50.1, lon: 14.4, rotation_deg: 30}           # example; the app's "Here" site writes this line
default_site: original
```

A site can list `calibration_points` (known landmarks with lat, lon and a label) that appear as buttons
when you mark points in AR; see the `ntk` entry in `config.yaml`. `config.ntk.yaml` is a second config for a
synthetic dataset placed near NTK (`python -m hotspots synth --config config.ntk.yaml` builds it,
`python -m hotspots run --config config.ntk.yaml` analyses it).

**Dejvice field-test dataset.** The `ntk` site moves the real Letná results rigidly (rotation −90.9°) so their three
hotspot peaks land 1.7–2.4 m from three marked points west of NTK (50°06'13.6"N 14°23'21.1"E; 50.1038882, 14.3889575;
50.103978, 14.389207). For exact placement, `config.dejvice.yaml` builds a synthetic survey with the Letná hotspots'
peaks on those points (Cs-137 #3 → point 1, Co-60 #1 → point 2, Cs-137 #2 → point 3; peaks 49.5 / 9.9 / 9.5 µSv/h,
each within 0.5 m of its point):

```bash
.venv/bin/python -m hotspots synth --config config.dejvice.yaml
.venv/bin/python -m hotspots run   --config config.dejvice.yaml
.venv/bin/python -m hotspots serve --config config.dejvice.yaml --results results_dejvice   # pick site "ntk"
```

## Methods per level

Full text with all statistics: `results/isolines.md` (L1) and `results/nuclides.md` (L2). The code is in `hotspots/`.

### L0. Rough overview (`l0_overview.py`)

The CSV is gridded and drawn as a log-scale H\*(10) raster over the Esri World Imagery basemap in Web Mercator
(`results/rough.png`, top of this page). The grid spacing is the median step of the coordinates. The source data
are EPSG:3045 easting and northing, transformed with `pyproj` (`always_xy=True`).

### L1. Isolines (`l1_isolines.py`)

Levels 1, 10 and 100 µSv/h (config). **No smoothing:** a point source seen from the 1.05 m detector height falls to
22 % of its peak 2 m away (1/r²), so a hotspot is only a few grid points wide; Gaussian smoothing of 1 cell lowers the
maximum of this dataset from 49.6 to 28.8 µSv/h, which would make the closed zone smaller, the wrong direction for a
safety map. The raw grid is **bilinearly interpolated** onto a 0.25 m step and thresholded at the level; bilinear
interpolation passes through the measured values and never overshoots them, so no hotspot is lowered or invented.
By default the interpolation is done in **log10(H\*(10))**, because dose falls off steeply around a source: between
0.5 and 1.5 µSv/h the 1 µSv/h line sits 63 % of the way from the 0.5 µSv/h point (ln 2 / ln 3) instead of 50 %
(linear). `isoline_interpolation: linear` switches the submitted file; the other method is always written as a
comparison file (areas 1311.9 / 23.3 m² log, 1313.6 / 24.2 m² linear for 1 / 10 µSv/h). Every measured point above a
level lies inside its polygon, and every polygon contains a measured point above the level (`isolines.md`). The 1 and
10 µSv/h levels are reached, **100 µSv/h is not reached** (maximum 49.6 µSv/h).

### L2. Which nuclides are present (`l2_nuclides.py`, `windows.py`)

The same method as the notebook [`../task4-manual-levels1-3/task4_analysis.ipynb`](../task4-manual-levels1-3/task4_analysis.ipynb),
which derives every step on the data; the app reproduces its results exactly.

1. All spectra are summed into the summary spectrum and the mean of the hot points (H\*(10) ≥ 90th percentile)
   minus the cold points (≤ median) is formed (`summary_spectrum.png`); natural lines cancel in the difference. Peaks are
   found with a zero-area Gaussian filter and labelled after the verdict.
2. **Windows:** μ ± 2σ with σ = FWHM / 2.355 and FWHM = 7 % · 662 keV · √(E / 662 keV); lines whose windows overlap share
   one (Ir-192 296/308/316, Co-57 122/136). A Gaussian fit of the Cs-137 peak checks it: centroid 667.1 keV (gain 0.8 %
   off the readme, the windows still keep 94.6 % of the peak), FWHM 6.7 %. **Net counts** = window minus a linear
   continuum from two side bands; every count in this dataset is a multiple of 6, so variances are 6 N.
3. A window test on hot minus cold alone is fooled by the curved Cs-137 continuum (Compton edge at 477 keV, scattered
   photons below 200 keV), so the verdict is spatial: per point, the natural background in each window is removed with
   the median of the cleanest 2 % of points (its own error is carried as a correlated offset), and nuclides already
   found are **stripped** from the highest energy down. The stripping ratio is the least-squares ratio of the fast
   spatial parts (value minus a 9 m median) over the 50 brightest points of the stronger nuclide, so the slow field of
   far sources does not enter it.
4. **Present** = 3×3-summed significance above 5 in *every* window of the nuclide at the same point (the Bonferroni limit
   for 10 201 points is 4.4).
5. Verdict on the provided data: **Cs-137 (z = 1006) and Co-60 (z = 22, both lines) present, Co-57 (3.1) and Ir-192
   (2.5) absent**. Small rings of residual stay around the Cs-137 sources in the Ir-192 window (one constant ratio cannot
   follow the scattered fraction changing with distance); the 468 keV window is negative there, which is why every
   window must agree.
6. Every hotspot is checked for dose-vs-spectrum consistency (H\*(10) per total count rate against the site median).
   **Hotspot #1 (49.6 µSv/h) fails it:** the spectrometer sees only ~712 cps there, 116× the site's dose-per-count
   ratio, and only a weak Co-60 excess (~9 cps net). It is reported as "H\*(10) anomaly, not confirmed by spectrum",
   kept off-limits as the conservative choice, and should be checked with a handheld dosimeter before digging.

![Summary spectrum](results/summary_spectrum.png)

### L3. Net count-rate maps (`l3_unmix.py`)

For every candidate, at every grid point: the stripped, background-corrected net counts of L2, summed over the
nuclide's windows (Co-60: 1173 + 1332 keV), divided by the live time (`<nuclide>_cps.tif`, unsmoothed) with the
propagated error (`<nuclide>_err.tif`). Contours are drawn on the 3×3 mean (noise ÷ 3; the strongest maxima drop by
2 % for Cs-137 and 11 % for Co-60) at the Currie detection limit L_D = (k² q + 2 k σ₀) / T, k = 1.645, σ₀ = median net
error of the background-reference points (2.4 cps for Cs-137, 1.6 cps for Co-60), and at every decade above it, only
for present nuclides. Absent nuclides still get their rasters, so the residual can be inspected.

| Cs-137 (present) | Co-60 (present) |
|---|---|
| ![Cs-137](results/maps/Cs-137_cps.png) | ![Co-60](results/maps/Co-60_cps.png) |

Hotspots (`hotspots.geojson`) are local maxima of the smoothed H\*(10) of at least 1 µSv/h, at least 5 m apart, each tagged with the
dominant nuclide of the L3 maps. For a compact buried source the pipeline also estimates the burial depth from the shape of the
photopeak profile (`depth_m` with a 68 % interval); surface-like or extended sources get no depth. Method and validation:
`docs/depth-estimation.md`.

### L4. Tabletop 3D

The **Simulator** mode shows the layers on a 3D globe over the ČÚZK orthophoto (Czechia) or OpenStreetMap, or over Google
Photorealistic 3D Tiles if you enter a Google Maps API key under **Advanced**. Press `T` (or **Tabletop view**) for
the orbiting overview shown at the top. The recording is [`results/tabletop.mp4`](results/tabletop.mp4): dose map and isolines, then the Co-60 and Cs-137 maps, over Google Photorealistic 3D Tiles at the original position.

### L5. AR on the real site

WebXR (ARCore) tracking fused with GPS and compass: the compass gives a first heading, walking refines it, marked landmarks give the
final fit with an error estimate. The dose map is drawn on the ground (`web/js/overlay.js`), with contours, per-nuclide
layers and dig pits at the hotspots. Method and planned field-test protocol: `docs/specs/2026-12-04-hotspots-ar-design.md`,
and `docs/field-test.md` (field measurements pending; AR errors are assumed, see REPORT uncertainty budget). Video: `demo/README.md`.

## Known limits

- **Hidden dataset:** the grid spacing and extent come from the data, but the candidate list and the physics (NaI 2" x 2", 3 keV
  channels, 180 s) are assumed to be as in the brief. Weak sources close to a strong one are the hardest case; the verdict is
  then a decision at the 5 σ threshold, and `force:` is the manual way out.
- **Smoothed maps are lower than raw maxima** (see L1). Per-nuclide maps are in cps, not Bq: there is no efficiency calibration.
- **GPS is ± 3 to 5 m** in the open and worse near buildings, the phone compass is off by about 10°. The overlay
  is only as good as the calibration: mark at least two landmarks.
- **iOS has no WebXR**; the camera fallback drifts more while walking.
- WebXR needs Chrome on Android with Google Play Services for AR, and HTTPS.
- The viewer needs internet (CDN libraries, map tiles). The public site is a single small server.
- The self-signed certificate must be accepted by hand on every new device.
- The REALMAP walkthrough (`web/realmap.html`) needs a trained splat that is **not** in this repository (see `docs/REALMAP.md`); the option is hidden without it.
- The Level 5 on-site video is linked from `demo/README.md` **[TODO: pending recording]**.

## Tests

```sh
python -m pytest -q                      # Python tests, need only requirements.txt (about 15 s)
node --test web/js/test/*.test.mjs       # optional: viewer logic tests, need Node.js 20+
```

## Repository layout

```text
task4/
  config.yaml, config.ntk.yaml, config.dejvice.yaml   dataset-specific settings (input, levels, nuclides, sites)
  requirements.txt, pyproject.toml
  hotspots/                      pipeline and server: io, l0_overview, l1_isolines, windows, l2_nuclides, l3_unmix,
                                 hotspot_detect, export_app, synth (synthetic datasets), server, certs, __main__ (CLI)
  web/                           the viewer: index.html, css/, js/ (simulator, ar-webxr, ar-basic, calib, overlay, ...), sw.js
  results/                       outputs for the provided dataset (see Outputs)
  tests/                         pytest suite
  demo/                          link to the L5 video
  docs/                          dev-loop, field-test, REALMAP, design spec, img/ (figures for this README)
  deploy/, tools/                public-server deployment files, log replay tool
  realmap/                       optional splat pipeline (not needed to run)
CREDITS.md                       third-party software and data
```

The repository root also holds other material (see `../README.md`).

## Licences, credits and AI use

- **Code:** MIT, see `../LICENSE`.
- **Documentation and results** (this README, `docs/`, `results/`): CC BY-SA 4.0, derived from the CC BY-SA 4.0 dataset,
  see `../LICENSE-docs-results.md`.
- **Third-party libraries and data**, including the Esri, ČÚZK, OpenStreetMap, Cesium and Google attributions: [CREDITS.md](CREDITS.md).
- REALMAP imagery (CC BY-NC 4.0) is used only by the optional walkthrough: [LICENSE-DATA.md](LICENSE-DATA.md).
- **Use of AI tools:** [../AI_USE.md](../AI_USE.md).
