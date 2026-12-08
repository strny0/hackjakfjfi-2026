# hotspots.io

File formats in and out, with no web framework. It shows that the provided survey loads on its true grid
(EPSG:3045, 1 m cells), that it agrees with the dose GeoTIFF shipped beside it, and that uploads from other tools
(CSV, GeoJSON, KML/KMZ, GeoTIFF) become readings or a site the AR app can open.

Run it (from `task4/`, on the provided dataset):

    python -c "from hotspots.config import load_config; from hotspots.io import *; csv, tif = resolve_input(load_config('config.yaml')); s = load_survey(csv); print(csv.name, s.h10.shape); print(*cross_check_geotiff(s, tif), sep='\n')"

The one module with its own entry point is `site_import`, the job step the server runs for an uploaded site:

    python -m hotspots.io.site_import <site dir>

| File | What it does |
|---|---|
| `survey.py` | find the CSV and GeoTIFF in a file, folder or zip; detect the grid; load H*(10) and spectra; live-time and GeoTIFF checks |
| `raster.py` | write a grid array as a GeoTIFF |
| `n42.py` | ANSI N42.42-2012 XML of hotspot and cold-background spectra |
| `readings.py` | dose-rate readings from uploaded files (`POST /api/readings/parse`) and a session's readings as CSV / GeoJSON |
| `site_import.py` | recognise an upload and convert the sites the spectra pipeline cannot run on |

`site_import.plan_site` sorts an upload into a kind and a mode:

- kind `dataset`: a survey CSV (X, Y, H10, optional 1024 spectrum channels) and / or a dose GeoTIFF;
- kind `results`: finished layers (GeoJSON, KML, KMZ, GeoTIFF);
- mode `pipeline`: a CSV with spectra; the full pipeline runs, then `fix_crs` when the CRS is not EPSG:3045;
- mode `convert`: everything else; this module writes `<site>/results.tmp` in the viewer's layout (manifest.json,
  WGS84 GeoJSON, `app/*.png`, `app/dose_grid.json`), without nuclide analysis.

The site directory holds `site.json` (kind, mode, crs), `config.yaml` and `input/`; `server/sites.py` makes it.

Tests (from `task4/`):

    .venv/Scripts/python -m pytest -q tests/test_io.py tests/test_geo.py tests/test_n42.py tests/test_site_import.py

`tests/test_layering.py` checks this package imports neither FastAPI nor `hotspots.server`.
