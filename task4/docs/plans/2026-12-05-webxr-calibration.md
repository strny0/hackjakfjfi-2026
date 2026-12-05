# WebXR AR with precise calibration — plan (branch `jakub-t4-ar`)

Date: 2026-12-05 · Builds on: `docs/specs/2026-12-04-hotspots-ar-design.md` (Task 11 of
`docs/plans/2026-12-04-hotspots-ar.md`, not done until now) · Target: working on-site AR by the morning.

## Decisions (with Jakub)

- **Platform:** WebXR `immersive-ar` in Chrome on Android + PWA manifest (installable to the home screen).
  No native app. The existing `ar-basic.js` (camera + GPS + compass) stays as the fallback (iPad, no ARCore).
- **Devices:** Samsung Galaxy S24 Ultra (primary, ARCore), Nothing Phone (1) (ARCore, checked at start),
  iPad 2025 (Safari, no WebXR → fallback).
- **Calibration:** must be precise *and* easy, Google-Maps-style: use every source (compass, GPS,
  walking path, visual landmark points), show a confidence indicator, recalibrate with one button.
- **Test site:** configurable for the demo; default = pedestrian area in front of NTK (`ntk` site).

## Inputs from earlier research (read 2026-12-05)

- `knowledge-base/tema4_summary.md` (mentor interview): user = non-expert on site ("where it's red, dig
  it out"); the open question is whether AR works in practice, and a properly tested negative result
  counts; anchoring that stays put while walking is the key requirement; tablet preferred; NTK indoors
  is fine for the model, outdoors is better for GPS.
- `docs/report/task4.typ`: our edge is field work — a *measured* anchoring error with a method, from a
  test with a non-expert, in Saturday daylight (sunset ≈ 16:00).
- `docs/research/4/findings.md` §3 picked LocAR.js and rejected WebXR because iOS Safari has none. We
  keep that reasoning: WebXR on Android, `ar-basic.js` (GPS + compass, same idea as LocAR) on the iPad.
  Encoding advice kept: flat ground patches, "you are in the > 10 µSv/h zone", distance to the nearest
  red edge.
- `docs/research/4/variants.md` + `examples/prototype/t4_make_variants.py`: 6 synthetic datasets with
  `truth.json` (Ir-192, Co-57, `high_dose` with a 100 µSv/h isoline, `north_up`, `edge_source`,
  `weak_ir192`). Not generated on this machine yet (~170 MB, git-ignored). Use: run the pipeline on
  them as hidden-dataset stand-ins, and use `high_dose` to check that the AR shows all three levels.

## State at the start (baseline on Windows)

- Merged `origin/stepan-gsplat` (pipeline L0–L3, hotspots, server, simulator, camera AR, REALMAP) into a
  branch off `jakub-develop`; only `.gitignore` conflicted.
- `node --test`: 39/39. `pytest`: 66 pass, 3 fail — 2 known `test_synth.py` failures, 1 Windows-only path
  assertion in `test_config.py`.

## Frames

ENU metres at the (relocated) grid centre, three.js world `x = e, y = up, z = −n` (as in `overlay.js`).
XR reference space `local-floor`: arbitrary yaw/origin, y up, floor at y = 0.
Calibration = 2D rigid transform `T = (θ, tx, tz)` XR → ENU (plus ground height from hit-test).
The overlay group is placed in XR space with `T⁻¹`; nothing else changes in the overlay code.

## Phases

### 0. Dev loop (do first; everything later is tuned with it)

- **Phone ↔ PC:** `adb reverse tcp:8443 tcp:8443` → phone opens `https://localhost:8443` (secure
  context without a cert prompt), `chrome://inspect` for console. LAN URL + QR from `hotspots serve` as
  fallback. Needs Android platform-tools on the PC.
- **Session recorder** (`web/js/recorder.js`): every AR session records XR viewer pose (10 Hz), hit-test
  floor samples, GPS fixes, compass/orientation, calibration events, tracking-state changes, and the
  final transform. "Save log" → `POST /api/logs` (server writes `task4/logs/<ts>.json`, gitignored);
  download fallback when served statically.
- **Replay:** `node` harness feeds a log through `calib.js` / fusion and prints metrics (overlay jitter
  per second, drift vs. landmark marks, convergence time); browser `?replay=<log>` drives the same
  session without sensors. Synthetic logs (known truth + GPS/compass noise) for unit tests.
- **Desktop:** Immersive Web Emulator extension for WebXR; existing `?fakegps=` stays.
- **Debug overlay** (`?debug=1`): XR path, GPS fixes, current transform, residuals on the minimap.

### 1. WebXR session (`web/js/ar-webxr.js`)

- `requestSession('immersive-ar', {requiredFeatures: ['local-floor'], optionalFeatures: ['hit-test',
  'dom-overlay', 'anchors', 'light-estimation'], domOverlay: {root}})`; HUD, guidance, legend, layer
  toggles and minimap are the existing ones (DOM overlay).
- Ground height: median of hit-test hits under the reticle; overlay at that height.
- Tracking loss (`viewerPose` null / `emulatedPosition`): freeze the overlay, show "Move slowly, point
  at the ground", resume and re-check against GPS.
- `start.js`: `navigator.xr.isSessionSupported('immersive-ar')` → WebXR, else `ar-basic.js`. The start
  screen shows which mode and why (no ARCore, not https, iOS).

**iOS native bridge (future, not built).** Safari has no WebXR. A thin native shell (WKWebView + ARKit)
could feed the same app through a third tracking provider, next to `createWebXrProvider` and
`createSimProvider` in `ar-webxr.js`. A provider is `{kind, start({renderer, scene, camera, view, app,
onEnd}) -> {hitTest, domOverlay}, onFrame(cb), startSensors({onGps, onCameraHeading, onError, origin}) ->
stop, stop()}`, and calls `cb({t, pose: {p, q, emulated} | null, hit: {p, q} | null, reset})` once per
frame. `t` is in ms on the `performance.now()` clock, and `p`/`q` are in XR conventions (metres, y up, -z
forward). Native to page: `window.hsNativeFrame({t, p, q, tracking: 'normal'|'limited'|'none', hit,
reset})` once per ARFrame, with `tracking: 'none'` mapped to `pose: null`. Page to native:
`window.webkit.messageHandlers.hsAr.postMessage({cmd: 'start'|'stop'})`. The shell draws the camera
image, so the page renders the overlay on a transparent canvas with the camera set from `p`/`q`, as the
sim provider does. Detect it with `globalThis.webkit?.messageHandlers?.hsAr`.

### 2. Calibration (`web/js/calib.js`, pure, Node-testable + `web/js/calib-ui.js`)

Layered; each layer only tightens the estimate. A chip shows the current accuracy (`± 0.4 m · ± 1°`) and
the source (compass / walk / landmarks).

1. **Compass check** — like Google Maps: if heading is jittery or disagrees with the walk direction,
   show the figure-8 prompt. Heading confidence drawn as a cone on the minimap.
2. **Instant start** — θ from compass − XR yaw (circular mean over ~2 s), t from the GPS fix. Overlay
   appears immediately, chip says "rough".
3. **Walk to refine** — automatic: pairs (XR position, GPS ENU) weighted 1/σ², weighted 2D Procrustes
   once the path spans > 10 m, blended with the compass prior; outlier fixes rejected. Smoothed so the
   overlay moves ≤ 0.3 m / 1° per update. No user action.
4. **Pin to map (precise)** — split view: camera on top, orthophoto map (ČÚZK) below. "Put the crosshair
   on something you can see on the map (kerb corner, manhole, lamp-post base) → Mark → tap the same spot
   on the map." Two marks ≥ 5 m apart fix θ and t exactly (closed form); more marks → least squares with
   residuals shown. Sites may list predefined landmarks in config (`calibration_points`: lat, lon,
   description, optional photo) shown as pins to tap.
5. **Lock** — after landmarks, the transform is held by XR tracking only; GPS just monitors (suggest
   recalibration if it disagrees > 3σ for 30 s). Manual nudge (existing drag rotate/shift) stays as the
   last resort. "Recalibrate" button always visible. Calibration saved per site in localStorage.

### 3. Demo site configuration

- Start screen site list from the manifest (`original`, `ntk`, …) plus **"Place the data here"**: the
  grid centre is put at the current position (or a point tapped on the map) with a chosen rotation;
  stored in localStorage and shown as a YAML snippet for `config.yaml` (the brief wants the transform
  in config). Results files stay in original coordinates.
- NTK landmarks: a few `calibration_points` around the NTK forecourt, picked from the orthophoto.

### 4. Field kit

- PWA: `manifest.webmanifest`, icons, a minimal service worker (cache the app shell only).
- `docs/field-test.md`: checklist (charge, adb, open URL, calibrate, walk the A-B-C route, save log),
  what to film for the Level 5 video, the non-expert test protocol, and how the anchoring error is
  measured (landmark residuals from the session log, before and after a 50 m walk).

### 5. If time allows

- Fix the 3 failing pytest tests (Windows path, synth).
- Generate the variants and run `hotspots run` on each; compare verdicts and isoline counts to `truth.json`.
- README / AI_USE / `demo/` (Task 12), tabletop video (Task 13).

## Testing

- `node --test`: `solveRigid2D` (exact, noisy), landmark solve (2 points exact, 3+ least squares,
  residuals), compass-prior blend, smoothing bounds (≤ 0.3 m / 1° per update), replay of synthetic walks
  with known truth (final error < 0.5 m with landmarks, walk-only < 5 m on a 60 m walk and < 4 m on a 180 m loop at σ_GPS = 3 m, τ = 20 s; < 2 m walk-only is below
  the information limit of correlated GPS, so the precise layer is the landmarks).
- Emulator smoke test of the WebXR page (session starts, HUD renders, calibration flow runs).
- Field: a recorded log from the S24 at NTK replays to the same transform; overlay error at the
  landmarks after walking 50 m < 0.5 m.

## Open risks

- Compass near NTK (steel, cars) may be off by 10–30° → the walk and landmark layers must dominate.
- ARCore drift on long walks (~1 % of distance) → landmarks + GPS monitoring.
- DOM overlay + Cesium minimap performance on the Nothing Phone (1) → fall back to a 2D minimap if slow.
- Self-signed cert on LAN: Chrome Android may refuse WebXR → adb reverse to `localhost` is the default.
