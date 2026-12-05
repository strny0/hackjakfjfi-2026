"""Run the full pipeline (what `python -m hotspots run` does) into --out, by default a new temp dir.

From task4/: python examples/run_pipeline.py [--config config.yaml] [--out DIR]
"""
import argparse
import logging
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # task4/: import hotspots without pip install -e .

from hotspots import pipeline  # noqa: E402
from hotspots.config import load_config  # noqa: E402

ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
ap.add_argument("--config", default="config.yaml")
ap.add_argument("--out", default=None, help="output directory (default: a new temp dir)")
args = ap.parse_args()

logging.basicConfig(level=logging.INFO, format="%(message)s")
out = os.path.abspath(args.out or tempfile.mkdtemp(prefix="hotspots-run-"))
manifest = pipeline.run(load_config(args.config, {"out_dir": out}))
print(f"Wrote {manifest}")
