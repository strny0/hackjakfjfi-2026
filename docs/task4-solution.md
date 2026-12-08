# Task 4 solution, level by level

> **Note (2026-12-08):** the hosted instance (kam-bagr.jastr.dev) and the file share (cloud.jastr.dev) were shut down after the hackathon. Crossed-out links below no longer work; run the app locally instead.

Team dozimaxxers (Ondřej Baštař, Ondřej Jakub Strnad, Štěpán Pressl). This document walks through [assignments/4/ASSIGNMENT.md](../assignments/4/ASSIGNMENT.md) level by
level and points to the code. Install and run instructions are in the [root README](../README.md). The module map and
how to run each part are in [task4/README.md](../task4/README.md), and the one-page result summary is
[task4/results/REPORT.md](../task4/results/REPORT.md).

Live app: ~~<https://kam-bagr.jastr.dev/web/>~~ (statue demo `?site=fjfi`, simulator `?mode=sim`).

## Overview

```text
Dataset.zip --python -m hotspots run--> task4/results/ (GeoJSON, GeoTIFF, PNG, Markdown, manifest.json)
                                              |
                     python -m hotspots serve | FastAPI: /web, /results, /api/...
                                              v
              browser PWA (task4/web): simulator / tabletop (L4), AR on site (L5), site management, sharing
```

The pipeline and the viewer only share plain files. `manifest.json` lists the grid, layers, legends, hotspots and the
AR sites. A new dataset needs a new pipeline run and nothing else. All results stay in the original coordinates:
GeoJSON in WGS 84 and GeoTIFF in EPSG:3045. Placing the data on another site is a rigid shift and rotation applied
only in the viewer.

Entry points: `task4/hotspots/__main__.py` (CLI `run | serve | synth | pack`) and `task4/hotspots/pipeline.py`
(the steps in order).

## Level 0: rough overview (`results/rough.png`)

- `hotspots/io/survey.py` finds the CSV in the zip, a directory or a plain file. It reads the grid spacing (median coordinate
  step), extent and orientation from the data.
- `hotspots/analysis/dose.py` draws a log-scale H\*(10) raster over Esri World Imagery in Web Mercator. Offline, it
  writes the plot without the basemap and the run continues.

## Level 1: isolines (`results/isolines_total.geojson`, `isolines.md`)

- `hotspots/analysis/isolines.py` contours the **raw** grid at 1, 10 and 100 µSv/h (config `isoline_levels_uSv_h`). Each
  crossing is interpolated linearly in log10(H\*(10)), because the dose falls off roughly exponentially around a
  source. `isolines_linear.geojson` is the same with linear interpolation, for comparison.
- Smoothing is only reported for comparison. It lowers the maximum from 49.6 to 28.8 µSv/h, and the jury compares
  polygons against the true field.
- 100 µSv/h is not reached. `isolines.md` lists the levels that were not reached and the areas.
- `offlimits_band.geojson` gives the uncertainty of the off-limits line at k = 2: counting statistics, a 15 %
  calibration uncertainty and a 1-cell position error. The viewer draws it as a dashed buffer.

## Level 2: which nuclides (`results/summary_spectrum.png`, `nuclides.md`, `nuclides.json`)

- `hotspots/analysis/nuclides.py` and `hotspots/analysis/spectra.py`. The summary spectrum is dominated by natural K-40, U and Th.
  Presence is therefore tested on hot-minus-cold mean spectra, where the natural lines cancel. A second test uses a
  local hot set around each nuclide's own significance maximum.
- Each test is a Gaussian peak fit with a fitted FWHM(E) on a quadratic continuum, plus a centroid check, a width test
  and a second-line check.
- The threshold is the larger of 5 σ and the largest value of the same statistic at peak-free control energies (the
  look-elsewhere effect). It is calibrated with 100 null-injected trials per candidate. Every count in this dataset is a
  multiple of 6, so the variances are 6N.
- Verdict: **Cs-137 and Co-60 present, Co-57 and Ir-192 absent**. Currie detection limits say what "absent" means.
  `force:` in the config overrides a verdict by hand, for example after a check in InterSpec. `results/spectra/*.n42`
  exports the hotspot spectra for that check.

## Level 3: count-rate maps (`results/maps/<nuclide>_cps.tif` and `.geojson`)

- `hotspots/analysis/unmix.py`, in four steps for each cell:
  1. net photopeak area (fixed-width Gaussian fit on a quadratic continuum);
  2. NNLS stripping of leaks from the other present nuclides, using templates from their hot sets;
  3. subtraction of the natural background (median of the cold area);
  4. 1-cell Gaussian smoothing.
- Contours at 10, 25, 50 and 75 % of the maximum are drawn only for present nuclides, through cells significant at
  5 σ. Absent nuclides still get rasters and error maps (`_err.tif`), so the residual can be inspected.
- `hotspots/analysis/hotspots.py` finds local maxima of at least 1 µSv/h, at least 5 m apart, and tags each with the
  dominant nuclide. It checks the dose against the spectrum: hotspot #1 is 116 times the site's H\*(10) per count,
  and the report notes that photon energy explains only part of that. `hotspots/analysis/depth.py` estimates the burial depth
  of compact sources ([task4/docs/depth-estimation.md](../task4/docs/depth-estimation.md)).
- `hotspots/report/export_app.py` writes the PNG layers and `manifest.json`. `hotspots/report/report.py` writes `REPORT.md`.

**Sanity check.** The notebook in [task4/notebooks/manual_levels1-3.ipynb](../task4/notebooks/manual_levels1-3.ipynb) recomputes Levels 0 to 3
independently with simpler methods and writes its files to [deliverables/](../deliverables/). It is a cross-check of the pipeline's numbers. The graded files come from the
pipeline.

## Level 4: tabletop 3D (`results/tabletop.mp4`)

- `web/js/sim/simulator.js` and `web/js/ui/cesium-scene.js` (CesiumJS) put the layers on a 3D globe:
  - over the ČÚZK orthophoto, OSM, or Google Photorealistic 3D Tiles when `GOOGLE_MAPS_API_KEY` is set;
  - `T` toggles the orbiting tabletop view;
  - WASD walks a person through the site, with the same guidance as in AR.
- The 90 s video was recorded from the public site in a headless browser: the Google 3D tabletop at the original
  site, the per-nuclide layers, then the Gaussian-splat scan of the NTK forecourt (`web/site3d.html`).
  It ends with the splat as an AR miniature on a real floor, recorded on a phone (WebXR).
  `tools/record-tabletop.mjs` records the plain tabletop orbit.
- `open.html` offers a "Tabletop" choice. It opens a splat table in AR when the site has a photo scan, otherwise the
  indoor room test or the simulator's tabletop view (`web/js/share/open-core.js`).

## Level 5: AR on the real site

### One platform for every phone

One PWA (`web/index.html`, `web/js/start.js`) picks the AR mode for the device:

| Device | Mode | Code |
|---|---|---|
| Android, Chrome | WebXR immersive-ar on ARCore: world tracking, hit tests | `web/js/ar/ar-webxr.js`, `core/xr-math.js`, `ar/xr-hud.js` |
| iPhone, iPad | **Start AR** offers the free Needle Go App Clip, which opens the same page with WebXR over ARKit; or camera AR in Safari | `web/js/core/ios-xr.js`, `ar/ar-basic.js` |
| anything else, or `?mode=basic` | camera AR: `<video>` plus DeviceOrientation, overlay drawn with three.js | `web/js/ar/ar-basic.js` |
| desktop | simulator and `?xrsim=1` for XR logic without a phone | `web/js/sim/simulator.js` |

The service worker (`web/sw.js`) precaches the app shell, so a weak signal on site does not break it.

### Calibration and localization

The overlay is only as good as the transform from phone coordinates to the site, so several sources are combined.
Each one only tightens the estimate:

1. **GPS, compass and camera fusion.** `web/js/core/fusion.js` runs a Kalman filter on GPS fixes with adaptive process
   noise. It averages while you stand still and reacts when you start, stop or turn. A complementary filter combines
   compass and gyro for heading, corrected for magnetic declination. In WebXR, `web/js/core/calib.js` (`Calibrator`)
   fits a rigid transform (rotation and shift, no scale) between the ARCore track and the GPS fixes as you walk. The
   compass is the rotation prior. The accuracy pill shows `± m` and the source (`compass`, `walk`, `landmarks`).
2. **Anchor at the site's known points.** Camera AR (`web/js/ar/ar-basic.js`): **Align**, then "I'm standing at" a
   calibration point snaps the position to it; aiming the cross at the second point fixes the heading. On the FJFI
   site, hotspot #1 is placed exactly on the statue, and the alternative anchor is the second point. In WebXR,
   **Mark point** walks you through the same known points, and two of them lock position and heading.
3. **Two-marker landmarks.** `web/js/ar/calib-ui.js`: **Mark point**, aim the cross at a ground feature, then tap it on
   the map or pick a listed point (`calibration_points` of the site in `config.yaml`, such as the statue and the
   alternative anchor at FJFI, or eight points at NTK). Two landmarks at least 5 m apart (`lockSpanM`) lock the
   transform, and GPS is then only monitored. The calibration sheet shows the residuals. The indoor test
   (`?site=room`, `web/js/ar/room.js`) shrinks the site to 3 m and uses two tape marks.
4. **Skyline lock.** `web/js/ar/skyline.js`, `core/skyline-core.js`, `ar/skyline-model.js` and `ar/skyline-worker.js` compute the
   skyline that the 3D model (Google tiles or Cesium buildings) predicts around you. The camera's sky segmentation is
   matched against it while you look around, which gives a heading that is independent of the magnetic compass. You
   can also align it by hand and lock it.

How good is it? `node task4/web/js/core/experiment.mjs` replays synthetic walks with known truth (GPS 3 m correlated
over 20 s, compass bias 15°) through the calibrator. GPS and compass alone **miss** the < 2 m / < 5° target (median
2.5 to 4.7 m at the user); two marked landmarks meet it (0.1 to 0.24 m, at most 0.5°). A recorded field log replays
with `node task4/tools/replay.mjs <log.json>` (or `--synth[=seed]` for a synthetic walk), which ends with a
`verdict: MET` or `MISSED` line.

Guidance (`web/js/core/guidance.js`, `core/alara.js`, `ui/voice.js`, `ui/sonify.js`) leads to the next hotspot. It shows "Dig here"
only when the position error fits inside the pit, and it warns (and vibrates on Android) inside the off-limits zone
and its GPS-error buffer. Field-test protocol: [task4/docs/field-test.md](../task4/docs/field-test.md).

### Sync and sharing

- **Dig sessions** (`hotspots/server/session_routes.py`, store in `server/sessions.py`; `web/manage.html`, `web/ops.html`, `web/js/share/session*.js`): whoever plans the
  dig makes an ordered list of hotspots and hands it to the excavator crew as a QR code. The crew's phones mark
  hotspots done or skipped and log readings. A supervisor watches the live status over Server-Sent Events. The
  session id is a capability: whoever has it can read the session and post status. Only the creator's secret edit key
  can change or delete the session. Hand-over guide: [task4/docs/handover.md](../task4/docs/handover.md).
- **Live link** (`web/js/ar/live-link-ui.js`, `/api/live`): streams an AR run's sensor log to the server, so the team can
  follow a field test as it happens. `HOTSPOTS_LIVE` sets it to `off` (default), `optin` or `auto`.
- **Share chooser** (`web/open.html`, `web/js/share/open.js`, `share/open-core.js`): a scanned QR code opens a short preview with
  the choices AR on site, Tabletop and Cancel. A link carrying a site's share key also adds the device to the site's
  editors.
- **Per-device ownership** (`hotspots/server/sites.py`): there is no login. Each device has an anonymous random id
  (`X-Hotspots-User` header or cookie, `web/js/share/identity.js`). The device that uploads a site owns it. The owner
  can read or rotate the site's share key (an HMAC; only its hash is stored), and devices that join with it can
  edit. `GET /api/me` lists a device's sites and sessions. Listings show only the built-in site, your own sites and
  the ones you joined.
- **Upload limit**: uploads and sessions count against `HOTSPOTS_UPLOAD_LIMIT_GB` (10 GB by default). An upload that
  would go over the limit first evicts the oldest uploaded sites, and the reply lists what was evicted.
- **Site management** (`web/manage.html`, `web/js/manage/`, `hotspots/io/site_import.py`): upload a survey (the full
  pipeline runs) or finished maps (GeoJSON, KML/KMZ, GeoTIFF, converted). Place the data anywhere (presets, three
  points, my location), then share it. **Export deliverables** downloads the assignment's files as a zip
  (`hotspots/report/deliverables.py`), still in the original coordinates.

### Czech and English

`web/js/i18n/i18n.js` and `i18n/i18n-cs.js` translate the UI. The keys are the English strings. `?lang=cs|en` overrides the
browser language.

## Re-runability and tests

- One command per dataset: `python -m hotspots run --config config.yaml [--input ... --out ...]`. A fresh run
  reproduces `results/` (except the `generated` timestamp). This was checked on Windows and in a `python:3.12-slim`
  container ([Dockerfile](../Dockerfile)).
- `task4/tests/` (pytest) covers the I/O, each level, synthetic datasets with known answers, the server routes,
  sites, sessions and deliverables. `task4/web/js/test/` (node) covers the pure viewer logic: geo, fusion,
  calibration, skyline matching, overlay math, guidance and i18n completeness.

## Known limits

- The candidate list and detector physics (NaI 2"x2", 3 keV channels, 180 s) are assumed to match the brief.
- The per-nuclide maps are in cps, not Bq, because there is no efficiency calibration.
- Phone GPS is off by 3 to 5 m and the compass by about 10°. The overlay needs landmarks or the skyline for
  sub-metre placement. RTK GNSS is not implemented.
- The viewer needs internet access for the CDN libraries and the map tiles.
