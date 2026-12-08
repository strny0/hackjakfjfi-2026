# Show Me the Hotspots: gamma survey analysis and on-site AR

> **Note (2026-12-08):** the hosted instance (kam-bagr.jastr.dev) and the file share (cloud.jastr.dev) were shut down after the hackathon. Crossed-out links below no longer work; run the app locally instead.

HackFJFI 2026, Task 4. A Python pipeline turns a gamma-spectrometric survey (1 m grid, H\*(10) rate plus a
1024-channel NaI(Tl) spectrum per point) into dose maps, isolines, nuclide verdicts and per-nuclide count-rate
maps. A browser app (no install, no build step) shows those files on a 3D map or in AR on a phone. The two parts
share only the plain files in `results/`, so the app loads new results without a rebuild.

One-page summary of the results: [`results/REPORT.md`](results/REPORT.md). Level-by-level write-up:
[`../docs/task4-solution.md`](../docs/task4-solution.md).

Contents: [Levels](#what-each-level-shows) | [Modules](#module-map) | [Quick start](#quick-start) | [Pipeline](#pipeline) |
[Server and apps](#server-and-apps) | [Uploaded sites](#uploaded-sites) | [Tests](#tests) | [Outputs](#outputs) |
[Limits](#known-limits) | [Deploy](#deploy-on-your-own-server) | [Privacy](#privacy)

![Dose rate over the aerial basemap (Level 0)](results/rough.png)

## What each level shows

| Level | What it shows | Output | Code | Result on the provided data |
|---|---|---|---|---|
| L0 | log-scale H\*(10) raster over Esri World Imagery | `rough.png` | `analysis/dose.py` | grid, extent and orientation read from the data |
| L1 | 1, 10, 100 µSv/h isolines on the raw grid, crossings interpolated in log10(H\*(10)); off-limits line with a k = 2 band | `isolines_total.geojson`, `isolines.md`, `offlimits_band.geojson` | `analysis/isolines.py` | 1 and 10 µSv/h reached, 100 µSv/h not (max 49.6 µSv/h) |
| L2 | presence test on the hot-minus-cold spectrum: Gaussian fit with fitted FWHM(E), threshold = max(5 σ, control energies), calibrated on null injections; Currie limits | `summary_spectrum.png`, `nuclides.md`, `nuclides.json` | `analysis/nuclides.py` | Cs-137 and Co-60 present, Co-57 and Ir-192 absent |
| L3 | per-cell net photopeak area, NNLS stripping of other nuclides, cold-area background subtracted, contours through 5 σ cells | `maps/<nuclide>_cps.*` | `analysis/unmix.py` | one Co-60 hotspot, two Cs-137 hotspots |
| L4 | the layers on Google Photorealistic 3D Tiles (or ČÚZK orthophoto) and on our own Gaussian-splat scan | `tabletop.mp4` | `web/js/sim/` | recorded at the original site and on the NTK scan |
| L5 | the layers on the real ground through the phone camera, guidance to each hotspot | the web app | `web/js/ar/`, `web/js/core/` | field-tested with the data relocated to NTK, Prague |

All paths in the Code column are under `hotspots/` or `web/js/`. Smoothing is not used for L1: a 1-cell Gaussian
lowers the peak from 49.6 to 28.8 µSv/h. Every count in the dataset is a multiple of 6, so variances are 6N. The
full statistics are in `results/isolines.md` and `results/nuclides.md`. Hotspots are local maxima of at least
1 µSv/h, 5 m apart, tagged with the dominant nuclide; hotspot #1 has 116 times the site's dose-per-count ratio and
the report flags it for a check with a dosimeter. Burial depth: [`docs/depth-estimation.md`](docs/depth-estimation.md).

**L5 placement accuracy.** The target is < 2 m and < 5° at the user. `node web/js/core/experiment.mjs` replays
synthetic walks (GPS 3 m correlated over 20 s, compass bias 15°) through the calibrator over 20 seeds. GPS and
compass alone **miss** the target: the median position error is 2.5 to 4.7 m depending on the walk. Two marked
landmarks meet it: 0.1 to 0.24 m and at most 0.5°. In the field, mark two landmarks.

## Module map

Python package `hotspots/`. The business logic does not import the server (checked by `tests/test_layering.py`).

| Module | What it does |
|---|---|
| [`hotspots/analysis/`](hotspots/analysis/README.md) | L0 to L3, hotspots, burial depth, synthetic surveys |
| [`hotspots/io/`](hotspots/io/README.md) | survey CSV and zip reader, GeoTIFF, N42 export, field readings, site import |
| [`hotspots/report/`](hotspots/report/README.md) | `REPORT.md`, the app's `manifest.json` and PNG layers, the deliverables zip |
| [`hotspots/server/`](hotspots/server/README.md) | FastAPI backend: web app, results, sites, dig sessions, logs |
| `hotspots/config.py`, `geo.py`, `pipeline.py`, `__main__.py` | config loading, EPSG:3045 to WGS 84, the run, the CLI |

Web app `web/` ([README](web/README.md)). A module imports only modules above it in this table; `core/` has no DOM
(checked by `web/js/test/core-purity.test.mjs`).

| Module | What it does |
|---|---|
| [`web/js/core/`](web/js/core/README.md) | pure maths: geo, GPS and compass fusion, calibration, skyline, guidance, ALARA |
| `web/js/i18n/` | English and Czech strings |
| `web/js/ui/` | shared browser pieces: HUD, minimap, Cesium scene, splat source, voice, sonification |
| [`web/js/share/`](web/js/share/README.md) | dig sessions, QR and link sharing, the AR log recorder |
| [`web/js/ar/`](web/js/ar/README.md) | AR: WebXR, camera AR, overlay, marking landmarks, skyline lock |
| [`web/js/sim/`](web/js/sim/README.md) | 3D simulator, tabletop, splat views |
| [`web/js/manage/`](web/js/manage/README.md) | site management, console, ops and admin pages |
| `web/js/*.js` | the start page and the first-launch tour |

Other directories: [`notebooks/`](notebooks/README.md) (pipeline walkthrough and an independent recomputation of
L0 to L3), [`examples/`](examples/README.md) (one script per action), [`splats/`](splats/README.md) (splat scene
scripts, not needed to run), `tools/` (log replay, tabletop recording), `tests/` (pytest), `deploy/` (server
files), `docs/` (dev loop, field test, hand-over, depth estimation, splat view), `demo/` (L5 video and how to
reproduce it), `results/` (output for the provided dataset), `data/` (not in git: extracted and synthetic datasets).

## Quick start

Python 3.12 or newer (developed on 3.14 on Windows 11, also checked on 3.12 and in `python:3.12-slim`). Node.js
20+ is needed only for the JS tests and tools. From `task4/`:

```sh
python -m venv .venv
.venv/bin/pip install -r requirements.txt      # Windows: .venv\Scripts\pip
```

On Windows, use `.venv/Scripts/python` wherever this README says `python`. A minimal Linux image also needs
`apt-get install -y libexpat1` for `rasterio`. No `pip install -e .` is needed: `python -m hotspots` works from `task4/`.

## Pipeline

```sh
python -m hotspots run --config config.yaml                                             # provided data -> results/
python -m hotspots run --config config.yaml --input /path/to/Dataset2.zip --out results_hidden   # another dataset
```

The first command reads `../assignments/4/Dataset.zip` and writes `results/` in 7 to 15 s; `REPORT.md` comes out
identical, other files may differ in the last float digits. Offline, `rough.png` is drawn without the basemap.
A new dataset needs the same CSV columns (`X`, `Y`, `Z`, `H10`, `ch_0` ... `ch_1023`) as a zip, a directory or
the CSV itself; spacing, extent and orientation are read from the data, no code edit. `--input` and `--out` are
relative to the current directory and override `input:` and `out_dir:`.

Other commands:

- `python -m hotspots synth --config config.ntk.yaml`: build a synthetic survey (also `config.dejvice.yaml`, which
  puts the Letná hotspots on three marked points west of NTK).
- `python -m hotspots pack --out results_hidden`: zip a results folder for the app's **Open zip** (`?dev=1`).
- `python -m hotspots.report.place <results dir> [config.yaml]`: move results to a site's placement.
- `python -m hotspots.io.site_import <site dir>`: the import step the server runs for an uploaded site.
- `python examples/<script>`: see [examples/README.md](examples/README.md).
- Notebooks: `python notebooks/run_notebook.py notebooks/pipeline.ipynb` after
  `pip install -r notebooks/requirements.txt` (see [notebooks/README.md](notebooks/README.md)).

### Config reference (`config.yaml`)

All keys are optional except `name`, `input` and `out_dir`; unknown keys are an error. Defaults are in
`hotspots/config.py`.

| Key | Default | Meaning |
|---|---|---|
| `input`, `out_dir` | none | dataset (zip, directory or CSV) and output folder, relative to the config file |
| `isoline_levels_uSv_h` | `[1, 10, 100]` | isoline levels; levels not reached are listed in `isolines.md` |
| `isoline_interpolation` | log | `linear` switches the submitted isolines; the other method is always written for comparison |
| `nuclides` | Co-57, Co-60, Cs-137, Ir-192 | candidates and their lines in keV (first = main line); a list you give replaces the default |
| `force` | none | manual verdict, e.g. `Ir-192: false`, after a check in [InterSpec](https://github.com/sandialabs/InterSpec); marked "forced" in `nuclides.md` |
| `live_time_s`, `fwhm_rel_662`, `fwhm_power` | 180, 0.07, 0.5 | detector live time, relative FWHM at 662 keV, FWHM growth with energy |
| `window_k`, `significance_sigma` | 1.25, 5.0 | peak window half-width in FWHM, detection threshold |
| `smoothing_sigma_cells`, `l3_smoothing_sigma_cells` | 1.0 | Gaussian smoothing of the dose map and of the nuclide maps |
| `hotspot_threshold_uSv_h`, `hotspot_min_separation_m`, `off_limits_uSv_h` | 1, 5, 10 | hotspot detection; the off-limits level must be one of the isoline levels |
| `sites`, `default_site` | `original` | where the app places the data (below) |

**Relocation.** A site in `sites:` is a rigid shift and rotation: `lat`, `lon` (where the centre of the data goes)
and `rotation_deg` (clockwise), no scaling. `original: {}` is the real position. The app applies it; result files
stay in the original coordinates. `calibration_points` lists landmarks offered when marking points in AR (see the
`ntk` and `fjfi` entries in `config.yaml`; `default_site` is `ntk`).

## Server and apps

```sh
python -m hotspots serve --config config.yaml                          # https://<LAN IP>:8443/, prints a QR code
python -m hotspots serve --config config.yaml --results results_hidden # serve other results
python -m hotspots serve --config config.yaml --http --port 8000       # plain HTTP, desktop only
```

Phones need HTTPS for the camera, GPS, compass and WebXR. The certificate is self-signed (created in `.certs/`),
so accept the warning once per device. `--no-run` disables `POST /api/run` (public servers); `--host 127.0.0.1 --http` is
for a reverse proxy; `--public-host <LAN IP>` when serving from WSL. Over USB: `adb reverse tcp:8443 tcp:8443`
(see [docs/dev-loop.md](docs/dev-loop.md)). Environment variables: [root README](../README.md#environment-variables).

Each app runs on its own page under `http://localhost:8000/web/`:

| Page | App |
|---|---|
| `index.html` | start screen: pick a site, Start AR; `?mode=sim` simulator, `?view=tabletop`, `?site=fjfi\|ntk\|room\|my-location`, `?lang=cs`, `?dev=1` (Open zip, results URL, map key), `?results=<url>`, `?nosw` |
| `ar.html?xrsim=1` | AR with simulated WebXR tracking on a desktop (WASD); on a phone over HTTPS without `xrsim` ([ar README](web/js/ar/README.md)) |
| `sim.html?site=ntk` | 3D simulator; `T` for the tabletop view |
| `site3d.html` | map that fades into the splat scan near a scene |
| `splat.html?scene=<id>` | one splat scan: orbit, walk, AR table ([docs/SPLAT-VIEW.md](docs/SPLAT-VIEW.md)) |
| `manage.html` | site management: upload, place, share, export deliverables, dig sessions |
| `console.html`, `ops.html`, `admin.html` | AR run console, live dig status, usage stats (need the log token) |
| `open.html?site=<id>` | what a shared QR code opens: AR on site or tabletop |

Node tools, from `task4/`:

- `node web/js/core/experiment.mjs [seeds]`: the calibration experiment above.
- `node tools/replay.mjs <log.json> [--json]` or `node tools/replay.mjs --synth[=seed]`: replay a recorded AR log
  (or a synthetic walk) through the calibrator; prints the error against < 2 m / < 5° and a `verdict: MET` or
  `MISSED` line. Only `?xrsim=1` and synthetic logs have ground truth; for a field log the verdict is `none`.
- `node tools/record-tabletop.mjs <url> <out dir> ...`: record the tabletop orbit (arguments and the ffmpeg step
  are in the file header).

### AR on site

Android Chrome uses WebXR (needs Google Play Services for AR); iPhone and iPad use the Needle
Go App Clip for WebXR over ARKit, or camera AR in Safari (`?mode=basic`). The overlay starts from GPS and compass;
**Mark point** on two known spots at least 5 m apart locks it. `?site=room` is an indoor test with two tape marks
2 m apart and no GPS; `?site=my-location` centres the data on your GPS fix. The layers menu has the dose map,
contours, nuclide maps, dig pits, stake-out pegs, a low-dose route, map clicks and voice guidance. Field-test
procedure: [docs/field-test.md](docs/field-test.md). Hand-over to the dig crew: [docs/handover.md](docs/handover.md).

## Uploaded sites

`manage.html` turns uploaded files into a new site (`--sites DIR`, default `sites/` next to the sessions folder).
A **dataset** site is a survey zip or CSV (with `ch_*` channels the full pipeline runs, without them only the dose
layers), or a dose GeoTIFF. A **results** site is finished maps (GeoJSON, KML/KMZ, GeoTIFF) converted without the
pipeline. Format detection: [hotspots/io/README.md](hotspots/io/README.md).

| Route | What it does |
|---|---|
| `GET /api/sites` | sites visible to the caller: built-in `ntk`, own and joined uploads (all with the admin token) |
| `POST /api/sites` | multipart `files[]`, fields `name`, `kind`, `crs`, `lat`, `lon`, `rotation_deg`, `landmarks`, `nuclides`; answers 202 with the job |
| `GET /api/sites/<id>/job` | job state, log tail, error |
| `DELETE /api/sites/<id>` | owner device or `X-Hotspots-Admin` header |
| `GET /api/sites/<id>/qr.svg?origin=` | QR code of the start page with the site |
| `GET /api/sites/<id>/deliverables[.zip]` | the assignment's files in the original coordinates, with a `README.txt` |
| `POST /api/sites/<id>/deliverables/run` | fresh pipeline run into the site's export folder (6 per hour per address) |

A finished site is at `/results/sites/<id>/`; open it with `/web/?results=/results/sites/<id>/&site=<id>`.
Limits: one job at a time, 300 MB per upload, 15 min per job, 20 uploaded sites, 10 uploads per hour per address
(the admin token is not limited); past `HOTSPOTS_UPLOAD_LIMIT_GB` the oldest uploads are evicted. Each site is
owned by the uploading device; `HOTSPOTS_ADMIN_TOKEN` lets you delete or list any site. Routes and storage:
[hotspots/server/README.md](hotspots/server/README.md).

## Tests

From `task4/`:

```sh
.venv/Scripts/python -m pytest -q          # 398 tests, about 5 minutes (Linux/macOS: .venv/bin/python)
node --test "web/js/test/*.test.mjs"       # about 450 tests of the web modules, about 1 s
```

Each module README lists its own tests.

## Outputs

Written to `out_dir` (`results/` by default). GeoJSON is WGS 84 (RFC 7946); GeoTIFF is EPSG:3045, north-up, on the
input grid. Results stay in the original coordinates even when the app relocates the data.

| File | Content |
|---|---|
| `REPORT.md` | off-limits area and band, hotspots, decay projection, detection coverage, uncertainty budget |
| `rough.png` | L0 |
| `dose_smoothed.tif` | smoothed H\*(10) in Sv/h |
| `isolines_total.geojson`, `isolines_linear.geojson`, `offlimits_band.geojson`, `isolines.md` | L1 (property `level_uSv_h`; band `inner`/`outer` at k = 2) |
| `summary_spectrum.png`, `nuclides.md`, `nuclides.json` | L2 |
| `maps/<nuclide>_cps.tif`, `_cps_raw.tif`, `_err.tif`, `_cps.geojson`, `_cps.png` | L3 net count rate (smoothed, raw, 1 σ), contours at 10/25/50/75 % of the max |
| `maps/excess_100_150_kev_cps.tif` | L2 check: 100 to 150 keV excess |
| `hotspots.geojson` | hotspots: nuclide, peak rate, radius, dose-vs-spectrum flags, depth |
| `spectra/hotspot_NN_<nuclide>.n42` | hot and cold spectra per hotspot (ANSI N42.42-2012) for InterSpec |
| `app/`, `manifest.json` | layers and index for the web app |
| `tabletop.mp4` | L4 recording (90 s, made by hand, not by the pipeline) |

## Known limits

- The candidate list and detector physics (NaI 2" x 2", 3 keV channels, 180 s) are assumed to match the brief.
  "Absent" means below the Currie limits in `nuclides.md`; `force:` is the manual way out.
- Per-nuclide maps are in cps, not Bq (no efficiency calibration).
- Phone GPS is off by 3 to 5 m and the compass by about 10°; without two marked landmarks the overlay misses the
  2 m target (see above).
- iOS Safari has no WebXR; camera AR drifts more while walking.
- The app needs internet for the CDN libraries and map tiles.

## Deploy on your own server

The team's VM and map keys are gone. The app runs without the Google and Cesium ion keys, on open data.
Needs a Linux VM (Ubuntu 24.04, 2 vCPU, 4 GB), a DNS name and root SSH.

1. Once, as root: `apt install caddy`, `useradd -r -m -d /srv/hotspots hotspots`, install [uv](https://docs.astral.sh/uv/).
2. Set `DEPLOY_HOST`, `DEPLOY_DOMAIN` and `DEPLOY_KEY` (SSH key path), commit, then run `bash task4/deploy/deploy.sh`
   from the repo root. It ships a `git archive` of HEAD, builds a Python 3.12 venv, runs the pipeline, installs
   the systemd unit and the Caddyfile, writes `/etc/hotspots.env` with fresh tokens and smoke-tests the site. The
   previous build stays in `/srv/hotspots/app.old`.
3. Add optional variables to `/etc/hotspots.env`, then `systemctl restart hotspots`. Check `/api/config`.

Splat scenes load from the Hugging Face dataset in `SPLATS_PUBLIC` (`web/js/ui/splat-source.js`). Details:
[docs/dev-loop.md](docs/dev-loop.md#hosting).

## Privacy

- **Dig sessions:** a phone in a session sends its name, progress and, while AR runs, its position every few
  seconds. Only managers and the admin see positions. Sessions stay until a manager deletes them.
- **Live link:** off by default (`HOTSPOTS_LIVE`). When on, a phone streams its AR log (GPS, poses, calibration,
  user agent) to `/api/live`; only the log token reads it; deleted after 7 days.
- **Uploaded logs** (`POST /api/logs`) need the log token to read.
- **Usage events** are anonymous (a random per-browser id), without positions.

## Licences

Code: MIT (`../LICENSE`). Documentation and results: CC BY-SA 4.0 (`../LICENSE-docs-results.md`), as required for
work derived from the organizers' dataset. Third-party software and data: [CREDITS.md](CREDITS.md). AI use:
[../AI_USE.md](../AI_USE.md).
