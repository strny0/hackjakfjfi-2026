#!/usr/bin/env python3
"""Export the trained splat for the viewer: crop, compress, write scene.json.

1. Reads the gsplat .ply (ENU metres, same origin as segment.json).
2. Drops splats that are NaN, nearly transparent, oversized, further than
   --radius from the capture path (horizontal) or far below/above the street.
3. Converts to .spz with @playcanvas/splat-transform (npx, Node >= 18).
4. Writes scene.json for web/realmap.html: route = SfM rig positions per frame
   with the ground height measured from the sparse points under the rig
   (median-filtered; frames without enough points use rig z - median height).

Idempotent: overwrites street.spz and scene.json.

Example:
    python export.py --ply ~/gsplat/train/street/ply/point_cloud_29999.ply
"""
import argparse
import json
import math
import subprocess
import tempfile
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ATTRIBUTION = "Prague REALMAP © Mosaic, CC BY-NC 4.0"


def read_ply(path: Path):
    with open(path, "rb") as fh:
        header = b""
        while not header.endswith(b"end_header\n"):
            header += fh.readline()
        text = header.decode()
        if "binary_little_endian" not in text:
            raise SystemExit("expected a binary little-endian ply")
        n = int(next(l for l in text.splitlines() if l.startswith("element vertex")).split()[2])
        props = [l.split()[2] for l in text.splitlines() if l.startswith("property float")]
        if len(props) != sum(l.startswith("property") for l in text.splitlines()):
            raise SystemExit("only float properties are supported")
        data = np.fromfile(fh, dtype=np.float32, count=n * len(props)).reshape(n, len(props))
    return props, data


def write_ply(path: Path, props, data):
    head = ["ply", "format binary_little_endian 1.0", f"element vertex {len(data)}"]
    head += [f"property float {p}" for p in props] + ["end_header", ""]
    with open(path, "wb") as fh:
        fh.write("\n".join(head).encode())
        fh.write(np.ascontiguousarray(data, dtype=np.float32).tobytes())


def dist_to_path(xy: np.ndarray, path: np.ndarray, step: float = 0.5, chunk: int = 200_000):
    seg = []
    for a, b in zip(path[:-1], path[1:]):
        k = max(1, int(np.linalg.norm(b - a) / step))
        seg.append(a + (b - a) * np.linspace(0, 1, k, endpoint=False)[:, None])
    pts = np.vstack(seg + [path[-1:]])
    out = np.empty(len(xy), np.float32)
    for i in range(0, len(xy), chunk):
        d = xy[i:i + chunk, None, :] - pts[None]
        out[i:i + chunk] = np.sqrt((d ** 2).sum(-1).min(1))
    return out


def median_filter(v: np.ndarray, w: int) -> np.ndarray:
    h = w // 2
    return np.array([np.median(v[max(0, i - h):i + h + 1]) for i in range(len(v))])


def route_from_sfm(seg: dict, report: dict):
    frames = seg["frames"]
    ground = report.get("ground", {})
    hts = [g["rig"][2] - g["ground_z"] for g in ground.values() if g["ground_z"] is not None]
    h = float(np.median(hts)) if hts else 2.0
    pts, gz = [], []
    for fr in frames:
        g = ground.get(str(fr["frame"]))
        x, y, z = g["rig"] if g else (fr["x"], fr["y"], fr["z"])
        pts.append((x, y))
        gz.append(g["ground_z"] if g and g["ground_z"] is not None else z - h)
    return np.array(pts), median_filter(np.array(gz), 9), h


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ply", type=Path, required=True, help="trained gsplat .ply (ENU)")
    ap.add_argument("--work", type=Path, default=Path.home() / "gsplat" / "work", help="for sfm/report.json")
    ap.add_argument("--segment", type=Path, default=HERE.parent / "segment.json")
    ap.add_argument("--out", type=Path, default=HERE.parent.parent / "data" / "realmap")
    ap.add_argument("--name", default="28. října, Praha 1")
    ap.add_argument("--radius", type=float, default=35.0, help="keep splats within this many m of the path")
    ap.add_argument("--below", type=float, default=4.0, help="keep down to this many m below the ground")
    ap.add_argument("--above", type=float, default=40.0, help="keep up to this many m above the ground")
    ap.add_argument("--min-opacity", type=float, default=0.03)
    ap.add_argument("--max-scale", type=float, default=8.0, help="drop splats with a larger axis (m)")
    ap.add_argument("--corridor-m", type=float, default=7.0)
    ap.add_argument("--keep-ply", action="store_true", help="also write the cropped street.ply")
    args = ap.parse_args()

    seg = json.loads(args.segment.read_text())
    report = json.loads((args.work / "sfm" / "report.json").read_text())
    path_xy, ground_z, rig_h = route_from_sfm(seg, report)

    props, d = read_ply(args.ply)
    col = {p: i for i, p in enumerate(props)}
    xyz = d[:, [col["x"], col["y"], col["z"]]]
    opa = 1 / (1 + np.exp(-d[:, col["opacity"]]))
    smax = np.exp(d[:, [col["scale_0"], col["scale_1"], col["scale_2"]]].max(1))
    gz_mean = float(np.mean(ground_z))
    keep = np.isfinite(d).all(1)
    stats = {"input": int(len(d)), "nonfinite": int((~keep).sum())}
    for name, m in [("opacity", opa >= args.min_opacity), ("scale", smax <= args.max_scale),
                    ("z", (xyz[:, 2] > gz_mean - args.below) & (xyz[:, 2] < gz_mean + args.above))]:
        stats[f"drop_{name}"] = int((keep & ~m).sum())
        keep &= m
    dist = np.full(len(d), np.inf, np.float32)
    dist[keep] = dist_to_path(xyz[keep, :2], path_xy)
    stats["drop_radius"] = int((keep & (dist > args.radius)).sum())
    keep &= dist <= args.radius
    stats["kept"] = int(keep.sum())

    args.out.mkdir(parents=True, exist_ok=True)
    spz = args.out / "street.spz"
    with tempfile.TemporaryDirectory() as tmp:
        cropped = Path(tmp) / "street.ply"
        write_ply(cropped, props, d[keep])
        if args.keep_ply:
            write_ply(args.out / "street.ply", props, d[keep])
        subprocess.run(["npx", "-y", "@playcanvas/splat-transform", "-w", str(cropped), str(spz)], check=True)
    stats["ply_in_mb"] = round(args.ply.stat().st_size / 2 ** 20, 1)
    stats["spz_mb"] = round(spz.stat().st_size / 2 ** 20, 1)

    dx, dy = path_xy[min(5, len(path_xy) - 1)] - path_xy[0]
    o = seg["origin"]
    scene = {
        "name": args.name,
        "attribution": ATTRIBUTION,
        "origin": {"lat": o["lat"], "lon": o["lon"], "ele": o["ele"]},
        "frame": "ENU",
        "splat": "street.spz",
        "route": [[round(float(x), 3), round(float(y), 3), round(float(z), 3)]
                  for (x, y), z in zip(path_xy, ground_z)],
        "corridor_m": args.corridor_m,
        "eye_height_m": 1.6,
        "start": {"x": round(float(path_xy[0][0]), 3), "y": round(float(path_xy[0][1]), 3),
                  "heading_deg": round(math.degrees(math.atan2(dx, dy)) % 360, 1)},
        "source": {"dataset": seg["dataset"], "reel": seg["reel"],
                   "frames": [seg["first_frame"], seg["last_frame"]], "splats": stats["kept"],
                   "rig_height_m": round(rig_h, 2)},
    }
    (args.out / "scene.json").write_text(json.dumps(scene, ensure_ascii=False, indent=1) + "\n")
    print("[export]", json.dumps(stats))
    (args.out / "export_stats.json").write_text(json.dumps(stats, indent=1) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
