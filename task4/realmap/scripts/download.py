#!/usr/bin/env python3
"""Download one street segment of the Prague REALMAP demo reel from Hugging Face.

Fetches only the chosen frame range (all 6 cameras) of the undistorted pinhole
images plus their blur masks, and the small metadata files (calibration, GPX,
frame times, the reference COLMAP model).

Idempotent: a file that already exists and looks complete is skipped (JPEGs
must end with the EOI marker, PNGs with the IEND chunk; anything else must be
non-empty). Files are written to a temporary name, checked against the
Content-Length header, and renamed only when complete.

Frames are fetched over plain HTTPS from the dataset's resolve URLs with a
thread pool (the hf CLI's xet transfer stalled on /mnt/d in testing).
If HF_TOKEN is set in the environment it is sent as a bearer token (higher
rate limits); it is never written anywhere.

Example:
    python download.py --out /mnt/d/realmap_demo --segment ../segment.json
"""
import argparse
import json
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

REPO = "ishipachev/Prague-REALMAP-Demo"
BASE = f"https://huggingface.co/datasets/{REPO}/resolve/main/"
REEL = "reel_0017_20240117-094718"
PREFIX = "reel_0017_20240117"
UND = "DEMO_full_data_undistorted"
META = [
    f"{UND}/calib_colmap_undistorted.txt",
    f"{UND}/calib_reality_capture.txt",
    f"{UND}/frame_times.csv",
    f"{UND}/route.gpx",
    f"{UND}/route_frame_synced.gpx",
    "README.md",
    "DEMO_small_subset_and_colmap_prj/calib_colmap.txt",
    "DEMO_small_subset_and_colmap_prj/colmap_prj/project.ini",
    "DEMO_small_subset_and_colmap_prj/colmap_prj/dense/sparse/cameras.bin",
    "DEMO_small_subset_and_colmap_prj/colmap_prj/dense/sparse/images.bin",
    "DEMO_small_subset_and_colmap_prj/colmap_prj/dense/sparse/points3D.bin",
]


def frame_files(first: int, last: int, cams: list[int]) -> list[str]:
    out = []
    for f in range(first, last + 1):
        for c in cams:
            name = f"{PREFIX}_cam{c}_{f:07d}.jpg"
            out.append(f"{UND}/{REEL}/cam{c}/{name}")
            out.append(f"{UND}/{REEL}_masks/cam{c}/{name}.png")
    return out


def complete(path: Path) -> bool:
    """Cheap truncation check: a short read leaves no end marker."""
    if not path.exists() or path.stat().st_size == 0:
        return False
    tail = {".jpg": b"\xff\xd9", ".png": b"IEND\xaeB`\x82"}.get(path.suffix)
    if tail is None:
        return True
    with open(path, "rb") as fh:
        if path.stat().st_size > 64:
            fh.seek(-64, os.SEEK_END)
        return tail in fh.read()


def fetch(rel: str, out: Path, retries: int = 6, args_timeout: float = 20) -> str:
    dst = out / rel
    if complete(dst):
        return "skip"
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(dst.name + ".part")
    for attempt in range(retries):
        try:
            req = urllib.request.Request(BASE + rel)
            if os.environ.get("HF_TOKEN"):
                req.add_header("Authorization", "Bearer " + os.environ["HF_TOKEN"])
            got = 0
            with urllib.request.urlopen(req, timeout=args_timeout) as r, open(tmp, "wb") as fh:
                want = int(r.headers.get("Content-Length") or -1)
                while chunk := r.read(1 << 20):  # read(n) does not raise on a short body
                    fh.write(chunk)
                    got += len(chunk)
            if want >= 0 and got != want:
                raise OSError(f"short read {got}/{want}")
            os.replace(tmp, dst)
            return "ok"
        except Exception as e:  # network hiccup: retry with backoff
            if attempt == retries - 1:
                return f"FAIL {e}"
            time.sleep(2 ** attempt)
    return "FAIL"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, default=Path("/mnt/d/realmap_demo"),
                    help="raw data directory (keep it off the WSL disk)")
    ap.add_argument("--segment", type=Path, help="segment.json; overrides --first/--last")
    ap.add_argument("--first", type=int, default=460, help="first frame index (inclusive)")
    ap.add_argument("--last", type=int, default=579, help="last frame index (inclusive)")
    ap.add_argument("--cams", default="0,1,2,3,4,5", help="comma-separated camera ids")
    ap.add_argument("--workers", type=int, default=16, help="parallel downloads")
    ap.add_argument("--meta-only", action="store_true", help="fetch only calibration/GPX/reference files")
    args = ap.parse_args()
    if args.segment:
        seg = json.loads(args.segment.read_text())
        args.first, args.last = seg["first_frame"], seg["last_frame"]
    cams = [int(c) for c in args.cams.split(",")]

    files = list(META)
    if not args.meta_only:
        files += frame_files(args.first, args.last, cams)
    counts: dict[str, int] = {}
    failed = []
    with ThreadPoolExecutor(args.workers) as ex:
        futs = {ex.submit(fetch, f, args.out): f for f in files}
        for i, fut in enumerate(as_completed(futs), 1):
            res = fut.result()
            key = res.split()[0]
            counts[key] = counts.get(key, 0) + 1
            if key == "FAIL":
                failed.append(f"{futs[fut]}: {res}")
            if i % 100 == 0 or i == len(files):
                print(f"[download] {i}/{len(files)} {counts}", flush=True)
    for f in failed:
        print("[download] failed:", f, file=sys.stderr)
    print(f"[download] frames {args.first}-{args.last}, cams {cams} -> {args.out}: {counts}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
