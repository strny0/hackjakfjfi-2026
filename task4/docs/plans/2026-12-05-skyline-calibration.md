# Skyline ("look-around") heading calibration

Status: implemented 2026-12-05 (hackathon). Heading only; position refinement not done.

## Idea

Buildings and trees against the sky form a profile (elevation angle per azimuth) that the Google 3D tiles also
contain. Matching the camera's skyline against the model's fixes the heading to ~1-2°, independent of the compass
and without walking.

## Modules

- `js/skyline-core.js` (pure, node tests in `test/skyline-core.test.mjs`): profile bins (0.5°, 720 bins, NaN = no
  data), pixel-to-ray maths, column extraction from the model render, sky segmentation of a camera frame,
  accumulation of an observed profile, the yaw search and its confidence/sigma.
- `js/skyline-model.js` (manager tested in `test/skyline-model.test.mjs`): model profile from the 3D tiles. A hidden
  240x240 px Cesium viewer (`createViewer`, minimal mode, `resolutionScale = 1/dpr`, so 0.25° per pixel), own render
  loop off; the run is driven by a `setTimeout` loop (window rAF is paused during an immersive XR session). Globe/sky/atmosphere/sun/moon/fog off, background a
  key colour (magenta). Camera at the estimated position, ground height = min of 5 `sampleHeightMostDetailed`
  samples (centre + 4 at 3 m, so a roof or a tree crown under a bad GPS fix does not lift the eye), + eye height.
  8 headings x 45°, square 60° FOV, pitch +15° (covers -15°..+45° elevation). Each heading: render until
  `tileset.tilesLoaded` twice (timeout 6 s per heading, 40 s total), then `scene.render()` and `drawImage` of the
  canvas in the same task (no `preserveDrawingBuffer`), topmost non-key pixel per column → (azimuth, elevation).
  The viewer is destroyed after the run (no per-frame cost). Throws in open-data mode (no 3D model). Recomputed when
  the position moved > 3 m, at most every 15 s, never during an alignment (frozen); a failed run retries after 60 s;
  a profile under 90° of coverage is rejected as too sparse; a previous profile survives a failed recompute.
  `fakeProfile(seed)` is a deterministic city-like profile for tests and `?skylinefake=<seed>`.
- `js/skyline.js` (`createSkyline`): AR integration for both modes through a small adapter passed by the host
  (`baseThetaDeg()`, `apply(thetaDeg, sigmaDeg, how)`; WebXR: `cal.shown.theta` and `cal.addHeadingObservation`,
  basic: the fusion manual yaw `dyawDeg`). Draws the world-locked line (LineSegments2, 150 m, cyan; yellow while
  aligning; green for 2.5 s after a lock), the "Skyline" panel (drag with haptic ticks at whole degrees, progress
  ring, Lock/Auto/Retry/Drag instead/Cancel), the round top-right button, the sheet section (status, "Align with
  skyline", "Show skyline line" switch stored in `hotspots.skyline.line`) and grabs camera frames (WebXR raw camera
  access, the `<video>` element in basic AR, synthetic frames in xrsim).
- Hooks in shared files are small: `ar-webxr.js` (import, a provider `onAfterRender` callback after
  `renderer.render`, create/onFrame/dispose), `ar-basic.js` (import, create/onFrame/dispose), `xr-math.js`
  (`camera-access` in `XR_OPTIONAL`), `calib.js` (heading observation), `calib-ui.js` (pill text and sheet row).

## Align flow

Manual: the line shows the model skyline at the current heading; horizontal drag shifts it (0.08°/px); Lock applies
the held theta with sigma 1.5°. Auto: frames every 150 ms (only while auto runs) are accumulated into the observed
profile; from 90° of coverage a match runs every further 10°. A match snaps the line (`held = theta`) and the user
can Lock right away or keep turning; a later failing match on more data drops the earlier one. Auto-lock when the
matcher says so (below). Collecting ends at 345° coverage or after 60 s; without a match the panel says
"No clear match — align by dragging" with the reason, Lock (manual sigma) and Retry. Dragging > 12 px in auto
switches to manual. Lock sigma = max(1°, match sigma).

Testing without a phone: `?xrsim=1&skylinefake=7` uses the fake model and synthetic camera frames rendered from it
(`synthFrame`) with the simulator's true heading offset; adding `&skylineworld=3` renders the frames from a different
fake world (the no-match path).

## Frames and maths

Profile azimuth = ENU heading (deg clockwise from north). Observed profiles live in the *frame yaw*: XR yaw in WebXR
(`atan2(fx, -fz)`, as `quatHeadingDeg`), the believed camera heading in basic AR. Calibration convention (calib.js):
`heading_enu = yaw_xr - theta`, so a model point at azimuth `a` is seen at frame yaw `a + theta`.

Search: `score(theta) = mean of min(|O[y] - M[y - theta] - b|, 4°)` (clipped, robust to trees and cranes) over bins where both are valid, with the
vertical bias `b = median(O - M)` (device pitch bias, eye/ground height error), |b| <= 4°. Theta scanned over
`theta0 ± 45°` in 0.25° steps (wrap-around mod 360). Requirements: overlap >= 90° (180 bins), model structure on the
overlap (std of M >= 1.5°), best score <= 2°. Confidence: the second-best local minimum >= 5° away must be clearly
worse (`s2 >= 1.4 s1` and `s2 - s1 >= 0.4°`). Sigma from the curvature of a parabola fitted to the mean squared
residual E(theta) around the minimum: `sigma^2 = 2 E(theta1) / (N_eff E'')`, `N_eff = overlapBins / 8` (skyline errors
are correlated over a few degrees), clamped to [0.5°, 5°]. Auto-lock only when overlap >= 120°, `s2 >= 2 s1` and
sigma <= 1.5°; otherwise the user confirms with Lock.

Pixel → ray: NDC from pixel centre, camera-space direction `((x + P8)/P0, (y + P9)/P5, -1)` from the (column-major)
projection matrix, rotated by the view quaternion → frame direction; yaw = `atan2(dx, -dz)`, elevation = `asin(dy)`.
Roll is handled by this full rotation; frames with |roll| > 35° or forward elevation outside [-25°, +50°] are skipped.

Segmentation (160 px wide, rows from the top): luminance + Sobel-ish gradient. Seeds = top-row pixels that are
bright relative to the frame (>= 55 % of the 95th percentile luminance), low gradient and not vegetation-green.
Flood fill (4-connected) to neighbours with low gradient, small colour step from the parent and the same tests.
Works for blue and overcast-white skies because it is relative and connected to the top edge. Per column the
skyline is the first non-sky row from the top; columns whose top pixel is not sky or that are sky down to the bottom
are NaN. A frame needs >= 25 % of its top row as sky and >= 30 % valid columns.

Observed profile: per bin the median of up to 24 samples (robust to birds, wires, people).

## Calibrator: `addHeadingObservation({deg, sigmaDeg, source, t})`

A direct observation of theta (deg = theta in degrees). Only the latest one is kept. Its sigma grows with age
(`hypot(sigma, 0.5°/min * age)`, XR yaw drift). It is a rotation prior combined with the compass prior (product of
Gaussians on the circle). Conflicts: dropped (`skylineIgnored`) when a confident landmark/walk fit disagrees by
> 3 combined sigma; the compass is ignored when it disagrees with the skyline by > 3 combined sigma. Unlike the
compass it is still used when landmarks lock the fit. Source `skyline` when no landmarks; the pill says
"Skyline lock". Cleared by Recalibrate and on an XR frame reset.

## WebXR raw camera access

`'camera-access'` is an *optional* session feature (xr-math.js `XR_OPTIONAL`). Per the spec and the Chromium sample
(`camera-access-barebones.html`): inside the XR rAF, `view.camera` ({width, height}) and
`new XRWebGLBinding(session, gl).getCameraImage(view.camera)` → opaque WebGLTexture, valid only in that callback,
aligned with the view (same projection), origin bottom-left. We grab after `renderer.render` in the provider loop:
attach to a read FBO, `blitFramebuffer` (WebGL2, linear) into a 320 px wide renderbuffer, `readPixels`, flip rows,
2x box-downsample to 160 px, restore the previous framebuffer bindings and scissor, then `renderer.resetState()`.
Every 150 ms while the auto mode runs; never otherwise. Any failure (no `XRWebGLBinding`, no `view.camera`,
incomplete framebuffer, e.g. if the opaque texture cannot be blitted) ends auto with "Auto align unavailable: ...";
manual drag still works. The `skylineworld` / `skylinefake` params are for testing only.

## Failure modes

- Google tiles unavailable (open-data mode, bad key, localhost referrer): no model → the Skyline section says so;
  nothing else changes. Tiles slow: progress shown, partial profile used after the timeout.
- Wrong position estimate (GPS 10-20 m off): near buildings the profile changes a lot → no clear match (reported,
  not applied). Recomputed after > 3 m movement.
- Trees (seasonal foliage vs tiles), cranes, scaffolding, new buildings: clipped score + bias term; manual
  drag remains.
- Flat horizon / open field: structure test fails → "No clear match — align by dragging".
- Repetitive skylines (identical blocks): second-peak test rejects.
- Camera access refused/unsupported: auto button hidden in WebXR; manual drag still works.
- Overexposed sky merging with white façades: may cut the skyline low on those columns; median + clipped score.
- Heading observation ages (XR yaw drift); frame reset or Recalibrate clears it.

## Not done

Position refinement from profiles at candidate positions (each costs a full 8-heading render, ~5-15 s on the phone).
