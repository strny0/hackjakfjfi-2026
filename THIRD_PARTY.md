# Third-party material and credits

Our code is MIT ([LICENSE](LICENSE)). Our documentation and results are CC BY-SA 4.0
([LICENSE-docs-results.md](LICENSE-docs-results.md)). Everything below keeps its own licence or terms. Check the upstream
project for the authoritative text.

## Data

| Material | Where it is used | Licence or terms |
|---|---|---|
| HackFJFI 2026 Task 4 survey data (`assignments/4/Dataset.zip`), simulated by the organizers with tools of the POSTŘEH project (Ministry of the Interior, OPSEC programme) | input of the pipeline; everything in `task4/results/` is derived from it | CC BY-SA 4.0, as stated in `assignments/4/ASSIGNMENT.md` |
| ČÚZK orthophoto (`ags.cuzk.gov.cz`) | imagery in the simulator and site management in Czechia; landmark picking for the `ntk` site | "Ortofoto © ČÚZK", CC BY 4.0 |
| OpenStreetMap tiles and data | base map outside Czechia, calibration map; Cesium OSM Buildings | © OpenStreetMap contributors, ODbL 1.0; tiles under the OSMF tile usage policy |
| Esri World Imagery | basemap of `task4/results/rough.png` (via contextily), a layer in site management | Esri terms of use; "Esri, Maxar, Earthstar Geographics, and the GIS User Community" is printed on the image |
| Google Photorealistic 3D Tiles (Map Tiles API) | **optional**: simulator, tabletop view, minimap and skyline when a key is set; `task4/results/tabletop.mp4` was recorded over them | Google Maps Platform Terms of Service; the viewer shows the Google attribution; no tiles are stored in this repository; bring your own key |
| Cesium ion World Terrain and Cesium OSM Buildings | **optional**, when a Cesium ion token is set | Cesium ion terms of service; bring your own token |
| Splat captures by Basta (team member) of the NTK and Dejvice streets | optional splat view (`splat.html`, `site3d.html`), loaded from a Hugging Face dataset at run time | CC BY-SA 4.0; **not in this repository** |
| Prague REALMAP (Mosaic), demo subset | optional walkthrough `realmap.html`; scripts in `task4/realmap/` | CC BY-NC 4.0, see [task4/LICENSE-DATA.md](task4/LICENSE-DATA.md); **no REALMAP data or derived files in this repository** |

## JavaScript (loaded from the jsDelivr CDN, pinned, not vendored)

| Library | Version | Licence |
|---|---|---|
| [CesiumJS](https://cesium.com/platform/cesiumjs/) | 1.148.1 | Apache-2.0 |
| [three.js](https://threejs.org/) | 0.170.0 (AR, simulator), 0.180.0 (splat pages) | MIT |
| [MapLibre GL JS](https://maplibre.org/) | 6.21.0 | BSD-3-Clause |
| [JSZip](https://stuk.github.io/jszip/) | 3.10.1 | MIT or GPL-3.0, used under MIT |
| [Spark](https://github.com/sparkjsdev/spark) (splat pages only) | 2.4.0 | MIT |

## Services

- **Needle Go App Clip** (`tools.needle.launch-app.Clip`): on iPhone and iPad, **Start AR** can hand the page to this
  third-party App Clip, which runs WebXR over ARKit. Needle Tools terms apply. Nothing of Needle's is bundled.
- **jsDelivr** serves the libraries above. **Hugging Face** hosts the optional splat scenes.

## Python (`task4/requirements.txt`)

numpy, pandas, scipy, scikit-image, rasterio, pyproj, shapely, contextily, qrcode, uvicorn and httpx: BSD-style.
matplotlib: Matplotlib licence (PSF-style). PyYAML, FastAPI and pytest: MIT. cryptography: Apache-2.0 or BSD-3-Clause.
certifi (transitive): MPL-2.0, used unmodified. There are no GPL or AGPL dependencies.

## Methods and tools referenced

- [InterSpec](https://github.com/sandialabs/InterSpec) (Sandia National Laboratories) for manual nuclide checks of the
  exported N42 spectra; not bundled.
- Detection limits: L. A. Currie, *Anal. Chem.* 40 (1968) 586; ISO 11929.

No third-party code is copied into this repository.
