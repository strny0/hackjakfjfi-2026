#!/usr/bin/env python3
"""Define the street segment and its local ENU frame from the reel's GPX.

Reads route_frame_synced.gpx (one point per frame, WGS84 + ellipsoid-free
"ele" + IMU heading/roll/pitch), keeps frames [--first, --last] and writes
segment.json with:

  origin     WGS84 lat/lon/ele of the first frame: the ENU origin of every
             derived product (sparse model, splat, viewer scene).
  frames     per frame: index, lat, lon, ele, heading and ENU x/y/z (metres).
  length_m   path length of the segment.

ENU uses a local tangent plane (exact enough over a few hundred metres).
Idempotent: overwrites segment.json with the same content for the same input.

Example:
    python segment.py --gpx /mnt/d/realmap_demo/DEMO_full_data_undistorted/route_frame_synced.gpx \
        --first 460 --last 579 --out ../segment.json
"""
import argparse
import json
import math
import re
from pathlib import Path

WGS84_A = 6378137.0
WGS84_E2 = 6.69437999014e-3


def geodetic_to_ecef(lat, lon, h):
    la, lo = math.radians(lat), math.radians(lon)
    n = WGS84_A / math.sqrt(1 - WGS84_E2 * math.sin(la) ** 2)
    return ((n + h) * math.cos(la) * math.cos(lo),
            (n + h) * math.cos(la) * math.sin(lo),
            (n * (1 - WGS84_E2) + h) * math.sin(la))


def ecef_to_enu(p, origin):
    lat0, lon0, h0 = origin
    x0, y0, z0 = geodetic_to_ecef(lat0, lon0, h0)
    dx, dy, dz = p[0] - x0, p[1] - y0, p[2] - z0
    la, lo = math.radians(lat0), math.radians(lon0)
    e = -math.sin(lo) * dx + math.cos(lo) * dy
    n = -math.sin(la) * math.cos(lo) * dx - math.sin(la) * math.sin(lo) * dy + math.cos(la) * dz
    u = math.cos(la) * math.cos(lo) * dx + math.cos(la) * math.sin(lo) * dy + math.sin(la) * dz
    return e, n, u


def geodetic_to_enu(lat, lon, h, origin):
    return ecef_to_enu(geodetic_to_ecef(lat, lon, h), origin)


PT = re.compile(r'<trkpt lat="([-\d.]+)" lon="([-\d.]+)">.*?<time>([^<]+)</time>.*?<ele>([-\d.]+)</ele>'
                r'.*?<frame>(\d+)</frame><roll>([-\d.]+)</roll><pitch>([-\d.]+)</pitch><heading>([-\d.]+)</heading>',
                re.S)


def read_gpx(path: Path) -> list[dict]:
    out = []
    for m in PT.finditer(path.read_text()):
        lat, lon, t, ele, f, roll, pitch, hdg = m.groups()
        out.append(dict(frame=int(f), lat=float(lat), lon=float(lon), ele=float(ele), time=t,
                        roll=float(roll), pitch=float(pitch), heading=float(hdg)))
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--gpx", type=Path, required=True, help="route_frame_synced.gpx")
    ap.add_argument("--first", type=int, default=460)
    ap.add_argument("--last", type=int, default=579)
    ap.add_argument("--name", default="28. října, Praha 1 (REALMAP reel_0017)")
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parent.parent / "segment.json")
    args = ap.parse_args()

    pts = [p for p in read_gpx(args.gpx) if args.first <= p["frame"] <= args.last]
    if not pts:
        raise SystemExit("no GPX points in the frame range")
    o = pts[0]
    origin = (o["lat"], o["lon"], o["ele"])
    length = 0.0
    prev = None
    for p in pts:
        e, n, u = geodetic_to_enu(p["lat"], p["lon"], p["ele"], origin)
        p.update(x=round(e, 3), y=round(n, 3), z=round(u, 3))
        if prev:
            length += math.hypot(e - prev[0], n - prev[1])
        prev = (e, n)
    seg = {
        "name": args.name,
        "dataset": "ishipachev/Prague-REALMAP-Demo",
        "reel": "reel_0017_20240117-094718",
        "image_set": "DEMO_full_data_undistorted",
        "first_frame": args.first,
        "last_frame": args.last,
        "n_frames": len(pts),
        "cameras": [0, 1, 2, 3, 4, 5],
        "length_m": round(length, 1),
        "origin": {"lat": o["lat"], "lon": o["lon"], "ele": o["ele"],
                   "note": "ENU origin = GPX position of the first frame; ele is the GPX 'ele' of the rig"},
        "frames": pts,
    }
    args.out.write_text(json.dumps(seg, indent=1) + "\n")
    print(f"[segment] {len(pts)} frames, {length:.1f} m -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
