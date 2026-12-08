# Splat scenes

How the Gaussian-splat scans behind `web/splat.html`, `web/site3d.html` and the simulator's splat layer are made.
Not needed to run the app: the viewers load published scenes from Hugging Face. Details: `docs/SPLAT-VIEW.md`.

## Outside this repo

- **Capture:** phone video, plus a GPS/compass log recorded while walking the site.
- **Reconstruction (splat-lab, a separate project):** COLMAP poses (pycolmap), Brush training, optionally Difix3D+,
  and a GPS fit of the camera track. A job directory holds `scene.ply` (3DGS), `geo.json` (similarity matrix to
  ENU, origin lat/lon, camera positions, fit quality) and `status.json`.
- **Hosting:** the public dataset `huggingface.co/datasets/basta/hotspots-splats` (`index.json` plus one folder
  per scene). `web/js/ui/splat-source.js` (`SPLATS_PUBLIC`) points at it.
- Scene data is gitignored (`data/splats/`, about 40 MB per scene).

## In `scripts/` (run from `task4/` with `.venv/Scripts/python`)

1. `export_splatlab.py <job dir> data/splats/<id> "<name>" [max_splats]`: bakes the GPS fit into the splat
   (ENU metres about the origin, ground near z 0), drops sky blobs and splats far from the route, and writes
   `scene.json` (origin, route, start, ground_z, bounds, georef quality) and `scene.splat` (800 k splats by default).
   This script is vendored from splat-lab's `export_scene.py`.
2. `splat_to_3dtiles.py data/splats/<id> [max_splats]`: converts the scene to `tiles/tileset.json` +
   `splats.glb`, a 3D Tiles 1.1 tileset with `KHR_gaussian_splatting` and the SPZ v2 compression extension.
   This is the only splat form CesiumJS (1.135 or newer) renders. `site3d.html` and the simulator use it.
3. `publish_splats.py <hf-user>/<dataset> <id> [...]`: uploads the scene folders and updates `index.json`.
   It needs `huggingface_hub`, which is not a project dependency, and an HF write token.

`splat.html` (three.js + Spark) reads `scene.splat` directly. The Cesium viewers read `tiles/`. Locally the server
serves `data/splats/` at `/splats/`, and `splat-source.js` uses that copy before falling back to Hugging Face.
