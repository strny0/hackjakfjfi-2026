# Show Me the Hotspots

**🏆 1st place, [HackFJFI](https://hackfjfi.com/) winter 2026** (team *dozimaxxers*: Jakub Strnad, Štěpán Pressl, Ondřej Baštař).
HackFJFI is the hackathon of the Faculty of Nuclear Sciences and Physical Engineering, Czech Technical University in Prague (FJFI ČVUT),
run with the student association Chi Tau Upsilon and SÚJB, the Czech nuclear safety authority. It is held twice a year. The winter 2026 edition ran 4–7 December 2026
at Vector space in Prague: tasks were announced on Friday, solutions were due Saturday at 23:59, and teams presented to the commission on Monday.
Teams of up to four picked one of the tasks set by the Department of Dosimetry and Application of Ionizing Radiation (KDAIZ) and partner companies;
the prize pool was 50,000 CZK plus internships at partner companies.

HackFJFI 2026, Task 4 ([assignment](assignments/4/ASSIGNMENT.md)). A Python pipeline for analyzing gamma-spectrometric survey data, paired with a browser-based AR viewer for field inspection.

> **Hosted demo (no installation required):** **~~<https://kam-bagr.jastr.dev/web/>~~**
>
> ~~The hosted instance will remain online during evaluation.~~ **The hosted instance and the cloud.jastr.dev file share were shut down after the hackathon (2026-12-08).** Run it locally, see [Installation and usage](#installation-and-usage).

**Judges' walkthrough (3:32): how to check every level in the app.** [![Judges' walkthrough (20 s preview, click for the full 3:32 video): one-command run, Level 0-3 results, import a dataset, layers, export deliverables, share to a phone, Level 5 AR, Level 4 tabletop](media/videos/judges-walkthrough-preview.webp)](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/judges-walkthrough.mp4)

*Click to watch the full 3:32 video ([1080p](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/judges-walkthrough-1080p.mp4)). Each step has a caption saying where to click or which URL to open.*

**Videos:** [Judges' walkthrough](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/judges-walkthrough.mp4) (3:32, 9.2 MB) | [Level 5 AR on-site](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/ar-on-site.mp4) (0:40, 9.1 MB) | [App walkthrough](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/app-demo.mp4) (1:53, 6.5 MB) | [Level 4 tabletop](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/tabletop.mp4) (1:30, 7.4 MB). The links play in the browser (hosted on Hugging Face; copies are in the repo under `media/videos/` and `task4/results/`). Full-resolution exports and raw phone recordings are available at ~~<https://cloud.jastr.dev/s/hackjakfjfi-upload>~~.

## Where the submission files are

Everything for Task 4 lives under `task4/`; the repository root holds the licences, `AI_USE.md` and Docker files.

- **Graded deliverables (Levels 0–4):** [`task4/results/`](task4/results/), written by the pipeline (`rough.png`, `isolines_total.geojson`, `summary_spectrum.png`, `nuclides.md`, `maps/<nuclide>_cps.*`, `tabletop.mp4`), in the original coordinates.
- **Config:** [`task4/config.yaml`](task4/config.yaml) (input path, levels, nuclides, relocation `sites:`).
- **Pinned requirements:** [`task4/requirements.txt`](task4/requirements.txt).
- **Level 5 demo:** [`task4/demo/`](task4/demo/README.md).
- The root [`deliverables/`](deliverables/) folder is **not** the graded output: it is an independent notebook recomputation of Levels 0–3, kept only to cross-check the pipeline.

## Quickstart

Requires [uv](https://docs.astral.sh/uv/getting-started/installation/) (which will fetch Python 3.12 automatically if needed) and internet access so the web client can load its CDN libraries. If uv reports that Python downloads are set to manual (distro-packaged uv, e.g. Fedora), run `uv python install 3.12` first, or use `uv venv --python 3.12 --python-downloads automatic`.

```sh
cd task4
uv venv --python 3.12
uv pip install -r requirements.txt
uv run --no-sync python -m hotspots run --config config.yaml     # recompute results/ from the provided dataset
uv run --no-sync python -m hotspots serve --config config.yaml   # https://<LAN IP>:8443/, prints a QR code
```

Open the printed URL on the host machine or a phone on the same Wi-Fi network and accept the self-signed certificate prompt. `--no-sync` prevents `uv` from re-syncing against `pyproject.toml`, which does not declare runtime dependencies.

To run via Docker instead, execute `docker compose up --build` and open <http://localhost:8000/web/>. See [Installation and usage](#installation-and-usage) for additional options.

## Results by level

All files in `task4/results/` are generated in one pass by `python -m hotspots run --config config.yaml`. For the complete technical write-up, see [docs/task4-solution.md](docs/task4-solution.md); for the one-page summary, see [task4/results/REPORT.md](task4/results/REPORT.md).

| Level | Deliverable | Result on the provided dataset |
|---|---|---|
| L0 Rough overview | [`rough.png`](task4/results/rough.png) | H\*(10) raster over aerial imagery (Letná, Prague) |
| L1 Contour lines | [`isolines_total.geojson`](task4/results/isolines_total.geojson), [`isolines.md`](task4/results/isolines.md) | 1 µSv/h: 1311 m², 10 µSv/h: 23.2 m², 100 µSv/h not reached (max 49.6 µSv/h) |
| L2 Nuclides | [`summary_spectrum.png`](task4/results/summary_spectrum.png), [`nuclides.md`](task4/results/nuclides.md) | Cs-137 and Co-60 present; Co-57 and Ir-192 absent |
| L3 Un-mixing | [`maps/<nuclide>_cps.tif` and `.geojson`](task4/results/maps/) | One Co-60 hotspot, two Cs-137 hotspots |
| L4 Tabletop 3D | [`tabletop.mp4`](task4/results/tabletop.mp4) ([watch](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/tabletop.mp4)) | Survey layers rendered over Google Photorealistic 3D Tiles at the original site |
| L5 AR on-site | Web app, [on-site video](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/ar-on-site.mp4), [task4/demo/](task4/demo/README.md) | ~~<https://kam-bagr.jastr.dev/web/>~~, field-tested with survey data relocated to a test site |

### Level 0: rough overview

<img src="task4/results/rough.png" width="480" alt="H*(10) rate raster on aerial imagery">

The pipeline reads the survey CSV directly from the zip archive and infers grid spacing, extent, and orientation from the coordinates. H\*(10) dose rates are rendered on a logarithmic color scale over Esri World Imagery, reprojected from EPSG:3045 to Web Mercator (`task4/hotspots/analysis/dose.py`).

### Level 1: isolines

<img src="deliverables/isolines_total.png" width="420" alt="1 and 10 µSv/h isolines over the H*(10) raster">

Isolines at 1, 10, and 100 µSv/h are extracted from the **unsmoothed** grid, with cell crossings interpolated in $\log_{10}(H^*(10))$ to match the roughly exponential falloff around point sources. Smoothing is deliberately avoided: applying a $\sigma = 1$ cell Gaussian lowers the peak from 49.6 to 28.8 µSv/h (−42 %) and shifts contour boundaries away from the true field. Linear and smoothed variants are still included in [`isolines.md`](task4/results/isolines.md) for comparison.

The 100 µSv/h threshold is not reached. [`offlimits_band.geojson`](task4/results/offlimits_band.geojson) adds a $k = 2$ uncertainty band around the 10 µSv/h exclusion contour (`task4/hotspots/analysis/isolines.py`). *(The plot above is from the independent verification notebook in [task4/notebooks/](task4/notebooks/); the graded GeoJSON is produced by the pipeline.)*

### Level 2: nuclide identification

<img src="task4/results/summary_spectrum.png" width="520" alt="Summary spectrum, hot-minus-cold difference, identified peaks">

Natural K-40, U, and Th lines dominate the raw summary spectrum (top), so nuclide detection runs on the hot-minus-cold difference spectrum (bottom) where natural background cancels out. Each candidate peak is fitted with a Gaussian constrained by the detector's fitted $\text{FWHM}(E)$ over a quadratic continuum, followed by centroid, width, and secondary-line checks. The detection threshold is set to the greater of $5\sigma$ or the maximum response observed at peak-free energies, calibrated across 100 null-injected trials per candidate.

| Nuclide | Verdict | Significance |
|---|---|---|
| Cs-137 | **present** | 254 σ |
| Co-60 | **present** | 50 σ (1332 keV secondary line confirmed) |
| Co-57 | absent | 1.2 σ |
| Ir-192 | absent | 0.7 σ |

Energy windows, Currie detection limits, and the formal definition of "absent" are documented in [`nuclides.md`](task4/results/nuclides.md). Individual verdicts can be manually overridden via `force:` in `config.yaml` (e.g., after inspecting the exported [`spectra/*.n42`](task4/results/spectra/) files in InterSpec). Implementation: `task4/hotspots/analysis/nuclides.py`, `spectra.py`.

### Level 3: un-mixing the field

<img src="task4/results/maps/Co-60_cps.png" width="380" alt="Co-60 net count-rate map"> <img src="task4/results/maps/Cs-137_cps.png" width="380" alt="Cs-137 net count-rate map">

For each grid cell, the pipeline extracts net photopeak areas using a fixed-width Gaussian on a quadratic continuum, strips cross-talk from other detected nuclides via NNLS, subtracts the natural background (median of the cold region), and applies 1-cell smoothing. Contours trace regions exceeding $5\sigma$ significance. Rasters and uncertainty maps are still generated for absent nuclides so residuals can be verified.

Detected hotspots are Co-60 at 49.6 µSv/h and two Cs-137 peaks at 9.9 and 9.5 µSv/h. The Co-60 peak exhibits a dose-to-count ratio 116× the site median—more than photon energy alone accounts for—so the report flags it for confirmation with a handheld dosimeter. Implementation: `task4/hotspots/analysis/unmix.py`, `hotspots.py`.

### Level 4: tabletop 3D

[![Tabletop (17 s preview, click for the full 1:30 video): the survey in 3D at the original site, layers per nuclide, our own 3D scan, the AR miniature on a real floor](media/videos/tabletop-preview.webp)](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/tabletop.mp4)

*17 s inline preview; click to watch the full 1:30 video.*

In tabletop mode (`?mode=sim&view=tabletop`), CesiumJS drapes all survey layers onto Google Photorealistic 3D Tiles at the original Letná site, falling back to ČÚZK orthophotos when no Google API key is configured. The video transitions from the Cesium view to our own phone-captured Gaussian-splat scan of the NTK forecourt (georeferenced to ~0.7 m RMS), with the dose map projected onto the ground via a rigid transform.

The last scene is the same scan as an AR miniature, recorded on a phone in Chrome (WebXR): the splat with the dose
painted on it stands on a real floor and you walk around it. This is the "miniature of the site on a table in AR"
option of the brief, with the data relocated to the NTK scan; the Google 3D part above is the view at the original site.

Live views: ~~<https://kam-bagr.jastr.dev/web/?mode=sim&site=original&view=tabletop>~~ and ~~<https://kam-bagr.jastr.dev/web/site3d.html>~~.

<img src="media/screenshots/sim-tabletop.jpg" width="400" alt="Simulator tabletop on the orthophoto"> <img src="media/screenshots/site3d-splat.jpg" width="400" alt="3D site: splat scan with the dose on the ground">

### Level 5: AR on-site

[![AR on site (20 s preview, click for the full 0:40 video): phone screen next to a second camera; anchor to the site, walk to the nearest hotspot, dose rate on the ground, layers, red means off limits](media/videos/ar-on-site-preview.webp)](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/ar-on-site.mp4)

*20 s inline preview; click to watch the full 0:40 split-screen recording showing the phone display alongside a third-person camera on the test site.*

<img src="media/screenshots/start-screen.jpg" width="260" alt="Start screen: pick a site, Start AR">

The viewer runs directly in the browser with no app installation. Android uses WebXR (ARCore), while iOS devices use Safari camera AR or WebXR via the Needle App Clip.

Pose estimation starts from Kalman-filtered GPS fixes paired with compass-gyroscope heading fusion, and can be refined on-site using known anchor points, two-landmark alignment, or skyline matching. Users can toggle the H\*(10) raster, isolines, and per-nuclide maps in real time. The interface provides navigation to each hotspot, alerts when approaching the exclusion boundary, and exports a dig plan as a QR code for the excavation crew. Surveys can be relocated to any test site via a rigid translation and rotation (`sites:` in `config.yaml`) while keeping all output deliverables in their original coordinate system. Demo reproduction steps are in [task4/demo/README.md](task4/demo/README.md).

### Running on new datasets

<img src="media/screenshots/manage.jpg" width="480" alt="Site management: upload a survey, place it, share it">

Any dataset matching the input schema runs without code changes:

```sh
python -m hotspots run --config config.yaml --input Dataset2.zip --out results_hidden
python -m hotspots serve --config config.yaml --results results_hidden
```

Because the viewer loads `manifest.json` at runtime, new results appear immediately without rebuilding the frontend. On the hosted server, **Site management** exposes the same workflow in the browser: upload a zip archive, let the server run the pipeline, position and share the site, and download the deliverables bundle.

## Installation and usage

### Requirements

- **Python 3.12+.** Developed on Python 3.14 (Windows 11) and verified on a clean Python 3.12 install as well as `python:3.12-slim` (reproducing `REPORT.md`). Dependencies are pinned in [task4/requirements.txt](task4/requirements.txt). [task4/pyproject.toml](task4/pyproject.toml) defines package metadata and pytest configuration, so `uv venv` and `uv pip install -r requirements.txt` work out of the box.
- **Node.js 20+** (only required for frontend unit tests). The web app uses plain ES modules with no build step and loads its third-party libraries from jsDelivr: CesiumJS 1.148.1, three.js 0.170.0, JSZip 3.10.1, MapLibre GL 6.21.0, and Spark 2.4.0 (splat views only). Client devices therefore require internet access.
- **Minimal Linux containers** (`python:3.12-slim`) require `apt-get install -y libexpat1` for `rasterio`.
- **HTTPS for mobile devices.** Mobile browsers block camera, GPS, compass, and WebXR APIs over plain HTTP. The built-in server defaults to HTTPS using a self-signed certificate.

### Running the pipeline

```sh
cd task4
python -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\Activate.ps1
pip install -r requirements.txt

python -m hotspots run --config config.yaml                                                    # provided dataset -> results/ (~10 s)
python -m hotspots run --config config.yaml --input /path/to/Dataset2.zip --out results_hidden # custom dataset
```

The committed `task4/results/` directory was generated by the first command. Grid spacing, extent, and orientation are detected automatically from the input CSV. Nuclide verdicts can be overridden in `config.yaml` (e.g., `force: {Ir-192: false}`). All configuration options are documented in [task4/README.md](task4/README.md#config-reference-configyaml).

### Running the web app locally

```sh
python -m hotspots serve --config config.yaml                          # https://<LAN IP>:8443/ + console QR code
python -m hotspots serve --config config.yaml --results results_hidden # serve an alternate results directory
python -m hotspots serve --config config.yaml --http --port 8000       # plain HTTP (desktop only)
```

Open the printed URL on a phone on the same Wi-Fi network and accept the self-signed certificate warning. Supported URL parameters:

- `?site=fjfi|ntk|room|my-location` — select preset or live location
- `?mode=sim|ar|basic` — switch between simulator, WebXR, and camera AR
- `?view=tabletop` — start in tabletop 3D view
- `?lang=cs|en` — switch UI language
- `?dev=1` — enable developer tools (including "Open zip" for local result archives and manual API key entry)
- `?nosw` — bypass the service worker

### Environment variables

All environment variables are optional and can be placed in `task4/.env` (never committed).

> [!TIP]
> **Map keys are optional.** The Google Maps API key (Map Tiles API) and the Cesium ion token are **not needed**
> for any part of the app: the pipeline, the results, the AR modes, the simulator, the tabletop and site management
> all work without them, using free open data (ČÚZK orthophotos, OpenStreetMap tiles and OpenFreeMap buildings on
> flat terrain). The keys only give higher-quality visuals: Google Photorealistic 3D Tiles, Cesium world terrain and
> ion buildings, and the skyline lock in AR. To get them:
>
> - `GOOGLE_MAPS_API_KEY`: create a key in the [Google Cloud console](https://console.cloud.google.com/apis/credentials) and enable the [Map Tiles API](https://console.cloud.google.com/apis/library/tile.googleapis.com) for its project (see [Google's guide](https://developers.google.com/maps/documentation/tile/get-api-key)).
> - `CESIUM_ION_TOKEN`: sign up at [Cesium ion](https://ion.cesium.com/signup) and create a token under [Access Tokens](https://ion.cesium.com/tokens).

| Variable | Behavior when unset |
|---|---|
| `GOOGLE_MAPS_API_KEY` | Disables Google Photorealistic 3D Tiles and Google skyline matching. The simulator, tabletop, and minimap fall back to ČÚZK orthophotos or flat OSM tiles. A key can also be entered manually under `?dev=1`. |
| `CESIUM_ION_TOKEN` | Disables Cesium world terrain (the ground is flat) and Cesium ion buildings; buildings come from OpenStreetMap (OpenFreeMap vector tiles) instead. |
| `HOTSPOTS_ADMIN_TOKEN` | Not needed to create sites: anyone may upload (no token, 10 uploads per hour per client address, each site owned by the uploading device). The token lets you delete or manage any site and list all of them; without it, deleting someone else's site answers `403`, with a wrong token `401`. |
| `HOTSPOTS_LOG_TOKEN` | On public instances (`--public-host`), locks down admin routes (log upload/listing, session list, live streams, stats). Left open on local servers without `--public-host`. |
| `HOTSPOTS_LIVE` | Defaults to `off` (no telemetry streaming). `optin` streams GPS logs only after the user enables the live link; `auto` streams every AR run. |
| `HOTSPOTS_UPLOAD_LIMIT_GB` | Defaults to 10 GB. When an upload exceeds the quota, the oldest uploaded sites are pruned first. |
| `DISCORD_WEBHOOK` | Used only by the deploy script; disables deployment notifications when unset. |

### Running tests

```sh
cd task4
python -m pytest -q                                   # ~5–7 minutes
node --test --test-reporter=tap web/js/test/*.test.mjs # pure JS logic (geo, fusion, calibration, i18n, ...)
```

### Docker

```sh
docker compose up --build                                                     # http://localhost:8000/web/
docker compose run --rm hotspots python -m hotspots run --config config.yaml  # recompute results in the container
```

The `run` command writes into the throwaway container (`--rm`), so the results are lost when it exits. `docker-compose.yml` mounts only the `/data` volume (uploads, sessions, logs), not `./task4/results`; to keep the output, add `-v ./task4/results:/app/task4/results`.

The [Dockerfile](Dockerfile) (`python:3.12-slim` + `libexpat1`) bundles `task4/` and `assignments/4/Dataset.zip`, serves the committed results over HTTP on port 8000, and persists uploads, sessions, and logs in `/data`. [docker-compose.yml](docker-compose.yml) forwards the environment variables listed above.

Because mobile devices require HTTPS, either place a TLS reverse proxy in front of the container (such as [task4/deploy/Caddyfile](task4/deploy/Caddyfile)) or override the container command with `serve --config config.yaml --host 0.0.0.0 --port 8443 --public-host <host LAN IP> --no-run`, expose port 8443, and accept the self-signed certificate.

### Deployment

[task4/deploy/deploy.sh](task4/deploy/deploy.sh) ships a `git archive` of `task4/` and `assignments/4/` to a Linux VM, creates a Python 3.12 venv with `uv`, runs the pipeline, installs [hotspots.service](task4/deploy/hotspots.service) (`serve --http --host 127.0.0.1 --port 8000`) behind [Caddyfile](task4/deploy/Caddyfile), and switches over to the new release. Secrets are stored in `/etc/hotspots.env` on the host.

To deploy to your own server, configure `DEPLOY_HOST`, `DEPLOY_DOMAIN`, and `DEPLOY_KEY` as described in [Redeploy on your own server](task4/README.md#redeploy-on-your-own-server). Details on what telemetry and session data the server retains are listed in [Privacy](task4/README.md#privacy-what-the-server-receives).

## Repository structure

Task 4 is organized into five layers with strict one-way dependencies—the analysis pipeline has no knowledge of the web server.

| Layer | Path | Role |
|---|---|---|
| Core pipeline | `task4/hotspots/analysis`, `io`, `report` (+ `config.py`, `geo.py`, `pipeline.py`) | Pure Python analysis and export modules with no web framework dependencies; runnable standalone |
| Backend | `task4/hotspots/server` | FastAPI server exposing `/web`, `/results`, `/api/*`, sites, sessions, field readings, and deliverables. Imports the core pipeline, never vice versa (enforced by `tests/test_layering.py`) |
| Frontend | `task4/web` | PWA with HTML entry points, `css/`, and `js/{core,ar,sim,manage,share,i18n}`. `js/core` has no DOM or three.js dependencies (enforced by `web/js/test/core-purity.test.mjs`) |
| Analysis notebooks | `task4/notebooks` | Independent recomputation of Levels 0–3 writing to `deliverables/` for cross-checking against the pipeline, plus a notebook exercising only the public Python API |
| Examples | `task4/examples` | Minimal standalone scripts covering individual pipeline, API, and JS core workflows |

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
INFO.md, assignments/, knowledge-base/, docs/draft/   hackathon template and briefs (input: assignments/4/Dataset.zip)
docs/task4-solution.md        full level-by-level technical write-up
media/                        README screenshots and walkthrough videos
task4/
  config.yaml                 survey config: input path, thresholds, nuclides, AR sites (fjfi, ntk, ...)
  config.ntk.yaml, config.dejvice.yaml   synthetic test datasets placed near NTK
  requirements.txt, pyproject.toml, package.json (Node test runner script only)
  hotspots/                   Python package and CLI: python -m hotspots run|serve|synth|pack
    analysis/                 L0 dose map, L1 isolines, L2 nuclides/spectra, L3 unmixing, hotspots, depth, synthetic data
    io/                       survey CSV reader, GeoTIFF, N42 export, field readings, site import
    report/                   REPORT.md generator, viewer layers/manifest, deliverables zip
    server/                   FastAPI app, sites, sessions, readings, deliverables, analytics, self-signed TLS
    config.py, geo.py, pipeline.py   configuration, coordinate transforms, pipeline orchestration
  web/                        index.html (start/AR/sim), open.html (QR share chooser), manage.html (site manager),
                              plan.html / ops.html (dig sessions), admin.html, site3d.html, splat.html, sw.js, css/
    js/core/                  pure math: geo transforms, sensor fusion, calibration, skyline matching, ALARA, device tiers
    js/ar/, js/sim/           WebXR/camera AR, overlays, guidance, skyline lock, simulator, and 3D views
    js/manage/, js/share/     site management, dig-session admin, session state, QR sharing
    js/i18n/                  Czech and English strings
    js/test/                  Node unit tests
  notebooks/                  Jupyter notebooks (independent recomputation and public API demo)
  examples/                   runnable example scripts
  results/                    committed pipeline output for the provided dataset (graded files, REPORT.md, tabletop.mp4)
  tests/                      pytest suite
  demo/                       Level 5 on-site video links and reproduction instructions
  docs/                       dev loop, field testing, hand-over, depth estimation, splat rendering
  deploy/                     deploy.sh, systemd unit, Caddyfile
  tools/                      tabletop video recorder, AR log replay
  splats/                     splat export, 3D Tiles, and publishing scripts (data excluded)
  CREDITS.md                  third-party license notices
deliverables/                 independent notebook output for cross-checking the pipeline (not the graded files)
```

### Examples

Run from `task4/` using the virtual environment from [Running the pipeline](#running-the-pipeline):

| Script | Description | Command |
|---|---|---|
| `examples/run_pipeline.py` | Run the full pipeline | `python examples/run_pipeline.py --out /tmp/run` |
| `examples/isolines_only.py` | Compute Level 1 isolines only | `python examples/isolines_only.py --out /tmp/l1` |
| `examples/nuclide_verdicts.py` | Print Level 2 nuclide verdicts | `python examples/nuclide_verdicts.py` |
| `examples/export_deliverables.py` | Package a results directory into a deliverables zip | `python examples/export_deliverables.py --results results --out /tmp/deliverables.zip` |
| `examples/api_client.py` | Query `/api/config`, `/api/sites`, and `/results/manifest.json` | `python examples/api_client.py --base http://127.0.0.1:8000` |
| `examples/api_curl.sh` | Same API calls using `curl` | `sh examples/api_curl.sh http://127.0.0.1:8000` |
| `examples/core_geo.mjs` | Exercise `web/js/core` in Node (WGS 84 to local meters, GPS/compass fusion) | `node examples/core_geo.mjs` |

The API examples expect a local server running via `python -m hotspots serve --config config.yaml --http --port 8000`.

### Running the notebooks

```sh
cd task4
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt -r notebooks/requirements.txt
.venv/bin/python notebooks/run_notebook.py notebooks/pipeline.ipynb            # public API walkthrough
.venv/bin/python notebooks/run_notebook.py notebooks/manual_levels1-3.ipynb    # independent verification
```

On Windows, substitute `.venv\Scripts\python`. `run_notebook.py` executes each notebook headless against the venv kernel and writes outputs back in place. The manual verification notebook fetches basemap tiles and requires network access.

## How it works

**Pipeline** (`task4/hotspots/pipeline.py` — one module per stage, communicating through output files):

| Stage | Module (`task4/hotspots/`) | Summary |
|---|---|---|
| Ingest | `io/survey.py` | Loads survey CSV from a zip, directory, or file; infers grid spacing, extent, and orientation in EPSG:3045 |
| L0 | `analysis/dose.py` | Renders a log-scale H\*(10) raster over Esri World Imagery (omits basemap when offline) |
| L1 | `analysis/isolines.py` | Traces contours on the raw grid via $\log_{10}(H^*(10))$ interpolation; writes a linear comparison file and $k = 2$ exclusion band |
| L2 | `analysis/nuclides.py`, `analysis/spectra.py` | Computes hot-minus-cold mean spectra, fits Gaussians with $\text{FWHM}(E)$ on a quadratic continuum, calibrates thresholds on peak-free energies and null injections, validates secondary lines and peak widths, and computes Currie detection limits |
| L3 | `analysis/unmix.py` | Extracts per-cell net photopeak areas, strips cross-talk via NNLS against templates, subtracts natural background, applies 1-cell smoothing, and traces $5\sigma$ contours |
| Hotspots | `analysis/hotspots.py`, `analysis/depth.py` | Detects local maxima $\ge 1\text{ }\mu\text{Sv/h}$ separated by at least 5 m, tags dominant nuclides, cross-checks dose against spectrum counts, and estimates burial depth from photopeak profiles |
| Export | `report/export_app.py`, `report/report.py`, `io/n42.py` | Writes PNG overlays and `manifest.json` for the web client, `REPORT.md`, and N42 spectra for InterSpec |

Pipeline outputs always remain in their original coordinate systems (GeoJSON in WGS 84, GeoTIFF in EPSG:3045). Relocating a survey for AR field testing is handled purely in the viewer via a rigid shift and rotation configured under `sites:` and exported to `manifest.json`. Legacy flat module paths (`hotspots.l1_isolines`, `hotspots.server`, etc.) remain available as compatibility aliases.

**Backend** (`task4/hotspots/server/app.py`, FastAPI) serves `/web`, `/results`, and `/api/config` (reporting which optional keys are configured), with route modules split by domain under `task4/hotspots/server/`:

- `sites.py` (+ `io/site_import.py`): uploaded survey processing with per-device ownership, share keys, and disk-quota pruning.
- `deliverables.py`: on-demand zip export of graded deliverables (assembled by `report/deliverables.py`).
- `sessions.py`: excavation sessions with live status updates over Server-Sent Events (SSE).
- `readings.py`: ingestion of handheld field measurements (parsed by `io/readings.py`).
- `analytics.py`: basic usage counters.

**Frontend** (`task4/web/js/`, plain ES modules; `core/` is pure logic unit-tested in Node):

- `start.js`, `start-sites.js`, `site-picker.js`, `lang-toggle.js`: start screen, site selector, and EN/CS toggle.
- `data.js`: loads `manifest.json` or local zip bundles.
- `core/geo.js`, `ar/overlay-math.js`, `ar/overlay.js`: coordinate projection and overlay geometry.
- `ar/ar-webxr.js`, `ar/ar-basic.js`, `ar/ios-xr.js`: WebXR session, camera AR fallback, and iOS App Clip hand-off.
- `core/fusion.js`: GPS, compass, and dead-reckoning fusion.
- `core/calib.js`, `ar/calib-ui.js`: anchor and landmark alignment.
- `core/skyline-core.js`, `ar/skyline*.js`: skyline-based heading lock.
- `ar/guidance.js`, `core/alara.js`, `ar/voice.js`, `ar/sonify.js`: hotspot navigation, ALARA logic, voice cues, and Geiger-style audio feedback.
- `sim/simulator.js`, `sim/cesium-scene.js`: Level 4 desktop simulator and 3D views.
- `manage/manage*.js`: site upload and dig-session administration.
- `share/session*.js`, `share/open.js`, `share/share-qr.js`: session sharing and QR hand-off.
- `i18n/i18n.js`, `i18n/i18n-cs.js`: English and Czech localization.
- `../sw.js`: service worker offline cache.

Legacy flat script paths (`js/geo.js`, etc.) are kept as single-line re-exports for clients with an older cached app shell.

Further implementation details are in [docs/task4-solution.md](docs/task4-solution.md).

### Licenses and credits

- **Code:** MIT ([LICENSE](LICENSE)).
- **Documentation and results:** CC BY-SA 4.0 ([LICENSE-docs-results.md](LICENSE-docs-results.md)), as required for works derived from the organizers' Task 4 survey dataset ([assignments/4/ASSIGNMENT.md](assignments/4/ASSIGNMENT.md), Rules).
- **Third-party components:** Governed by their respective licenses as listed in [task4/CREDITS.md](task4/CREDITS.md) (see also [THIRD_PARTY.md](THIRD_PARTY.md)), covering CesiumJS, three.js, other CDN dependencies, Google 3D Tiles, OpenStreetMap (ODbL), ČÚZK and Esri imagery, and the organizers' survey data.
- **AI disclosure:** [AI_USE.md](AI_USE.md).
