# Brief: Gaussian-splat Prague walkthrough from Prague REALMAP (branch `stepan-gsplat`)

Owner: iowin session `iowin-stepan` (`iowin/t16`). The lead (framework `t11`) reviews.

## Goal (from the user)

Build a small demo on top of Stepan's Task 4 app (branch `stepan`, the `task4/` folder). Train a Gaussian splat from the Hugging Face Prague REALMAP demo dataset and use it as a realistic walkable Prague environment in the simulator, which today walks over Cesium (Google 3D Tiles or open data).

**Scope: one small area that can be tested, not all of Prague.** Take one short street segment of the demo reel (about 100–150 m, roughly 100–150 frames × 6 cameras).

**Done means:** a server URL the user can open from their own machine to walk the splat in the browser. The user will test it there.

## What the lead already checked (2026-12-04)

- HF dataset `ishipachev/Prague-REALMAP-Demo`, licence `cc-by-nc-4.0` (per the dataset card), 59.4 GB, 36 883 files.
- **One reel only: `reel_0017_20240117-094718`**, with 1519 frames × cam0–cam5. Each of `DEMO_full_data/` (fisheye) and `DEMO_full_data_undistorted/` (pinhole) has per-camera image folders plus `reel_0017_20240117-094718_masks/camN/<img>.jpg.png`.
- Image names: `reel_0017_20240117_camN_NNNNNNN.jpg`.
- Root files of each folder: `calib_colmap*.txt`, `frame_times.csv` (`frame,utc`), `route.gpx`, `route_frame_synced.gpx`.
- `DEMO_small_subset_and_colmap_prj/`: 11 frames × 6 cams, `colmap_prj/{db.db, model.zip, project.ini}`, `dense/sparse/*.bin` and `dense/fused.ply`. Use it as a reference for validation.
- Calibration:
  - Fisheye: `OPENCV_FISHEYE`, 3008×4096, f ≈ 2125–2149, per camera.
  - Undistorted: `SIMPLE_PINHOLE 3008 4096 1900 1504 2048`, the same for all 6 cameras.
- **No per-image poses and no IMU→camera / JSON calibration** (still TODO in the README). Only the EXIF GPS (from the IMU) and the GPX are there, so run SfM on the chosen segment, using the GPS as a prior.
- The README recommends:
  - one shared camera per camN sub-folder;
  - the masks;
  - sequential + spatial (+ vocab) matching, not exhaustive;
  - fixed intrinsics;
  - then the rig bundle adjuster.
- iowin WSL (FedoraLinux-43):
  - RTX 3090 24 GB; the driver works (`nvidia-smi` OK);
  - **no CUDA toolkit (nvcc), no colmap/glomap, no hf CLI**;
  - uv, docker, node and Python 3.14 are present.
  - Prefer uv with Python 3.12, torch CUDA wheels, **prebuilt gsplat wheels** (no nvcc needed) and pycolmap.
  - Docker images (colmap, nerfstudio) are a fallback; they are large, so mind the disk budget.

## Rules

- Git:
  - Work on branch `stepan-gsplat` (already pushed to origin). Use a WSL-native worktree, not `/mnt/c`.
  - Commit and push to `origin stepan-gsplat` only. Never to `main`, `stepan`, `jakub-develop` or `upstream`.
  - No attribution lines in commits.
- **Disk (the user cares about this):**
  - Download raw data only for the chosen segment, using `hf download ... --include` patterns, plus calibration, GPX, frame_times and the small COLMAP project. Put it on `/mnt/d/realmap_demo` (Windows D:, about 900 GB free), not on the WSL disk.
  - Working copies (downscaled images, COLMAP workspace) can live on the WSL disk, but keep them small, under 15 GB in total.
  - Scratch goes in `/tmp` (tmpfs).
  - Ask the user before any download over 100 GB.
- Data:
  - Never un-blur or try to recover anonymised content.
  - Raw images and masks never go in git; add them to `.gitignore`.
  - The trained splat is a derived work under CC BY-NC. It can be served for the demo, with Mosaic attribution shown in the viewer.
- The GPU is free. The Task 2 workers (`iowin/t14` and its children) use only CPU, so don't touch them.
- You cannot `hc send` to the lead (ssh to framework fails). Keep `task4/docs/status/gsplat.md` up to date on the branch, and push it at each milestone. The lead pulls it and reads your screen.

## The user's original spec (verbatim)

> # Task: Integrate the Prague REALMAP dataset into this project as a walkable Gaussian-splat environment
>
> ## What the dataset is
> Prague REALMAP is a street-level image dataset of central Prague, released by Mosaic (mosaic51.com) in Oct 2025.
> - 210,469 panoramas = 1,262,814 source images (6 × 12MP global-shutter cameras, cam0–cam5), captured at ~1 m spacing.
> - Full set: 118 "reels", ~4.6 TB. Each reel has camera calibration, positional metadata and per-frame poses.
> - Geo-referenced; pose accuracy ~2 cm typical, 10–20 cm in GPS-poor areas.
> - Faces and licence plates are blurred (GDPR); blur masks are provided.
> - License: Creative Commons Non-Commercial (sources disagree on BY-NC vs BY-NC-SA — read the actual terms on the portal and record them in LICENSE-DATA.md). Attribute Mosaic. Do not redistribute raw images.
>
> ## How to get it
> 1. Demo (start here, ~58.8 GB, 9,114 images): Hugging Face dataset `ishipachev/Prague-REALMAP-Demo`
>    `hf download ishipachev/Prague-REALMAP-Demo --repo-type dataset --local-dir data/realmap_demo`
>    Contents: `DEMO_full_data/` (original 8-bit fisheye + `calib_colmap.txt`), `DEMO_full_data_undistorted/` (pinhole images + masks + `calib_colmap_undistorted.txt`, `calib_reality_capture.txt`), `DEMO_small_subset_and_colmap_prj/`, plus `frame_times.csv` and `route.gpx`. Images carry EXIF position/time.
> 2. Full dataset: register via the form at realmap.mosaic51.com (also grants Discord access), then follow the portal's download instructions. I will do the registration myself — do not attempt it.
>
> ## How to use it (pipeline)
> 1. Inspect before assuming: list the downloaded files, read calibration files and sample EXIF, and report the actual formats. Note: JSON calibration and imu→camera calibration were still TODO in the demo — check whether they exist.
> 2. Coordinates: convert geo positions (GPX/EXIF, WGS84) to a local metric ENU frame centered on the scene; store the transform.
> 3. Poses → COLMAP: build a COLMAP model from the provided calibration + poses, then run `point_triangulator` with fixed poses to get a sparse cloud. Fall back to full SfM only on a small subset if poses are missing or bad. Validate against the included small COLMAP project.
> 4. Train: use gsplat (supports fisheye) on original images, or nerfstudio `splatfacto` on the undistorted set. Apply the provided masks. Add handling for transient objects (people, cars) and lighting variation between reels (per-image appearance embeddings or an in-the-wild variant).
> 5. Scale: train one reel/street segment first. For multi-reel areas, partition spatially and use a chunked method (Hierarchical 3DGS preferred for street-level multi-camera capture; CityGaussian as alternative) with LOD.
> 6. Export: .ply, then compress (.spz or SOG) for the target runtime.
> 7. Viewer: first-person walk mode, eye height ~1.6 m, movement constrained to a corridor around the capture trajectory (from route.gpx). Quality degrades away from the street-level path — rooftops and high viewpoints are not covered.
>
> ## Deliverables
> - `scripts/` for download, conversion, training, export (idempotent, documented CLI args)
> - `docs/REALMAP.md`: dataset summary, license terms as verified, attribution text, pipeline steps, known limitations
> - One working demo scene from the HF demo data loaded in [target runtime]
> - Report: training time, VRAM peak, splat count, file size, visual issues found
>
> ## Constraints
> - Ask before downloading anything over 100 GB.
> - Never un-blur or attempt to recover anonymized content.
> - Keep raw data out of git (add to .gitignore).

## Lead's suggested plan (adjust if the evidence says otherwise)

1. **Segment.** Read `route_frame_synced.gpx`, choose about 120 consecutive frames (about 100–150 m) with interesting facades, ideally a square or crossing. Download only those frames for all 6 cams, plus their masks, from `DEMO_full_data_undistorted/`. Record the frame range in `task4/realmap/segment.json`.
2. **SfM** on images downscaled to about 1500 px on the long side (pycolmap or COLMAP):
   - one camera per camN;
   - fixed pinhole intrinsics, scaled;
   - masks;
   - sequential + spatial matching, using the GPS priors.
   - Then georegister to ENU with the EXIF/GPX positions (similarity fit or `model_aligner`) and store the transform.
   - Check against the small COLMAP project: the relative rig poses should agree.
3. **Train with gsplat** (`simple_trainer` default, or MCMC with a cap of about 1.5–3 M splats; 30k steps).
   - Use the masks: blurred faces and plates, and the capture vehicle if it is masked.
   - Turn on appearance embeddings if the code supports them.
   - Record wall time, peak VRAM and splat count.
4. **Export** .ply, then compress for the web (`.spz`, or SOG via `@playcanvas/splat-transform`). Aim for at most about 50–80 MB.
5. **Viewer in `task4/web`.** Suggested: a new start-screen mode "Simulator — Prague splat (REALMAP)", using three.js (already in the import map) plus Spark (`@sparkjsdev/spark`) to render the .spz.
   - Reuse the walker controls, HUD, guidance and fusion from `simulator.js`.
   - Eye height 1.6 m. Clamp movement to a corridor (about 6–8 m) around the route polyline.
   - Add a manifest site `realmap` (config `sites:`) centred on the segment, so the survey layers (dose raster, isolines, hotspot rings) are relocated onto the splat street as three.js ground overlays.
   - Show an attribution line: "Prague REALMAP © Mosaic, CC BY-NC 4.0".
   - Cesium simulation must keep working unchanged.
   - Check Spark's current API with Context7 or its docs before coding.
6. **Serve.** Run `python -m hotspots serve` from `task4/` (it has `--port`; check the host and TLS options), bound so the user can reach it from their machine: LAN or Tailscale IP, and a Windows port proxy if WSL needs one. Put the exact URL(s) in the status file and on your screen.
7. **Docs.** `task4/docs/REALMAP.md` and `task4/LICENSE-DATA.md` (check the licence terms on the portal and the HF card), plus scripts under `task4/realmap/scripts/` (download, prepare, sfm, train, export). Each must be idempotent with `--help`.
8. **Report** in `task4/docs/status/gsplat.md`: segment, image count, SfM stats (registered images, reprojection error), training time, VRAM peak, splat count, file sizes, visual issues found, URL.
