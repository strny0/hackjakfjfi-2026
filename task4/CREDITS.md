# Credits and third-party notices

Code: MIT (see `/LICENSE`). Documents and results: CC BY-SA 4.0 (see `/LICENSE-docs-results.md`), except where
listed below. Everything below keeps its own licence. Licence names are those of the pinned versions' package
metadata; check the upstream project for the authoritative text.

## Data

| Source | Use | Licence / terms |
|---|---|---|
| HackFJFI 2026 Task 4 dataset (`assignments/4/`, e.g. `Hackathon_data.csv`), simulated, prepared with tools of the POSTŘEH project (Ministry of the Interior, OPSEC programme) | input to all maps | CC BY-SA 4.0, as stated by the organizers (`assignments/4/ASSIGNMENT.md`, Rules) |
| ČÚZK orthophoto and WMTS (`ags.cuzk.gov.cz`, ORTOFOTO_WM) | basemap, simulator ground in Czechia, landmark picking | CC BY 4.0, "Ortofoto © ČÚZK" |
| OpenStreetMap tiles and data (`tile.openstreetmap.org`) | basemap outside Czechia, calibration map; Cesium OSM Buildings | © OpenStreetMap contributors, ODbL 1.0; tiles per the OSMF tile usage policy |
| OpenFreeMap vector tiles (`tiles.openfreemap.org`, OpenMapTiles schema, `building` layer at z14) | keyless 3D buildings in the Cesium views (simulator, site-management 3D, site 3D, minimap) when there is no Google key and no ion token | free, no key, CORS; data © OpenStreetMap contributors (ODbL 1.0), schema © OpenMapTiles; credit "3D buildings: OpenFreeMap © OpenMapTiles, data © OpenStreetMap contributors" shown by the viewer; tiles cached 30 days in the browser |
| Overpass API (`overpass-api.de`, `overpass.kumi.systems`) | fallback for the keyless 3D buildings when OpenFreeMap is unreachable | data © OpenStreetMap contributors (ODbL 1.0); low volume (one request per ~1.6 km tile, at most 12 per page, cached 30 days) per the Overpass usage policy |
| Esri World Imagery (`server.arcgisonline.com`) | satellite layer of the site-management map (only when chosen; the orthophoto basemap uses OpenStreetMap outside Czechia); basemap of `results/rough.png` (via contextily) | © Esri and its data providers ("Esri, Maxar, Earthstar Geographics, and the GIS User Community"); Esri terms of use; attribution shown on the map and printed on the image |
| Google Photorealistic 3D Tiles (Map Tiles API, optional) | simulator, tabletop view, minimap, skyline lock, `results/tabletop.mp4` | Google Maps Platform Terms; "Map data ©Google" and the Google logo are shown by the viewer (also in the video); needs your own API key; no tiles are stored in this repository, and skyline profiles computed from them are not cached |
| Cesium ion World Terrain and OSM Buildings (optional) | terrain, buildings | Cesium ion Terms of Service; attribution shown by the viewer; needs your own ion token |

## JavaScript (loaded from the jsDelivr CDN, pinned, not vendored)

| Library | Version | Licence |
|---|---|---|
| [CesiumJS](https://cesium.com/platform/cesiumjs/) | 1.148.1 | Apache-2.0 |
| [three.js](https://threejs.org/) | 0.170.0 (AR), 0.180.0 (splat pages) | MIT |
| [Spark](https://github.com/sparkjsdev/spark) (`@sparkjsdev/spark`) | 2.4.0 | MIT |
| [MapLibre GL JS](https://maplibre.org/) | 6.21.0 | BSD-3-Clause |
| [JSZip](https://stuk.github.io/jszip/) | 3.10.1 | MIT or GPL-3.0 (dual); used under MIT |

## Services and tools

- Needle Go App Clip (Apple App Clip `tools.needle.launch-app.Clip`): opens the WebXR pages on iOS. A third-party
  app under Needle Tools' terms; nothing of it is bundled.
- FastAPI's bundled API docs (Swagger UI, ReDoc): MIT / Apache-2.0. Turned off on the public server.
- [InterSpec](https://github.com/sandialabs/InterSpec) (Sandia National Laboratories, open source): suggested for
  manual nuclide identification, not bundled.
- Detection limit rule: Currie, *Anal. Chem.* 40 (1968) 586.

## Python (`requirements.txt`; licences checked in the project venv)

numpy, pandas, scipy, scikit-image, rasterio, shapely, contextily, httpx, uvicorn, qrcode: BSD family.
pyproj, PyYAML, FastAPI, pytest: MIT. matplotlib: Matplotlib licence (PSF-based). cryptography: Apache-2.0 or
BSD-3-Clause. Transitive: certifi (MPL-2.0, used unmodified). No GPL or AGPL dependencies.

No third-party code is copied into this repository; all third-party JavaScript is loaded by URL.
