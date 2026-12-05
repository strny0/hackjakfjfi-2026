# Skyline: fully automatic, faster model · XR overlay performance on weaker devices

Status 2026-12-05: task 1 done (01e3383), task 2 parts 1-2 done (part 1 7fe63fa: measurement + skyline work off the frame; part 2: async
camera readback, device tier, fewer DOM writes, lazy layers + warm-up); remaining ideas listed at the end of section 2.

## 1. Skyline lock without user action

The skyline is not a trained model. The **model profile** comes from rendering the 3D tiles (Google, or Cesium
ion OSM buildings in the fallback) at the GPS position in 8 directions; per pixel column the topmost geometry pixel
is the skyline elevation. The **observed profile** comes from camera frames: a relative-brightness / low-gradient
flood fill from the top edge marks the sky, per column the first non-sky row is the skyline. The two profiles are
matched by scanning the yaw offset (and a vertical bias) for the lowest clipped residual
(skyline-core.js `matchProfiles`, design: 2026-12-05-skyline-calibration.md).

Until now the user had to open the panel and either drag or tap Auto and turn a full circle. Changes:

- **Background collection** (skyline.js): while AR runs, the model is ready, no alignment panel is open and camera
  frames are available, a frame is taken every 350 ms (1.2 s after a recent lock), only when the view yaw moved
  >= 4° since the last used frame (or 2 s passed) and the phone is upright. Segmented, accumulated into a profile.
  Reset when the user moved > 3 m from where collection started (parallax), after 2 minutes (XR yaw drift), on a
  tracking reset and on Recalibrate.
- **Stable acceptance**: matching from 90° of coverage, every +10°. Applied only when the match is confident
  (`autoLock`) or two consecutive matches agree within max(1°, 2 combined sigma). Re-applied when it moves by
  > 0.5° or 45 s passed (keeps the observation fresh against its age growth). Not applied while the overlay is
  held. The calibrator still drops it when a confident landmark / walk fit disagrees.
- Switch "Lock heading automatically" in the Skyline section (default on); status line shows progress and the last
  lock. The manual panel (drag, Auto with a full turn) stays as the fallback.
- **Faster model**: (a) progressive: after 4 of 8 headings (240° of skyline) the partial profile is published, so
  the line and background matching start ~2x sooner; (b) the hidden Cesium viewer is kept alive for 3 minutes
  after a render, so a recompute after walking reuses the loaded tiles and the Google tiles session; (c) profiles
  are cached in localStorage (within 3 m, 24 h, 20 entries), so reopening AR at the same spot is instant.
- Recompute in the background when the user stands still (2 s, < 1 m) more than 3 m from the model's spot.

## 2. XR overlay performance on weaker devices (parts 1-2 done)

Goal: steady frame rate on mid/low-end Android (e.g. 4 GB RAM, Mali GPU) by doing less work overall, doing it
lazily and streaming it in.

- Measure first: per-frame CPU time of the XR loop (pose, calib estimate, overlay update, skyline, minimap) and GPU
  frame time; log a perf summary every 15 s in the recorder (p50/p95 frame ms, dropped frames) so field runs show it.
- Device tier from `navigator.hardwareConcurrency`, `deviceMemory`, the WebGL renderer string and the first
  seconds' frame times -> 'low' / 'normal'. Low: lower framebuffer scale (`XRWebGLLayer` / three
  `renderer.xr.setFramebufferScaleFactor(0.7)`), no antialias, fewer label sprites, simpler line materials.
- Lazy: build overlay layers (isolines, raster, hotspot labels, route) only when first shown; the minimap's Cesium
  viewer only when the thumbnail is visible, paused (`requestRenderMode`) while the sheet / panels cover it and
  rendered at most a few fps; the skyline model render deferred until tracking is stable for a few seconds.
- Stream in: raster / dose layers loaded progressively (coarse first, full resolution after the first frames);
  geometry uploaded in chunks across frames instead of one long frame on AR start.
- Do less per frame: calibration estimate at a fixed low rate (e.g. 5 Hz) instead of every frame; HUD / DOM updates
  throttled and only on change; frustum culling and LOD for far labels; no per-frame allocations in the hot loop.
- Verify in the simulator with CPU throttling (CDP `Emulation.setCPUThrottlingRate` 4-6x) and on the S24 with the
  recorder's perf summary; acceptance: p95 frame time below 33 ms at 4x throttle.

Done (first part):

- `perf.js` frame profiler in the AR loop (sections xr / pose / overlay / hud / slow / skyline / render /
  skylineXr), a `perf` event in the recorder every 15 s: fps, frame interval p50/p95, CPU p50/p95/max, long and
  dropped frame %, per-section mean/p95.
- Profiled the simulator at 4x CPU throttle: everything except the skyline background work was < 1 ms; skyline was
  p95 45 ms (segmentation, the simulator's synthetic frame, matching).
- Skyline background work: the tilt / same-view checks run before the camera grab; segmentation and matching run in
  a module worker (`skyline-worker.js`, inline fallback on a later task when workers fail / time out);
  `segmentSky` 3x faster (no sort, no per-pixel allocation; identical output); `matchProfiles` scans coarse-to-fine
  (1° then 0.25° around the minima; identical result on 720 cases, ±180° 23 -> 5 ms).
- Result at 4x throttle in the simulator: frame CPU p95 47 -> 21 ms, skyline section p95 45 -> 19 ms (the rest is
  the simulator-only synthetic frame); acceptance (p95 < 33 ms) met in the simulator; phone runs log `perf`.

Done (second part; numbers are the simulator at 4x CPU throttle, SwiftShader GPU, so relative only):

- Async camera readback (`xr-readback.js`, used by `skyline.js` `grabXr`): WebGL2 `readPixels` into a
  PIXEL_PACK_BUFFER + `fenceSync`, polled with `clientWaitSync(0)` on later XR frames (one read in flight, dropped
  after 1 s or a failed wait); the PIXEL_PACK_BUFFER binding is restored; the sync read stays as the fallback (WebGL1,
  an error once logged as `skyline-bg` and then sync) and for manual Auto align. Start of a read 0.4 ms, the pixels
  one frame later. Background lock unchanged: 34.8-35.0° (truth 35°); `skylineworld=7` still never locks. Unit tests
  for the readback state machine (`xr-readback.test.mjs`, fake GL).
- Device tier (`device-tier.js`, pure + tests): 'low' when cores <= 4, `deviceMemory` <= 2 GB or the unmasked
  renderer is an older Mali (T, 4xx, G51/52, G71/72/76), Adreno 1xx-619 or PowerVR; `?tier=low|normal` overrides
  (`normal` also clears a stored downgrade). Low: `setFramebufferScaleFactor(0.7)` and no antialias (both before
  the session), contour label pills hidden (`overlay.setDetail`). Frame rule on the first 15 s perf window after
  the warm-up (>= 60 frames): CPU p95 > 25 ms or interval p50 > 40 ms -> overlay detail lowered now; 'low' stored
  (localStorage, 7 days) only after two slow sessions in a row, cleared again when a stored-low session runs with
  CPU p95 < 12 ms; never stored from the desktop sim (`device-tier-check` events). Interval threshold 40 ms instead of 22: ARCore delivers 30 fps, so a healthy
  phone already sits at 33 ms. `device-tier` recorder events (static result incl. renderer / cores / memory, and the
  runtime downgrade). Calibration estimate was already at 2 Hz (no change). Turning in the sim: normal CPU p95
  10-16 ms / 42 fps, low 7.5-9.5 ms / 44-49 fps (the 0.7 scale itself cannot be exercised in the simulator).
- Fewer DOM writes: `xr-hud.js` status only on change, guidance text / badge throttled to 4 Hz (immediately on a
  new target or kind), arrow rotation quantised to 2° and written on change, card / off-limits `hidden` only on
  change; `ui.js` (ar-basic) guidance only on change; skyline status / chip writes only on change. DOM mutations
  while turning 50/s -> 21-23/s (arrow style 100 -> ~50 per 10 s, skyline status + chip 121 -> 0, off-limits 58 -> 0);
  the rest is `calib-ui.js` re-rendering its panel at 2 Hz (not touched here). HUD section p95 0.6-0.9 ms.
- Lazy layers + warm-up: hidden raster layers get a 1x1 placeholder texture and load the image on first show; hidden
  line layers are fetched / built on first show (the off-limits isoline stays eager, it feeds the HUD); off-limits
  pegs are built when first enabled (6 rasters + 6 line layers + pegs no longer built at start). Realmap passes
  `hd: false` and stays eager (it clips the geometry once after the build). On AR start `compileAsync` plus one
  program link (`getUniforms`) and one texture upload (`initTexture`) per task, so the first frame that shows the
  overlay no longer links shaders: that frame 390-1400 ms -> 80-230 ms (94 / 165 ms in the final runs); the
  warm-up takes 1.6-3.7 s with single tasks up to ~400 ms in SwiftShader (between frames, not inside one).
- Final steady-state runs (turning, 12 s): CPU p50 2.2-2.7 / p95 9.6-14.3 / max 31-32 ms, 45-47 fps (part 1 end:
  p95 21, baseline before part 1: p95 47). Remaining > 50 ms frames in the simulator are the simulator-only
  synthetic camera frame (`grabSimOrVideo`, skyline section) and SwiftShader render spikes.

Remaining ideas: progressive (coarse-first) rasters; minimap pause while covered (minimap work is separate);
`calib-ui.js` DOM writes only on change; field numbers from the S24 / a low-end phone via the `perf` and
`device-tier` events.
