# Show Me the Hotspots! — design

Date: 2026-12-04 · Task: HackFJFI 2026 Task 4 (`assignments/4/ASSIGNMENT.md`) · Deadline: Sat 2026-12-05 23:59

## Intent and why

A brownfield in Prague was surveyed on a 1 m grid (H\*(10) rate + 1024-channel NaI spectrum per point).
The people on site (developer, construction foreman, safety inspector, excavator operator) need to see
*where* it is hot and *which nuclide* causes it, standing on the site, without reading a 2D map
(a map gets misread: the operator turns the wrong way and digs the wrong spot — mentor interview,
`knowledge-base/tema4_summary.md`). The open question the mentor cares about is whether AR anchored
to real coordinates actually works for a non-expert.

Two users:
- **Surveyor / safety inspector** — checks the mapped field, layer by layer.
- **Construction worker / excavator operator** — needs to be guided to the exact spot ("where it's red, dig it out").

The tool must be open source and re-runnable: the jury clones the repo, follows the README only, points
the config at a hidden dataset (same format), runs one command and loads the new results in the AR viewer
without a rebuild.

## Goals

1. Analysis pipeline covering Levels 0–3 with the exact deliverables of the brief.
2. Web app (no install) with two modes:
   - **Simulator** — desktop, walk a person around the site with WASD; shows the camera-like first-person
     view with data on the ground plus the 3D minimap. Used for the Level 4 tabletop demo and rehearsal.
   - **AR** — tablet/phone camera with data painted on the real ground, anchored by sensor fusion.
     Android: WebXR (ARCore visual-inertial tracking) fused with GPS + compass. iOS: GPS + compass +
     manual alignment (no WebXR in Safari).
3. Guidance: list of hotspots (auto-detected by the pipeline), pick one, arrow + distance leads you there.
4. 3D Prague view: Google Photorealistic 3D Tiles when an API key is configured; otherwise open data
   (ČÚZK orthophoto + OSM/IPR buildings + terrain). Both satisfy "terrain + orthophoto in 3D".
5. Data can be shown at the original site (Letná, ~50.0966 N 14.4153 E) or relocated (rigid shift +
   rotation, no scaling) — e.g. near NTK for testing. Results files always stay in original coordinates
   (EPSG:3045); the relocation transform lives in the config and is applied only by the app.
6. A synthetic dataset placed near NTK, same format as the provided one, for walking tests and as the
   "fake second dataset" for re-runability tests.
7. Repo hygiene: MIT for code, CC BY-SA 4.0 for docs/results, `AI_USE.md`, pinned deps, README a stranger can follow.

## Non-goals

- Server-side visual localisation against the 3D city model (rejected: research project, doesn't fit ~30 h).
- Native app (Unity / ARCore Geospatial) — not a web app, needs install.
- Editing / marking targets on site. The app only loads precomputed files.
- Multi-user sync, accounts, persistence on a server.

## Anti-goals (fail even if it "works")

- Overlay that drifts or swims while walking — anchoring is the core requirement.
- Anything that requires a code edit or a question to us to run on the hidden dataset.
- Analysis that reports a nuclide as present when it isn't (a wrong "present" costs as much as a miss).
- Heavy, cluttered AR. User said: dose map and lines **on the ground**, follow the brief; no 3D fences/beams.

## Constraints

- Everything lives in `task4/` of this repo (repo also holds other tasks). `task4/` contains its own
  `README.md`, `LICENSE`, `AI_USE.md`, `config.yaml`, `requirements.txt`, `results/`, `demo/`.
- Python ≥ 3.11 (dev machine has 3.14). Pinned versions.
- Judges should not need Node: the web app is plain ES modules; Cesium and three.js loaded from a CDN at
  pinned versions. Node may be used for dev-only JS unit tests.
- Camera / motion / WebXR require a secure context: the local server serves HTTPS with an auto-generated
  self-signed certificate; prints a URL + QR code for the tablet on the same Wi-Fi.
- Google Photorealistic 3D Tiles need `GOOGLE_MAPS_API_KEY` (in `task4/.env`, never committed). Must
  degrade gracefully without it.
- Large generated files (synthetic CSV, rasters beyond the deliverables, certs) are not committed;
  `results/` deliverables for the provided dataset are committed.

## Approaches considered (for the app)

1. **CesiumJS for 3D views + three.js for camera AR — chosen.** Cesium gives Google tiles, ČÚZK WMTS
   orthophoto, terrain and ground-clamped GeoJSON/imagery out of the box → simulator, tabletop (L4) and the
   minimap come almost free. three.js is the engine that works with WebXR `immersive-ar` on Android; the AR
   overlay is a simple local-metric (ENU) scene: a textured ground quad plus line meshes. Cost: two engines.
2. All three.js + 3DTilesRendererJS for Google tiles. One engine, simulator = exact AR view; but no-key
   fallback needs hand-built terrain + orthophoto → hours of work and risk for L4 on a judge's machine.
3. Native (Unity/ARCore Geospatial). Best anchoring; not a web app, install needed. Rejected.

Other decisions made with the user:
- Platforms: both Android (full fusion) and iOS (GPS + compass fallback).
- Screen layout **A**: full-screen camera with data on the ground, layer toggles, legend, guidance arrow +
  distance; small 3D Prague minimap in a corner that follows position/heading (tap to enlarge).
- Targets: auto-detected hotspots from the pipeline; the app only loads data.
- Heavy computation on a (local) server; the tablet is a thin client.
- Real-time "mapping" = device-side visual-inertial tracking (WebXR/ARCore), not server SLAM.
- Demo sites: both the original coordinates and NTK; synthetic data near NTK.
- 3D city: the most realistic available → Google Photorealistic 3D Tiles (IPR Praha's photorealistic
  mesh is on request only), open fallback otherwise.

## Architecture

```
task4/
  config.yaml              all dataset-specific settings
  hotspots/                Python package (pipeline + server)
    __main__.py            CLI: run | serve | synth
    config.py              load/validate config
    io.py                  CSV/GeoTIFF loading, grid detection (spacing from data)
    geo.py                 EPSG:3045 <-> WGS84, relocation transform
    l0_overview.py         rough.png
    l1_isolines.py         isolines_total.geojson (+ .tif smoothed raster), isolines.md
    spectra.py             summary spectrum, FWHM model, windows, peak search
    l2_nuclides.py         summary_spectrum.png, nuclides.md, identification
    l3_unmix.py            per-nuclide net cps maps (GeoTIFF + contour GeoJSON + PNG)
    hotspot_detect.py      hotspots.geojson
    export_app.py          manifest.json + PNG overlays for the app
    synth.py               synthetic dataset generator (near NTK)
    server.py              FastAPI: static web app, /results, /api/manifest, /api/run, HTTPS, QR
  web/                     the app (plain ES modules)
    index.html             mode picker (Simulator / AR), dataset/site picker
    js/geo.js              WGS84/ENU math, relocation (mirrors geo.py)
    js/data.js             loads manifest + layers
    js/overlay.js          three.js ground overlay scene (raster quad + isolines + hotspot markers)
    js/fusion.js           GPS/compass/XR pose fusion
    js/ar-android.js       WebXR immersive-ar session
    js/ar-ios.js           getUserMedia camera + DeviceOrientation + GPS
    js/minimap.js          Cesium minimap
    js/simulator.js        Cesium first-person WASD walker + overlay
    js/guidance.js         hotspot list, arrow, distance
    js/ui.js               layer toggles, legend, status (GPS accuracy, tracking state)
  tests/                   pytest (pipeline), node --test (JS math)
  results/                 deliverables for the provided dataset (committed)
  demo/                    README with video links, demo script
  data/                    input data location (gitignored; Dataset.zip unpacked here by `run`)
```

### Contract between pipeline and app: `results/`

Brief-mandated files:
- `rough.png`
- `isolines_total.geojson` — polygons, property `level_uSv_h`, CRS WGS84 (RFC 7946).
- `summary_spectrum.png`, `nuclides.md`
- `maps/<nuclide>_cps.tif` (EPSG:3045 GeoTIFF) and `maps/<nuclide>_cps.geojson` (contour polygons,
  property `level_cps`).
- `tabletop.mp4` (L4).

App-facing files (also plain, documented):
- `manifest.json` — dataset name, grid bounds in EPSG:3045 and WGS84 corners, list of layers
  `{id, title, kind: raster|lines, file, unit, colormap, levels, legend}`, hotspots file, relocation
  sites from config (`original`, `ntk`, …: translation in metres E/N + rotation in degrees about the grid
  centre, or a target lat/lon for the centre + rotation), off-limits level.
- `app/dose.png`, `app/<nuclide>.png` — colourised, transparent PNG of each raster aligned to the grid
  bounds (so the app needs no GeoTIFF decoder).
- `hotspots.geojson` — points with `id, nuclide, peak_uSv_h, net_cps, radius_m`.

The app reads only `manifest.json` and the files it references → new data needs no rebuild.

### Analysis methods

- **Grid:** detect spacing from unique sorted X/Y diffs (median); build 2D arrays; don't hard-code 1 m / 101×101.
- **L0:** matplotlib render of H\*(10) (log colour scale) reprojected to Web Mercator over OSM tiles
  (contextily). If tiles are unavailable offline, fall back to raster + axes in EPSG:3045 and log a warning.
- **L1:** contours with marching squares (skimage / matplotlib) on the raw grid and on a Gaussian-smoothed
  grid (σ configurable, default 1 cell). Report max before/after smoothing and which levels are lost by
  smoothing. Default output uses **raw** grid unless a level survives both (justification in
  `isolines.md`); levels not reached are listed. Polygons closed at the grid edge, holes preserved.
- **L2:** summed spectrum, plus hot (top N % by H10) vs cold spectra normalised per point. FWHM(E) =
  0.07·662·√(E/662). Window = E ± k·FWHM, k = 1.25 (configurable). Side-band continuum windows of width
  ~1 FWHM on each side. Per candidate nuclide (from config) compute net counts and significance in the
  hot-minus-cold difference spectrum; present if significance > threshold (default 5σ) on the main line
  *and* consistent second line where one exists. Config can force present/absent. Plot with labelled
  peaks, natural lines annotated (K-40, Bi-214, Tl-208, Pb-214, Ac-228).
- **L3:** for each present nuclide, at each point: net = window counts − linear continuum interpolated from
  side bands, divided by live time (180 s, from config) → cps. Interference handling: Cs-137 vs Bi-214
  609 keV, Co-60 1332 vs K-40 1461 (choose side bands avoiding neighbouring lines; optionally subtract a
  background-scaled template of the cold-area net counts). Mild smoothing (configurable) for maps; outputs
  GeoTIFF, contour GeoJSON (levels auto: fractions of max or config), PNG.
- **Hotspots:** local maxima (maximum filter, window configurable) on smoothed H\*(10) above a threshold
  (default 1 µSv/h); dominant nuclide = the one with the highest net cps relative to its own map
  maximum at that point; radius = equivalent radius of the 1 µSv/h (or half-max) region.
- **Detection limits (Currie):** for every candidate nuclide, Level 2 computes the Currie (1968) / ISO 11929
  decision threshold $L_C$ and detection limit $L_D$ in net cps for both (a) the global hot-minus-cold WLS
  peak-fit test (using the $H_0$ continuum-only hot variance) and (b) a single cold-background cell of the
  L3 unmixed map, propagating the empirical count-quantum variance ($\mathrm{Var}(N) = q\,N$) through the
  linear filter weights and reporting both the standard 95% convention ($k_\alpha = k_\beta = 1.645$) and
  the pipeline's 5σ cut ($k_\alpha = 5$, with $k_\beta = 1.645$ and symmetric $k_\beta = 5$). Results are
  written to `nuclides.json` and `nuclides.md`. Single-cell $L_D$ is converted to an approximate unshielded
  surface/1 m $H^*(10)$ contribution via the site median $H^*(10)/\text{total cps}$ divided by a field 2" NaI
  photopeak-to-total fraction only where energy-appropriate (`yes` for 500–800 keV such as Cs-137;
  order-of-magnitude `approximate` for 250–500 / 800–2000 keV such as Ir-192 and Co-60); conversion is
  explicitly omitted (`no`) for global hot-minus-cold means (diluted by footprint/$n_{\text{hot}}$), for
  low-energy lines < 250 keV (Co-57 at 122 keV, where $H^*(10)/\text{cps}$ is ~7–8× lower, self-attenuation
  is severe, and higher-energy scatter dominates), and does not apply to buried/shielded sources.

### Synthetic dataset (near NTK)

`python -m hotspots synth --config config.ntk.yaml` writes a CSV + GeoTIFF of the same format, centred near
NTK (Technická 6, Praha 6, ~50.1036 N 14.3906 E, converted to EPSG:3045). Background spectra resampled
from cold points of the real dataset (Poisson). Nuclide signatures = mean net spectra of hot points of the
real dataset per nuclide (or Gaussian-peak + flat-continuum model if a nuclide isn't present), scaled with
1/(r²+h²) from 3–4 user-chosen source positions. H10 computed consistently (background + Σ k·A/(r²+h²)).
Also used by tests for "moved/removed hotspot" robustness.

### Sensor fusion and anchoring

Common frame: local ENU in metres with origin at the (relocated) grid centre; overlay geometry is built
once in this frame.

- **Android (WebXR immersive-ar, `local-floor` + hit-test for ground height):** XR gives a smooth,
  drift-limited pose in its own arbitrary frame. We estimate a 2D rigid transform (yaw θ, translation t)
  XR→ENU from pairs (XR position, GPS position) collected while walking, weighted by GPS accuracy,
  over a sliding window, plus a compass prior on θ (strong at start, weaker once walked > ~10 m). Solved
  in closed form (weighted 2D Procrustes) each GPS fix, then low-pass filtered so the overlay doesn't
  jump. Ground height from XR floor/hit-test. Manual nudge (drag to shift/rotate) as a final override.
- **iOS (no WebXR):** camera via `getUserMedia` behind a transparent three.js canvas; camera orientation
  from `DeviceOrientationEvent` (`webkitCompassHeading` for yaw); position from GPS smoothed by a constant-
  velocity Kalman filter; camera height assumed 1.5 m above ground (configurable). "Align" step: user taps
  when standing at a known point / rotates the overlay with a slider.
- Status HUD: GPS accuracy, tracking state, fusion confidence.

### Simulator mode

Cesium viewer (Google tiles or fallback) in first-person: WASD moves a person (eye height 1.6 m) on the
terrain, mouse/arrow keys look. Dose raster and isolines draped on the ground (Cesium imagery/ground
primitives), hotspots as labels; guidance arrow + distance identical to AR; minimap identical. Also a
"tabletop" orbit view of the whole site for L4. The simulated person's pose is fed through the same
`fusion.js` interface (optionally with synthetic GPS noise) so the AR pipeline logic is exercised.

### Server

FastAPI + uvicorn. Serves `web/` and `results/` (or another results dir from config), `GET /api/manifest`,
`POST /api/run` (re-run the pipeline for the configured dataset; optional). Generates a self-signed cert on
first start (cached, gitignored), binds 0.0.0.0, prints LAN URL + QR code in the terminal. Injects the
Google key from `.env` into a `/api/config` response (never into committed files).

## Testing

- pytest on a tiny synthetic grid (fast): grid detection, coordinate transforms (known point checks),
  isoline levels and areas, window net counts against an analytic spectrum, hotspot detection, manifest
  schema, end-to-end `run` on the synthetic dataset.
- `node --test` for `geo.js` and `fusion.js` (Procrustes recovers known θ, t under noise).
- Clean-checkout verification: fresh venv, follow README verbatim, run on provided + NTK datasets.

## Deliverables / what the user does

- Committed: everything in the brief's "What to submit" inside `task4/`; demo script (click-by-click +
  talking points) in `task4/demo/`.
- L4 `tabletop.mp4`: attempt automatic recording of the simulator's tabletop orbit (headless browser);
  otherwise the user records it.
- L5 walk-through video and Google API key: user.

## Priorities

MVP (always demoable): pipeline L0–L3 + hotspots + manifest → server → simulator (fallback 3D) → AR iOS-style
(camera + GPS + compass, works on Android too) → AR Android WebXR fusion → Google tiles.
Stretch: tabletop auto-recording, `/api/run` from the UI, automatic nuclide identification refinements,
off-limits warning, tap-to-align against the 3D model.

## Calls made after the builder check (Claude's calls, user said "start")

- **Viewer delivery: both.** `web/` is a static app that also runs without our server (e.g. GitHub Pages):
  results come from `?results=<url>` (default `./results/` next to the app when served by our server) or a
  user-picked zipped `results/` folder. The local server stays for running the pipeline and LAN testing.
  The Google key in static mode comes from `?gkey=` / a settings field stored in localStorage; without it
  the open-data fallback is used.
- **Devices:** unknown; build both paths. Order: GPS+compass AR (works on iOS and Android) first, then
  Android WebXR fusion.
- **Nuclide maps on the hidden dataset:** config lists candidates (the brief's list); the pipeline always
  produces L3 maps for every candidate and writes present/absent verdicts separately (`nuclides.md`,
  `nuclides.json`); the app shows present nuclides by default, others toggleable.
- **NTK test site:** outdoors, centred on the pedestrian area in front of NTK, not on the building; set in
  `config.ntk.yaml`. Indoors, manual alignment becomes the primary method.
- **Non-expert test:** `demo/` contains a short user-test protocol (find hotspot #1, note time/errors).

## Left to the builder

Library choices within the stack, file-level structure, colour maps, exact defaults (σ, k, thresholds),
UI styling, test granularity.
