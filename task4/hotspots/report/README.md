# hotspots.report

What a run hands over, with no web framework: the one-page `REPORT.md`, the AR app's `manifest.json` and north-up
PNG layers, and the assignment deliverables zip. It shows that a results directory is complete and self-describing:
the viewer and the jury both read it with nothing else.

Run it (from `task4/`, after `python -m hotspots run --config config.yaml`, which writes `results/`):

    python examples/export_deliverables.py --results results --out /tmp/deliverables.zip

It prints the zip size and file count and names what is missing (the hand-made L4 recording). Two more entry points:

    python -m hotspots pack --out results                         # zip for the viewer's "Open zip"
    python -m hotspots.report.place <results dir> [config.yaml]   # move results to the site's placement

| File | What it does |
|---|---|
| `report.py` | `REPORT.md`: off-limits zone, hotspots, decay projection, nuclides and detection power, uncertainty |
| `export_app.py` | RGBA overlays, `app/dose_grid.json` and `manifest.json` for the web app; `pack_results` zips them |
| `deliverables.py` | `collect` lists the L0-L4 files and what is missing; `stream_zip` writes them with a README.txt |
| `place.py` | shift and rotate a results set rigidly to a site's placement, as the AR app's siteMapper does |

`place.py` is the last step of a site's export run (`server/deliverables.py`): GeoJSON, GeoTIFF and `rough.png`
move to the site; a site at its original place is left as it is.

Tests (from `task4/`):

    .venv/Scripts/python -m pytest -q tests/test_pipeline.py tests/test_decay.py tests/test_deliverables.py

`tests/test_layering.py` checks this package imports neither FastAPI nor `hotspots.server`.
