"""Convert a scene package (data/realmap/<id>/scene.json + scene.splat, ENU metres) into a single-tile
3D Tiles 1.1 tileset whose content is a glTF with KHR_gaussian_splatting (CesiumJS >= 1.135).

  python realmap/scripts/splat_to_3dtiles.py data/realmap/<id> [max_splats]
  -> data/realmap/<id>/tiles/tileset.json + splats.glb

Frames: the splat is ENU (x east, y north, z up) about scene.json origin (lat, lon) with the ground near
z = ground_z. glTF is y-up, so positions are written as (E, U - ground_z, -N); 3D Tiles' default
gltfUpAxis Y turns that back into z-up. root.transform = east-north-up frame at (lat, lon, h = 0): the
viewer moves the tileset up to the real ground height (sampled from the 3D tiles / terrain) via modelMatrix.
Payload: CesiumJS only renders KHR_gaussian_splatting through KHR_gaussian_splatting_compression_spz_2, so
the splats are written as one gzip SPZ v2 blob (Niantic format: 24-bit fixed-point positions, uint8 alpha,
colour, log-scale, xyz quaternion; DC colour only) in a bufferView; the accessors carry no bufferView."""
import gzip, json, math, struct, sys
from pathlib import Path

import numpy as np

A, E2 = 6378137.0, 6.69437999014e-3
CESIUM_SCALE_FIX = 1.5  # see write_tiles
ROUTE_GROUND_M = 15.0   # haze splats below 1.5 m within this distance of the walked route are dropped


def enu_to_ecef_matrix(lat, lon, h=0.0):
    la, lo = math.radians(lat), math.radians(lon)
    n = A / math.sqrt(1 - E2 * math.sin(la) ** 2)
    x = (n + h) * math.cos(la) * math.cos(lo)
    y = (n + h) * math.cos(la) * math.sin(lo)
    z = (n * (1 - E2) + h) * math.sin(la)
    east = [-math.sin(lo), math.cos(lo), 0.0]
    north = [-math.sin(la) * math.cos(lo), -math.sin(la) * math.sin(lo), math.cos(la)]
    up = [math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la)]
    # column-major 4x4
    return [*east, 0, *north, 0, *up, 0, x, y, z, 1]


def quat_mul(a, b):  # wxyz, a (4,), b (N,4)
    w1, x1, y1, z1 = a
    w2, x2, y2, z2 = b.T
    return np.stack([w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2, w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
                     w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2, w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2], 1)


def spz_v2(pos, scale, rot_xyzw, opac, sh0, frac_bits=12):
    """Niantic SPZ v2 (gzip): header, then per-attribute arrays for all points."""
    n = len(pos)
    hdr = struct.pack("<IIIBBBB", 0x5053474E, 2, n, 0, frac_bits, 0, 0)
    p = np.clip(np.round(pos * (1 << frac_bits)), -(1 << 23), (1 << 23) - 1).astype(np.int32)
    pb = np.stack([p & 0xFF, (p >> 8) & 0xFF, (p >> 16) & 0xFF], -1).astype(np.uint8).reshape(-1)   # [n,3,3]
    alpha = np.clip(np.round(opac * 255), 0, 255).astype(np.uint8)
    col = np.clip(np.round((sh0 * 0.15 + 0.5) * 255), 0, 255).astype(np.uint8).reshape(-1)
    sc = np.clip(np.round((np.log(np.maximum(scale, 1e-8)) + 10) * 16), 0, 255).astype(np.uint8).reshape(-1)
    q = rot_xyzw * np.where(rot_xyzw[:, 3:4] < 0, -1, 1)            # w >= 0, store xyz
    qb = np.clip(np.round(q[:, :3] * 127.5 + 127.5), 0, 255).astype(np.uint8).reshape(-1)
    return gzip.compress(hdr + pb.tobytes() + alpha.tobytes() + col.tobytes() + sc.tobytes() + qb.tobytes(), 6)


def main(scene_dir: Path, max_splats: int):
    sc = json.loads((scene_dir / "scene.json").read_text())
    raw = np.fromfile(scene_dir / sc["splat"], dtype=[("p", "<f4", 3), ("s", "<f4", 3), ("c", "u1", 4), ("r", "u1", 4)])
    # The big faint "haze" splats (same rule as splat.html's "Remove haze") fill gaps seen from the training
    # views but fog other viewpoints: they go to a separate tileset (haze.json) the viewer can switch on.
    big = raw["s"].max(1)
    haze = ((big > 0.6) & (raw["c"][:, 3] < 0.35 * 255)) | (big > 2.5)
    p, z = raw["p"], raw["p"][:, 2] - float(sc.get("ground_z", 0.0))
    # Haze lying on the ground along the walked route only fogs the street and the dose painted on it (the ground
    # there is well covered by sharp splats): drop it, keep the haze that fills buildings, trees and sky.
    drop = np.zeros(len(raw), bool)
    route = np.asarray(sc.get("route") or [], dtype=np.float32).reshape(-1, 2)
    if len(route):
        d2 = np.full(len(raw), np.inf, np.float32)
        for i in range(0, len(route), 64):
            d2 = np.minimum(d2, ((p[:, None, :2] - route[None, i:i + 64]) ** 2).sum(-1).min(1))
        drop = haze & (d2 < ROUTE_GROUND_M ** 2) & (z < 1.5)
    # The camera operator at the first frames leaves a bright cloud of floaters around the start point.
    floaters = np.zeros(len(raw), bool)
    if sc.get("start"):
        st = sc["start"]
        floaters = (np.hypot(p[:, 0] - st["x"], p[:, 1] - st["y"]) < 3.5) & (z > 0.3)
    out = scene_dir / "tiles"
    out.mkdir(exist_ok=True)
    floaters |= drop
    main_ = ~haze & ~floaters
    write_tiles(raw[main_][:max_splats], sc, out, "splats.glb", "tileset.json")   # file is sorted by importance
    if haze.any():
        write_tiles(raw[haze & ~floaters], sc, out, "haze.glb", "haze.json")


def write_tiles(raw, sc, out: Path, glb_name: str, ts_name: str):
    g0 = float(sc.get("ground_z", 0.0))
    E, N, U = raw["p"][:, 0], raw["p"][:, 1], raw["p"][:, 2] - g0
    pos = np.stack([E, U, -N], 1).astype(np.float32)                         # ENU -> glTF y-up
    # CesiumJS (checked 1.148) draws a splat on a quad of half-size sqrt(2)*sigma with weight exp(-4 c^2), c in [-1, 1]:
    # that is a Gaussian of sigma/2, cut off at 1.4 sigma, so every splat renders at half its trained size and
    # buildings and the street turn see-through (the base map shows through). x2 restores the math but looks
    # blurry; x1.5 was solid and sharp side by side at eye level (base map off).
    scale = raw["s"].astype(np.float32) * CESIUM_SCALE_FIX
    q = (raw["r"].astype(np.float32) - 128) / 128                            # wxyz (antimatter15 .splat)
    nq = np.linalg.norm(q, axis=1, keepdims=True)
    q = np.where(nq > 1e-6, q / np.maximum(nq, 1e-6), np.array([1, 0, 0, 0], np.float32))
    # rotation ENU -> glTF: x->x, y(N)->-z, z(U)->y  == rotation of -90 deg about x
    c = math.sqrt(0.5)
    q = quat_mul(np.array([c, -c, 0, 0]), q)
    rot = np.stack([q[:, 1], q[:, 2], q[:, 3], q[:, 0]], 1).astype(np.float32)   # glTF order xyzw
    rgb = raw["c"][:, :3].astype(np.float32) / 255
    sh0 = ((rgb - 0.5) / 0.28209479177387814).astype(np.float32)
    opac = (raw["c"][:, 3].astype(np.float32) / 255).astype(np.float32)

    n = len(raw)
    spz = spz_v2(pos, scale, rot, opac, sh0)
    attrs = {"POSITION": 0, "COLOR_0": 1, "KHR_gaussian_splatting:SCALE": 2, "KHR_gaussian_splatting:ROTATION": 3}
    accessors = [
        {"componentType": 5126, "count": n, "type": "VEC3", "min": pos.min(0).tolist(), "max": pos.max(0).tolist()},
        {"componentType": 5121, "normalized": True, "count": n, "type": "VEC4"},   # COLOR_0: SPZ decodes RGBA8
        {"componentType": 5126, "count": n, "type": "VEC3"},
        {"componentType": 5126, "count": n, "type": "VEC4"},
    ]
    gltf = {
        "asset": {"version": "2.0", "generator": "hotspots splat_to_3dtiles.py"},
        "extensionsUsed": ["KHR_gaussian_splatting", "KHR_gaussian_splatting_compression_spz_2"],
        "extensionsRequired": ["KHR_gaussian_splatting", "KHR_gaussian_splatting_compression_spz_2"],
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": attrs, "mode": 0, "extensions": {"KHR_gaussian_splatting": {
            "kernel": "ellipse", "colorSpace": "srgb_rec709_display", "sortingMethod": "cameraDistance",
            "projection": "perspective",
            "extensions": {"KHR_gaussian_splatting_compression_spz_2": {"bufferView": 0}}}}}]}],
        "buffers": [{"byteLength": len(spz)}], "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(spz)}],
        "accessors": accessors,
    }
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * ((4 - len(js) % 4) % 4)
    bin_ = spz + b"\0" * ((4 - len(spz) % 4) % 4)
    with open(out / glb_name, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(bin_)))
        f.write(struct.pack("<II", len(js), 0x4E4F534A)); f.write(js)
        f.write(struct.pack("<II", len(bin_), 0x004E4942)); f.write(bin_)

    # bounding box in the root frame (ENU about origin, z up from the ground)
    lo = np.array([E.min(), N.min(), U.min()], dtype=float); hi = np.array([E.max(), N.max(), U.max()], dtype=float)
    ctr, half = (lo + hi) / 2, (hi - lo) / 2
    tileset = {
        "asset": {"version": "1.1"}, "geometricError": 200,
        # CesiumJS enables its Gaussian-splat renderer only when the tileset declares the glTF extensions here
        "extensionsUsed": ["3DTILES_content_gltf"], "extensionsRequired": ["3DTILES_content_gltf"],
        "extensions": {"3DTILES_content_gltf": {
            "extensionsUsed": ["KHR_gaussian_splatting", "KHR_gaussian_splatting_compression_spz_2"],
            "extensionsRequired": ["KHR_gaussian_splatting", "KHR_gaussian_splatting_compression_spz_2"]}},
        "root": {
            "transform": enu_to_ecef_matrix(sc["origin"]["lat"], sc["origin"]["lon"], 0.0),
            "boundingVolume": {"box": [*map(float, ctr), float(half[0]), 0, 0, 0, float(half[1]), 0, 0, 0, float(half[2])]},
            "geometricError": 0, "refine": "ADD", "content": {"uri": glb_name},
        },
        "extras": {"scene": sc.get("name"), "ground_z_removed": g0, "splats": int(len(raw))},
    }
    (out / ts_name).write_text(json.dumps(tileset, indent=1))
    print(f"{out / ts_name}: {len(raw):,} splats, glb {(out / glb_name).stat().st_size / 1e6:.1f} MB")




if __name__ == "__main__":
    main(Path(sys.argv[1]), int(sys.argv[2]) if len(sys.argv) > 2 else 600_000)
