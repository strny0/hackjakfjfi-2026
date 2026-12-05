"""Build the deliverables zip of a results dir (hotspots.report collect + stream_zip) and write it to --out.

From task4/: python examples/export_deliverables.py [--results results] [--out deliverables.zip]
"""
import argparse
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # task4/: import hotspots without pip install -e .

from hotspots.report import collect, stream_zip  # noqa: E402

ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
ap.add_argument("--results", default="results", help="results directory with manifest.json (default: results)")
ap.add_argument("--out", default=None, help="zip to write (default: deliverables.zip in a new temp dir)")
ap.add_argument("--site-id", default="ntk", help="site id written in the zip's README.txt")
ap.add_argument("--site-name", default="NTK site", help="site name written in the zip's README.txt")
args = ap.parse_args()

out = Path(args.out) if args.out else Path(tempfile.mkdtemp(prefix="hotspots-zip-")) / "deliverables.zip"
info = collect(Path(args.results), None)  # None: a pipeline results dir, not an uploaded site
with out.open("wb") as f:
    for chunk in stream_zip(args.site_id, args.site_name, info):
        f.write(chunk)
print(f"Wrote {out} ({out.stat().st_size / 1e6:.1f} MB): {len(info['files'])} files, {len(info['missing'])} missing")
for m in info["missing"]:
    print(f"  missing {m['path']} ({m['level']}): {m['reason']}")
