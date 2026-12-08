# core: calibration and localization maths

Proves: GPS + compass fusion and landmark calibration put the survey data on the ground within the field target,
median < 2 m and < 5 deg at the user.

Everything here is pure (no DOM, no three.js, no Cesium), so it runs in the browser and in node.
`test/core-purity.test.mjs` keeps it that way: core imports only core/, `../i18n/i18n.js` and jszip.

## Run it (from `task4/`)

- `node web/js/core/experiment.mjs [seeds]`: replays synthetic walks with known truth through the Calibrator at
  2 Hz, as the app runs it, and prints the p50/p90 position and heading errors per scenario against the target.
  With GPS (3 m, correlated over 20 s) and a compass alone, the target is not met. Two landmarks meet it
  (about 0.2 m and 0.5 deg).
- `node examples/core_geo.mjs`: lat/lon to site metres and GPS + compass fusion on a few points.
- `node tools/replay.mjs <log.json>`: replays a recorded field log (share/recorder.js format).

## Files

- `calib.js`: XR -> site calibration (weighted 2D fit of GPS, compass and landmarks); its header documents the
  frames and the solver. `replay.js` and `synth-walk.js` replay a log and make synthetic ones.
- `fusion.js`, `geo.js`: GPS + compass smoothing, lat/lon <-> ENU, site frames.
- `xr-math.js`, `overlay-math.js`, `ios-xr.js`, `device-tier.js`, `perf.js`: AR mode choice, overlay geometry,
  the iOS App Clip link, the device tier and the frame profiler.
- `skyline-core.js`: heading from the skyline seen by the camera against the 3D model.
- `guidance.js`, `alara.js`, `walker.js`, `meas-select.js`: guidance to hotspots, the low-dose route, the
  simulator walker, measurement labels.
- `data.js`, `site-picker.js`, `site3d-core.js`: loading results (folder or zip), what the start page picks, scan
  lookup.

## Tests

`node --test "web/js/test/*.test.mjs"` (from `task4/`). The calibration ones are `calib`, `calib.replay`,
`calib-skyline`, `fusion`, `geo`, `skyline-*`, `xr-math`. In `calib.replay`, the spec-target case without landmarks
is a `todo`: with 20 s correlated GPS error it is below the information limit, and the experiment shows the numbers.
