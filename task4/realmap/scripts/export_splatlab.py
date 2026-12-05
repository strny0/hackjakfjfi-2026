"""(Vendored from splat-lab/export_scene.py.) Export a georeferenced Splat Lab job as a task4 'scene' package (format read by web/js/realmap.js and
web/js/splat-view.js): scene.json + scene.splat with the splat baked into local ENU metres
(x = east, y = north, z = up about scene.json origin; ground ~ z = 0).
Usage: export_scene.py <job_dir> <out_dir> [name] [max_splats]"""
import json, math, sys
from pathlib import Path

import numpy as np


def read_ply(path: Path):
    with open(path, "rb") as f:
        header = b""
        while not header.endswith(b"end_header\n"):
            header += f.readline()
        lines = header.decode().splitlines()
        fmt = next(l for l in lines if l.startswith("format"))
        assert "binary_little_endian" in fmt, fmt
        count, props, in_vertex = 0, [], False
        tmap = {"float": "<f4", "float32": "<f4", "double": "<f8", "uchar": "u1", "uint8": "u1",
                "int": "<i4", "uint": "<u4", "short": "<i2", "ushort": "<u2"}
        for l in lines:
            if l.startswith("element"):
                in_vertex = l.split()[1] == "vertex"
                if in_vertex:
                    count = int(l.split()[2])
            elif l.startswith("property") and in_vertex:
                _, t, name = l.split()
                props.append((name, tmap[t]))
        return np.frombuffer(f.read(count * np.dtype(props).itemsize), dtype=props, count=count)


MAX_VIEW_SPLATS = 500_000



def mat_to_quat(R):  # -> (w, x, y, z)
    t = np.trace(R)
    if t > 0:
        s = math.sqrt(t + 1) * 2
        return np.array([0.25 * s, (R[2, 1] - R[1, 2]) / s, (R[0, 2] - R[2, 0]) / s, (R[1, 0] - R[0, 1]) / s])
    i = int(np.argmax(np.diag(R)))
    j, k = (i + 1) % 3, (i + 2) % 3
    s = math.sqrt(1 + R[i, i] - R[j, j] - R[k, k]) * 2
    q = np.zeros(4)
    q[0] = (R[k, j] - R[j, k]) / s
    q[1 + i] = 0.25 * s
    q[1 + j] = (R[j, i] + R[i, j]) / s
    q[1 + k] = (R[k, i] + R[i, k]) / s
    return q


def quat_mul(a, b):  # a (4,), b (N,4), wxyz
    w1, x1, y1, z1 = a
    w2, x2, y2, z2 = b.T
    return np.stack([w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2, w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
                     w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2, w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2], 1)


def main(job: Path, out: Path, name: str, max_splats: int):
    geo = json.loads((job / "geo.json").read_text())
    st = json.loads((job / "status.json").read_text())
    M = np.array(geo["matrix"])
    A, t = M[:3, :3], M[:3, 3]
    s = float(np.cbrt(np.linalg.det(A)))
    R = A / s
    v = read_ply(job / "scene.ply")
    xyz = np.stack([v["x"], v["y"], v["z"]], 1) @ A.T + t
    scale = np.exp(np.stack([v["scale_0"], v["scale_1"], v["scale_2"]], 1)) * s
    q = np.stack([v["rot_0"], v["rot_1"], v["rot_2"], v["rot_3"]], 1)
    q /= np.linalg.norm(q, axis=1, keepdims=True)
    q = quat_mul(mat_to_quat(R), q)
    alpha = 1 / (1 + np.exp(-v["opacity"]))
    rgb = 0.5 + 0.28209479177387814 * np.stack([v["f_dc_0"], v["f_dc_1"], v["f_dc_2"]], 1)

    # keep: visible, not huge (sky / background blobs), within 80 m of the walked path
    cams = np.array(geo["cams_enu"])
    d = np.min(np.linalg.norm(xyz[:, None, :2] - cams[None, ::max(1, len(cams) // 60), :2], axis=2), axis=1)
    # ground estimate first (needed for the height filter): cameras are ~1.4 m above the ground
    near0 = (d < 4) & (alpha > 0.3)
    g0 = float(np.percentile(xyz[near0, 2], 8)) if near0.sum() > 100 else 0.0
    # keep the big faint splats near the scene: they are haze/sky that fills gaps (dropping them left the
    # scene dark and holey); drop only huge or far / high / underground ones
    keep = ((alpha > 0.03) & (scale.max(1) < 6.0) & (d < 70)
            & (xyz[:, 2] < g0 + 30) & (xyz[:, 2] > g0 - 3))
    imp = np.cbrt(scale.prod(1)) * alpha
    idx = np.flatnonzero(keep)
    idx = idx[np.argsort(-imp[idx])][:max_splats]

    # ground: low percentile of splat heights near the walked path (cameras held ~1.4 m above it)
    near = idx[d[idx] < 4]
    ground = float(np.percentile(xyz[near, 2], 8)) if len(near) > 100 else 0.0

    buf = np.zeros(len(idx), dtype=[("p", "<f4", 3), ("s", "<f4", 3), ("c", "u1", 4), ("r", "u1", 4)])
    buf["p"] = xyz[idx]
    buf["s"] = scale[idx]
    buf["c"] = (np.clip(np.concatenate([rgb[idx], alpha[idx, None]], 1), 0, 1) * 255).astype(np.uint8)
    qq = q[idx] * np.sign(q[idx][:, :1] + 1e-12)
    buf["r"] = np.clip(qq * 128 + 128, 0, 255).astype(np.uint8)
    out.mkdir(parents=True, exist_ok=True)
    buf.tofile(out / "scene.splat")

    lo, hi = np.percentile(xyz[idx], 2, 0), np.percentile(xyz[idx], 98, 0)
    route = cams[:: max(1, len(cams) // 80), :2]
    scene = {
        "name": name, "frame": "ENU",
        "origin": {"lat": geo["lat0"], "lon": geo["lon0"]},
        "splat": "scene.splat", "splat_count": int(len(idx)), "file_type": "splat",
        "route": np.round(route, 2).tolist(),
        "start": {"x": float(cams[0, 0]), "y": float(cams[0, 1]),
                  "heading_deg": float(math.degrees(math.atan2(*(cams[min(5, len(cams) - 1), :2] - cams[0, :2])))) % 360},
        "ground_z": round(ground, 2), "eye_height_m": 1.6, "corridor_m": 7,
        "bounds_enu": {"min": np.round(lo, 1).tolist(), "max": np.round(hi, 1).tolist()},
        "georef": {k: geo.get(k) for k in ("quality", "rms_m", "track_extent_m", "median_gps_acc_m", "heading_from")},
        "source": {"tool": "splat-lab (pycolmap + Brush" + (" + Difix3D" if st.get("method") == "enhance" else "") + ")",
                   "job": job.name, "captured_by": "phone video + GPS/compass log"},
        "attribution": f"{name} - own capture",
    }
    (out / "scene.json").write_text(json.dumps(scene, indent=1))
    print(f"{out}: {len(idx):,} splats, ground z {ground:.2f}, bounds {lo.round(1)} .. {hi.round(1)}")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3] if len(sys.argv) > 3 else "scene",
         int(sys.argv[4]) if len(sys.argv) > 4 else 800_000)
