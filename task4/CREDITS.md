# Credits and third-party material

Our code is MIT (`../LICENSE`), our documentation and results are CC BY-SA 4.0 (`../LICENSE-docs-results.md`).
Everything below keeps its own licence. Licence names are those of the pinned versions' public package metadata, check the
upstream project for the authoritative text.

## Data

| Material | Where used | Licence / terms |
|---|---|---|
| HackFJFI 2026 Task 4 dataset (`assignments/4/`), simulated, prepared with tools of the POSTŘEH project (Ministry of the Interior, OPSEC programme) | input of the pipeline | CC BY-SA 4.0 |
| Esri World Imagery tiles (via contextily) | basemap of `results/rough.png`: "Esri, Maxar, Earthstar Geographics, and the GIS User Community" | Esri terms of use; attribution printed on the image |
| ČÚZK orthophoto, `ags.cuzk.gov.cz` (ORTOFOTO_WM) | imagery in the 3D viewer in Czechia; landmark picking for the `ntk` site | "Ortofoto © ČÚZK", CC BY 4.0 |
| OpenStreetMap tiles, `tile.openstreetmap.org` | imagery outside Czechia and the calibration map | © OpenStreetMap contributors, ODbL |
| Google Photorealistic 3D Tiles | **optional**, only if the user enters a Google Maps API key | Google Maps Platform terms; "Google" attribution is shown by the viewer; no tiles are stored in this repository |
| Cesium ion terrain and OSM buildings | **optional**, only if a Cesium ion token is supplied | Cesium ion terms; attribution shown by the viewer |
| Prague REALMAP (Mosaic), demo subset | optional walkthrough `web/realmap.html` only; not in the repository | CC BY-NC 4.0, see `LICENSE-DATA.md` |

## JavaScript (loaded from the jsDelivr CDN, not vendored)

| Library | Version | Licence |
|---|---|---|
| [three.js](https://threejs.org/) | 0.170.0 (viewer), 0.180.0 (REALMAP page) | MIT |
| [CesiumJS](https://cesium.com/platform/cesiumjs/) | 1.123.0 | Apache-2.0 |
| [JSZip](https://stuk.github.io/jszip/) | 3.10.1 | MIT or GPL-3.0 (dual); used under MIT |
| [Spark](https://github.com/sparkjsdev/spark) (REALMAP page only) | 2.4.0 | MIT |

## Python (`requirements.txt`)

numpy, pandas, scipy, scikit-image, rasterio, pyproj, shapely, contextily, qrcode, uvicorn, httpx: BSD-3-Clause.
matplotlib: Matplotlib licence (PSF-style). PyYAML, FastAPI, pytest: MIT. cryptography: Apache-2.0 or BSD-3-Clause.
Transitive dependencies follow their own licences. **[TEAM: confirm]** the exact licence list against the installed packages if the jury asks.

## Tools and methods referenced

- [InterSpec](https://github.com/sandialabs/InterSpec) (Sandia National Laboratories, open source): suggested for manual nuclide identification, not bundled.
- Detection limit rule: Currie, *Anal. Chem.* 40 (1968) 586.
- Ideas and code of the app were written for this hackathon; no code from other repositories was copied. **[TEAM: confirm]**
