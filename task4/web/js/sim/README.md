# sim: Level 4 tabletop / 3D

Proves: the survey layers (dose raster, isolines, hotspots, nuclides) on a 3D model of the site, either Google
Photorealistic 3D Tiles or our own Gaussian-splat scan, and walkable in a desktop simulator.

## Apps (serve with `.venv/Scripts/python -m hotspots serve --http --no-run --port 8000` from `task4/`)

- `web/sim.html?site=ntk`: the simulator on its own (`sim-app.js`), with no start screen. Results come from
  `?results=`, then the server's `/api/config`, then `../results/`. Other options: `?view=tabletop`,
  `?at=lat,lon[,deg]` (put the data at another spot), `?google=0` (open data only), `?splat=1` (scan layer on).
  `index.html?mode=sim` starts the same `simulator.js start()` from the start page.
- `web/site3d.html?results=&site=&scenes=<id,..>`: the map, where a scan's splat fades in as you get close.
  Other options: `start=scene`, `tour=0`, `dz=`, `google=0`.
- `web/splat.html?scene=<id>`: one scan in three.js + Spark, with placement editing, walking and an AR table
  (`?de= ?dn= ?rot= ?crop= ?boost=`).

Google 3D tiles need a Maps key (from `/api/config`). Without one, the apps drape the layers on ČÚZK orthophoto or OSM.
Scans: `../../../splats/README.md`.

## Files

- `simulator.js`: Cesium viewer, walker, first-person and tabletop camera, minimap, HUD, start spot.
- `sim-layers.js`: survey layers draped on the 3D ground (a dose texture on a sampled height lattice), plus
  isolines, hotspot pits and HTML labels.
- `sim-splat.js`, `splat-tiles.js`: the scan as a splat 3D Tiles layer, with the dose painted on by a shader.
- `site3d.js`, `splat-view.js`, `sim-app.js`: the page scripts.
- `sim-core.js`, `scan-core.js`: pure helpers (ground lattice, labels declutter, start spot, scan frames).

## Tests

`node --test web/js/test/sim-core.test.mjs web/js/test/sim-scan.test.mjs` (run from `task4/`). Everything that uses
Cesium or the DOM is checked by hand in the browser.

## Perf hot spots (Cesium render loop)

- `simulator.js`, `scene.preUpdate`: geodesy, guidance and the HUD run every frame. In ion mode it also calls
  `globe.getHeight` every frame.
- `sim-layers.js` labels `update` (postRender): reads layout when a distance changes, and the declutter is O(n²).
- Height sampling (`sampleHeightMostDetailed`) costs one render pass per point (it is chunked by 16).
- The minimap is a second WebGL viewer. In `splat-view.js`, `runTint` loops over every splat on the main thread.
