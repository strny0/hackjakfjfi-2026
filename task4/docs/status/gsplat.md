# Status: REALMAP Gaussian-splat walkthrough (branch `stepan-gsplat`)

Owner: iowin session `iowin-stepan`. Newest entry first.

## 2026-12-04 21:45 — segment chosen, data downloading

- **Segment:** frames 460–579 of `reel_0017_20240117-094718` (120 frames × 6 cams = 720 images), **28. října street**, Praha 1, from Jungmannovo nám. north-east towards Můstek. Straight, 136.9 m, ornate facades 5–10 m from the rig. Defined in `task4/realmap/segment.json` (ENU origin = GPX position of frame 460: 50.0833081, 14.4222027, ele 243.89).
- **Rig layout (looked at the images):** cam0 forward (operator's backpack logo visible at the bottom), cam1 right, cam2 back, cam5 left, cam3/cam4 tilted up (upper facades, sky). It is a walking backpack rig, not a car.
- **Data:** undistorted pinhole set (`SIMPLE_PINHOLE 3008×4096 f=1900`), and per-image masks. Raw data goes to `/mnt/d/realmap_demo` only. The hf CLI (xet) stalled at 0 bytes, so `download.py` fetches the resolve URLs over HTTPS. HF throughput is about 1–2 MB/s in total, so ~25 min for the segment.
- **Toolchain (WSL):**
  - `~/gsplat/venv-sfm`: Python 3.12 + pycolmap 4.2.1 (CPU).
  - `~/gsplat/venv-train`: Python 3.10 + torch 2.4.1 cu124 + gsplat 1.5.3 (prebuilt `pt24cu124` wheel; these exist only for cp310 and torch ≤ 2.4). CUDA works on the 3090.
  - simple_trainer from gsplat v1.5.3 with a small patch (pure-torch SSIM instead of `fused_ssim`, which needs nvcc; per-image loss masks).
- **Working copy:** a separate WSL clone at `~/gsplat/repo`, so the Task 2 clone in `~/src` is untouched.
- Next: SfM (pycolmap, one camera per camN, fixed intrinsics, masks, sequential matching, rig), then georegistration to ENU, training, the viewer.
