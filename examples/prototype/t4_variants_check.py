"""Task 4 diagnostic: run simple analyses on the real dataset and on each variant, compare to truth.

Not a solution. Methods (all with a fixed 3 sigma rule unless stated):
  naive  gross window e0 +- 1 FWHM, hottest 3x3 box vs median box, sigma = sqrt(N)
  strip  hot (top 1 % H10) minus k * cold (bottom 20 %), k from a 1650-2900 keV natural-only
         window; net peak over a linear side-band continuum; sigma from sqrt(N) ("N")
         or sqrt(6N) ("6N", because every count in the files is a multiple of 6)
  scan   per-point side-band net, 5x5 box sums, sigma from sqrt(6N), threshold 4.5 sigma
         (look-elsewhere over ~400 independent boxes); 2nd line must be > 2 sigma at the same box
Run: uv run t4_variants_check.py [dataset_dir ...]   (default: data/hotspots + out/t4_variants/*)
"""

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import contourpy
import rasterio
from scipy.ndimage import gaussian_filter, uniform_filter

ROOT = Path(__file__).parent
E = (np.arange(1024) + 0.5) * 3.0
GROUPS = {  # nuclide -> list of line groups (each group = one window); first group is the main one
    "Co-57": [(122.1, 136.5)],
    "Co-60": [(1173.2,), (1332.5,)],
    "Cs-137": [(661.7,)],
    "Ir-192": [(296.0, 308.5, 316.5), (468.1,)],
}
NAIVE_LINE = {"Co-57": 122.1, "Co-60": 1173.2, "Cs-137": 661.7, "Ir-192": 296.0}  # as explore script


def fwhm(e):
    return 0.07 * np.sqrt(661.7 * e)


def windows(group):
    lo, hi = min(group) - fwhm(min(group)), max(group) + fwhm(max(group))
    w_lo, w_hi = fwhm(min(group)), fwhm(max(group))
    pk = (E >= lo) & (E < hi)
    sb = ((E >= lo - w_lo) & (E < lo)) | ((E >= hi) & (E < hi + w_hi))
    return pk, sb


def net(spec, group):
    """Peak window minus linear (flat-average) side-band continuum; returns net, var/q."""
    pk, sb = windows(group)
    r = pk.sum() / sb.sum()
    p, s = spec[..., pk].sum(-1), spec[..., sb].sum(-1)
    return p - r * s, p + r**2 * s


def load(d):
    df = pd.read_csv(d / "Hackathon_data.csv")
    spec = df.filter(like="ch_").to_numpy(float)
    xs, ys = np.unique(df.X), np.unique(df.Y)
    ix, iy = np.searchsorted(xs, df.X), np.searchsorted(ys, df.Y)
    with rasterio.open(d / "Complete_dose_map.tif") as t:
        tif, tr = t.read(1) * 1e6, t.transform
    return df, spec, xs, ys, ix, iy, tif, tr


def grid(v, ix, iy, n):
    g = np.full(n, np.nan)
    g[iy, ix] = v
    return g


def check(d):
    df, spec, xs, ys, ix, iy, tif, tr = load(d)
    n = (ys.size, xs.size)
    h = df.H10.to_numpy() * 1e6
    res = {"dataset": d.name}
    # Orientation: put the TIF on the CSV grid two ways and correlate log values with the CSV H10.
    # naive = "row 0 is north"; transform = use the geotransform (pixel centres).
    H = grid(h, ix, iy, n)
    naive_on_csv = tif[::-1]  # naive code ignores the sign of the y pixel size: row 0 = north
    rows = np.clip(np.rint((ys - (tr.f + 0.5 * tr.e)) / tr.e).astype(int), 0, tif.shape[0] - 1)
    cols = np.clip(np.rint((xs - (tr.c + 0.5 * tr.a)) / tr.a).astype(int), 0, tif.shape[1] - 1)
    tr_on_csv = tif[rows][:, cols]
    corr = lambda a: float(np.corrcoef(np.log(a).ravel(), np.log(H).ravel())[0, 1])
    res["orient_corr_naive"] = round(corr(naive_on_csv), 3)
    res["orient_corr_transform"] = round(corr(tr_on_csv), 3)
    k = h.argmax()
    res["hotspot_csv_xy"] = [round(float(df.X[k]), 1), round(float(df.Y[k]), 1)]
    res["tif_pixel_centre_offset_m"] = [round(float((tr.c + 0.5 * tr.a) - xs[0]), 2),
                                        round(float(tr.f + 0.5 * tr.e - (ys[0] if tr.e > 0 else ys[-1])), 2)]
    # Isolines: points >= level in raw CSV, raw TIF, gaussian(sigma=1 px) CSV; open contour paths.
    Hs = gaussian_filter(H, 1.0)
    res["iso"] = {lv: (int((H >= lv).sum()), int((tif >= lv).sum()), int((Hs >= lv).sum())) for lv in (1, 10, 100)}
    gen = contourpy.contour_generator(z=H)
    res["open_contours"] = {lv: sum(int(not np.allclose(p[0], p[-1])) for p in gen.lines(lv)) for lv in (1, 10)}
    # Nuclide verdicts.
    hot, cold = h >= np.percentile(h, 99), h <= np.percentile(h, 20)
    ref = (E >= 1650) & (E < 2900)
    Sh, Sc = spec[hot].sum(0), spec[cold].sum(0)
    kk = Sh[ref].sum() / Sc[ref].sum()
    verdict = {}
    for nuc, groups in GROUPS.items():
        e0 = NAIVE_LINE[nuc]
        g = grid(spec[:, (E > e0 - fwhm(e0)) & (E < e0 + fwhm(e0))].sum(1), ix, iy, n)
        b = uniform_filter(g, 3, mode="nearest") * 9
        z_naive = (b.max() - np.median(b)) / np.sqrt(np.median(b))
        zs = []
        for grp in groups:
            nh, vh = net(Sh, grp)
            nc, vc = net(Sc, grp)
            zs.append(((nh - kk * nc) / np.sqrt(vh + kk**2 * vc)))
        z_strip = min(zs)  # all line groups must pass
        nets = [net(spec, grp) for grp in groups]
        boxes = [(uniform_filter(grid(nv, ix, iy, n), 5, mode="constant") * 25,
                  uniform_filter(grid(vv, ix, iy, n), 5, mode="constant") * 25 * 6) for nv, vv in nets]
        zmap = boxes[0][0] / np.sqrt(boxes[0][1])
        # Remove the large-scale trend (spatially varying continuum shape) with a 21x21 median-ish mean.
        zmap = zmap - uniform_filter(zmap, 21, mode="nearest")
        j, i = np.unravel_index(np.nanargmax(zmap), n)
        z2 = min((bb[0][j, i] / np.sqrt(bb[1][j, i]) for bb in boxes[1:]), default=np.inf)
        truth_z = []
        tf = d / "truth.json"
        for src in (json.loads(tf.read_text())["sources"] if tf.exists() else []):
            if src["origin"] == "added" and src["nuclide"] == nuc:
                ti = int(np.clip(np.rint(src["x"] - xs[0]), 0, n[1] - 1))
                tj = int(np.clip(np.rint(src["y"] - ys[0]), 0, n[0] - 1))
                truth_z.append(round(float(zmap[tj, ti]), 1))
        verdict[nuc] = dict(z_scan_at_truth=truth_z, naive=bool(z_naive > 3), z_naive=round(float(z_naive), 1),
                            strip_N=bool(z_strip > 3), strip_6N=bool(z_strip / np.sqrt(6) > 3),
                            z_strip_6N=round(float(z_strip / np.sqrt(6)), 1),
                            scan=bool(zmap[j, i] > 4.5 and z2 > 2), z_scan=round(float(zmap[j, i]), 1),
                            scan_at=[round(float(xs[i]), 1), round(float(ys[j]), 1)])
    res["nuclides"] = verdict
    truth_f = d / "truth.json"
    res["truth"] = json.loads(truth_f.read_text()) if truth_f.exists() else None
    return res


def main():
    dirs = [Path(a) for a in sys.argv[1:]] or [ROOT / "data/hotspots"] + sorted(
        p for p in (ROOT / "out/t4_variants").iterdir() if p.is_dir())
    allres = [check(d) for d in dirs]
    (ROOT / "out/t4_variants").mkdir(parents=True, exist_ok=True)
    (ROOT / "out/t4_variants/check.json").write_text(json.dumps(allres, indent=1, default=str))
    for r in allres:
        t = r["truth"]
        tp = t["nuclides_present"] if t else {"Cs-137": True, "Co-60": True, "Co-57": False, "Ir-192": False}
        print(f"\n== {r['dataset']}  orientation corr naive {r['orient_corr_naive']}, transform "
              f"{r['orient_corr_transform']}; tif pixel-centre offset {r['tif_pixel_centre_offset_m']} m; "
              f"CSV max at {r['hotspot_csv_xy']}; open contours {r['open_contours']}")
        print("   iso points >= level (csv raw, tif raw, csv smoothed):", r["iso"],
              "| truth:", t["points_at_or_above_level"] if t else "n/a")
        for nuc, v in r["nuclides"].items():
            flag = lambda c: ("ok" if c == tp[nuc] else "WRONG")
            print(f"   {nuc:7s} truth={tp[nuc]!s:5s} naive={flag(v['naive']):5s}(z {v['z_naive']:>8}) "
                  f"strip_N={flag(v['strip_N']):5s} strip_6N={flag(v['strip_6N']):5s}(z {v['z_strip_6N']:>7}) "
                  f"scan={flag(v['scan']):5s}(z {v['z_scan']:>6} at {v['scan_at']}; at truth {v['z_scan_at_truth']})")


if __name__ == "__main__":
    main()
