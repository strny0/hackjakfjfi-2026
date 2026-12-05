"""Print the L2 verdict per candidate nuclide (its PNG, Markdown and JSON go to --out, default a temp dir).

From task4/: python examples/nuclide_verdicts.py [--config config.yaml] [--out DIR]
"""
import argparse
import dataclasses
import logging
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # task4/: import hotspots without pip install -e .

from hotspots.analysis import run_l2  # noqa: E402
from hotspots.config import load_config  # noqa: E402
from hotspots.io import load_survey, resolve_input, validate_live_time  # noqa: E402

ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
ap.add_argument("--config", default="config.yaml")
ap.add_argument("--out", default=None, help="output directory (default: a new temp dir)")
args = ap.parse_args()

logging.basicConfig(level=logging.WARNING, format="%(message)s")
cfg = load_config(args.config, {"out_dir": os.path.abspath(args.out or tempfile.mkdtemp(prefix="hotspots-l2-"))})
csv, _ = resolve_input(cfg)
survey = load_survey(csv)
live_time_s, _ = validate_live_time(survey, cfg)  # as the pipeline does: the live time the CSV supports
l2 = run_l2(survey, dataclasses.replace(cfg, live_time_s=live_time_s))
for nuclide, v in l2.items():
    print(f"{nuclide:8s} {'present' if v['present'] else 'absent':8s} {v['significance']:7.1f} sigma"
          + ("  (forced in config)" if v.get("forced") else ""))
