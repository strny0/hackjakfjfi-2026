#!/usr/bin/env python3
"""Write a placeholder REALMAP viewer scene: scene.json + a synthetic splat.

Stand-in for the trained splat, to check the viewer's orientation, scale and
walking before the real street.spz exists. Reads segment.json (frames with
ENU x/y/z of the capture rig) and writes into --out:

  scene.json       the viewer contract (see docs/REALMAP.md, "Viewer"); the
                   route is the rig path with ground_z = z - --rig-height.
  placeholder.ply  3DGS-style .ply (SH degree 0) in the same ENU frame
                   (x = east, y = north, z = up, metres): a grey ground strip
                   along the route with 10 m tick bars, a warm wall --wall-m to
                   the LEFT of the walking direction, a cool wall to the RIGHT,
                   and a green pole 3 m left of the start.

Idempotent: same input -> same files. Needs numpy.

Example:
    python placeholder.py --segment ../segment.json --out ../../data/realmap
"""
import argparse
import json
import math
from pathlib import Path

import numpy as np

C0 = 0.28209479177387814  # SH band-0 constant
ATTRIBUTION = "Prague REALMAP © Mosaic, CC BY-NC 4.0"


def resample(route: np.ndarray, step: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Points every `step` m along the polyline: (xyz, unit tangent xy, arc length)."""
    seg = np.diff(route[:, :2], axis=0)
    seg_len = np.hypot(seg[:, 0], seg[:, 1])
    cum = np.concatenate([[0], np.cumsum(seg_len)])
    s = np.arange(0, cum[-1], step)
    i = np.clip(np.searchsorted(cum, s, side="right") - 1, 0, len(seg) - 1)
    t = (s - cum[i]) / np.maximum(seg_len[i], 1e-9)
    p = route[i] + (route[i + 1] - route[i]) * t[:, None]
    tan = seg[i] / np.maximum(seg_len[i], 1e-9)[:, None]
    return p, tan, s


def gaussians(route: np.ndarray, wall_m: float, wall_h: float, step: float):
    p, tan, s = resample(route, step)
    left = np.stack([-tan[:, 1], tan[:, 0]], axis=1)  # +90 deg (counter-clockwise) = left of travel
    pos, col = [], []
    # Ground strip: grey, darker every 10 m (scale check), white centre dashes.
    for k in np.arange(-wall_m, wall_m + 1e-6, step):
        xy = p[:, :2] + left * k
        c = np.full((len(s), 3), 0.45)
        c[(s % 10) < 0.5] = 0.15
        if abs(k) < step / 2:
            c[(s % 4) < 2] = 0.95
        pos.append(np.column_stack([xy, p[:, 2]]))
        col.append(c)
    # Walls: left warm (orange), right cool (blue), window grid, floor lines every 3 m.
    for side, base in ((1.0, (0.85, 0.45, 0.2)), (-1.0, (0.25, 0.45, 0.85))):
        xy = p[:, :2] + left * side * wall_m
        for h in np.arange(0, wall_h, step):
            c = np.tile(base, (len(s), 1))
            if (h % 3) < step:
                c[:] = 0.9
            elif 1.0 < (h % 3) < 2.2:
                c[(s % 4) > 2.5] = (0.1, 0.1, 0.12)  # windows
            pos.append(np.column_stack([xy, p[:, 2] + h]))
            col.append(c)
    # Start pole (green), 3 m high, 2 m ahead of the start and 3 m to its left.
    x0, y0, z0 = route[0]
    for h in np.arange(0, 3, step / 2):
        pos.append(np.array([[x0 + 2 * tan[0, 0] + 3 * left[0, 0], y0 + 2 * tan[0, 1] + 3 * left[0, 1], z0 + h]]))
        col.append(np.array([[0.1, 0.85, 0.2]]))
    return np.concatenate(pos), np.concatenate(col)


def write_ply(path: Path, pos: np.ndarray, col: np.ndarray, sigma: float) -> None:
    n = len(pos)
    props = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
             "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"]
    data = np.zeros((n, len(props)), dtype="<f4")
    data[:, 0:3] = pos
    data[:, 3:6] = (col - 0.5) / C0
    data[:, 6] = 4.0  # logit -> opacity ~0.98
    data[:, 7:10] = math.log(sigma)
    data[:, 10] = 1.0  # identity quaternion (w, x, y, z)
    header = "ply\nformat binary_little_endian 1.0\n" f"element vertex {n}\n"
    header += "".join(f"property float {p}\n" for p in props) + "end_header\n"
    path.write_bytes(header.encode("ascii") + data.tobytes())


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    here = Path(__file__).resolve().parent
    ap.add_argument("--segment", type=Path, default=here.parent / "segment.json")
    ap.add_argument("--out", type=Path, default=here.parent.parent / "data" / "realmap")
    ap.add_argument("--rig-height", type=float, default=2.0, help="ground_z = rig z - this (m)")
    ap.add_argument("--wall-m", type=float, default=6.0, help="wall offset from the route (m)")
    ap.add_argument("--wall-h", type=float, default=12.0, help="wall height (m)")
    ap.add_argument("--step", type=float, default=0.25, help="Gaussian spacing (m)")
    ap.add_argument("--corridor-m", type=float, default=7.0)
    ap.add_argument("--heading-deg", type=float, default=41.0)
    args = ap.parse_args()

    seg = json.loads(args.segment.read_text())
    route = np.array([[f["x"], f["y"], f["z"] - args.rig_height] for f in seg["frames"]])
    args.out.mkdir(parents=True, exist_ok=True)
    pos, col = gaussians(route, args.wall_m, args.wall_h, args.step)
    write_ply(args.out / "placeholder.ply", pos, col, sigma=args.step * 0.6)
    o = seg["origin"]
    scene = {
        "name": "28. října, Praha 1 (placeholder splat)",
        "attribution": ATTRIBUTION,
        "origin": {"lat": o["lat"], "lon": o["lon"], "ele": o["ele"]},
        "frame": "ENU",
        "splat": "placeholder.ply",
        "route": [[round(x, 3), round(y, 3), round(z, 3)] for x, y, z in route],
        "corridor_m": args.corridor_m,
        "eye_height_m": 1.6,
        "start": {"x": 0, "y": 0, "heading_deg": args.heading_deg},
    }
    (args.out / "scene.json").write_text(json.dumps(scene, ensure_ascii=False, indent=1) + "\n")
    print(f"Wrote {args.out / 'scene.json'} and placeholder.ply ({len(pos)} Gaussians)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
