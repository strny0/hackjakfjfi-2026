# Skyline: fully automatic, faster model · XR overlay performance on weaker devices

Status 2026-12-05: task 1 in progress, task 2 queued.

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

## 2. XR overlay performance on weaker devices (queued)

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
