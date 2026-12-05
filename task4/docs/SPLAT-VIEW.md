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
