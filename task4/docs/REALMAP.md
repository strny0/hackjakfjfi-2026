# Prague REALMAP Gaussian-splat walkthrough

A walkable 3D Gaussian splat of one Prague street, trained from the Mosaic Prague REALMAP demo
imagery. The Task 4 survey overlays and hotspot guidance are shown on top of it.
Licence: CC BY-NC 4.0, see [`../LICENSE-DATA.md`](../LICENSE-DATA.md).

## Dataset

[`ishipachev/Prague-REALMAP-Demo`](https://huggingface.co/datasets/ishipachev/Prague-REALMAP-Demo)
on Hugging Face is a free subset of Mosaic's REALMAP (Prague, January 2024).

- **Capture:** a backpack rig with 6 cameras (Mosaic 51). In this reel, cam0 looks forward, cam1 right,
  cam2 back and cam5 left, and cam3/cam4 are tilted up. The cameras are about 2.5 m above the ground.
- **Images:** undistorted pinhole JPEGs, `SIMPLE_PINHOLE 3008×4096, f = 1900`, the same for all cameras.
- **Masks:** one per image for the GDPR anonymisation (faces and plates are blurred) and the operator.
- **Positions:** a GPX track synced to the frames (`route_frame_synced.gpx`). There is also a small
  reference COLMAP project of another part of the reel, which is used here only to check the rig.

`realmap/segment.json` and `realmap/sfm_report.json` are written by `segment.py` and `sfm.py`. They are not in the
repository, because they are derived from REALMAP data (CC BY-NC 4.0).

The segment used here (`realmap/segment.json`) is frames 460–579 of `reel_0017_20240117-094718`:
120 frames × 6 cameras = 720 images, 136.9 m along **28. října** (Praha 1), heading north-east from
Jungmannovo náměstí. The ENU origin is the GPX position of frame 460.

## Pipeline

Run in WSL with an NVIDIA GPU. The scripts are in `realmap/scripts/`, each has `--help`, and each is
idempotent: finished outputs are skipped unless `--force` or `--redo` is given.

| Step | Script | Output |
|---|---|---|
| 1. Pick the segment | `segment.py` | `realmap/segment.json`: frames, GPX → ENU positions, origin |
| 2. Download | `download.py --segment ../segment.json` | 1451 files, 2.7 GB, to `/mnt/d/realmap_demo` (raw, outside git). `HF_TOKEN` (environment only) raises the HF rate limit. |
| 3. Working copy | `prepare.py` | `~/gsplat/work/images/camN/*.jpg` at ½ resolution (1504×2048, f = 950) and binary masks |
| 4. SfM and georegistration | `sfm.py` (pycolmap 4.2, CPU) | `~/gsplat/work/sparse/0`, a COLMAP model in ENU metres. `realmap/sfm_report.json` |
| 5. Train | `train.py` (gsplat 1.5.3, `venv-train`) | `~/gsplat/train/street/ply/point_cloud_29999.ply`, `train_report.json` |
| 6. Export | `export.py --ply …` | `data/realmap/street.spz`, `scene.json`, `export_stats.json` |
| 7. Serve | `python -m hotspots serve` (+ `winrelay.py` on Windows) | `https://<host>:8443/web/?mode=realmap` |

**SfM (`sfm.py`).**
- **Features:** SIFT with the masks applied, so no features fall on anonymised regions or the operator.
- **Cameras:** one per physical camera (`camN` folders), intrinsics fixed to the calibration.
- **Matching:** spatial, using GPX position priors (80 neighbours within 15 m).
- **Mapping:** incremental.
- **Alignment to ENU:**
  - **Level:** rotate so that the mean "up" vector of the horizontal cameras (0/1/2/5) points up, then
    refine with a RANSAC plane fitted to the sparse points under the path. Fitting positions alone
    cannot fix roll about an almost straight path.
  - **Scale and heading:** a 2-D similarity (Umeyama) fitted to the GPX xy, with outliers rejected.
  - **Height:** the median z offset.
- **Rig check:** the relative rotations and offsets between cameras are compared with the reference
  COLMAP project from the dataset.
- **Ground height:** measured per frame from the sparse points under the rig. It sets the walker's eye
  height.

**Training (`train.py`).** gsplat's `simple_trainer.py` (v1.5.3), copied and patched. Each patch must
match exactly once, otherwise the script stops.
- **SSIM:** a pure-PyTorch replacement for `fused_ssim`, because no nvcc is available.
- **Loss masks:** masked pixels (anonymised content, the operator) give no gradient. They are never
  reconstructed or recovered.

It trains in ENU metres without world normalisation, using MCMC densification with a splat cap and
appearance embeddings (`--app-opt`, which absorbs exposure and white-balance changes between cameras).
Every 24th image is held out for evaluation.

**Export (`export.py`).** Drops splats that are:
- non-finite;
- nearly transparent (opacity < 0.03);
- oversized (an axis > 8 m);
- more than 35 m from the path horizontally;
- outside 4 m below to 40 m above the street.

The rest is converted to `.spz` with `@playcanvas/splat-transform` (`npx`, Node ≥ 18). `scene.json`
gets the route (SfM rig positions plus the measured ground height), the start heading and the
attribution.

### Serving from WSL to the LAN

WSL 2 in NAT mode can't be reached from other machines. With admin rights, use
`netsh interface portproxy` and a firewall rule. Without admin, run the server in WSL and relay the
port on Windows with a Python that already has an inbound firewall rule:

```bash
# WSL
cd task4 && .venv/bin/python -m hotspots serve --port 8443 --public-host <windows-lan-ip>
```
```powershell
# Windows
python realmap\scripts\winrelay.py --port 8443 --distro FedoraLinux-43
```

`--public-host` adds the Windows IP to the self-signed certificate and to the printed URL. The relay
forwards raw TCP, so TLS runs end to end.

## Viewer

Start-screen mode **"Simulator — Prague splat (REALMAP)"**: a first-person walk through the trained splat of
28. října street, with the survey layers (dose raster, isolines, hotspot discs) relocated onto the street as
three.js ground overlays. It uses the same HUD, hotspot guidance, off-limits warning and simulated-GPS
fusion as the Cesium simulator. The attribution line "Prague REALMAP © Mosaic, CC BY-NC 4.0" is shown
permanently in the bottom-right corner.

Screenshots are not kept in the repo: REALMAP imagery and anything rendered from it are CC BY-NC 4.0
(`LICENSE-DATA.md`) and stay out of git. Run the viewer locally to see it (below). With the placeholder
splat, the orange wall is left of the walking direction and the blue wall is right.

### Start

```bash
cd task4
python -m hotspots serve --port 8443          # HTTPS (self-signed); add --http for plain HTTP
```

Open `https://<host>:8443/`, pick **Simulator — Prague splat (REALMAP)**, then **Start**. Or go straight to
`https://<host>:8443/web/?mode=realmap` (auto-start) or `https://<host>:8443/web/realmap.html`.
Query parameters of `realmap.html`: `results=` (results folder or `manifest.json` URL, default
`../results/`), `site=` (manifest site, default `realmap`), `scene=` (default `../realmap/scene.json`).
The mode needs results loaded from a URL; a local results zip is not supported.

The viewer is its own page (`web/realmap.html` + `web/js/sim/realmap.js`) because Spark 2.4 needs
three.js ≥ 0.180, while `index.html` (Cesium simulator, AR) stays on three 0.170. Libraries come from
jsDelivr: three 0.180.0 and `@sparkjsdev/spark` 2.4.0.

### Controls

| Input | Action |
| --- | --- |
| W A S D | walk (1.4 m/s); Shift = ×3 |
| Touch: stick (bottom left) | walk, speed follows the push; at the rim = run ×3. Shown on touch devices (force with `?touch=1`, hide with `?touch=0`) |
| Touch: one-finger drag elsewhere | look around (works while the other thumb walks) |
| Drag, arrow keys, Q / E | look around |
| Layers panel | toggle dose / isolines / nuclide layers / hotspots |
| Hotspot list | choose the guidance target |
| "Simulated GPS noise" | feed the pose through the AR fusion with σ 3 m GPS |
| "Free walk" (or `?free=1`) | turn off the corridor clamp |

The eye is 1.6 m (`eye_height_m`) above the route ground, interpolated at the nearest point of the route.
Movement is clamped to `corridor_m` metres either side of the route polyline (round caps at the ends),
because a splat only looks right near the camera path: further away it smears, and facades are not
solid. "Free walk" removes the clamp to show this; the ground height still follows the nearest route point.

### Data contract

The FastAPI server serves `task4/data/realmap/` (gitignored, created if missing) under `/realmap/`, with
`Cache-Control: no-cache` (the browser revalidates, so a swapped file is picked up; unchanged files
are answered with 304). Byte ranges are supported.

`scene.json`:

```json
{"name": "28. října, Praha 1", "attribution": "Prague REALMAP © Mosaic, CC BY-NC 4.0",
 "origin": {"lat": 50.0833081283, "lon": 14.4222027244, "ele": 243.89},
 "frame": "ENU", "splat": "street.spz",
 "route": [[0.0, 0.0, -2.0], [0.757, 0.679, -1.99]],
 "corridor_m": 7, "eye_height_m": 1.6,
 "start": {"x": 0, "y": 0, "heading_deg": 41}}
```

- `origin`: WGS84 of the ENU origin (frame 460 in `realmap/segment.json`). Used to place the survey
  overlay and to compute the walker's lat/lon for guidance.
- `frame`: only `"ENU"` is accepted. Splat and route coordinates are local ENU metres:
  x = east, y = north, z = up. The viewer puts the splat in a group rotated −90° about x, so ENU (e, n, u)
  becomes three.js (e, u, −n).
- `splat`: URL relative to `scene.json`. Anything Spark loads: `.spz`, `.ply`, `.splat`, `.ksplat`, `.sog`.
- `route`: ENU ground points `[x, y, ground_z]` along the capture path, in walking order.
- `corridor_m`: maximum distance from the route (half-width of the walkable corridor). Default 7.
- `eye_height_m`: default 1.6. `start`: ENU start point and heading (degrees clockwise from north).
- `attribution`: shown in the viewer; defaults to the Mosaic line above.

The survey placement is the manifest site `realmap` (`config.yaml` → `results/manifest.json`):
centre = mid-point (by path length) of the segment, 50.0837589 N 14.4228519 E; `rotation_deg: 41`.
`rotation_deg` turns the survey clockwise about its grid centre, so the survey's grid north points to
bearing 41°, i.e. one axis of the (square, 101 m) survey grid runs along the street. Hotspot 1 then
lies on the route; hotspots 2 and 3 lie about 12 m to either side of it, so in the real street they are
probably inside the buildings (their guidance arrows still work). The overlay is cut to the walkable
corridor, because the splat writes no depth and an overlay under the buildings would paint over the
facades. The overlay plane is flat and follows the route ground height under the walker.

### Placeholder scene

```bash
cd task4
.venv/bin/python realmap/scripts/placeholder.py   # --help for options
```

writes `data/realmap/scene.json` (route = rig path from `realmap/segment.json`, ground_z = z − 2.0) and
`data/realmap/placeholder.ply`: about 80 k Gaussians in the same ENU frame: a grey ground strip with 10 m
bars and white centre dashes, an orange wall 6 m to the left of the walking direction, a blue wall 6 m to
the right, and a green pole 3 m left of the start.

### Swapping in the trained splat

1. Copy the splat to `task4/data/realmap/street.spz`.
2. Edit `data/realmap/scene.json`: `"splat": "street.spz"`, a route with the real ground heights
   (z of the ground under the capture path, in the splat's frame), and `"name"`.
3. Reload the page. No server restart is needed.

Requirements for the splat:

- It must already be in the ENU frame above: x east, y north, z up, metres, origin at `origin`.
  If the trainer's output is in the COLMAP/OpenCV frame (y down, z forward), apply the
  georegistration transform before export. Check with the placeholder screenshots: the left facade
  of the street (walking north-east) must be on the left, and the ground at about z = −2.
- `.spz` is preferred: about 10× smaller than `.ply`, so it loads faster. Spark reads both, with SH
  degree 0 to 3.
- Size: a few tens of MB is a reasonable target. Spark keeps the whole splat in GPU memory. A few
  million splats should run on a desktop GPU; on phones, test it (not measured here).
- Spark sorts the splats every frame, so fine floaters far from the street cost frame rate; crop the
  splat to the street before export.
