#!/usr/bin/env python3
"""Make the working copy of a segment: downscaled images + binarised masks.

Input (raw, on /mnt/d):  <raw>/DEMO_full_data_undistorted/<reel>/camN/<name>.jpg
                         <raw>/DEMO_full_data_undistorted/<reel>_masks/camN/<name>.jpg.png
Output (working copy):   <work>/images/camN/<name>.jpg      (1/--factor resolution)
                         <work>/masks/camN/<name>.jpg.png   (0 = ignore, 255 = use)
                         <work>/intrinsics.json             (scaled SIMPLE_PINHOLE)

The provided masks are RGB with JPEG-like noise; any channel <= 127 counts as
masked (people, licence plates, the operator's backpack). Masks are dilated a
little so blur edges are also ignored. Never un-blurs or recovers anything.

Idempotent: outputs that already exist are kept unless --force.

Example:
    python prepare.py --raw /mnt/d/realmap_demo --segment ../segment.json --work ~/gsplat/work --factor 2
"""
import argparse
import json
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

UND = "DEMO_full_data_undistorted"
# calib_colmap_undistorted.txt: SIMPLE_PINHOLE 3008 4096 1900 1504 2048 (same for all 6 cams)
W, H, F, CX, CY = 3008, 4096, 1900.0, 1504.0, 2048.0


def one(job):
    src, msrc, dst, mdst, factor, dilate, force = job
    if force or not dst.exists():
        im = Image.open(src).convert("RGB")
        im = im.resize((W // factor, H // factor), Image.LANCZOS)
        dst.parent.mkdir(parents=True, exist_ok=True)
        im.save(dst, quality=95)
    if force or not mdst.exists():
        mdst.parent.mkdir(parents=True, exist_ok=True)
        if msrc.exists():
            m = np.asarray(Image.open(msrc).convert("RGB")).min(axis=2) > 127
            mi = Image.fromarray((m * 255).astype(np.uint8))
            if dilate > 0:  # grow the masked (black) area
                mi = mi.filter(ImageFilter.MinFilter(2 * dilate + 1))
            mi = mi.resize((W // factor, H // factor), Image.NEAREST)
        else:
            mi = Image.new("L", (W // factor, H // factor), 255)
        mi.save(mdst)
    return dst.name


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--raw", type=Path, default=Path("/mnt/d/realmap_demo"))
    ap.add_argument("--segment", type=Path, default=Path(__file__).resolve().parent.parent / "segment.json")
    ap.add_argument("--work", type=Path, default=Path.home() / "gsplat" / "work")
    ap.add_argument("--factor", type=int, default=2, help="integer downscale factor")
    ap.add_argument("--dilate", type=int, default=8, help="mask dilation in full-res pixels")
    ap.add_argument("--jobs", type=int, default=12)
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    seg = json.loads(args.segment.read_text())
    reel, prefix = seg["reel"], seg["reel"].split("-")[0]
    jobs = []
    for f in range(seg["first_frame"], seg["last_frame"] + 1):
        for c in seg["cameras"]:
            name = f"{prefix}_cam{c}_{f:07d}.jpg"
            src = args.raw / UND / reel / f"cam{c}" / name
            if not src.exists():
                raise SystemExit(f"missing raw image {src}; run download.py first")
            msrc = args.raw / UND / f"{reel}_masks" / f"cam{c}" / f"{name}.png"
            jobs.append((src, msrc, args.work / "images" / f"cam{c}" / name,
                         args.work / "masks" / f"cam{c}" / f"{name}.png", args.factor, args.dilate, args.force))
    with ProcessPoolExecutor(args.jobs) as ex:
        for i, _ in enumerate(ex.map(one, jobs, chunksize=4), 1):
            if i % 120 == 0 or i == len(jobs):
                print(f"[prepare] {i}/{len(jobs)}", flush=True)
    k = args.factor
    intr = {"model": "SIMPLE_PINHOLE", "width": W // k, "height": H // k,
            "params": [F / k, CX / k, CY / k], "factor": k,
            "source": f"{UND}/calib_colmap_undistorted.txt"}
    (args.work / "intrinsics.json").write_text(json.dumps(intr, indent=1) + "\n")
    print(f"[prepare] {len(jobs)} images at {W // k}x{H // k} -> {args.work}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
