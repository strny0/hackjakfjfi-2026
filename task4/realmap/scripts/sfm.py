#!/usr/bin/env python3
"""Structure-from-motion for one REALMAP segment, georegistered to local ENU.

Stages (each skipped when its output exists, unless --redo <stage>):
  extract   SIFT on <work>/images (one SIMPLE_PINHOLE camera per camN folder,
            fixed intrinsics from intrinsics.json, masked areas ignored)
  priors    GPX position of each frame written as a pose prior (CARTESIAN ENU)
  match     spatial matching around the GPX priors (+ geometric verification)
  map       incremental mapping with fixed intrinsics -> <work>/sfm/raw/N
  align     largest model levelled (camera up vectors, then a RANSAC ground
            plane) and fitted to the GPX track with a 2-D similarity + z
            offset -> <work>/sparse/0 in ENU metres (x=E, y=N, z=U)
  report    stats, rig check against the dataset's reference COLMAP project,
            ground height under each frame -> <work>/sfm/report.json and
            --report-out (small, committed)

Position-only alignment can't fix roll about a near-straight path, so the
vertical comes from the images themselves, not from the GPX.

Example:
    python sfm.py --work ~/gsplat/work --raw /mnt/d/realmap_demo
"""
import argparse
import json
import re
import shutil
import sqlite3
import time
from pathlib import Path

import numpy as np
import pycolmap as pc

NAME = re.compile(r"cam(\d)_(\d{7})\.jpg$")
REF = "DEMO_small_subset_and_colmap_prj/colmap_prj/dense/sparse"
LEVEL_CAMS = (0, 1, 2, 5)  # roughly horizontal cameras; cam3/cam4 look up


def parse(name: str):
    m = NAME.search(name)
    return int(m.group(1)), int(m.group(2))


def cam_from_world(im):
    c = im.cam_from_world
    return c() if callable(c) else c


def log(*a):
    print("[sfm]", *a, flush=True)


# ---------------------------------------------------------------- stages
def extract(work: Path, db: Path, intr: dict, names: list[str]):
    reader = pc.ImageReaderOptions()
    reader.camera_model = intr["model"]
    reader.camera_params = ",".join(str(v) for v in intr["params"])
    reader.mask_path = str(work / "masks")
    ext = pc.FeatureExtractionOptions()
    ext.max_image_size = max(intr["width"], intr["height"])
    ext.sift.max_num_features = 8000
    pc.extract_features(db, work / "images", image_names=names, camera_mode=pc.CameraMode.PER_FOLDER,
                        reader_options=reader, extraction_options=ext, device=pc.Device.cpu)


def write_priors(db: Path, frames: dict, sigma: float):
    d = pc.Database.open(db) if hasattr(pc.Database, "open") else pc.Database(str(db))
    d.clear_pose_priors()
    n = 0
    for im in d.read_all_images():
        _, f = parse(im.name)
        fr = frames[f]
        pp = pc.PosePrior()
        pp.corr_data_id = pc.data_t(pc.sensor_t(pc.SensorType.CAMERA, im.camera_id), im.image_id)
        pp.position = np.array([fr["x"], fr["y"], fr["z"]], float)
        pp.position_covariance = np.diag([sigma ** 2, sigma ** 2, (2 * sigma) ** 2])
        pp.coordinate_system = pc.PosePriorCoordinateSystem.CARTESIAN
        d.write_pose_prior(pp)
        n += 1
    d.close()
    return n


def match(db: Path, neighbors: int, max_dist: float):
    mo = pc.FeatureMatchingOptions()
    po = pc.SpatialPairingOptions()
    po.ignore_z = True
    po.max_num_neighbors = neighbors
    po.max_distance = max_dist
    pc.match_spatial(db, matching_options=mo, pairing_options=po, device=pc.Device.cpu)


def mapping(db: Path, work: Path, out: Path):
    o = pc.IncrementalPipelineOptions()
    o.ba_refine_focal_length = False
    o.ba_refine_principal_point = False
    o.ba_refine_extra_params = False
    o.mapper.abs_pose_refine_focal_length = False
    o.mapper.abs_pose_refine_extra_params = False
    out.mkdir(parents=True, exist_ok=True)
    return pc.incremental_mapping(db, work / "images", out, options=o)


# ---------------------------------------------------------------- alignment
def rot_a_to_b(a, b):
    a, b = a / np.linalg.norm(a), b / np.linalg.norm(b)
    v, c = np.cross(a, b), float(a @ b)
    if np.linalg.norm(v) < 1e-12:
        return np.eye(3) if c > 0 else np.diag([1.0, -1.0, -1.0])
    vx = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + vx + vx @ vx * (1 / (1 + c))


def umeyama2d(src, dst):
    """dst ~ s R src + t for 2-D point sets."""
    ms, md = src.mean(0), dst.mean(0)
    a, b = src - ms, dst - md
    u, sv, vt = np.linalg.svd(b.T @ a / len(src))
    dfix = np.diag([1, np.sign(np.linalg.det(u @ vt))])
    r = u @ dfix @ vt
    s = np.trace(np.diag(sv) @ dfix) / (a ** 2).sum(1).mean()
    return s, r, md - s * r @ ms


def plane_ransac(p, thr=0.08, iters=2000, seed=0):
    rng = np.random.default_rng(seed)
    best, best_n = None, 0
    for _ in range(iters):
        q = p[rng.choice(len(p), 3, replace=False)]
        n = np.cross(q[1] - q[0], q[2] - q[0])
        if np.linalg.norm(n) < 1e-9:
            continue
        n /= np.linalg.norm(n)
        inl = np.abs((p - q[0]) @ n) < thr
        if inl.sum() > best_n:
            best, best_n = inl, inl.sum()
    q = p[best]
    c = q.mean(0)
    n = np.linalg.svd(q - c, full_matrices=False)[2][2]  # full U would be N x N (tens of GB)
    return (n if n[2] > 0 else -n), best


def frame_centres(rec):
    per = {}
    for im in rec.images.values():
        if not im.has_pose:
            continue
        c, f = parse(im.name)
        per.setdefault(f, {})[c] = im.projection_center()
    return per


def align(rec, frames: dict):
    """Return (scale, R, t) with x_enu = scale * R @ x_sfm + t."""
    # 1) vertical from the up vectors of the horizontal cameras
    ups = []
    for im in rec.images.values():
        if im.has_pose and parse(im.name)[0] in LEVEL_CAMS:
            ups.append(cam_from_world(im).rotation.matrix().T @ np.array([0.0, -1.0, 0.0]))
    g = np.mean(ups, 0)
    r_level = rot_a_to_b(g, np.array([0.0, 0.0, 1.0]))
    per = frame_centres(rec)
    fs = sorted(f for f in per if f in frames)
    sfm_c = np.array([np.mean(list(per[f].values()), 0) for f in fs])
    gps = np.array([[frames[f]["x"], frames[f]["y"], frames[f]["z"]] for f in fs])
    pts = np.array([p.xyz for p in rec.points3D.values()])
    info = {}
    for it in range(2):
        lev = sfm_c @ r_level.T
        keep = np.ones(len(fs), bool)
        for _ in range(5):  # 2-D similarity with outlier rejection (GPS multipath)
            s, r2, t2 = umeyama2d(lev[keep, :2], gps[keep, :2])
            res = np.linalg.norm(lev[:, :2] @ (s * r2).T + t2 - gps[:, :2], axis=1)
            keep = res < max(1.0, 3 * np.median(res))
        rz = np.eye(3)
        rz[:2, :2] = r2
        rot = rz @ r_level
        tz = float(np.median(gps[keep, 2] - s * lev[keep, 2]))
        t = np.array([t2[0], t2[1], tz])
        # 2) refine the vertical with the ground plane around the track
        ep = pts @ (s * rot).T + t
        ec = sfm_c @ (s * rot).T + t
        dxy = np.linalg.norm(ep[:, None, :2] - ec[None, ::3, :2], axis=2).min(1)
        near = ep[(dxy < 5.0)]
        zc = np.interp(near[:, 0], ec[:, 0], ec[:, 2]) if np.ptp(ec[:, 0]) > 1 else np.median(ec[:, 2])
        ground = near[(near[:, 2] < zc - 1.0) & (near[:, 2] > zc - 3.5)]
        n, inl = plane_ransac(ground)
        tilt = float(np.degrees(np.arccos(min(1.0, n[2]))))
        info[f"iter{it}"] = dict(ground_pts=int(len(ground)), ground_inliers=int(inl.sum()),
                                 tilt_deg=round(tilt, 3), gps_rms_m=round(float(np.sqrt((res[keep] ** 2).mean())), 3),
                                 gps_inliers=int(keep.sum()), frames=len(fs), scale=float(s))
        log(f"align pass {it}: scale {s:.4f}, GPS rms {info[f'iter{it}']['gps_rms_m']} m "
            f"({keep.sum()}/{len(fs)} frames), ground tilt {tilt:.2f} deg on {inl.sum()} pts")
        if tilt < 0.05:
            break
        # ground normal in the levelled sfm frame -> make it vertical
        n_lev = r_level @ (rot.T @ n)
        r_level = rot_a_to_b(n_lev, np.array([0.0, 0.0, 1.0])) @ r_level
    return s, rot, t, info


# ---------------------------------------------------------------- report
def mean_rotation(rs):
    u, _, vt = np.linalg.svd(np.sum(rs, 0))
    return u @ np.diag([1, 1, np.sign(np.linalg.det(u @ vt))]) @ vt


def rig_from(rec):
    """Per camera: mean rotation and offset of camN relative to cam0 (cam0 frame)."""
    per = {}
    for im in rec.images.values():
        if im.has_pose:
            c, f = parse(im.name)
            per.setdefault(f, {})[c] = cam_from_world(im)
    rel = {}
    for f, cams in per.items():
        if 0 not in cams:
            continue
        r0, c0 = cams[0].rotation.matrix(), -cams[0].rotation.matrix().T @ cams[0].translation
        for c, p in cams.items():
            if c == 0:
                continue
            rc = p.rotation.matrix()
            cc = -rc.T @ p.translation
            rel.setdefault(c, ([], []))
            rel[c][0].append(rc @ r0.T)
            rel[c][1].append(r0 @ (cc - c0))
    return {c: (mean_rotation(np.array(v[0])), np.median(np.array(v[1]), 0), len(v[0])) for c, v in rel.items()}


def rig_check(rec, ref_dir: Path):
    out = {}
    if not (ref_dir / "images.bin").exists():
        return {"skipped": f"reference model not found at {ref_dir}"}
    ref = pc.Reconstruction(str(ref_dir))
    mine, theirs = rig_from(rec), rig_from(ref)
    # reference scale is arbitrary: compare offsets after a common scale fit
    common = sorted(set(mine) & set(theirs))
    a = np.array([theirs[c][1] for c in common])
    b = np.array([mine[c][1] for c in common])
    k = float((a * b).sum() / max((a * a).sum(), 1e-12))
    for c in common:
        dr = mine[c][0] @ theirs[c][0].T
        ang = float(np.degrees(np.arccos(np.clip((np.trace(dr) - 1) / 2, -1, 1))))
        out[f"cam{c}"] = dict(rot_diff_deg=round(ang, 3),
                              offset_m=np.round(mine[c][1], 3).tolist(),
                              offset_diff_m=round(float(np.linalg.norm(mine[c][1] - k * theirs[c][1])), 3),
                              frames_mine=mine[c][2], frames_ref=theirs[c][2])
    out["ref_images"] = ref.num_reg_images()
    return out


def ground_under_frames(rec, frames, radius=2.0):
    per = frame_centres(rec)
    pts = np.array([p.xyz for p in rec.points3D.values()])
    out = {}
    for f in sorted(per):
        c = np.mean(list(per[f].values()), 0)
        d = np.linalg.norm(pts[:, :2] - c[:2], axis=1)
        z = pts[(d < radius) & (pts[:, 2] < c[2] - 1.0) & (pts[:, 2] > c[2] - 3.5), 2]
        out[f] = dict(rig=np.round(c, 3).tolist(), ground_z=float(np.median(z)) if len(z) >= 10 else None,
                      n=int(len(z)))
    return out


# ---------------------------------------------------------------- main
def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--work", type=Path, default=Path.home() / "gsplat" / "work")
    ap.add_argument("--raw", type=Path, default=Path("/mnt/d/realmap_demo"))
    ap.add_argument("--segment", type=Path, default=Path(__file__).resolve().parent.parent / "segment.json")
    ap.add_argument("--report-out", type=Path, default=Path(__file__).resolve().parent.parent / "sfm_report.json")
    ap.add_argument("--neighbors", type=int, default=80, help="spatial matching neighbours per image")
    ap.add_argument("--max-dist", type=float, default=15.0, help="spatial matching radius (m)")
    ap.add_argument("--prior-sigma", type=float, default=3.0, help="GPX horizontal sigma (m)")
    ap.add_argument("--redo", nargs="*", default=[], choices=["extract", "match", "map", "align"],
                    help="re-run these stages (and everything after)")
    args = ap.parse_args()

    work, sfm = args.work, args.work / "sfm"
    sfm.mkdir(parents=True, exist_ok=True)
    seg = json.loads(args.segment.read_text())
    frames = {fr["frame"]: fr for fr in seg["frames"]}
    intr = json.loads((work / "intrinsics.json").read_text())
    names = sorted(str(p.relative_to(work / "images")) for p in (work / "images").glob("cam*/*.jpg"))
    db = sfm / "database.db"
    stages = ["extract", "match", "map", "align"]
    first_redo = min((stages.index(s) for s in args.redo), default=len(stages))
    redo = set(stages[first_redo:])
    timing = {}

    if "extract" in redo and db.exists():
        db.unlink()
    if not db.exists():
        t0 = time.time()
        log(f"extract: {len(names)} images")
        extract(work, db, intr, names)
        timing["extract_s"] = round(time.time() - t0)
    n_pri = write_priors(db, frames, args.prior_sigma)
    log(f"pose priors: {n_pri}")

    with sqlite3.connect(db) as con:
        n_tvg = con.execute("select count(*) from two_view_geometries").fetchone()[0]
        if "match" in redo and n_tvg:
            con.execute("delete from matches")
            con.execute("delete from two_view_geometries")
            n_tvg = 0
    if n_tvg == 0:
        t0 = time.time()
        log(f"match: spatial, {args.neighbors} neighbours, {args.max_dist} m")
        match(db, args.neighbors, args.max_dist)
        timing["match_s"] = round(time.time() - t0)
    with sqlite3.connect(db) as con:
        n_pairs = con.execute("select count(*) from two_view_geometries where rows > 0").fetchone()[0]
    log(f"verified pairs: {n_pairs}")

    raw = sfm / "raw"
    if "map" in redo and raw.exists():
        shutil.rmtree(raw)
    if not (raw / "0" / "images.bin").exists():
        t0 = time.time()
        log("map: incremental, fixed intrinsics")
        mapping(db, work, raw)
        timing["map_s"] = round(time.time() - t0)
    models = sorted((pc.Reconstruction(str(d)) for d in raw.iterdir() if (d / "images.bin").exists()),
                    key=lambda r: r.num_reg_images(), reverse=True)
    rec = models[0]
    log(f"models: {[m.num_reg_images() for m in models]} registered images")

    out = work / "sparse" / "0"
    if "align" in redo or not (out / "images.bin").exists():
        s, rot, t, info = align(rec, frames)
        sim = pc.Sim3d(s, pc.Rotation3d(rot), t)
        rec.transform(sim)
        out.mkdir(parents=True, exist_ok=True)
        rec.write(str(out))
        (sfm / "enu_from_sfm.json").write_text(json.dumps(
            {"scale": s, "rotation": rot.tolist(), "translation": t.tolist(), "align": info,
             "note": "x_enu = scale * R @ x_sfm_raw + t; ENU origin = segment.json origin"}, indent=1))
    rec = pc.Reconstruction(str(out))
    align_info = json.loads((sfm / "enu_from_sfm.json").read_text())

    per = frame_centres(rec)
    res = [np.linalg.norm(np.mean(list(per[f].values()), 0)[:2] - [frames[f]["x"], frames[f]["y"]])
           for f in per if f in frames]
    ground = ground_under_frames(rec, frames)
    hts = [g["rig"][2] - g["ground_z"] for g in ground.values() if g["ground_z"] is not None]
    errs = [p.error for p in rec.points3D.values()]
    report = {
        "images": len(names),
        "registered": rec.num_reg_images(),
        "models": [m.num_reg_images() for m in models],
        "points3D": rec.num_points3D(),
        "mean_reproj_px": round(float(np.mean(errs)), 3),
        "mean_track_length": round(float(rec.compute_mean_track_length()), 2),
        "verified_pairs": n_pairs,
        "frames_with_pose": len(per),
        "gps_xy_residual_m": {"median": round(float(np.median(res)), 3), "p90": round(float(np.percentile(res, 90)), 3)},
        "rig_height_above_ground_m": round(float(np.median(hts)), 3) if hts else None,
        "align": align_info,
        "rig_check_vs_reference": rig_check(rec, args.raw / REF),
        "timing": timing,
        "ground": {str(f): g for f, g in ground.items()},
    }
    old = json.loads((sfm / "report.json").read_text()) if (sfm / "report.json").exists() else {}
    report["timing"] = {**old.get("timing", {}), **timing}
    (sfm / "report.json").write_text(json.dumps(report, indent=1))
    small = {k: v for k, v in report.items() if k != "ground"}
    args.report_out.write_text(json.dumps(small, indent=1) + "\n")
    log(json.dumps(small, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
