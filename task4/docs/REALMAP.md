# Prague REALMAP Gaussian-splat walkthrough

## Viewer

Start-screen mode **"Simulator — Prague splat (REALMAP)"**: a first-person walk through the trained splat of
28. října street, with the survey layers (dose raster, isolines, hotspot discs) relocated onto the street as
three.js ground overlays. It uses the same HUD, hotspot guidance, off-limits warning and simulated-GPS
fusion as the Cesium simulator. The attribution line "Prague REALMAP © Mosaic, CC BY-NC 4.0" is shown
permanently in the bottom-right corner.

![Start](img/realmap-start.png) ![After a few metres](img/realmap-walk.png) ![Overlay at hotspot 1](img/realmap-overlay.png)

(Screenshots with the placeholder splat: orange wall = left of the walking direction, blue wall = right.)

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

The viewer is its own page (`web/realmap.html` + `web/js/realmap.js`) because Spark 2.4 needs
three.js ≥ 0.180, while `index.html` (Cesium simulator, AR) stays on three 0.170. Libraries come from
jsDelivr: three 0.180.0 and `@sparkjsdev/spark` 2.4.0.

### Controls

| Input | Action |
| --- | --- |
| W A S D | walk (1.4 m/s); Shift = ×3 |
| Drag, arrow keys, Q / E | look around |
| Layers panel | toggle dose / isolines / nuclide layers / hotspots |
| Hotspot list | choose the guidance target |
| "Simulated GPS noise" | feed the pose through the AR fusion with σ 3 m GPS |

The eye is 1.6 m (`eye_height_m`) above the route ground, interpolated at the nearest point of the route.
Movement is clamped to `corridor_m` metres either side of the route polyline (round caps at the ends).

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
