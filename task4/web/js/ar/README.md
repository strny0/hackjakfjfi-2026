# ar: the dose map on the real ground

Proves Level 5 AR: the dose map is drawn on the real ground through the phone camera (WebXR, or camera AR with
GPS and compass fusion), anchored by marking known points. The fit is `../core/calib.js`; this is the app around it.

## Run it (from `task4/`)

- Server: `.venv/Scripts/python -m hotspots serve --http --no-run --port 8000`.
- Desktop: http://localhost:8000/web/ar.html?xrsim=1 is the WebXR flow with simulated tracking. Walk with WASD,
  drag to look, L loses tracking, R resets the reference space. The status shows the error against the hidden
  truth; Mark point on two pink posts brings it under 1 m.
- Phone: `ar.html` over https, tap Start (WebXR, or camera AR where WebXR is missing).
- Options: `?site=room` (indoor two-mark test), `?table=<site>` (tabletop), `?sandbox` (no data),
  `?mode=basic&fakegps=lat,lon&fakeheading=deg` (camera AR).
- `node tools/replay.mjs <log.json> | --synth` replays a saved log (or a synthetic walk) and prints the error
  against the target (< 2 m, < 5 deg) with a MET / MISSED verdict. `node web/js/core/experiment.mjs` gives
  multi-seed numbers: the target is met only with marked landmarks.

## Files

- `ar-app.js` boots `ar.html`; `boot.js` is the launch shared with the start page (mode choice, XR request in the tap).
- `ar-webxr.js` is the WebXR app. `xr-providers.js` (WebXR and `?xrsim` tracking), `xr-table.js` (tabletop),
  `xr-minimap.js`, `xr-fit.js` (pure fit checks), `xr-hud.js`, `xr-readback.js` (async camera readback).
- `ar-basic.js` is camera AR; `sensors.js` (GPS, compass), `touchpad.js` (touch walker).
- `overlay.js` draws the ground overlay (dose quad, contours, pits, pegs, route, zone buffer); `overlay-shaders.js`,
  `overlay-labels.js`, `overlay-geom.js` (pure), `alara-worker.js` (ALARA route and zone buffer off the main
  thread); `marks.js` (sigma ring, session spots).
- `calib-ui.js` (Mark point flow), `skyline*.js` (heading from the skyline), `room.js`, `table-map.js`,
  `osm-buildings.js` (indoor and tabletop sites), `here.js` (GPS site), `sandbox.js` (freeroam markers),
  `live-link-ui.js` (log streaming), `permissions.js` (permission walkthrough).

## Tests

`node --test "web/js/test/*.test.mjs"`. AR tests: `overlay-geom`, `xr-fit`, `calib-ui`, `room`, `table-fit`,
`table-zoom`, `skyline-model`, `xr-readback`, `sandbox`, `here`, `live-link-ui`, `permissions`.
