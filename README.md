# Chi tau upsilon: HackFJFI 2026

**[TEAM: confirm]** team name (taken from the copyright line of `LICENSE`).

Repository of our work at HackFJFI 2026 (4 to 7 December 2026, Vector Space NTK).

## The submission: Task 4, "Show Me the Hotspots!"

Gamma-spectrometric survey analysis (Levels 0 to 3) and an AR viewer for the results (Levels 4 and 5), in two parts
that implement the same analysis and give the same results:

| Part | What it is | Start here |
|---|---|---|
| **Levels 0–3 by hand** | Jupyter notebook: every step of the analysis explained, justified and calculated on the data | [task4-manual-levels1-3/README.md](task4-manual-levels1-3/README.md) |
| **The application** | one-command pipeline from a config file (`python -m hotspots run`), hotspots, depth estimates, off-limits uncertainty band, and the browser AR viewer | [task4/README.md](task4/README.md) |

### Levels 0–3 in the notebook

```sh
cd task4-manual-levels1-3
python3.12 -m venv .venv                   # Python 3.11 or newer
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python run_notebook.py           # or open task4_analysis.ipynb in VS Code / Jupyter with the .venv kernel
```

For another survey, set `DATA` in the first code cell (zip or folder with `Hackathon_data.csv` and
`Complete_dose_map.tif`). The notebook writes these deliverables to `task4-manual-levels1-3/results/`:

| Deliverable | Level | Content |
|---|---|---|
| `rough.png` | 0 | the H\*(10) GeoTIFF over aerial imagery at its place |
| `isolines_total.geojson` | 1 | polygons H\*(10) ≥ 1, 10, 100 µSv/h (property `level_uSv_h`), raw grid, log-bilinear interpolation, no smoothing; levels not reached are listed in the file (100 µSv/h here) |
| `isolines_linear.geojson`, `isolines_total.png` | 1 | the same with linear interpolation for comparison; figure |
| `summary_spectrum.png` | 2 | summary spectrum with the identified peaks labelled, hot-minus-cold spectrum |
| `nuclides.md` | 2 | verdict per candidate with evidence and the evaluation approach: **Cs-137 and Co-60 present, Co-57 and Ir-192 absent** |
| `maps/<nuclide>_cps.tif`, `maps/<nuclide>_cps.geojson` | 3 | net count rate per grid point (continuum removed, stripped), and its contours at the detection limit and every decade |
| `maps/nuclide_maps.png` | 3 | figure of the maps |

### The application

Install, one-command run, hidden-dataset instructions, viewer and AR usage, and methods per level are in
**[task4/README.md](task4/README.md)**. Its `results/` holds the same Level 0–3 deliverables plus the viewer files.

- Live viewer: https://kam-bagr.jastr.dev/web/
- Results for the provided dataset: `task4/results/` (summary: `task4/results/REPORT.md`)
- On-site video link (Level 5): `task4/demo/README.md`
- Use of AI tools: [AI_USE.md](AI_USE.md)

## Other folders

| Folder | Content |
|---|---|
| `assignments/` | the task briefs; `assignments/4/` also holds the Task 4 dataset used by the notebook and the pipeline |
| `docs/` | notes, research and the written reports (`docs/report/`, Typst sources and PDFs) |
| `knowledge-base/` | research briefs and mentor-interview summaries used to choose and scope the tasks |

## Licences

- Code: MIT ([LICENSE](LICENSE)).
- Documentation and results: CC BY-SA 4.0 ([LICENSE-docs-results.md](LICENSE-docs-results.md)), because they derive from the CC BY-SA 4.0 dataset.
- Third-party software and data: [task4/CREDITS.md](task4/CREDITS.md).
