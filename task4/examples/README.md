# Examples

One small script per action. The Python ones use only the public API of `hotspots` (`hotspots.config`,
`hotspots.io`, `hotspots.analysis`, `hotspots.report`, `hotspots.pipeline`); the API ones only talk HTTP. Run them
from `task4/` with the venv of the [Quick start](../README.md#quick-start). Outputs go to `--out`, or to a new temp
dir when it is not given.

| Script | Action | Command (from `task4/`) |
|---|---|---|
| `run_pipeline.py` | the full pipeline (what `python -m hotspots run` does) | `python examples/run_pipeline.py --out /tmp/run` |
| `isolines_only.py` | the L1 isolines only | `python examples/isolines_only.py --out /tmp/l1` |
| `nuclide_verdicts.py` | print the L2 verdict per nuclide | `python examples/nuclide_verdicts.py` |
| `export_deliverables.py` | the deliverables zip of a results dir (`collect` + `stream_zip`) | `python examples/export_deliverables.py --results results --out /tmp/deliverables.zip` |
| `api_client.py` | `/api/config`, `/api/sites`, `/results/manifest.json` of a running server (stdlib urllib) | `python examples/api_client.py --base http://127.0.0.1:8000` |
| `api_curl.sh` | the same calls with curl | `sh examples/api_curl.sh http://127.0.0.1:8000` |
| `core_geo.mjs` | the `web/js/core` maths under node: lat/lon to local metres, GPS + compass fusion | `node examples/core_geo.mjs` |

`run_pipeline.py`, `isolines_only.py` and `nuclide_verdicts.py` read `config.yaml` (the provided dataset) unless
`--config` names another. For the API examples, start a server first:
`python -m hotspots serve --config config.yaml --http --port 8000`.
