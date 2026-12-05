# 3D site viewer from our own splat (`web/splat.html`)

Tabletop (Level 4) view of the site as a Gaussian splat captured with a phone, with the survey
results on it. Branch `basta-t4-splat`, experimental.

## What it shows

- **Dose painted onto the splat.** Each splat near the ground (up to 2 m by default, adjustable) is tinted
  with the H*(10) colour ramp from `overlay-math.js`, using the same dose grid as the AR app. Because the
  colour sits on the splats themselves, it follows kerbs, lawns and walls, and buildings occlude it
  correctly. Nuclide rasters (`app/<nuclide>.png`) can be painted the same way.
- **Overlays on top:** isolines, the survey-area outline, and hotspot markers (pole, bouncing arrow, ring
  of the hotspot radius, and a label with the nuclide and peak dose).
- **Click anywhere** to read the H*(10) there and the distance to the nearest hotspot.
- **Modes:**
  - **Orbit** (default, tabletop on a laptop).
  - **Walk** (W A S D plus drag).
  - **AR table:** WebXR `immersive-ar` with hit-test. Point at a table, tap *Place here*, and use −/+ to
    set the scale. It needs Android Chrome or the Quest browser, over HTTPS. It is untested on a device so
    far.

## Placing the survey data (experiments)

The data start on the manifest's `ntk` site (or `?site=<id>`). To move them:

- the placement presets (`manifest.sites`);
- **Drag data**, then drag on the ground;
- the rotation slider, or the E/N offsets;
- **Centre on scene**.

The placement is stored in localStorage for each scene. *config.yaml snippet* shows it as a `sites:` entry,
ready to paste. URL overrides: `?de=&dn=` (metres) and `?rot=` (degrees), applied on top of the preset.

## Scenes

A scene is `data/realmap/<id>/scene.json` plus `scene.splat`, served at `/realmap/` (gitignored, too big
for git). It uses the same `scene.json` schema as `realmap.js`: ENU frame and origin lat/lon, plus
`ground_z`, `bounds_enu`, a `georef` quality block, and `route` (the camera path).

To make one from a georeferenced splat-lab job (phone video plus GPS/compass log, COLMAP, then Brush,
optionally Difix3D+):

```sh
python realmap/scripts/export_splatlab.py <splat-lab job dir> data/realmap/<id> "<name>" [max_splats]
```

The script:

- bakes the job's GPS fit (`geo.json`) into the splat (ENU metres, ground ≈ z 0);
- drops sky/fog blobs and splats far from the walked path;
- writes a `.splat` file capped at 800 k splats.

Open it with `web/splat.html?scene=<id>`.

## Limits

- **Placement:** the georeference comes from phone GPS (±5–7 m), so the absolute placement is only that
  good. For a real overlay, align on the orthophoto landmarks (`sites.ntk.calibration_points`); this isn't
  built yet.
- **Coverage:** the current `ntk-walk*` captures cover the NTK forecourt. With the real `ntk` placement, the
  hotspots sit at the hazy edge of the capture. Use *Centre on scene* to experiment, or film the west side.
- **Licence:** our own captures, so CC BY-SA like the other results. Never commit the REALMAP splat
  (CC BY-NC).

## 3D site (map → splat): `web/site3d.html`

Start page → mode **3D site**, or `site3d.html?results=…&scenes=ntk-walk-difix[,other]`.

- Far: Cesium map (ČÚZK orthophoto/OSM, or Google 3D tiles when a key is stored / served by `/api/config`), the
  usual draped layers + hotspots, and a pin per captured scene.
- Closer than ~260 m to a scene its splat fades in (fully at ~90 m); the dose raster is painted onto the splats
  by a custom shader (ground only, height slider) and the draped raster steps back. In Google mode the
  photogrammetry is clipped out under the capture route so the splat replaces it.
- Data placement is read from the splat editor (`splat.html`, same localStorage key) or the `ntk` site.
- Needs CesiumJS **1.148.1** (custom shaders on splat tilesets); the page loads it itself, the rest of the app
  stays on 1.123. Reuses `cesium-scene.js` (`createViewer`, `addDataLayers`, `groundHeight`), `geo.js`, `guidance.js`.
- Scene data: `data/realmap/<id>/tiles/{tileset.json,splats.glb}` from
  `python realmap/scripts/splat_to_3dtiles.py data/realmap/<id> [max_splats]` (after `export_splatlab.py`).
  Cesium only renders splats as `KHR_gaussian_splatting` + `KHR_gaussian_splatting_compression_spz_2` and
  only when `tileset.json` declares them under `3DTILES_content_gltf`; COLOR_0 must be a normalized
  UNSIGNED_BYTE accessor (float makes the texture worker crash with "unreachable").
- URL: `google=0` forces open data, `start=scene` starts inside the splat, `tour=0` stays on the map,
  `dz=` lifts the splat (m) if the ground height is off.

## Hosting the scenes (public)

Scene folders are too big for git, so they are published to a public Hugging Face dataset:
`https://huggingface.co/datasets/basta/hotspots-splats` (CORS `*`, `index.json` lists the scenes).

    uv run --with huggingface_hub python realmap/scripts/publish_splats.py basta/hotspots-splats <scene> [...]

`web/js/splat-source.js` resolves a scene: `?splats=<base>` → local `../realmap/<id>/` (if the server has
it) → the public dataset. So a deployed app with no `data/realmap` loads the scenes from Hugging Face.

`index.json` is kept sorted best scan first: lowest georeference RMS, then the Difix variant before the plain
one. This matters because site3d (`pickScenes`) loads only the first scan of captures within 30 m of each
other, so the first entry is the scan the deployed app shows. Run the script with no scene names to only
re-sort an existing index.

## AR table

`splat.html` → AR (Android Chrome / Quest; iOS has no WebXR AR). The diorama is the walked route's corridor
(↔ cycles 8 / 14 / 24 m wide), opacity boosted (◐) so sub-pixel splats don't go see-through, on an opaque
base plate; isolines, outline and hotspot markers outside the corridor are hidden. `?crop=<half-width m>&boost=`
previews it on desktop.
