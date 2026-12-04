# Status: REALMAP Gaussian-splat walkthrough (branch `stepan-gsplat`)

Owner: iowin session `iowin-stepan`. Newest entry first.

## 2026-12-04 22:55 — download complete, serving path ready, full SfM running

- **Download:** done, 1451 files, 2.7 GB in `/mnt/d/realmap_demo`.
  - One image (cam1 frame 487) was truncated: `urllib`'s `read(n)` doesn't raise on a short body.
  - `download.py` now checks Content-Length and the JPEG/PNG end markers, so a rerun re-fetches truncated files.
- **Serving:**
  - WSL runs in NAT mode, Tailscale on the host is not logged in, and the shell has no admin, so no portproxy.
  - Instead, `realmap/scripts/winrelay.py` (stdlib TCP relay, TLS passes through) runs on Windows with the uv Python that already has an inbound firewall rule.
  - `hotspots serve --public-host <ip>` puts the Windows LAN IP in the self-signed cert.
  - Tested: `https://192.168.1.8:8443/web/realmap.html` and `/realmap/scene.json` both return 200 through the relay.
- **Docs:** `LICENSE-DATA.md` (CC BY-NC 4.0, sources checked) and the pipeline section of `docs/REALMAP.md`.
- Next: full SfM (720 images) → training (30k steps, cap 2 M) → export → swap the splat in.

## 2026-12-04 22:25 — viewer mode works (placeholder), SfM pipeline validated

- **Viewer:** "Simulator — Prague splat (REALMAP)" works with a placeholder splat:
  - Page: `web/realmap.html` with Spark 2.4 + three 0.180, a separate page so Cesium/AR stay on three 0.170 unchanged.
  - Walker, HUD, guidance and GPS noise shared via the new `web/js/walker.js`.
  - Ground overlays from the `realmap` site in `config.yaml`/manifest; the Mosaic attribution is always shown.
  - Scene from `/realmap/scene.json` (server mount over the gitignored `task4/data/realmap/`).
  - Screenshots in `docs/img/realmap-*.png`. Node tests 38/38. pytest: 2 failures in `test_synth.py` that were already failing before.
- **SfM (`realmap/scripts/sfm.py`)**, smoke test on frames 460–470 (66 images):
  - All 66 images registered; reprojection 0.47 px.
  - GPS residual after alignment 4 cm median; the GPX looks post-processed.
  - Ground-plane levelling removed a 2.7° tilt that position-only alignment can't see.
  - Rig rotations within 0.06–0.12° of the dataset's reference COLMAP project; offsets within 3 cm.
  - Camera height above ground 2.47 m (a mast on the backpack).
- **Download:** an HF token from the user (env `HF_TOKEN` only, never stored) raised throughput from 69 to ~200 MB/min.
- Next: full-segment SfM (720 images), then gsplat training.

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
