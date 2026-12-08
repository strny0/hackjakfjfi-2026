# Show Me the Hotspots: gamma survey analysis and on-site AR

> **Note (2026-12-08):** the hosted instance (kam-bagr.jastr.dev) and the file share (cloud.jastr.dev) were shut down after the hackathon. Crossed-out links below no longer work; run the app locally instead.

HackFJFI 2026, Task 4. A Python pipeline turns a gamma-spectrometric survey (1 m grid, H\*(10) rate plus a
1024-channel NaI(Tl) spectrum per point) into dose maps, isolines, nuclide verdicts and per-nuclide count-rate
maps. A browser app (no install, no build step) shows those files over a 3D globe or in AR on a phone, and
guides a person to the hotspots. The two parts only talk through plain files in `results/`, so the viewer
loads new results without a rebuild.

**One-page summary of the results:** [`results/REPORT.md`](results/REPORT.md) (off-limits area, hotspots with nuclide,
dose-vs-spectrum check and depth, detection coverage per nuclide). The pipeline writes it on every run.

![Dose rate over the aerial basemap (Level 0)](results/rough.png)

![Simulator tabletop view with isolines and hotspots](docs/img/sim-real-tabletop.png)

Contents: [Layout](#layout) | [Quick start](#quick-start) | [Hidden dataset](#running-on-a-new-dataset) | [Outputs](#outputs) |
[Viewer](#viewing-the-results) | [AR](#ar-on-site) | [Relocation](#relocating-the-site) | [Methods](#methods-per-level) |
[Limits](#known-limits) | [Tests](#tests) | [File tree](#repository-layout) | [Licences](#licences-credits-and-ai-use)

## Layout

| Part | Where | What |
|---|---|---|
| Business logic | [`hotspots/analysis/`](hotspots/analysis/), [`hotspots/io/`](hotspots/io/), [`hotspots/report/`](hotspots/report/) | the analysis levels, the input and output formats, the report and the deliverables zip; pure Python, no web framework |
| Backend | [`hotspots/server/`](hotspots/server/) | the FastAPI server (`python -m hotspots serve`); it depends on the business logic only, never the other way round (checked by `tests/test_layering.py`) |
| Frontend | [`web/`](web/) | the browser app, no build step; `web/js/core/` is pure (no DOM, no three.js) and runs under node (checked by `web/js/test/core-purity.test.mjs`) |
| Notebooks | [`notebooks/`](notebooks/) | `pipeline.ipynb` runs the pipeline step by step on the public API; `manual_levels1-3.ipynb` recomputes Levels 0 to 3 by hand as an independent check |
| Examples | [`examples/`](examples/) | one small script per action: full run, isolines, nuclide verdicts, deliverables zip, the HTTP API, the `web/js/core` maths under node |

The public API is listed in the docstring of each package's `__init__.py`. `hotspots/config.py` loads `config.yaml`,
`hotspots/pipeline.py` chains the levels, and `hotspots/__main__.py` is the command line.

Other directories:

- `tests/`: the pytest suite.
- `tools/`: node scripts that replay a session log and record the tabletop video.
- `deploy/`: files for the public server.
- `docs/`: dev loop, field test, hand-over, depth estimation, splat view and the figures of this README.
- `data/`: not in git; a run extracts the dataset zip here, and `python -m hotspots synth` writes synthetic surveys here.
- `results/`: the pipeline's output for the provided dataset (see [Outputs](#outputs)).
- `splats/`: scripts that export, tile and publish the splat scenes of the 3D view (no data, not needed to run).
- `demo/`: the link to the Level 5 video.

Run a notebook headless in a clean clone, from `task4/` (on Windows use `.venv\Scripts\python`):

```sh
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt -r notebooks/requirements.txt
.venv/bin/python notebooks/run_notebook.py notebooks/pipeline.ipynb   # saves the outputs into the notebook
```

The notebooks put `task4/` on the import path themselves, so `pip install -e .` is not needed (it also works).

## Quick start

Prerequisites: **Python 3.12 or newer** (developed on 3.14, Windows 11; a fresh clone was also installed, run and tested on Python 3.12.13). Git. Node.js is **not**
needed to run anything. The versions in `requirements.txt` are pinned and were installed and tested on Python 3.14 / Windows. On another OS or
Python version, if `pip` cannot find a pinned wheel, install the same packages without the `==` pin.

Run everything from the `task4/` folder.

```sh
git clone <repository-url>
cd <repository>/task4

# Linux / macOS:
python3 -m venv .venv
source .venv/bin/activate
# Windows:               python -m venv .venv, then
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
reproduces it: `REPORT.md` is identical; other files may differ in the last float digits and in PNG encoding on another OS or Python version.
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
| `nuclides` | Co-57, Co-60, Cs-137, Ir-192 | candidate nuclides and their lines in keV (first line = main line) |
| `force` | none | manual verdict per nuclide, `Co-60: true` or `Ir-192: false`, overrides the automatic verdict |
| `live_time_s`, `fwhm_rel_662`, `fwhm_power` | 180, 0.07, 0.5 | detector: live time, FWHM at 662 keV (relative), FWHM growth with energy |
| `window_k`, `significance_sigma` | 1.25, 5.0 | peak window half-width in FWHM, detection threshold |
| `smoothing_sigma_cells`, `l3_smoothing_sigma_cells` | 1.0 | Gaussian smoothing of the dose map and of the nuclide maps (cells) |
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
| `REPORT.md` | Markdown | WGS 84 for positions | one-page summary: off-limits area and uncertainty band, hotspot table, decay projection, nuclide detection coverage, injection-recovery detection power, uncertainty budget, links to the detailed files |
| `rough.png` | PNG | Web Mercator axes | L0: H\*(10) raster over an aerial basemap |
| `dose_smoothed.tif` | GeoTIFF, float32 | EPSG:3045 | smoothed H\*(10) rate in Sv/h (same unit as the input) |
| `isolines_total.geojson` | GeoJSON polygons, properties `level_uSv_h`, `interpolation` | WGS 84 lon/lat (RFC 7946) | L1: area at or above each reached level, from the raw grid, log-interpolated crossings (config `isoline_interpolation`) |
| `isolines_linear.geojson` | same schema | WGS 84 lon/lat | L1 comparison: the same isolines with linear interpolation (`isolines_log.geojson` when the config method is `linear`); app layer "Isolines (linear interp.)", off by default |
| `offlimits_band.geojson` | GeoJSON polygons, property `band` (`inner`/`outer`) | WGS 84 | L1: off-limits line uncertainty at k = 2 (counting statistics + calibration + 1-cell positional erosion/dilation): high-confidence off-limits (k = 2) / possibly off-limits (k = 2) polygons |
| `isolines.md` | Markdown | | L1: levels reached and not reached, raw versus smoothed areas, smoothing justification |
| `summary_spectrum.png` | PNG | | L2: summary spectrum, hot minus cold spectrum, labelled peaks |
| `nuclides.md`, `nuclides.json` | Markdown, JSON | | L2: verdict per nuclide, windows, statistics, method |
| `maps/<nuclide>_cps.tif` | GeoTIFF, float32 | EPSG:3045 | L3: smoothed net count rate (cps) in the photopeak window |
| `maps/<nuclide>_cps_raw.tif` | GeoTIFF, float32 | EPSG:3045 | L3: same, unsmoothed |
| `maps/<nuclide>_err.tif` | GeoTIFF, float32 | EPSG:3045 | L3: 1-sigma error of the smoothed map |
| `maps/<nuclide>_cps.geojson` | GeoJSON polygons | WGS 84 | L3: contours at 10, 25, 50, 75 % of the maximum (empty if absent) |
| `maps/<nuclide>_cps.png` | PNG | | L3: figure of the map |
| `maps/excess_100_150_kev_cps.tif` | GeoTIFF, float32 | EPSG:3045 | L2 check: cold-subtracted 100–150 keV count-rate excess (scattered photons), see `nuclides.md` |
| `hotspots.geojson` | GeoJSON points | WGS 84 | detected hotspots: nuclide, peak H\*(10) rate, radius, dose-vs-spectrum consistency flags/ratios, burial-depth estimates |
| `spectra/hotspot_NN_<nuclide>.n42` | ANSI N42.42-2012 XML | | per hotspot: summed hot-cell spectrum (Foreground) and summed cold-cell spectrum (Background) with live times, for InterSpec or other gamma-spectroscopy software (not yet opened in InterSpec by the team) |
| `app/*.png`, `app/dose_grid.json` | PNG, JSON | | layers prepared for the viewer (including `<nuclide>-mdl.png` "not proven clean" Currie L_D hatch layers for present nuclides) |
| `manifest.json` | JSON | EPSG:3045 | grid bounds, layer list, legends, hotspots, relocation sites |

Each GeoTIFF has the grid of the input data and is written north-up. The provided GeoTIFF is stored south-up; the
pipeline handles both orientations. GeoJSON files contain WGS 84 coordinates, as RFC 7946 requires, so they
open directly in QGIS or geojson.io. Results are always in the **original** coordinates, even when the viewer relocates the data.

The tabletop recording is `results/tabletop.mp4` (Level 4, 90 s: Google 3D tabletop at the original site and the NTK splat scan, recorded from the public site in a headless browser, then the splat as an AR miniature recorded on a phone).

## Viewing the results

The viewer is plain ES modules in `web/`. There is nothing to build. It loads three.js, JSZip and Cesium from the
jsDelivr CDN, so the device needs internet access (ČÚZK and OpenStreetMap tiles are fetched too).
The start screen opens AR on the default site, NTK (`?site=ntk`; other cards: **Freeroam AR**, **Indoor test**; `?site=fjfi` for the FJFI statue). The **Simulator**
(desktop, walk with WASD, tabletop view with `T`) is `?mode=sim` or under **Developer options** (`?dev=1`).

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

Open ~~https://kam-bagr.jastr.dev/web/~~ (it shows the results of the provided dataset). To look at **your**
results there without running a server, pack the output folder into a zip with `manifest.json` at the root:

```sh
python -m hotspots pack --out results_hidden
# or choose the output path explicitly:
python -m hotspots pack --out results_hidden --zip results_hidden.zip
```

Then open the start screen with `?dev=1`, under **Developer options** press **Open zip…** and choose the `.zip` file (manual zipping of
the folder or its contents also works as long as `manifest.json`, `app/` and `maps/` are included). The zip is
read in the browser, nothing is uploaded.

### 3. `?results=` URL parameter

~~`https://kam-bagr.jastr.dev/web/?results=<URL>`~~ (or `http://localhost:8000/web/?results=<URL>` locally) loads a results folder (a URL ending in `/`) or a
`manifest.json` URL directly. The same field is **Developer options > Results > Load** (`?dev=1`). The server holding the results must
allow cross-origin requests (or be the same origin as the viewer). The default is `../results/`, relative to `web/`.

Automation parameters: `?mode=sim|ar|basic`, `?site=<id>`, `?view=tabletop`, `?nosw` (skip the service worker).

### 4. Uploaded sites (site management)

A server can turn uploaded files into a new site and serve it. The **Site management** page
(`/web/manage.html`) uses this API. Anyone can create a site without a token (see the limits below); the optional
admin token, set on the server, lets you delete or manage any site and list all of them:

```sh
HOTSPOTS_ADMIN_TOKEN=<secret> python -m hotspots serve --config config.yaml --sites sites
```

Two kinds of site (field `kind`, `dataset` or `results`; without it the server picks from the files):

- **dataset**: measurements, processed into the results layout. A zip (like `Dataset.zip`), a survey CSV alone, a
  GeoTIFF dose map alone, or a GeoTIFF plus a CSV. A CSV needs `X`, `Y`, `H10` (Sv/h); with the 1024 `ch_*`
  spectrum channels the full pipeline runs (L1 to L3), without them only the dose layers are built (L1, hotspots
  from dose peaks). A GeoTIFF alone gives the same dose layers. The CRS comes from the GeoTIFF; for a CSV alone,
  from the field `crs` (`EPSG:NNNN` or a number, a projected CRS in metres), default EPSG:3045. Any other CRS is
  reprojected to WGS 84 for the viewer.
- **results**: someone else's processed maps, converted without running the pipeline. GeoJSON (any CRS: an old
  `crs` member, or the field `crs`, otherwise EPSG:3045 when the numbers are not lon/lat), KML or KMZ (WGS 84;
  KMZ ground overlays become image layers) and GeoTIFF. Lines and polygons with a level (`level_uSv_h`, `level`,
  `value`, ... or a value with its unit in the name, e.g. `0.5 uSv/h`) become isolines, ones named after a nuclide
  become that nuclide's contours, points become hotspots (`nuclide` from the properties, name or description). A
  GeoTIFF named after a nuclide is a nuclide map; one dose raster (units from its tags or the file name, else Sv/h
  if the values are tiny) gives the dose map, isolines and peaks. Detection is best effort: the response says what
  each file was read as.

- `GET /api/sites` lists the sites visible to the caller: the built-in `ntk` site first (`results_url` `/results/`), then
  the caller's own and joined uploads (the admin token sees all; an unlisted site stays readable by URL) (`id`, `name`, `kind`, `files`, `results_url`, `center`, `rotation_deg`, `created`, `state`).
- `POST /api/sites` (no token; multipart): `files[]` (one zip or the separate files);
  fields `name`, `kind`, `crs`, optional `lat` + `lon` (where to place the data-area centre; without them the
  data's own coordinates are used), `rotation_deg`, `landmarks` (JSON list of `{lat, lon, label}`, at most 20,
  needs `lat` + `lon`; stored as the placed site's `calibration_points`), `nuclides` (comma list, a subset of the
  config's nuclides; pipeline runs only). Answers 202 `{id, kind, mode, crs, files, plan, job, site}`: `mode` is `pipeline` or
  `convert`, `files` lists `{name, format, roles, recognised, crs?}` per file, `plan` is `{kind, mode, crs, files}`
  again in one object. `kind=auto` and a blank `crs` mean "detect". Files it cannot use answer 400 with the reason.
- `GET /api/sites/<id>/job`: `state` (`queued`, `running`, `done`, `failed`), `log_tail`, `started`, `finished`,
  `error`, `plan`.
- `DELETE /api/sites/<id>` (the owner device, else the `X-Hotspots-Admin` header) removes a site; the built-in one cannot be removed.
- `GET /api/sites/<id>/qr.svg?origin=` is a QR code of the start page with the site picked
  (`/web/?results=/results/sites/<id>/&site=<id>`, or `/web/?site=ntk`). `origin` must be this server or a LAN
  address. Site management's **Share** shows it with the link (the phone's share sheet on a touch screen).
- `GET /api/sites/<id>/deliverables.zip` streams the files the assignment asks for, for `ntk` or a finished upload
  (409 while it runs), with the assignment's names and folders: `results/rough.png`, `results/isolines_total.geojson`
  (+ `isolines.md`), `results/summary_spectrum.png`, `results/nuclides.md`, `results/maps/<nuclide>_cps.geojson` and
  `.tif`, `results/tabletop.mp4` when there is one, and a `README.txt` (what each file is, the CRS, what is missing
  and why). Files are copied as the run wrote them: original coordinates (GeoJSON WGS 84, GeoTIFF in the survey's
  CRS), never the placement. A dose-only site has only the isolines; a results-only site has the layers it was given;
  a pipeline site not in EPSG:3045 leaves out `rough.png` (drawn as if in EPSG:3045). `GET /api/sites/<id>/deliverables`
  is the same list as JSON (`files`, `missing`, `kind`, `crs`, `placement`). No admin header, like `/results`.
  `POST /api/sites/<id>/deliverables/run` makes them fresh: a pipeline run for the site (an upload's stored input,
  or for `ntk` and its placements the server's own config and dataset) on the sites job queue, into its own export
  directory (`<sites dir>/<id>/export/`, `<sites dir>/.builtin-export/`), never over the served results; the list
  and the zip then come from it (a failed run keeps the earlier files). `GET` on the same URL is the run's job
  (state, log tail, error). One run per site at a time (a second request gets the same job), at most 6 per client
  address per hour (the admin token is not limited); a results-only site has nothing to run (409).
  Site management's **Export deliverables** runs it, shows the progress, then the list and the zip.
- A finished site is at `/results/sites/<id>/` (same layout as `/results/`; `manifest.json` has an `import` block
  with the notes); open it in AR with `/web/?results=/results/sites/<id>/&site=<id>`. A dig session on an uploaded site
  (session `site` = the site id) gets that `&results=` in its operator QR code (`/api/sessions/<id>/qr.svg`).

The New site wizard offers placement presets next to the upload: **NTK** (default: the built-in site's placement,
rotation -90.9° and its landmarks), **Dejvice, in front of Stavárna** (50.10412, 14.38811, not turned) and
**Three points** (the data centre on the centroid of 50.10289, 14.40281 / 50.10296759, 14.40305029 /
50.10308281, 14.40275666, i.e. about 50.10298, 14.40287, not turned; the three points are kept as landmarks
"Point 1..3"). The overview map shows every site with its data area; selecting one or zooming in on it shows its
detail, and from zoom 18 a chip offers the 3D simulator or the 3D walk at that spot (`site`, `at=lat,lon,heading`,
`splat=1` when a scan is near). "Upload area video for splat" is a placeholder: not available yet. The map
opens on the ČÚZK orthophoto with the isolines and pipeline hotspots on (when the results have them); a base map or
overlay the user picks in Layers is remembered instead.
- Limits: one job at a time (others queue), upload up to 300 MB, job timeout 15 min, at most 20 sites. Accepted
  files: `.tif`, `.tiff`, `.csv`, `.txt`, `.geojson`, `.json`, `.kml`, `.kmz` (also inside a zip; no paths outside
  the zip).
- Creating needs no token: at most 10 uploads per hour per client address (the admin token is not limited). Each site is
  owned by the uploading device; the owner or the admin token deletes it (a wrong token gets 401; without
  `HOTSPOTS_ADMIN_TOKEN` set on the server, deleting someone else's site answers 403). When the upload limit or the
  site count is exceeded, the oldest uploaded sites are evicted.
- Data lives in `--sites DIR` (default: `sites/` next to the `--sessions` folder): per site `input/`, `site.json`,
  the generated `config.yaml`, `job.log` and `results/`. The provided dataset takes about 15 s, a GeoTIFF alone
  a few seconds.

Readings import in a session (`POST /api/readings/parse`) reads the survey CSV, a lat/lon CSV, GeoJSON points,
KML / KMZ placemarks (a dose in ExtendedData, or a value with its unit in the name or description) and a GeoTIFF
dose map (one reading per cell centre, thinned on a regular grid to the limit; `cell_step` in the answer).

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

**iPhone and iPad: Needle App Clip or camera AR.** Safari has no WebXR. **Start AR** first offers the free Needle Go App Clip
(no install), which opens the same page with WebXR over ARKit (`web/js/ar/ios-xr.js`). Otherwise, and on older Android, the
`ar-basic` fallback (camera AR in Safari) shows the overlay over
the live camera using GPS and the device compass only, with a manual **Align** (drag to shift and rotate). It is less
stable while walking. Force it on any device with `?mode=basic`.

**Indoor demo, no GPS needed (WebXR only):** ~~`https://kam-bagr.jastr.dev/web/?site=room`~~ (or the **Indoor test** card).
The whole data area is shrunk to 3 m. The app guides two steps: mark a first spot (e.g. a tape mark on the floor), then
a second spot 2 m away, done. Holding the bottom button starts over with both marks. Only the two marks place the data; the minimap shows your GPS position if there is a fix
and hides otherwise. Camera AR (iPad) cannot run it: it has no position tracking. Desktop test: `?xrsim=1&site=room`. Table-top miniature for a meeting room: `?site=room&roomsize=1&roomab=0.6` (data area 1 m, marks 0.6 m apart).
Details: `docs/dev-loop.md`.

**Here (my location):** open `?site=my-location` (or `?dev=1` and **Centre it on my GPS position**) while standing where
the data should appear. The app takes a GPS fix (waits up to 10 s for 15 m or better) and centres the data there with
grid north = true north (rotation is always 0). Under `?dev=1`, **Copy here: line** gives a `here:` line for `sites:`
in `config.yaml`.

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
  here: {lat: 50.1, lon: 14.4, rotation_deg: 30}           # example; "Copy here: line" (?dev=1) writes this line with rotation_deg: 0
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

### L0. Rough overview (`analysis/dose.py`)

The CSV is gridded and drawn as a log-scale H\*(10) raster over the Esri World Imagery basemap in Web Mercator
(`results/rough.png`, top of this page). The grid spacing is the median step of the coordinates. The source data
are EPSG:3045 easting and northing, transformed with `pyproj` (`always_xy=True`).

### L1. Isolines (`analysis/isolines.py`)

Levels 1, 10 and 100 µSv/h (config). The polygons are the regions at or above the level on the **raw** grid
(`scikit-image` contours, then WGS 84). Each crossing sits on the edge between two neighbouring grid points and the
crossings are joined by straight segments (no resampling, no smoothing). By default the crossing is placed
**logarithmically**: linearly in log10(H\*(10)), because dose falls off roughly exponentially / as 1/r² around a source.
Between 0.5 and 1.5 µSv/h the 1 µSv/h line sits 63 % of the way from the 0.5 µSv/h point (ln 2 / ln 3) instead of 50 %
(linear). `isoline_interpolation: linear` in the config switches the submitted file back; the other method is always
written as a comparison file, and `isolines.md` lists the areas of both. Smoothing (Gaussian, 1 cell) is only computed for comparison: it lowers the
maximum of this dataset from 49.6 to 28.8 µSv/h and moves the 10 µSv/h contour by about 12 % of its area, because
every cell is an independent measurement and the jury compares polygons against the true field. The 1 and 10 µSv/h
levels are reached, **100 µSv/h is not reached** (maximum 49.6 µSv/h). See `results/isolines.md`.

### L2. Which nuclides are present (`analysis/nuclides.py`, `analysis/spectra.py`)

1. All spectra are summed into the summary spectrum (`summary_spectrum.png`). Natural K-40, U and Th lines dominate it.
2. A weak source hides in that sum, so presence is tested on **hot minus cold** mean spectra (hot: H\*(10) at or above the 90th
   percentile, cold: at or below the median). Natural lines cancel. A second test uses a local hot set for each nuclide:
   a disk around the maximum of its net-peak significance map. The look-elsewhere bias of that spatial search is
   calibrated with null-injected Poisson scans (point 4).
3. Peak windows are the line energy ± 1.25 FWHM, with FWHM(E) = r · 662 keV · (E / 662 keV)^p. r and p are fitted to strong natural and survey peaks
   (r = 0.068, p = 0.5 on the provided data; `fwhm_rel_662` = 0.07 in the config is the fallback; L3 maps use config `fwhm_rel_662` = 0.07 rather than the L2-fitted r).
   Continuum from one-FWHM side windows. The decision uses a Gaussian peak fit of known width on a quadratic continuum
   (the straight side-band continuum fails under Compton edges), a centroid check, a peak-width test and a second-line check.
4. The threshold is the larger of 5 σ and the largest value of the same statistic at peak-free control energies (20 on the provided data) without
   lines, which accounts for the look-elsewhere effect. Every count in this dataset is a multiple of 6, so all
   variances are 6 N, not N. The spatial scan is calibrated on 100 null-injected trials per candidate; the empirical
   false-positive rate at 5 σ is 0/100 for Co-60, Cs-137 and Ir-192 and 1/100 for Co-57 (table in `results/nuclides.md`).
5. Verdict on the provided data: **Cs-137 and Co-60 present, Co-57 and Ir-192 absent**
   (Compton continuum of Cs-137 only mimics them). The verdicts and the evidence are in `results/nuclides.md`.
6. Every hotspot is checked for dose-vs-spectrum consistency (H\*(10) per total count rate against the site median).
   A hotspot is flagged as "H\*(10) anomaly, not confirmed by spectrum" only when its dose per count is far above the
   site median **and** no present nuclide has a significant (≥ 5 σ) local net signal there. **Hotspot #1 (49.6 µSv/h)**
   has 116× the site's dose-per-count ratio (~712 cps), but the median is dominated by background and Cs-137, and the
   Co-60 net signal there is 11 σ above its surroundings, so it is reported as Co-60 (and gets a decay projection).
7. **Detection limits.** `results/nuclides.md` reports Currie decision thresholds L_C and detection limits L_D (ISO 11929
   style, with the 6 N variance) for the global test and for a single L3 map cell. One cell detects Cs-137 at about 3.8 cps
   net (95 %), which is about 0.009 µSv/h of H\*(10) for an unshielded source. That conversion is approximate for Co-60
   and Ir-192 and omitted for Co-57 (122 keV). "Absent" therefore means "below these limits", not "not there".

![Summary spectrum](results/summary_spectrum.png)

### L3. Net count-rate maps (`analysis/unmix.py`)

For every candidate, at every grid point: net photopeak area (Gaussian fit on a quadratic continuum over ± 2.5 FWHM,
a fixed linear filter), then **stripping** of leaks from other present nuclides (non-negative least squares on templates
taken from their hot sets, capped), then subtraction of the near-uniform natural contribution (median of the cold area),
then Gaussian smoothing (1 cell). Contours (10, 25, 50, 75 % of the maximum) are drawn only for present nuclides and only
through cells significant at 5 σ. Absent nuclides still get their rasters, so the residual can be inspected.

| Cs-137 (present) | Co-60 (present) |
|---|---|
| ![Cs-137](results/maps/Cs-137_cps.png) | ![Co-60](results/maps/Co-60_cps.png) |

Hotspots (`hotspots.geojson`) are local maxima of the smoothed H\*(10) of at least 1 µSv/h, at least 5 m apart, each tagged with the
dominant nuclide of the L3 maps. For a compact buried source the pipeline also estimates the burial depth from the shape of the
photopeak profile (`depth_m` with a 68 % interval); surface-like or extended sources get no depth. Method and validation:
`docs/depth-estimation.md`.

### L4. Tabletop 3D

The **Simulator** mode shows the layers on a 3D globe over the ČÚZK orthophoto (Czechia) or OpenStreetMap, with OpenStreetMap buildings (OpenFreeMap vector tiles, no key needed), or over Google
Photorealistic 3D Tiles if the server has a Google Maps API key (or you type one under **Developer options**, `?dev=1`). Press `T` (or **Tabletop view**) for
the orbiting overview shown at the top. The recording is [`results/tabletop.mp4`](results/tabletop.mp4): dose map and isolines, then the Co-60 and Cs-137 maps, over Google Photorealistic 3D Tiles at the original position.

### L5. AR on the real site

WebXR (ARCore) tracking fused with GPS and compass: the compass gives a first heading, walking refines it, marked landmarks give the
final fit with an error estimate. The dose map is drawn on the ground (`web/js/ar/overlay.js`), with contours, per-nuclide
layers and dig pits at the hotspots. Field-test protocol:
`docs/field-test.md` (field measurements pending; AR errors are assumed, see REPORT uncertainty budget). Video: `demo/README.md`.

## Redeploy on your own server

The original deployment's keys (Google, Cesium ion) and its VM are deleted after the hackathon: bring your own
keys and server. Nothing in the repository needs them; the app runs without any of them, with fewer map layers.

> **The Google Maps key and the Cesium ion token are optional.** Every feature works without them on free open data
> (ČÚZK orthophotos, OpenStreetMap tiles and buildings). They only raise the visual quality: photorealistic 3D
> tiles, world terrain, ion buildings and the AR skyline lock.

What you need: a Linux VM (Ubuntu 24.04, 2 vCPU and 4 GB are enough), a DNS name pointing at it, and SSH access as
root. Optional: a Google Maps Platform key with only the Map Tiles API enabled, restricted to your domain, and a
Cesium ion token restricted to your domain.

1. Provision once, as root: `apt install caddy`; `useradd -r -m -d /srv/hotspots hotspots`; install
   [uv](https://docs.astral.sh/uv/) so that root can run `uv`.
2. Point the deploy at your server with environment variables (defaults: the team's VM):
   `DEPLOY_HOST` (IP or name for SSH), `DEPLOY_DOMAIN` (the public name; written into the Caddyfile and the
   service's `--public-host`) and `DEPLOY_KEY` (SSH private key path).
3. Commit, then run `bash task4/deploy/deploy.sh` from the repo root (Git Bash or Linux). It uploads a `git archive` of
   HEAD (without `docs/img/`), builds `task4/.venv` with Python 3.12, runs the pipeline, installs the
   systemd unit and the Caddyfile (Caddy gets the HTTPS certificate), creates `/etc/hotspots.env` with fresh tokens
   and smoke-tests the site. The previous build stays in `/srv/hotspots/app.old` for rollback.
4. Settings live in `/etc/hotspots.env` (root only). Add the optional ones by hand, then `systemctl restart hotspots`:

   | Variable | Required | Without it |
   |---|---|---|
   | `HOTSPOTS_ADMIN_TOKEN` | yes (generated by deploy.sh) | no admin: deleting or managing other devices' sites is disabled (403); uploads stay open |
   | `HOTSPOTS_LOG_TOKEN` | yes (generated by deploy.sh) | on the public server the admin routes (log upload and listing, session list, live streams, stats) are closed |
   | `GOOGLE_MAPS_API_KEY` | no | no Google 3D tiles: the simulator, tabletop, site-management 3D and minimap use ČÚZK / OSM imagery and, without an ion token too, OpenStreetMap buildings extruded from the OpenFreeMap vector tiles (Overpass as fallback), on flat terrain |
   | `CESIUM_ION_TOKEN` | no | no world terrain (flat ground); buildings come from OpenFreeMap instead; without Google too, no skyline lock |
   | `HOTSPOTS_LIVE` | no (`off` default, `optin`, `auto`) | off: no live link. `optin`: a phone streams its AR log only after the user starts it (or with `?live=1`) |
   | `HOTSPOTS_UPLOAD_LIMIT_GB` | no (default 10) | uploaded sites past this size are evicted, oldest first |
   | `DISCORD_WEBHOOK` (your local `.env`, deploy only) | no | no deploy notice |

5. Check that `https://<domain>/web/` loads and `/api/config` lists the keys you set, then open the AR start page on a phone.
6. Splat scenes come from `SPLATS_PUBLIC` in `web/js/sim/splat-source.js` (a Hugging Face dataset). Mirror it and change
   the URL if you need control over it.

## Privacy: what the server receives

- **Dig sessions:** a phone that joins a session sends its name, progress and, while the AR view runs, its position
  and heading every few seconds. Only the session's managers (edit key or the creating device) and the admin
  see positions; the crew's QR link shows progress only. Sessions stay until a manager deletes them.
- **Live link** (field-test debugging): when started, the phone streams its AR log (GPS fixes, poses, calibration,
  browser user agent) to `/api/live`. Off by default (`HOTSPOTS_LIVE=off`); with `optin` only after the user starts it.
  Only the log token can read streams, and the server deletes them after 7 days.
- **Uploaded logs** (`POST /api/logs`, the recorder's "save to server") need the log token and are readable only with it.
- **Usage events:** anonymous (a random per-browser id), no positions.
- To have data deleted, contact the team.

## Known limits

- **Hidden dataset:** the grid spacing and extent come from the data, but the candidate list and the physics (NaI 2" x 2", 3 keV
  channels, 180 s) are assumed to be as in the brief. Weak sources close to a strong one are the hardest case; the verdict is
  then a decision at the 5 σ threshold, and `force:` is the manual way out.
- **Smoothed maps are lower than raw maxima** (see L1). Per-nuclide maps are in cps, not Bq: there is no efficiency calibration.
- **GPS is ± 3 to 5 m** in the open and worse near buildings, the phone compass is off by about 10°. The overlay
  is only as good as the calibration: mark at least two landmarks.
- **iOS Safari has no WebXR**: the Needle App Clip gives WebXR, the camera fallback drifts more while walking.
- WebXR needs Chrome on Android with Google Play Services for AR, and HTTPS.
- The viewer needs internet (CDN libraries, map tiles). The public site is a single small server.
- The self-signed certificate must be accepted by hand on every new device.
- The Level 5 on-site video is linked from `demo/README.md` and from the top of the root README: <https://huggingface.co/datasets/basta/hotspots-media/resolve/main/ar-on-site.mp4>.

## Tests

```sh
python -m pytest -q                      # Python tests, need only requirements.txt (about 5 minutes)
node --test web/js/test/*.test.mjs       # optional: viewer logic tests, need Node.js 20+
```

## Repository layout

```text
task4/
  config.yaml, config.ntk.yaml, config.dejvice.yaml   dataset-specific settings (input, levels, nuclides, sites)
  requirements.txt, pyproject.toml
  CREDITS.md                     third-party software and data
  hotspots/                      the Python package
    analysis/                    dose (L0), isolines (L1), spectra and nuclides (L2), unmix (L3), hotspots, depth,
                                 synth (synthetic datasets)
    io/                          survey (CSV, zip), raster (GeoTIFF), n42, readings, site_import
    report/                      report (REPORT.md), export_app (manifest.json), deliverables (zip)
    server/                      FastAPI app, sites (uploaded sites), sessions, readings, deliverables, analytics, certs
    config.py, geo.py            config loading, EPSG:3045 <-> WGS84
    pipeline.py, __main__.py     the end-to-end run, the CLI (run, synth, serve, pack)
    l1_isolines.py, ...          old module paths, kept as aliases of the modules above
  web/                           the browser app: index.html and the other pages, css/, sw.js
    js/core/                     pure logic (geo, fusion, calib, alara, ...), runs under node
    js/ar/                       AR views (WebXR, basic camera), overlay, guidance, sensors, skyline
    js/sim/                      3D simulator, Cesium globe, minimap, splat walkthrough
    js/manage/                   site management, admin and ops pages
    js/share/                    sessions, open links, share QR
    js/i18n/                     EN and CS strings
    js/test/                     node tests
    js/*.js                      start page and shared UI; the other top-level files re-export their old paths
  notebooks/                     pipeline.ipynb, manual_levels1-3.ipynb, run_notebook.py
  examples/                      one script per action (see examples/README.md)
  results/                       outputs for the provided dataset (see Outputs)
  tests/                         pytest suite
  tools/                         log replay, tabletop recording (node)
  demo/                          link to the L5 video
  docs/                          dev-loop, field-test, hand-over, depth estimation, splat view, img/ (figures)
  deploy/                        public-server deployment files
  splats/                        splat scene scripts (not needed to run)
  data/                          extracted and synthetic datasets (not in git)
```

The repository root also holds other material (see `../README.md`).

## Licences, credits and AI use

- **Code:** MIT, see `../LICENSE`.
- **Documentation and results** (this README, `docs/`, `results/`): CC BY-SA 4.0, as the assignment requires (derived from the organizers' CC BY-SA 4.0 survey data),
  see `../LICENSE-docs-results.md`.
- **Third-party libraries and data**, including the Esri, ČÚZK, OpenStreetMap, Cesium and Google attributions: [CREDITS.md](CREDITS.md).
- **Use of AI tools:** [../AI_USE.md](../AI_USE.md).
