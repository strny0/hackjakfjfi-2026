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

- **Graded deliverables (Levels 0–4):** [`task4/results/`](task4/results/), written by the pipeline (`rough.png`, `isolines_total.geojson`, `summary_spectrum.png`, `nuclides.md`, `maps/<nuclide>_cps.*`) plus the hand-made `tabletop.mp4`, in the original coordinates.
- **Config:** [`task4/config.yaml`](task4/config.yaml) (input path, levels, nuclides, relocation `sites:`).
- **Pinned requirements:** [`task4/requirements.txt`](task4/requirements.txt).
- **Level 5 demo:** [`task4/demo/`](task4/demo/README.md).
- The root [`deliverables/`](deliverables/) folder is **not** the graded output: it is an independent notebook recomputation of Levels 0–3, kept only to cross-check the pipeline.

## Quickstart

Requires Python 3.12+ (or [uv](https://docs.astral.sh/uv/), which fetches it) and internet access for the web app's CDN libraries.

```sh
cd task4
python -m venv .venv                       # or: uv venv --python 3.12
.venv/bin/pip install -r requirements.txt  # or: uv pip install -r requirements.txt
.venv/bin/python -m hotspots run --config config.yaml     # recompute results/ from the provided dataset
.venv/bin/python -m hotspots serve --config config.yaml   # https://<LAN IP>:8443/, prints a QR code
```

On Windows use `.venv\Scripts\python`. Open the printed URL on the host or on a phone on the same Wi-Fi and accept the self-signed certificate. With Docker: `docker compose up --build`, then <http://localhost:8000/web/>.

Everything else (the modules, each app on its own, the config, the upload API, tests) is in [task4/README.md](task4/README.md).

## Results by level

All files in `task4/results/` come from one `python -m hotspots run --config config.yaml`. Write-up: [docs/task4-solution.md](docs/task4-solution.md); one-page summary: [task4/results/REPORT.md](task4/results/REPORT.md).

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

The survey CSV is read straight from the zip; grid spacing, extent and orientation come from the coordinates. H\*(10) is drawn on a log colour scale over Esri World Imagery (`task4/hotspots/analysis/dose.py`).

### Level 1: isolines

<img src="deliverables/isolines_total.png" width="420" alt="1 and 10 µSv/h isolines over the H*(10) raster">

Isolines at 1, 10 and 100 µSv/h come from the **unsmoothed** grid, with crossings interpolated in $\log_{10}(H^*(10))$ because dose falls off roughly exponentially around a source. A $\sigma = 1$ cell Gaussian would lower the peak from 49.6 to 28.8 µSv/h, so smoothing is only reported for comparison in [`isolines.md`](task4/results/isolines.md). 100 µSv/h is not reached. [`offlimits_band.geojson`](task4/results/offlimits_band.geojson) is a $k = 2$ band around the 10 µSv/h line (`task4/hotspots/analysis/isolines.py`). *(The plot is from the verification notebook in [task4/notebooks/](task4/notebooks/); the graded GeoJSON comes from the pipeline.)*

### Level 2: nuclide identification

<img src="task4/results/summary_spectrum.png" width="520" alt="Summary spectrum, hot-minus-cold difference, identified peaks">

Natural K-40, U and Th lines dominate the summary spectrum (top), so the test runs on the hot-minus-cold difference (bottom), where they cancel. Each candidate peak is a Gaussian with the fitted $\text{FWHM}(E)$ on a quadratic continuum, with centroid, width and second-line checks. The threshold is the larger of $5\sigma$ and the largest response at peak-free energies, calibrated on 100 null-injected trials per candidate.

| Nuclide | Verdict | Significance |
|---|---|---|
| Cs-137 | **present** | 254 σ |
| Co-60 | **present** | 50 σ (1332 keV secondary line confirmed) |
| Co-57 | absent | 1.2 σ |
| Ir-192 | absent | 0.7 σ |

Windows, Currie detection limits and what "absent" means: [`nuclides.md`](task4/results/nuclides.md). `force:` in `config.yaml` overrides a verdict, e.g. after checking the exported [`spectra/*.n42`](task4/results/spectra/) in InterSpec. Code: `task4/hotspots/analysis/nuclides.py` and the files it calls ([analysis README](task4/hotspots/analysis/README.md)).

### Level 3: un-mixing the field

<img src="task4/results/maps/Co-60_cps.png" width="380" alt="Co-60 net count-rate map"> <img src="task4/results/maps/Cs-137_cps.png" width="380" alt="Cs-137 net count-rate map">

Per grid cell: net photopeak area (fixed-width Gaussian on a quadratic continuum), NNLS stripping of the other detected nuclides, subtraction of the natural background (median of the cold area), 1-cell smoothing. Contours go through cells above $5\sigma$. Absent nuclides still get rasters, so the residual can be checked.

Hotspots: Co-60 at 49.6 µSv/h and two Cs-137 peaks at 9.9 and 9.5 µSv/h. The Co-60 peak has 116 times the site's median dose-per-count ratio, more than photon energy explains, so the report flags it for a check with a handheld dosimeter (`task4/hotspots/analysis/unmix.py`, `hotspots.py`).

### Level 4: tabletop 3D

[![Tabletop (17 s preview, click for the full 1:30 video): the survey in 3D at the original site, layers per nuclide, our own 3D scan, the AR miniature on a real floor](media/videos/tabletop-preview.webp)](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/tabletop.mp4)

*17 s inline preview; click to watch the full 1:30 video.*

The simulator's tabletop view (`task4/web/sim.html?view=tabletop`, or `T`) drapes the survey layers on Google Photorealistic 3D Tiles at the original Letná site, or on ČÚZK orthophotos without a Google key. The video then moves to our own phone-captured Gaussian-splat scan of the NTK forecourt (georeferenced to about 0.7 m RMS) with the dose on the ground, and ends with that scan as an AR miniature on a real floor, recorded in Chrome (WebXR). That is the brief's "miniature of the site on a table in AR", with the data relocated to the scan.

Live views (shut down): ~~<https://kam-bagr.jastr.dev/web/?mode=sim&site=original&view=tabletop>~~ and ~~<https://kam-bagr.jastr.dev/web/site3d.html>~~.

<img src="media/screenshots/sim-tabletop.jpg" width="400" alt="Simulator tabletop on the orthophoto"> <img src="media/screenshots/site3d-splat.jpg" width="400" alt="3D site: splat scan with the dose on the ground">

### Level 5: AR on-site

[![AR on site (20 s preview, click for the full 0:40 video): phone screen next to a second camera; anchor to the site, walk to the nearest hotspot, dose rate on the ground, layers, red means off limits](media/videos/ar-on-site-preview.webp)](https://huggingface.co/datasets/basta/hotspots-media/resolve/main/ar-on-site.mp4)

*20 s inline preview; click to watch the full 0:40 recording: the phone screen next to a second camera on the test site.*

<img src="media/screenshots/start-screen.jpg" width="260" alt="Start screen: pick a site, Start AR">

The viewer runs in the browser with no install: WebXR (ARCore) on Android, the Needle App Clip (WebXR over ARKit) or camera AR on iOS. Placement starts from Kalman-filtered GPS and compass-gyro heading and is refined by marking known points, two-landmark alignment or skyline matching. The layers (H\*(10), isolines, per-nuclide maps) toggle live; the app guides you to each hotspot, warns at the off-limits line, and hands a dig plan to the crew by QR code. `sites:` in `config.yaml` relocates the survey to a test site by a rigid shift and rotation; the deliverables stay in the original coordinates.

Placement accuracy, measured on synthetic walks with `node task4/web/js/core/experiment.mjs`: GPS and compass alone **miss** the < 2 m / < 5° target (median 2.5 to 4.7 m); two marked landmarks meet it (0.1 to 0.24 m, at most 0.5°). Reproduce the demo: [task4/demo/README.md](task4/demo/README.md).

### Running on new datasets

<img src="media/screenshots/manage.jpg" width="480" alt="Site management: upload a survey, place it, share it">

Any dataset with the input schema runs without code changes:

```sh
python -m hotspots run --config config.yaml --input Dataset2.zip --out results_hidden
python -m hotspots serve --config config.yaml --results results_hidden
```

The viewer reads `manifest.json` at runtime, so new results need no frontend rebuild. **Site management** (`task4/web/manage.html`) does the same in the browser: upload a zip, the server runs the pipeline, then place and share the site and download the deliverables.

## Installation and usage

### Requirements

- **Python 3.12+.** Developed on 3.14 (Windows 11), checked on a clean 3.12 and in `python:3.12-slim` (reproducing `REPORT.md`). Pinned in [task4/requirements.txt](task4/requirements.txt). Minimal Linux images also need `apt-get install -y libexpat1` for `rasterio`.
- **Node.js 20+**, only for the JS tests and tools. The web app is plain ES modules with no build step; it loads CesiumJS 1.148.1, three.js 0.170.0 (0.180.0 on `splat.html`), JSZip 3.10.1, MapLibre GL 6.21.0 and Spark 2.4.0 from jsDelivr, so devices need internet.
- **HTTPS for phones.** Mobile browsers block the camera, GPS, compass and WebXR over plain HTTP; `serve` uses a self-signed certificate by default.

### Environment variables

All optional; put them in `task4/.env` (never committed).

> [!TIP]
> **Map keys are optional.** The pipeline, results, AR, simulator, tabletop and site management all work without
> the Google Maps key and the Cesium ion token, on ČÚZK orthophotos, OpenStreetMap tiles and OpenFreeMap buildings
> on flat terrain. The keys add Google Photorealistic 3D Tiles, Cesium world terrain and ion buildings, and the AR
> skyline lock. Get them from the [Google Cloud console](https://console.cloud.google.com/apis/credentials) (enable the
> [Map Tiles API](https://console.cloud.google.com/apis/library/tile.googleapis.com)) and [Cesium ion](https://ion.cesium.com/tokens).

| Variable | When unset |
|---|---|
| `GOOGLE_MAPS_API_KEY` | No Google 3D Tiles or Google skyline matching; maps fall back to ČÚZK orthophotos or OSM. A key can also be typed in under `?dev=1`. |
| `CESIUM_ION_TOKEN` | Flat ground; buildings from OpenStreetMap (OpenFreeMap vector tiles) instead of Cesium ion. |
| `HOTSPOTS_ADMIN_TOKEN` | Uploads still work (10 per hour per address, each site owned by the uploading device); nobody can delete or list other devices' sites (`403`; a wrong token gets `401`). |
| `HOTSPOTS_LOG_TOKEN` | With `--public-host`, the admin routes (logs, session list, live streams, stats) are closed. Open on a local server. |
| `HOTSPOTS_LIVE` | `off` (default): no telemetry streaming. `optin`: after the user starts the live link. `auto`: every AR run. |
| `HOTSPOTS_UPLOAD_LIMIT_GB` | 10 GB; past it the oldest uploaded sites are removed first. |
| `DISCORD_WEBHOOK` | Deploy script only: no deploy notice. |

### Tests

```sh
cd task4
.venv/bin/python -m pytest -q             # 398 tests, about 5 minutes
node --test "web/js/test/*.test.mjs"      # about 450 tests of the web modules
```

### Docker

```sh
docker compose up --build                                                     # http://localhost:8000/web/
docker compose run --rm hotspots python -m hotspots run --config config.yaml  # recompute results in the container
```

The [Dockerfile](Dockerfile) (`python:3.12-slim` + `libexpat1`) bundles `task4/` and `assignments/4/Dataset.zip`, serves the committed results over HTTP on port 8000, and keeps uploads, sessions and logs in the `/data` volume. `run --rm` writes into a throwaway container; add `-v ./task4/results:/app/task4/results` to keep the output. For phones, put a TLS proxy in front (e.g. [task4/deploy/Caddyfile](task4/deploy/Caddyfile)) or run `serve --config config.yaml --host 0.0.0.0 --port 8443 --public-host <host LAN IP> --no-run` and expose port 8443.

### Deployment

[task4/deploy/deploy.sh](task4/deploy/deploy.sh) ships a `git archive` of `task4/` and `assignments/4/` to a Linux VM, builds a Python 3.12 venv, runs the pipeline and installs [hotspots.service](task4/deploy/hotspots.service) behind Caddy. It needs `DEPLOY_HOST`, `DEPLOY_DOMAIN` and `DEPLOY_KEY`: see [Deploy on your own server](task4/README.md#deploy-on-your-own-server) and [Privacy](task4/README.md#privacy).

## Repository structure

The analysis never imports the web server (checked by `task4/tests/test_layering.py`), and the browser app's `web/js/core/` has no DOM (checked by `task4/web/js/test/core-purity.test.mjs`). The two halves share only the files in `task4/results/`.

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

| Path | What |
|---|---|
| [`task4/`](task4/README.md) | the solution: module map, how to run each part, tests |
| `task4/hotspots/` | Python package and CLI (`python -m hotspots run\|serve\|synth\|pack`) |
| `task4/web/` | browser app, one page per app ([README](task4/web/README.md)) |
| `task4/results/` | committed pipeline output for the provided dataset |
| `task4/notebooks/`, `task4/examples/` | independent recomputation of L0–L3; one script per action |
| `docs/task4-solution.md` | level-by-level write-up |
| `deliverables/` | notebook output for cross-checking (not graded) |
| `media/` | README screenshots and videos |
| `assignments/`, `knowledge-base/`, `INFO.md`, `docs/draft/` | hackathon template and briefs |

### Licenses and credits

- **Code:** MIT ([LICENSE](LICENSE)).
- **Documentation and results:** CC BY-SA 4.0 ([LICENSE-docs-results.md](LICENSE-docs-results.md)), as required for works derived from the organizers' Task 4 survey dataset ([assignments/4/ASSIGNMENT.md](assignments/4/ASSIGNMENT.md), Rules).
- **Third-party components:** Governed by their respective licenses as listed in [task4/CREDITS.md](task4/CREDITS.md) (see also [THIRD_PARTY.md](THIRD_PARTY.md)), covering CesiumJS, three.js, other CDN dependencies, Google 3D Tiles, OpenStreetMap (ODbL), ČÚZK and Esri imagery, and the organizers' survey data.
- **AI disclosure:** [AI_USE.md](AI_USE.md).
