"""Task 4: build simulated survey variants in the original Dataset.zip format, each with truth.json.

Each variant = the real dataset + one added (simulated) source, or a re-encoding of the GeoTIFF.
The added source's spectrum comes from an approximate 2"x2" NaI response calibrated on the real
Cs-137 / Co-60 hotspots (see docs/research/4/variants.md for every approximation).

Run: uv run t4_make_variants.py            (expects data/hotspots/ extracted from Dataset.zip)
Out: out/t4_variants/<name>/{Hackathon_data.csv, Complete_dose_map.tif, readme.txt, truth.json}
     out/t4_variants/calibration.json
"""

import json
import shutil
from pathlib import Path

import numpy as np
import rasterio
import xraylib
from rasterio.transform import Affine
from scipy.optimize import curve_fit
from scipy.special import erfc

ROOT = Path(__file__).parent
DATA = ROOT / "data/hotspots"
OUT = ROOT / "out/t4_variants"
SEED = 20261204
KEV_PER_CH = 3.0
E = (np.arange(1024) + 0.5) * KEV_PER_CH  # channel centres (readme: channel k covers 3k..3k+3 keV)
COUNT_QUANTUM = 6  # every count in the real CSV is a multiple of 6 (gcd over the whole file)
NAI_THICK_CM, NAI_RHO = 5.08, 3.67

# Gamma lines (keV, emission probability per decay). Values from NNDC/LNHB tables, rounded;
# Ir-192 lines below 3 % omitted except 205 keV. Not re-checked line by line (unverified).
NUCLIDES = {
    "Cs-137": [(661.66, 0.851)],
    "Co-60": [(1173.23, 0.9985), (1332.49, 0.9998)],
    "Co-57": [(122.06, 0.856), (136.47, 0.107)],
    "Ir-192": [(205.80, 0.033), (295.96, 0.287), (308.46, 0.300), (316.51, 0.829), (468.07, 0.478),
               (484.58, 0.032), (588.58, 0.045), (604.41, 0.082), (612.46, 0.053)],
}
# ICRP 74 / ICRU 57 H*(10)/fluence for photons, pSv cm^2 (from memory of the table, unverified).
ICRP74 = np.array([[10, .061], [15, .83], [20, 1.05], [30, .81], [40, .64], [50, .55], [60, .51],
                   [80, .53], [100, .61], [150, .89], [200, 1.20], [300, 1.80], [400, 2.38],
                   [500, 2.93], [600, 3.44], [800, 4.38], [1000, 5.20], [1500, 6.90], [2000, 8.60]])


def h10_per_fluence(e):
    return np.exp(np.interp(np.log(e), np.log(ICRP74[:, 0]), np.log(ICRP74[:, 1])))


def nai_intrinsic_eff(e):
    """Head-on interaction probability in 5.08 cm NaI (xraylib total attenuation, incl. coherent).

    xraylib's table stops at 800 keV; above it, extrapolate log-log from 600-800 keV.
    """
    if e <= 800:
        mu = xraylib.CS_Total_CP("NaI", float(e))
    else:
        m8, m10 = xraylib.CS_Total_CP("NaI", 600.0), xraylib.CS_Total_CP("NaI", 800.0)
        mu = m10 * (e / 800) ** (np.log(m10 / m8) / np.log(800 / 600))
    return 1 - np.exp(-mu * NAI_RHO * NAI_THICK_CM)


# ---------------------------------------------------------------- load / save in original format
def load_original():
    lines = (DATA / "Hackathon_data.csv").read_text().splitlines()
    header, rows = lines[0], [ln.split(",", 4) for ln in lines[1:]]
    xyz = [",".join(r[:3]) for r in rows]
    x = np.array([float(r[0]) for r in rows])
    y = np.array([float(r[1]) for r in rows])
    h10 = np.array([float(r[3]) for r in rows])
    spec = np.array([np.fromstring(r[4], sep=",", dtype=np.int64) for r in rows])
    with rasterio.open(DATA / "Complete_dose_map.tif") as t:
        tif, profile, tags = t.read(1), t.profile, t.tags()
    return dict(header=header, xyz=xyz, x=x, y=y, h10=h10, spec=spec, tif=tif, profile=profile, tags=tags)


def save_variant(name, d, h10, spec, tif, truth, profile=None):
    out = OUT / name
    out.mkdir(parents=True, exist_ok=True)
    body = [d["header"]] + [f"{p},{h:.9e}," + ",".join(map(str, s)) for p, h, s in zip(d["xyz"], h10, spec)]
    (out / "Hackathon_data.csv").write_text("\n".join(body) + "\n")
    prof = dict(profile or d["profile"])
    with rasterio.open(out / "Complete_dose_map.tif", "w", **prof) as t:
        t.write(tif.astype(np.float32), 1)
        t.update_tags(**d["tags"])
    shutil.copy(DATA / "readme.txt", out / "readme.txt")
    (out / "truth.json").write_text(json.dumps(truth, indent=2))


# ---------------------------------------------------------------- calibration from the real data
def gauss(e, a, mu, s):
    return a * np.exp(-0.5 * ((e - mu) / s) ** 2)


def calibrate(d):
    x, y, h, spec = d["x"], d["y"], d["h10"] * 1e6, d["spec"].astype(float)
    bkg = spec[h < np.percentile(h, 20)].mean(0)
    bkg_h = np.median(h[h < np.percentile(h, 20)])
    # Hotspot centres and spatial shape: fit H(r) = H0 * he^2 / (r^2 + he^2) + b on the raw H10.
    cal = {"sources": []}
    for nuc, guess in [("Cs-137", (458164.0, 5549512.6)), ("Cs-137", (458189.0, 5549510.6)),
                       ("Co-60", (458178.0, 5549533.6))]:
        near = np.hypot(x - guess[0], y - guess[1]) < 8

        def model(xy, h0, x0, y0, he, b):
            return h0 * he**2 / ((xy[0] - x0) ** 2 + (xy[1] - y0) ** 2 + he**2) + b
        p, _ = curve_fit(model, (x[near], y[near]), h[near], p0=(h[near].max(), *guess, 1.05, 0.3),
                         sigma=0.04 * h[near] + 0.01)
        cal["sources"].append(dict(nuclide=nuc, x=p[1], y=p[2], H0_uSv_h=p[0], h_eff_m=abs(p[3]), b=p[4]))
    # Added sources mimic the point-like Co-60 dose profile; the Cs-137 hotspots fit as extended
    # (h_eff ~5-6 m, flat top), so they are not used for the shape.
    cal["h_eff_m"] = float(cal["sources"][2]["h_eff_m"])
    # Peaks: excess spectrum (points within 3 m of each hotspot minus mean cold spectrum).
    peaks = {}
    exc = {}
    for s in cal["sources"]:
        near = np.hypot(x - s["x"], y - s["y"]) < 3
        ex = (spec[near] - bkg).sum(0)
        exc.setdefault(s["nuclide"], []).append((ex, (h[near] - bkg_h).sum()))
    for nuc, lines in [("Cs-137", [661.66]), ("Co-60", [1173.23, 1332.49])]:
        ex = sum(e for e, _ in exc[nuc])
        for e0 in lines:
            w = (E > e0 - 70) & (E < e0 + 70)

            def pk(e, a, mu, s, c0, c1):
                return gauss(e, a, mu, s) + c0 + c1 * (e - e0)
            p, _ = curve_fit(pk, E[w], ex[w], p0=(ex[w].max(), e0, 25, ex[w].min(), 0))
            peaks[e0] = dict(centroid=p[1], fwhm=2.355 * abs(p[2]), area=p[0] * abs(p[2]) * np.sqrt(2 * np.pi) / KEV_PER_CH)
    e0s = np.array(list(peaks))
    fw = np.array([peaks[k]["fwhm"] for k in e0s])
    # FWHM^2 = a + b E (standard NaI form); least squares on the three lines.
    a, b = np.linalg.lstsq(np.c_[np.ones(3), e0s], fw**2, rcond=None)[0]
    cal.update(fwhm_a=a, fwhm_b=b, peaks={f"{k:.1f}": v for k, v in peaks.items()})
    # Counts per µSv/h and peak-to-total, per nuclide; K scales eff/h10 to measured counts.
    # Only Cs-137 is used: the Co-60 hotspot gives ~1/90 of the physically expected counts per
    # µSv/h (its H*(10) spike has no matching count-rate rise), so it cannot anchor anything.
    ratio, pt = {}, {}
    for nuc in exc:
        tot = sum(e.sum() for e, _ in exc[nuc])
        dose = sum(hh for _, hh in exc[nuc])
        ratio[nuc] = tot / dose
        pt[nuc] = sum(peaks[e0]["area"] for e0, _ in NUCLIDES[nuc]) / tot  # same summed excess
    k_cs = ratio["Cs-137"] / counts_per_dose_model(NUCLIDES["Cs-137"], 1.0)
    cal.update(counts_per_uSv_h=ratio, peak_to_total=pt, K=k_cs,
               co60_ratio_predicted=counts_per_dose_model(NUCLIDES["Co-60"], k_cs))
    # Cs-137 continuum template (excess minus fitted peak), per unit area.
    ex = sum(e for e, _ in exc["Cs-137"])
    pk = peaks[661.66]
    cont = ex - gauss(E, pk["area"] * KEV_PER_CH / (pk["fwhm"] / 2.355 * np.sqrt(2 * np.pi)), pk["centroid"], pk["fwhm"] / 2.355)
    cont[E > 661.66 + 1.5 * pk["fwhm"]] = 0
    cont[E < 45] = cont[(E >= 45) & (E < 60)].mean()  # drop Ba K x-ray region, flat below 45 keV
    cont = np.clip(cont, 0, None)
    cal["cs_continuum"] = cont / cont.sum()
    cal["bkg_h_uSv_h"] = bkg_h
    r = d["tif"][np.searchsorted(np.unique(y), y), np.searchsorted(np.unique(x), x)] / d["h10"]
    cal["h10_rel_noise"] = float(np.std(r) / np.sqrt(2))  # CSV and TIF = two independent draws
    return cal


def counts_per_dose_model(lines, k):
    num = sum(yld * nai_intrinsic_eff(e) for e, yld in lines)
    den = sum(yld * h10_per_fluence(e) for e, yld in lines)
    return k * num / den


# ---------------------------------------------------------------- NaI response for a single line
def fwhm(cal, e):
    return np.sqrt(np.maximum(cal["fwhm_a"] + cal["fwhm_b"] * e, 1.0))


def peak_to_total(cal, e):
    """Field P/T: rough 2"x2" NaI lab P/T shape (unverified recollection: 0.90 @122, 0.65 @320,
    0.45 @662, 0.30 @1250 keV) scaled so 662 keV matches the P/T measured on the Cs-137 hotspots
    (which includes soil/air scatter of an extended source)."""
    e_pts, lab = [122.0, 320.0, 661.66, 1250.0], [0.90, 0.65, 0.45, 0.30]
    v = np.interp(np.log(e), np.log(e_pts), lab) * cal["peak_to_total"]["Cs-137"] / 0.45
    return float(min(v, 0.9))


def compton_edge(e):
    return e * (1 - 1 / (1 + 2 * e / 511.0))


# Approximate NIST XCOM soil mass attenuation [cm^2/g] and ANS-6.4.3 Berger dose buildup
SOIL_E_KEV = np.array([50, 60, 80, 100, 150, 200, 300, 400, 500, 600, 800, 1000, 1250, 1500, 2000, 3000], float)
SOIL_MU_RHO = np.array([0.330, 0.258, 0.200, 0.175, 0.141, 0.126, 0.107, 0.0956,
                        0.0872, 0.0806, 0.0707, 0.0636, 0.0569, 0.0518, 0.0445, 0.0363], float)
BERGER_E = np.array([100, 150, 200, 300, 500, 661.7, 1000, 1250, 2000], float)
BERGER_A = np.array([1.25, 1.50, 1.65, 1.60, 1.38, 1.20, 0.96, 0.85, 0.65], float)
BERGER_B = np.array([0.02, 0.04, 0.06, 0.07, 0.06, 0.05, 0.03, 0.02, 0.01], float)


def soil_mu_m(e_kev, rho=1.6):
    e = float(np.clip(e_kev, SOIL_E_KEV[0], SOIL_E_KEV[-1]))
    return float(np.exp(np.interp(np.log(e), np.log(SOIL_E_KEV), np.log(SOIL_MU_RHO)))) * rho * 100.0


def soil_buildup(e_kev, tau):
    e = float(np.clip(e_kev, BERGER_E[0], BERGER_E[-1]))
    a = float(np.interp(np.log(e), np.log(BERGER_E), BERGER_A))
    b = float(np.interp(np.log(e), np.log(BERGER_E), BERGER_B))
    t = np.maximum(tau, 0.0)
    return 1.0 + a * t * np.exp(b * np.minimum(t, 20.0))


def line_response_parts(cal, e0):
    """Return (pt, peak_unit, cont_unit) for one gamma line."""
    s = fwhm(cal, e0) / 2.355
    peak = gauss(E, 1, e0, s)
    peak /= peak.sum()
    if e0 >= 280:
        k_cs = [0, 661.66 - compton_edge(661.66), compton_edge(661.66), 661.66, 3072]
        k_new = [0, e0 - compton_edge(e0), compton_edge(e0), e0, 3072 * e0 / 661.66]
        e_src = np.interp(E, k_new, k_cs)
        jac = np.gradient(e_src, E)
        cont = np.interp(e_src, E, cal["cs_continuum"]) * jac
        cont[E > e0 + 1.5 * fwhm(cal, e0)] = 0
    else:
        ec, bs = compton_edge(e0), e0 - compton_edge(e0)
        cont = 0.5 * erfc((E - ec) / (np.sqrt(2) * s)) + 0.3 * gauss(E, 1, bs, fwhm(cal, bs) / 2.355)
        cont[E < 20] = 0
    cont = np.clip(cont, 0, None)
    cont /= cont.sum()
    return peak_to_total(cal, e0), peak, cont


def line_response(cal, e0):
    """Unit-area spectrum for one line: Gaussian photopeak + continuum."""
    pt, peak, cont = line_response_parts(cal, e0)
    return pt * peak + (1 - pt) * cont


def nuclide_spectrum_per_uSv_h(cal, nuc):
    """Expected 180 s counts per channel for 1 µSv/h of H*(10) from this nuclide."""
    lines = NUCLIDES[nuc]
    den = sum(yld * h10_per_fluence(e) for e, yld in lines)
    return sum(cal["K"] * yld * nai_intrinsic_eff(e) / den * line_response(cal, e) for e, yld in lines)


# ---------------------------------------------------------------- variants
def add_source(d, cal, rng, nuc, x0, y0, h0, h10, spec, tif):
    """Add a point-like source with peak H*(10) excess h0 (µSv/h) at (x0, y0), hotspot shape from data."""
    he = cal["h_eff_m"]
    xs, ys = np.unique(d["x"]), np.unique(d["y"])
    shape = lambda xx, yy: h0 * he**2 / ((xx - x0) ** 2 + (yy - y0) ** 2 + he**2)
    hx = shape(d["x"], d["y"])  # µSv/h, noiseless excess at each CSV point
    lam = hx[:, None] * nuclide_spectrum_per_uSv_h(cal, nuc)[None, :]
    spec = spec + COUNT_QUANTUM * rng.poisson(lam / COUNT_QUANTUM)
    nz = cal["h10_rel_noise"]
    h10 = h10 + 1e-6 * hx * (1 + nz * rng.standard_normal(hx.size))
    gx, gy = np.meshgrid(xs, ys)  # tif rows follow ascending Y in the original (south-up)
    tif = tif + 1e-6 * shape(gx, gy) * (1 + nz * rng.standard_normal(gx.shape))
    return h10, spec, tif, hx


def add_buried_source(d, cal, rng, nuc, x0, y0, h0, depth_m, h10, spec, tif, rho=1.6, h_det=1.05):
    """Add a buried point source at depth `depth_m` under soil of density `rho` g/cm^3.

    Unscattered photopeak photons attenuate as exp(-mu(E)*d*sec(theta)) / (r^2 + (d+h)^2),
    while soil-scattered continuum and H*(10) include ANS-6.4.3 dose buildup B(E, tau).
    Normalized so peak excess H*(10) directly above the source equals `h0` uSv/h.
    """
    lines = NUCLIDES[nuc]
    H = depth_m + h_det
    xs, ys = np.unique(d["x"]), np.unique(d["y"])

    def eval_fields(xx, yy):
        r2 = (xx - x0) ** 2 + (yy - y0) ** 2
        R = np.sqrt(r2 + H * H)
        sec = R / H
        geom = (H * H) / (r2 + H * H)
        # Normalise to h0 at r = 0 using total attenuated+buildup dose across all lines
        dose0 = sum(yld * h10_per_fluence(e) * float(soil_buildup(e, soil_mu_m(e, rho) * depth_m))
                    * np.exp(-soil_mu_m(e, rho) * depth_m) for e, yld in lines)
        scale_fluence = h0 / dose0
        hx = np.zeros_like(xx, dtype=float)
        line_prim = []
        line_scat = []
        for e, yld in lines:
            mu = soil_mu_m(e, rho)
            tau = mu * depth_m * sec
            B = soil_buildup(e, tau)
            prim = scale_fluence * yld * np.exp(-tau) * geom
            hx += prim * B * h10_per_fluence(e)
            line_prim.append((e, prim))
            line_scat.append((e, prim * np.maximum(B - 1.0, 0.0)))
        return hx, line_prim, line_scat

    hx, line_prim, line_scat = eval_fields(d["x"], d["y"])
    lam = np.zeros((d["x"].size, E.size), dtype=float)
    for (e, prim), (_, scat) in zip(line_prim, line_scat):
        pt, pk, ct = line_response_parts(cal, e)
        eff = cal["K"] * nai_intrinsic_eff(e)
        # Primary photons produce full-energy peak + detector Compton;
        # soil-scattered photons arrive with a smooth multi-scatter continuum below E0
        s_sc = max(fwhm(cal, e), 30.0)
        soil_ct = 0.5 * erfc((E - 0.85 * e) / (np.sqrt(2) * s_sc)) * np.exp(-E / max(0.5 * e, 120.0))
        soil_ct[E < 30] = 0
        soil_ct /= max(soil_ct.sum(), 1e-30)
        lam += (eff * prim)[:, None] * (pt * pk + (1.0 - pt) * ct)[None, :]
        lam += (eff * scat)[:, None] * soil_ct[None, :]
    spec = spec + COUNT_QUANTUM * rng.poisson(np.maximum(lam, 0.0) / COUNT_QUANTUM)
    nz = cal["h10_rel_noise"]
    h10 = h10 + 1e-6 * hx * (1 + nz * rng.standard_normal(hx.size))
    gx, gy = np.meshgrid(xs, ys)
    hx_g, _, _ = eval_fields(gx, gy)
    tif = tif + 1e-6 * hx_g * (1 + nz * rng.standard_normal(gx.shape))
    return h10, spec, tif, hx


def truth_record(d, cal, name, orientation, added, hx_total, note):
    srcs = [dict(nuclide=s["nuclide"], x=round(s["x"], 2), y=round(s["y"], 2),
                 peak_H10_excess_uSv_h=round(s["H0_uSv_h"], 2), origin="original data (fitted, approx.)")
            for s in cal["sources"]]
    srcs += added
    present = {n: any(s["nuclide"] == n for s in srcs) for n in NUCLIDES}
    # Original contributes its measured H10; added part noiseless -> "model" truth.
    model = d["h10"] * 1e6 + hx_total
    levels = {str(lv): bool(model.max() >= lv) for lv in (1, 10, 100)}
    return dict(variant=name, note=note, nuclides_present=present, sources=srcs,
                levels_reached_uSv_h=levels,
                points_at_or_above_level={str(lv): int((model >= lv).sum()) for lv in (1, 10, 100)},
                max_H10_model_uSv_h=round(float(model.max()), 2),
                geotiff_orientation=orientation, crs="EPSG:3045",
                units=dict(position="EPSG:3045 easting/northing, m",
                           activity="peak H*(10) excess at 1.05 m above the source, µSv/h",
                           h_eff_m=round(cal["h_eff_m"], 3)))


def main():
    rng = np.random.default_rng(SEED)
    d = load_original()
    cal = calibrate(d)
    OUT.mkdir(parents=True, exist_ok=True)
    pub = {k: v for k, v in cal.items() if k != "cs_continuum"}
    pub["co60_ratio_measured"] = cal["counts_per_uSv_h"]["Co-60"]
    pub["templates_counts_per_uSv_h_total"] = {n: float(nuclide_spectrum_per_uSv_h(cal, n).sum()) for n in NUCLIDES}
    (OUT / "calibration.json").write_text(json.dumps(pub, indent=2, default=float))
    print(json.dumps({k: v for k, v in pub.items() if k != "sources"}, indent=1, default=lambda v: round(float(v), 4)))
    for s in cal["sources"]:
        print({k: round(v, 3) if isinstance(v, float) else v for k, v in s.items()})

    xs, ys = np.unique(d["x"]), np.unique(d["y"])
    px = lambda i, j: (float(xs[0] + i), float(ys[0] + j))  # grid col i (east), row j (north)
    specs = [
        # name, nuclide, position, peak H*(10) excess µSv/h, note
        ("ir192_present", "Ir-192", px(22, 78), 5.0, "Ir-192 hotspot NW, away from Cs/Co"),
        ("co57_present", "Co-57", px(80, 75), 3.0, "Co-57 hotspot NE"),
        ("high_dose", "Cs-137", px(82, 15), 300.0, "strong Cs-137 so 100 µSv/h is reached"),
        ("edge_source", "Cs-137", (float(xs[0] - 2.0), float(ys[0] + 62)), 40.0,
         "Cs-137 2 m outside the west edge"),
        ("weak_ir192", "Ir-192", px(22, 78), 0.003, "Ir-192 near the detection limit, same place as ir192_present"),
    ]
    for name, nuc, (x0, y0), h0, note in specs:
        h10, spec, tif, hx = add_source(d, cal, rng, nuc, x0, y0, h0, d["h10"], d["spec"], d["tif"])
        added = [dict(nuclide=nuc, x=round(x0, 2), y=round(y0, 2), peak_H10_excess_uSv_h=h0, origin="added")]
        truth = truth_record(d, cal, name, "south-up (as original)", added, hx, note)
        save_variant(name, d, h10, spec, tif, truth)
        print(f"{name}: max H10 {h10.max()*1e6:.1f} µSv/h, added counts max/pt {(spec - d['spec']).sum(1).max()}")

    # north_up: same data, GeoTIFF rows flipped and a matching geotransform (same pixel footprints).
    t0 = d["profile"]["transform"]
    prof = dict(d["profile"], transform=Affine(t0.a, 0, t0.c, 0, -t0.e, t0.f + t0.e * d["tif"].shape[0]))
    truth = truth_record(d, cal, "north_up", "north-up (row 0 = north, negative y pixel size)", [],
                         np.zeros(len(d["x"])), "original data, GeoTIFF re-encoded north-up")
    save_variant("north_up", d, d["h10"], d["spec"], d["tif"][::-1], truth, profile=prof)
    print("north_up written")

    # Known-depth buried point-source variants (soil rho = 1.6 g/cm^3, Z = 1.05 m)
    buried_specs = [
        ("buried_cs137_20cm", "Cs-137", (px(22, 78)[0] + 0.30, px(22, 78)[1] - 0.20), 15.0, 0.20,
         "Cs-137 point source buried 20 cm in soil (1.6 g/cm^3)"),
        ("buried_ir192_15cm", "Ir-192", (px(80, 75)[0] - 0.25, px(80, 75)[1] + 0.35), 10.0, 0.15,
         "Ir-192 point source buried 15 cm in soil (1.6 g/cm^3)"),
        ("buried_co60_25cm", "Co-60", (px(82, 20)[0] + 0.20, px(82, 20)[1] + 0.40), 15.0, 0.25,
         "Co-60 point source buried 25 cm in soil (1.6 g/cm^3)"),
    ]
    for name, nuc, (x0, y0), h0, depth_m, note in buried_specs:
        h10, spec, tif, hx = add_buried_source(d, cal, rng, nuc, x0, y0, h0, depth_m, d["h10"], d["spec"], d["tif"])
        added = [dict(nuclide=nuc, x=round(x0, 2), y=round(y0, 2), peak_H10_excess_uSv_h=h0,
                      depth_m=depth_m, soil_density_g_cm3=1.6, origin="added_buried")]
        truth = truth_record(d, cal, name, "south-up (as original)", added, hx, note)
        save_variant(name, d, h10, spec, tif, truth)
        print(f"{name}: max H10 {h10.max()*1e6:.1f} µSv/h, depth={depth_m:.2f} m, added counts max/pt {(spec - d['spec']).sum(1).max()}")


if __name__ == "__main__":
    main()
