"""Compute the L1 isolines only (isolines GeoJSON, isolines.md, dose_smoothed.tif) into --out, by default a temp dir.

From task4/: python examples/isolines_only.py [--config config.yaml] [--out DIR]
"""
import argparse
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # task4/: import hotspots without pip install -e .

from hotspots.analysis import run_l1  # noqa: E402
from hotspots.config import load_config  # noqa: E402
from hotspots.io import load_survey, resolve_input  # noqa: E402

ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
ap.add_argument("--config", default="config.yaml")
ap.add_argument("--out", default=None, help="output directory (default: a new temp dir)")
args = ap.parse_args()

out = os.path.abspath(args.out or tempfile.mkdtemp(prefix="hotspots-l1-"))
cfg = load_config(args.config, {"out_dir": out})
csv, _ = resolve_input(cfg)
l1 = run_l1(load_survey(csv), cfg)
print(f"max H*(10) {l1['max_raw_uSv_h']:.2f} uSv/h; levels reached {l1['reached']}, not reached {l1['not_reached']}")
for level, area in l1["areas"].items():
    print(f"  >= {level} uSv/h: {area['raw']:.1f} m2")
print("Wrote", ", ".join(sorted(p.name for p in Path(out).iterdir())), "in", out)
