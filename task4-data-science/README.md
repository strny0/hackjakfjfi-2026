# Task 4 — data exploration

## Analysis notebook (Levels 0–3)

`task4_analysis.ipynb` is the first step of the pipeline: it reads the dataset and writes the deliverables to `results/` (`rough.png`, `isolines_total.geojson`, `summary_spectrum.png`, `nuclides.md`, `maps/<nuclide>_cps.geojson` + `.tif`). Methods, justifications and the calculations behind every chosen number are in the notebook cells.

```sh
python3.12 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/jupyter execute --inplace task4_analysis.ipynb   # headless run
```

Or open the notebook in VS Code / Jupyter, select `.venv` as the kernel and Run All.

All dataset-specific settings sit in the first code cell (tagged `parameters`). For another survey, change `DATA` (a zip or a folder with `Hackathon_data.csv` + `Complete_dose_map.tif`).

## Exploration script

Exploratory plots of the Task 4 dataset (`assignments/4/Dataset.zip`): what the dose rate, the GeoTIFF and the spectra actually capture.

```sh
../task4/.venv/bin/python explore.py            # reads ../assignments/4/Dataset.zip, writes plots/
../task4/.venv/bin/python explore.py <zip|dir> <out_dir>
```

| Plot | Shows |
|---|---|
| `1_dose_field.png` | H*(10) map (log) with 0.3/1/10 µSv/h contours; dose histogram; GeoTIFF ÷ CSV ratio |
| `2_spectra.png` | summary spectrum; mean hot vs cold spectrum; hot − cold difference |
| `3_spectral_zooms.png` | hot vs cold around Co-57, Ir-192, Cs-137 and Co-60 lines and their natural neighbours |
| `4_window_maps.png` | net cps per photopeak window (side-band continuum, no stripping) |
| `5_counts_vs_dose.png` | total cps vs H*(10) (two branches = Cs-137 vs Co-60); per-point window counts at background |
| `6_point_spectra.png` | single 180 s spectra: background, brightest Cs-137, brightest Co-60, max H*(10) |

## Findings

- Three man-made sources: Cs-137 at about (36, 31) and (61, 27) m, Co-60 at (50, 50) m (offsets from the SW grid corner). Max H*(10) is 49.6 µSv/h at the Co-60 point; 1311 points ≥ 1 µSv/h, 22 points ≥ 10 µSv/h, none ≥ 100 µSv/h.
- No Co-57 or Ir-192 peak in hot − cold. Their naive window maps are artefacts: Cs-137 backscatter/continuum fills the Co-57 window; the Cs-137 Compton edge (477 keV) breaks the linear side-band continuum in the Ir-192 window, which goes negative. The Co-60 1332 keV peak leaks into the K-40 side band. Per-nuclide maps need stripping or a fitted continuum.
- **Every spectrum count is a multiple of 6**, most likely a 30 s simulation scaled to 180 s. If so, real Poisson σ is √6 ≈ 2.4× larger than √N; divide counts by 6 before any significance estimate.
- **The GeoTIFF is stored south-up** (positive y pixel size, row 0 = southernmost row) and its pixel corners sit on the CSV point coordinates (half-pixel offset). Its values match the CSV H10 only statistically (median ratio 1.00, per pixel 0.5–2×), so it looks like a separate noisy realisation.
