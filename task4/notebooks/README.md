# Task 4 notebooks

| Notebook | What it does |
|---|---|
| `pipeline.ipynb` | runs the pipeline step by step through the public API of `hotspots` (L0 to L3, hotspots, report) and plots the dose grid and the hotspots; no algorithm code of its own |
| `manual_levels1-3.ipynb` | recomputes Levels 0 to 3 by hand, as an independent check of the pipeline (below) |

`explore.py` draws the exploratory plots in `plots/`. `run_notebook.py` runs a notebook headless.

## Levels 0 to 3 by hand: `manual_levels1-3.ipynb`

`manual_levels1-3.ipynb` walks through the analysis step by step, with every choice justified and every number
calculated in the cells: grid and counting statistics, the GeoTIFF on a map (L0), isolines and why they are not
smoothed (L1), the summary spectrum and the nuclide verdict (L2), and the per-nuclide net count-rate maps (L3).

**This notebook is a cross-check, not the graded output.** It writes its files to [`../../deliverables/`](../../deliverables/)
(listed below). The graded deliverables are the pipeline's [`../results/`](../results/). The notebook recomputes Levels 0 to 3
by hand as a sanity check of the algorithms of the main pipeline in [`../hotspots/`](../hotspots/) (`python -m hotspots run`), which the web app and AR viewer use; the
app does not need the notebook. The pipeline also writes hotspots, depth estimates and the off-limits uncertainty band.
Both reach the same nuclide verdicts, but the methods differ in detail, so the pipeline's isolines and maps are close to
the notebook's, not identical. The last cell prints the notebook's numbers next to the pipeline's (`../results/`).

## Install and run

From the repository root (Python 3.12 or newer; the same steps as in the root README):

```sh
cd task4
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt -r notebooks/requirements.txt
.venv/bin/python notebooks/run_notebook.py notebooks/pipeline.ipynb            # public API walkthrough
.venv/bin/python notebooks/run_notebook.py notebooks/manual_levels1-3.ipynb    # headless, outputs saved in the notebook
```

On Windows, use `.venv\Scripts\python` instead of `.venv/bin/python`.

Or open a notebook in VS Code / Jupyter, select `.venv` as the kernel and Run All. If VS Code keeps running an
old kernel after the venv was rebuilt, use **Restart Kernel**. The Level 0 basemap needs internet; without it the
plot shows the raster alone.

`run_notebook.py` runs the kernel in the venv's own Python. `jupyter execute` is not used because it starts the
kernel named `python3` of whichever Jupyter comes first (for example a system JupyterLab), which may not have the
packages. A venv cannot be moved: after renaming the folder, delete `.venv` and create it again.

All dataset-specific settings are in the first code cell (tagged `parameters`). For another survey, change `DATA`
(a zip or a folder with `Hackathon_data.csv` + `Complete_dose_map.tif`); `ISO_INTERPOLATION` picks `log` (default)
or `linear` interpolation for the isolines.

## Cross-check files (written to [`../../deliverables/`](../../deliverables/), the root of the repository; not graded)

| File | Level | Content |
|---|---|---|
| `rough.png` | L0 | H\*(10) GeoTIFF over Esri aerial imagery, EPSG:3045 axes |
| `isolines_total.geojson` | L1 | polygons H\*(10) ≥ level (1, 10, 100 µSv/h), property `level_uSv_h`; raw grid, bilinear interpolation in log10(H\*(10)) on a 0.25 m step, no smoothing; levels not reached are in the collection's `properties` (100 µSv/h here) |
| `isolines_linear.geojson` | L1 | the same with linear interpolation, for comparison (`isolines_log.geojson` when `ISO_INTERPOLATION = "linear"`) |
| `isolines_total.png` | L1 | the isolines over the raw raster |
| `summary_spectrum.png` | L2 | summary spectrum with identified peaks labelled, and the hot-minus-cold spectrum |
| `nuclides.md` | L2 | verdict per candidate (present: Cs-137, Co-60; absent: Co-57, Ir-192), evidence, stripping ratios, method and limits |
| `maps/<nuclide>_cps.tif` | L3 | net count rate per point (cps), EPSG:3045, present nuclides |
| `maps/<nuclide>_cps.geojson` | L3 | contours of the 3×3 mean at the Currie detection limit and every decade above, property `level_cps` |
| `maps/nuclide_maps.png` | L3 | figure of the maps with contours |
| `geojson_preview.png` | L1, L3 | the GeoJSON files above read back from the disk and drawn over the aerial photo |

GeoJSON files are WGS 84 lon/lat (RFC 7946); GeoTIFFs are north-up EPSG:3045.

## What the data show

- Three man-made sources: Cs-137 at about (36, 31) and (61, 27) m, Co-60 at (50, 50) m (offsets from the SW grid
  corner). Max H\*(10) is 49.6 µSv/h at the Co-60 point; 1311 points ≥ 1 µSv/h, 22 points ≥ 10 µSv/h, none ≥ 100 µSv/h.
- No Co-57 or Ir-192: their windows only carry the Cs-137 Compton continuum and scattered photons, which the stripping
  removes.
- **Every spectrum count is a multiple of 6**, most likely a 30 s simulation scaled to 180 s; the variance of N counts
  is therefore 6 N, not N.
- **The GeoTIFF is stored south-up** (positive y pixel size), its pixel corners sit on the CSV points, and its values
  match the CSV H10 only statistically (median ratio 1.00), so it looks like a separate noisy realisation.
- The Cs-137 peak sits at 667 keV, about 0.8 % gain above the readme calibration; the windows still keep ~95 % of it.
