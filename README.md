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

![TODO: start screen on a phone, statue demo selected](media/screenshots/start-screen.png)

![TODO: AR on site, dose map and isolines on the ground around the FJFI statue](media/screenshots/ar-statue.png)

![TODO: simulator tabletop view with isolines and the three hotspots](media/screenshots/sim-tabletop.png)

Videos: [TODO: Level 5 on-site AR video](media/videos/ar-on-site.mp4) |
[Level 4 tabletop recording](task4/results/tabletop.mp4). The expected media files are listed in
[media/README.md](media/README.md).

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

## What it does

1. **Analysis (Levels 0 to 3).** `python -m hotspots run` reads the survey: a 1 m grid with the H\*(10) rate and a
   1024-channel NaI(Tl) spectrum at each point. It writes:
   - a dose map over an aerial photo (`rough.png`);
   - isolines at 1, 10 and 100 µSv/h (`isolines_total.geojson`);
   - a present or absent verdict for each candidate nuclide, with the evidence (`summary_spectrum.png`, `nuclides.md`);
   - net count-rate maps for each nuclide (`maps/<nuclide>_cps.tif` and `.geojson`);
   - the hotspots, a burial-depth estimate, the uncertainty of the off-limits line, and a one-page
     [REPORT.md](task4/results/REPORT.md).

   On the provided dataset, Cs-137 and Co-60 are present and Co-57 and Ir-192 are absent. The peak is 49.6 µSv/h, so
   the 100 µSv/h level is not reached. There are three hotspots: Co-60 at 49.6 µSv/h, and Cs-137 at 9.9 and 9.5 µSv/h.
2. **Tabletop (Level 4).** The simulator shows the same layers on a 3D globe, over Google Photorealistic 3D Tiles
   when a key is set.
3. **AR on site (Level 5).** The app places the layers on the real ground. On Android it uses WebXR. On iPhone and
   iPad it uses camera AR in Safari, or WebXR through the Needle App Clip. The app fuses GPS, compass and camera
   tracking, and the user can lock the placement with one anchor, two landmarks or the skyline. It guides the user to
   each hotspot and warns at the off-limits line. A dig session can be handed to the excavator crew as a QR code.
4. **Your own data.** Site management uploads a new survey or someone else's maps. The server runs the pipeline,
   places the result anywhere, shares it with a key and exports the deliverables as a zip.

Level-by-level write-up with file pointers: **[docs/task4-solution.md](docs/task4-solution.md)**. Full user and
method reference: [task4/README.md](task4/README.md).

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
media/                        screenshots and videos for this README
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
  docs/                       dev loop, field test, hand-over, depth estimation, design specs and plans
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
