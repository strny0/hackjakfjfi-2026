# Show Me the Hotspots

HackFJFI 2026, Task 4 ([assignment](assignments/4/ASSIGNMENT.md)). A Python pipeline analyses a gamma-spectrometric
survey, and a browser app shows the results in AR on site.

> **Try it today, no install:** **<https://kam-bagr.jastr.dev/web/>**
>
> - **Statue demo (FJFI):** <https://kam-bagr.jastr.dev/web/?site=fjfi>. This is the default site, so the plain link
>   opens it too. The point with the highest dose rate (hotspot #1, Co-60, 49.6 µSv/h) sits on the statue.
> - **Desktop simulator:** <https://kam-bagr.jastr.dev/web/?mode=sim>. Walk with WASD; press `T` for the tabletop view.
> - **Site management (upload your own data):** <https://kam-bagr.jastr.dev/web/manage.html>
>
> The hosted instance stays up during the evaluation period. After that, run it yourself
> ([How to install and run it](#how-to-install-and-run-it)).

[![App walkthrough (20 s preview, click for the full 1:53 video): upload a survey, zones on the map, zoom into the 3D scan, walk it, share a session with the crew](media/videos/app-demo-preview.webp)](media/videos/app-demo.mp4)

*20 s preview, plays inline. Click it for the full 1:53 video.*

**Videos:** [Level 5 AR on site](media/videos/ar-on-site.mp4) (0:40, 9.1 MB) |
[app walkthrough](media/videos/app-demo.mp4) (1:53, 6.5 MB) |
[Level 4 tabletop](task4/results/tabletop.mp4) (1:10, 7.9 MB). Full-quality originals and the raw phone screen
recordings: <https://cloud.jastr.dev/s/hackjakfjfi-upload>.

## Quickstart

You need [uv](https://docs.astral.sh/uv/getting-started/installation/), which downloads Python 3.12 if it is missing,
and internet access, because the web app loads its libraries from a CDN.

```sh
cd task4
uv venv --python 3.12
uv pip install -r requirements.txt
uv run --no-sync python -m hotspots run --config config.yaml     # recompute results/ from the provided dataset
uv run --no-sync python -m hotspots serve --config config.yaml   # https://<LAN IP>:8443/, QR code in the console
```

Open the printed URL on this computer or on a phone on the same Wi-Fi, and accept the self-signed certificate warning.
`--no-sync` stops uv from syncing the venv against `pyproject.toml`, which lists no dependencies. With Docker instead:
`docker compose up --build`, then <http://localhost:8000/web/>. More options are in
[How to install and run it](#how-to-install-and-run-it).

## Results, level by level

Each level of the [assignment](assignments/4/ASSIGNMENT.md) with its deliverable, the result on the provided dataset
and the method in short. All files in `task4/results/` come from one command,
`python -m hotspots run --config config.yaml`. The full method write-up is in
[docs/task4-solution.md](docs/task4-solution.md), and the one-page summary is
[task4/results/REPORT.md](task4/results/REPORT.md).

| Level | Deliverable | Result on the provided dataset |
|---|---|---|
| L0 Rough overview | [`rough.png`](task4/results/rough.png) | H\*(10) raster over aerial imagery, Letná, Prague |
| L1 Contour lines | [`isolines_total.geojson`](task4/results/isolines_total.geojson), [`isolines.md`](task4/results/isolines.md) | 1 µSv/h: 1311 m², 10 µSv/h: 23.2 m², 100 µSv/h not reached (max 49.6 µSv/h) |
| L2 Nuclides | [`summary_spectrum.png`](task4/results/summary_spectrum.png), [`nuclides.md`](task4/results/nuclides.md) | Cs-137 and Co-60 present; Co-57 and Ir-192 absent |
| L3 Un-mixing | [`maps/<nuclide>_cps.tif` and `.geojson`](task4/results/maps/) | one Co-60 hotspot, two Cs-137 hotspots |
| L4 Tabletop 3D | [`tabletop.mp4`](task4/results/tabletop.mp4) | layers over Google Photorealistic 3D Tiles at the original site |
| L5 AR on site | web app, [on-site video](media/videos/ar-on-site.mp4), [task4/demo/](task4/demo/README.md) | <https://kam-bagr.jastr.dev/web/>, walked on a test site with the data relocated |

### Level 0: rough overview

<img src="task4/results/rough.png" width="480" alt="H*(10) rate raster on aerial imagery">

The survey CSV is read from the zip; the grid spacing, extent and orientation come from the data. The H\*(10) rate
is drawn on a log colour scale over Esri World Imagery, in place (EPSG:3045 to Web Mercator). Code:
`task4/hotspots/analysis/dose.py`.

### Level 1: isolines

<img src="deliverables/isolines_total.png" width="420" alt="1 and 10 µSv/h isolines over the H*(10) raster">

Isolines at 1, 10 and 100 µSv/h are traced on the **raw** grid, with each crossing interpolated in log10(H\*(10)),
because the dose falls off roughly exponentially around a source. We do not smooth: a Gaussian with σ = 1 cell lowers
the maximum from 49.6 to 28.8 µSv/h (−42 %) and moves the contours, and the jury compares polygons with the true field.
The smoothed and linear variants are reported in [`isolines.md`](task4/results/isolines.md) for comparison.
100 µSv/h is not reached. [`offlimits_band.geojson`](task4/results/offlimits_band.geojson) adds the k = 2 uncertainty
band around the 10 µSv/h off-limits line. Code: `task4/hotspots/analysis/isolines.py`. (The figure comes from the
independent recomputation in [task4/notebooks/](task4/notebooks/); the graded GeoJSON comes from the pipeline.)

### Level 2: what's there that should not be?

<img src="task4/results/summary_spectrum.png" width="520" alt="Summary spectrum, hot-minus-cold difference, identified peaks">

The summary spectrum (top panel) is dominated by natural K-40, U and Th, so presence is decided on the
hot-minus-cold difference spectrum (bottom panel), where the natural lines cancel. Each candidate line gets a Gaussian
fit with the detector's FWHM(E) on a quadratic continuum, plus centroid, width and second-line checks. The threshold
is the larger of 5 σ and the largest value of the same statistic at peak-free energies, calibrated with 100
null-injected trials per candidate.

| Nuclide | Verdict | Significance |
|---|---|---|
| Cs-137 | **present** | 254 σ |
| Co-60 | **present** | 50 σ (second line 1332 keV confirmed) |
| Co-57 | absent | 1.2 σ |
| Ir-192 | absent | 0.7 σ |

Windows, Currie detection limits and what "absent" means are in [`nuclides.md`](task4/results/nuclides.md).
`force:` in the config overrides a verdict by hand, for example after a check of the exported
[`spectra/*.n42`](task4/results/spectra/) in InterSpec. Code: `task4/hotspots/analysis/nuclides.py`, `spectra.py`.

### Level 3: un-mixing the field

<img src="task4/results/maps/Co-60_cps.png" width="380" alt="Co-60 net count-rate map"> <img src="task4/results/maps/Cs-137_cps.png" width="380" alt="Cs-137 net count-rate map">

For every cell: net photopeak area from a fixed-width Gaussian on a quadratic continuum, NNLS stripping of the
leaks from the other present nuclides, subtraction of the natural background (median of the cold area), and 1-cell
smoothing. Contours are drawn through cells significant at 5 σ. Absent nuclides still get rasters and error maps,
so the residual can be checked. Hotspots: Co-60 at 49.6 µSv/h, Cs-137 at 9.9 and 9.5 µSv/h. The Co-60 dose is 116×
the site's H\*(10) per count, more than photon energy explains, and the report flags it for a check with a handheld
dosimeter. Code: `task4/hotspots/analysis/unmix.py`, `hotspots.py`.

### Level 4: tabletop 3D

[![Tabletop (15 s preview, click for the full 1:10 video): the survey in 3D at the original site, layers per nuclide, our own 3D scan](media/videos/tabletop-preview.webp)](task4/results/tabletop.mp4)

*15 s preview, plays inline. Click it for the full 1:10 video.*

The simulator (`?mode=sim&view=tabletop`, CesiumJS) puts every layer on Google Photorealistic 3D Tiles at the
original site; without a Google key it falls back to the ČÚZK orthophoto. You orbit with the mouse and
switch layers on the left. The video then fades into our own Gaussian-splat scan of the NTK forecourt (phone video,
georeferenced to about 0.7 m RMS) with the dose painted on the ground, the data moved there by a rigid transform.
Live: <https://kam-bagr.jastr.dev/web/?mode=sim&site=original&view=tabletop> and
<https://kam-bagr.jastr.dev/web/site3d.html>.

<img src="media/screenshots/sim-tabletop.jpg" width="400" alt="Simulator tabletop on the orthophoto"> <img src="media/screenshots/site3d-splat.jpg" width="400" alt="3D site: splat scan with the dose on the ground">

### Level 5: AR on the real site

[![AR on site (20 s preview, click for the full 0:40 video): phone screen next to a second camera; anchor to the site, walk to the nearest hotspot, dose rate on the ground, layers, red means off limits](media/videos/ar-on-site-preview.webp)](media/videos/ar-on-site.mp4)

*20 s preview, plays inline. Click it for the full 0:40 video: the phone screen next to a second camera that shows
where the user stands, with the survey data placed on a test site.*

<img src="media/screenshots/start-screen.jpg" width="260" alt="Start screen: pick a site, Start AR">

One web app, no install. Android uses WebXR (ARCore); iPhone and iPad use camera AR in Safari or WebXR through the
Needle App Clip. Placement is locked to GPS and compass (Kalman filter on the fixes, compass and gyro fused for
heading) and tightened with the site's known points, two landmarks or the skyline. All layers can be switched on
site: the H\*(10) raster, the isolines, the per-nuclide maps and contours. The app guides you to each hotspot, warns
at the off-limits line, and hands a dig plan to the excavator crew as a QR code. The data can be moved to any site by
a rigid shift and rotation (`sites:` in `config.yaml`); the results stay in the original coordinates. Video and
how to reproduce the demo: [task4/demo/README.md](task4/demo/README.md).

### Re-runability: your own data

<img src="media/screenshots/manage.jpg" width="480" alt="Site management: upload a survey, place it, share it">

A new dataset of the same format runs with no code change:
`python -m hotspots run --config config.yaml --input Dataset2.zip --out results_hidden`, then
`python -m hotspots serve --config config.yaml --results results_hidden`. The viewer reads `manifest.json` at runtime,
so it shows the new results without a rebuild. In the hosted app, **Site management** does the same from the
browser: upload the zip, the server runs the pipeline, you place and share the site, and export the deliverables.

## How to install and run it

### Requirements

- **Python 3.12 or newer.** Developed on 3.14 (Windows 11); a fresh clone was installed and tested on 3.12, and the pipeline reproduced `REPORT.md` in a `python:3.12-slim` container. The dependencies are pinned in
  [task4/requirements.txt](task4/requirements.txt). [task4/pyproject.toml](task4/pyproject.toml) declares the
  package and the pytest settings, so `uv venv` and `uv pip install -r requirements.txt` also work.
- **Node.js 20+** is needed only for the viewer's unit tests. The web app has no build step. It is plain ES modules,
  and the libraries come from the jsDelivr CDN: CesiumJS 1.148.1, three.js 0.170.0, JSZip 3.10.1, MapLibre GL 6.21.0,
  and Spark 2.4.0 (splat pages only). The phone or browser needs internet access.
- **Minimal Linux images** (Docker `python:3.12-slim`) also need `apt-get install -y libexpat1` for rasterio.
- **Phones need HTTPS.** Without it, the browser blocks the camera, GPS, compass and WebXR. The local server
  serves HTTPS with a self-signed certificate by default.

### Install and run the pipeline

```sh
cd task4
python -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\Activate.ps1
pip install -r requirements.txt

python -m hotspots run --config config.yaml       # provided dataset -> results/ (about 10 s)
python -m hotspots run --config config.yaml --input /path/to/Dataset2.zip --out results_hidden   # hidden dataset
```

The committed `task4/results/` is the output of the first command. A new dataset of the same format needs no code
change. Grid spacing, extent and orientation are read from the data. You can force a nuclide verdict by hand in
`config.yaml` (`force: {Ir-192: false}`). The config keys are listed in [task4/README.md](task4/README.md#config-reference-configyaml).

### Run the app locally

```sh
python -m hotspots serve --config config.yaml                          # https://<LAN IP>:8443/, QR code in the console
python -m hotspots serve --config config.yaml --results results_hidden # show other results
python -m hotspots serve --config config.yaml --http --port 8000       # plain HTTP, desktop only
```

Open the printed URL on a phone on the same Wi-Fi and accept the certificate warning. Useful URL parameters:
`?site=fjfi|ntk|room|my-location`, `?mode=sim|ar|basic`, `?view=tabletop`, `?lang=cs|en`, `?dev=1` (developer
options, "Open zip" for packed results), `?nosw` (no service worker).

### Environment variables (all optional)

Set them in the environment or in `task4/.env`. Never commit that file. Only the names are listed here.

| Variable | Without it |
|---|---|
| `GOOGLE_MAPS_API_KEY` | No Google Photorealistic 3D Tiles. The simulator, tabletop and minimap use the ČÚZK orthophoto or OSM on flat ground, and the Google skyline is unavailable. A key can also be typed in under `?dev=1`. |
| `CESIUM_ION_TOKEN` | No Cesium world terrain or OSM buildings. |
| `HOTSPOTS_ADMIN_TOKEN` | Creating and deleting uploaded sites answers 403. Listing and viewing still work. |
| `HOTSPOTS_LOG_TOKEN` | With `--public-host` (a public server) the admin routes are closed: log upload and listing, the session list, live streams and stats. On a local server without `--public-host` they are open. |
| `HOTSPOTS_LIVE` | Default `off`: no live link. `optin`: an AR run streams its GPS log to the server only after the user starts the live link. `auto`: every AR run streams. |
| `HOTSPOTS_UPLOAD_LIMIT_GB` | Default 10 GB. When an upload would go over the limit, the oldest uploaded sites are deleted first. |
| `DISCORD_WEBHOOK` | Deploy script only: no deploy notification. |

### Tests

```sh
cd task4
python -m pytest -q                                   # about 5 to 7 minutes
node --test --test-reporter=tap web/js/test/*.test.mjs # viewer logic (geo, fusion, calibration, i18n, ...)
```

### Docker

```sh
docker compose up --build        # http://localhost:8000/web/
docker compose run --rm hotspots python -m hotspots run --config config.yaml   # recompute results inside the container
```

The [Dockerfile](Dockerfile) (`python:3.12-slim` plus `libexpat1`) copies `task4/` and `assignments/4/Dataset.zip`.
It serves the committed results over HTTP on port 8000, and keeps uploads, sessions and logs in the `/data` volume.
[docker-compose.yml](docker-compose.yml) passes the variables above through. Phones need HTTPS, so put a TLS proxy in
front (for example Caddy, as in [task4/deploy/Caddyfile](task4/deploy/Caddyfile)). Alternatively, override the
command with `serve --config config.yaml --host 0.0.0.0 --port 8443 --public-host <host LAN IP> --no-run`, publish
port 8443, and accept the self-signed certificate.

### Deployment (how the public site runs)

[task4/deploy/deploy.sh](task4/deploy/deploy.sh) uploads a `git archive` of `task4/` and `assignments/4/` to a
Linux VM. It builds a Python 3.12 venv with uv, re-runs the pipeline, installs
[hotspots.service](task4/deploy/hotspots.service) (systemd, `serve --http --host 127.0.0.1 --port 8000`) and
the [Caddyfile](task4/deploy/Caddyfile) (TLS reverse proxy), then swaps the new app in. The secrets live in
`/etc/hotspots.env` on the server. To deploy to your own server, set `DEPLOY_HOST`, `DEPLOY_DOMAIN` and `DEPLOY_KEY`;
the steps are in [Redeploy on your own server](task4/README.md#redeploy-on-your-own-server). What the server stores
about phones and sessions is listed in [Privacy](task4/README.md#privacy-what-the-server-receives).

## Repository structure

Task 4 is split into five parts. The dependencies point one way: the business logic knows nothing about the web.

| Part | Where | What it is |
|---|---|---|
| Business logic | `task4/hotspots/analysis`, `io`, `report` (+ `config.py`, `geo.py`, `pipeline.py`) | the pipeline as plain functions, no web framework; usable without the server |
| Backend | `task4/hotspots/server` | FastAPI app: `/web`, `/results`, `/api/*`, sites, sessions, readings, deliverables. Depends on the business logic, never the other way round (`tests/test_layering.py` checks it) |
| Frontend | `task4/web` | the PWA: HTML pages, `css/`, `js/{core,ar,sim,manage,share,i18n}`. `js/core` is pure (no DOM, no three.js) and tested under node (`web/js/test/core-purity.test.mjs` checks it) |
| Analysis | `task4/notebooks` | an independent recomputation of Levels 0 to 3 that writes `deliverables/`, with a cross-check against the pipeline, and a notebook that only calls the public API |
| Examples | `task4/examples` | small runnable scripts, one per action (table below) |

```mermaid
flowchart LR
  data[(assignments/4/Dataset.zip)] --> logic["hotspots.analysis + io + report<br/>(business logic)"]
  logic --> results[(task4/results/)]
  results --> server["hotspots.server<br/>(FastAPI backend)"]
  server --> web["task4/web<br/>(PWA frontend)"]
  notebooks[task4/notebooks] -. public API .-> logic
  examples[task4/examples] -. public API .-> logic
  examples -. HTTP .-> server
```

```text
README.md, LICENSE (MIT), LICENSE-docs-results.md (CC BY-SA 4.0), THIRD_PARTY.md, AI_USE.md,
Dockerfile, docker-compose.yml, .dockerignore
INFO.md, assignments/, knowledge-base/, docs/draft/   hackathon template and task briefs (assignments/4/Dataset.zip is the input)
docs/task4-solution.md        level-by-level solution write-up
media/                        screenshots and the app walkthrough video for this README
task4/
  config.yaml                 dataset settings: input, levels, nuclides, AR sites (fjfi, ntk, ...)
  config.ntk.yaml, config.dejvice.yaml   synthetic test datasets placed near NTK
  requirements.txt, pyproject.toml, package.json (node test script only)
  hotspots/                   Python package, CLI: python -m hotspots run|serve|synth|pack
    analysis/                 L0 dose map, L1 isolines, L2 nuclides and spectra, L3 unmixing, hotspots, depth, synthetic data
    io/                       survey CSV, GeoTIFF, N42 export, field readings, site import
    report/                   REPORT.md, viewer layers and manifest, deliverables zip
    server/                   FastAPI app, sites, sessions, readings and deliverables routes, analytics, certificates
    config.py, geo.py, pipeline.py   config, coordinates, the step order
  web/                        index.html (start, AR, simulator), open.html (QR share chooser), manage.html (site
                              management), plan.html / ops.html (dig sessions), admin.html, site3d.html, splat.html,
                              sw.js, css/
    js/core/                  pure maths: geo, fusion, calibration, skyline matching, ALARA, device tier
    js/ar/, js/sim/           AR modes (WebXR, camera AR, overlay, guidance, skyline) and the simulator and 3D views
    js/manage/, js/share/     site management and dig-session admin; sessions, QR sharing, open.html
    js/i18n/                  Czech and English
    js/test/                  node unit tests
  notebooks/                  Jupyter notebooks (see Analysis above)
  examples/                   runnable examples (see below)
  results/                    pipeline output for the provided dataset (the graded files, REPORT.md, tabletop.mp4)
  tests/                      pytest suite
  demo/                       link to the Level 5 on-site video
  docs/                       dev loop, field test, hand-over, depth estimation, splat view
  deploy/                     deploy.sh, systemd unit, Caddyfile
  tools/                      tabletop recorder, AR log replay
  splats/                     splat scene scripts: export, 3D Tiles, publish (no data)
  CREDITS.md                  third-party notices
deliverables/                 the analysis notebook's output: rough.png, isolines, nuclide verdicts and maps
```

### Examples

Run from `task4/` with the venv from [Install and run the pipeline](#install-and-run-the-pipeline). Each script
starts with a one-line purpose.

| Script | Action | Command |
|---|---|---|
| `examples/run_pipeline.py` | the full pipeline | `python examples/run_pipeline.py --out /tmp/run` |
| `examples/isolines_only.py` | the L1 isolines only | `python examples/isolines_only.py --out /tmp/l1` |
| `examples/nuclide_verdicts.py` | print the L2 verdict per nuclide | `python examples/nuclide_verdicts.py` |
| `examples/export_deliverables.py` | the deliverables zip of a results dir | `python examples/export_deliverables.py --results results --out /tmp/deliverables.zip` |
| `examples/api_client.py` | `/api/config`, `/api/sites`, `/results/manifest.json` of a running server | `python examples/api_client.py --base http://127.0.0.1:8000` |
| `examples/api_curl.sh` | the same calls with curl | `sh examples/api_curl.sh http://127.0.0.1:8000` |
| `examples/core_geo.mjs` | `web/js/core` under node: lat/lon to local metres, GPS and compass fusion | `node examples/core_geo.mjs` |

For the API examples, start a server first: `python -m hotspots serve --config config.yaml --http --port 8000`.

### Notebooks from a clean clone

```sh
cd task4
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt -r notebooks/requirements.txt
.venv/bin/python notebooks/run_notebook.py notebooks/pipeline.ipynb            # the public-API notebook
.venv/bin/python notebooks/run_notebook.py notebooks/manual_levels1-3.ipynb    # the independent recomputation
```

On Windows use `.venv\Scripts\python`. `run_notebook.py` runs the notebook headless with this venv as the kernel and
saves the outputs into it; the manual notebook fetches basemap tiles, so it needs network access.

## How the code works

**Pipeline** (`task4/hotspots/pipeline.py`, one module per step, the files are the interface):

| Step | Module (`task4/hotspots/`) | Method in one line |
|---|---|---|
| read | `io/survey.py` | CSV from a zip, directory or file. The grid, spacing and orientation come from the data. EPSG:3045. |
| L0 | `analysis/dose.py` | log-scale H\*(10) raster over Esri World Imagery (offline: no basemap) |
| L1 | `analysis/isolines.py` | contours on the raw grid with crossings interpolated in log10(H\*(10)); a linear comparison file; off-limits band at k = 2 |
| L2 | `analysis/nuclides.py`, `analysis/spectra.py` | hot minus cold mean spectra; a Gaussian peak fit with a fitted FWHM(E) on a quadratic continuum; a threshold calibrated on peak-free energies and null-injected scans; second-line and width checks; Currie detection limits |
| L3 | `analysis/unmix.py` | per-cell net photopeak area, stripping of leaks from the other present nuclides (NNLS on templates), subtraction of the natural background, 1-cell smoothing, contours through cells significant at 5 σ |
| hotspots | `analysis/hotspots.py`, `analysis/depth.py` | local maxima of at least 1 µSv/h, at least 5 m apart, tagged with the dominant nuclide; dose-vs-spectrum check; burial depth from the photopeak profile |
| export | `report/export_app.py`, `report/report.py`, `io/n42.py` | PNG layers and `manifest.json` for the viewer, `REPORT.md`, N42 spectra for InterSpec |

Results always stay in the original coordinates: GeoJSON in WGS 84, GeoTIFF in EPSG:3045. AR placement on another
site is a rigid shift and rotation applied in the viewer (`sites:` in the config, `manifest.json`). The old flat
module paths (`hotspots.l1_isolines`, `hotspots.server`, ...) still import, as aliases of the new modules.

**Server** (`task4/hotspots/server/app.py`, FastAPI): it serves `/web`, `/results` and `/api/config` (which keys are
set). The other routes are split by topic in `task4/hotspots/server/`:

- `sites.py` (+ `io/site_import.py`): uploaded sites. Each upload becomes a pipeline or conversion job with per-device
  ownership, a share key and the upload limit.
- `deliverables.py`: the assignment's files as a zip (built by `report/deliverables.py`).
- `sessions.py`: dig sessions with live status over Server-Sent Events.
- `readings.py`: import of field readings (parsed by `io/readings.py`).
- `analytics.py`: usage counters.

**Viewer** (`task4/web/js/`, ES modules; `core/` is pure logic tested in node):

- `start.js`, `start-sites.js`, `site-picker.js`, `lang-toggle.js`: the start screen, site choice and EN | CS switch.
- `data.js`: loads `manifest.json` or a zip.
- `core/geo.js`, `ar/overlay-math.js`, `ar/overlay.js`: the layer geometry.
- `ar/ar-webxr.js`: WebXR AR. `ar/ar-basic.js`: camera AR. `ar/ios-xr.js`: the App Clip hand-off.
- `core/fusion.js`: GPS, compass and walk fusion.
- `core/calib.js`, `ar/calib-ui.js`: anchors and landmarks.
- `core/skyline-core.js`, `ar/skyline*.js`: skyline heading lock.
- `ar/guidance.js`, `core/alara.js`, `ar/voice.js`, `ar/sonify.js`: guidance to the hotspots.
- `sim/simulator.js`, `sim/cesium-scene.js`: Level 4.
- `manage/manage*.js`: site management.
- `share/session*.js`, `share/open.js`, `share/share-qr.js`: sharing.
- `i18n/i18n.js`, `i18n/i18n-cs.js`: Czech and English.
- `../sw.js`: offline cache.

The old flat paths (`js/geo.js`, ...) are one-line re-exports for phones with a cached old shell.

Details: [docs/task4-solution.md](docs/task4-solution.md).

### Licences and credits

- Code: MIT ([LICENSE](LICENSE)).
- Documentation and results: CC BY-SA 4.0 ([LICENSE-docs-results.md](LICENSE-docs-results.md)), as the assignment
  requires: they are derived from the organizers' Task 4 survey data, which is CC BY-SA 4.0
  ([assignments/4/ASSIGNMENT.md](assignments/4/ASSIGNMENT.md), Rules).
- Third-party material keeps its own terms: [task4/CREDITS.md](task4/CREDITS.md) (pointer: [THIRD_PARTY.md](THIRD_PARTY.md)). That covers CesiumJS, three.js and the
  other CDN libraries, Google 3D Tiles terms, OpenStreetMap (ODbL), ČÚZK and Esri imagery, and the organizers' survey
  data.
- Use of AI tools: [AI_USE.md](AI_USE.md).
