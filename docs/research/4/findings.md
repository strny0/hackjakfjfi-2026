# Task 4 "Show Me the Hotspots!" - research findings

Sources are numbered as in `papers/README.md` (§A1-A10, §B11-B14, §C = tools table). Anything marked "(unverified)" was not checked against a source we opened. Rules that are our own proposal are marked "(ours)".

Data check from `examples/prototype/t4_hotspots_explore.py`: H*(10) peaks at 49.6 µSv/h. **The 100 µSv/h level is never reached** in this dataset, so the L1 output must say so explicitly. The GeoTIFF is stored south-up (positive y resolution).

## 1. Analysis pipeline per level

**Detector resolution.** The assignment hint gives FWHM ∝ √E, with 7 % at 662 keV, so FWHM(E) ≈ 46.3·√(E/662) keV. That gives these widths:

| Line (keV) | FWHM (keV) |
|---|---|
| 122 | 20 |
| 317 | 32 |
| 468 | 39 |
| 662 | 46 |
| 1173 | 62 |
| 1332 | 66 |
| 1461 | 69 |

Keep all energies in a config file, and derive window edges from the energy calibration and the FWHM model. Never hard-code channel numbers or the grid step.

**L0. Map (5 pts).** Read the GeoTIFF with rasterio (CRS EPSG:3045). Overlay it on the ČÚZK orthophoto WMS, which advertises EPSG:3045 and EPSG:3857 (§C). Use pyproj with `always_xy=True` for WGS84 output, as the assignment hints.

**L1. Isolines at 1, 10 and 100 µSv/h (10 pts, IoU).**
- The H*(10) values already sit on a regular 1 m grid, so contour the raw raster. Use marching squares or threshold and polygonise (`rasterio.features.shapes`), then clean the polygons with shapely. Do not regrid.
- Interpolators from TECDOC §7.5 (minimum curvature, kriging) are for irregular survey lines. On a full grid they only smooth away hotspot peaks (A1).
- If you smooth at all (σ ≤ 1 px), report the area above each level before and after (ours). Point sources are sub-metre, and the IoU is computed against ground truth.
- Output GeoJSON in EPSG:3045 plus WGS84. If a level is never reached, say so explicitly.

**L2. Which nuclides are present (10 pts).**
- Build three summed spectra: all points, "hot" points and "cold" points.
- Estimate the continuum with SNIP (A10) to show the peaks, and cross-check in InterSpec (§C).
- Use the man-made-component logic of TECDOC eq. 10.2: M = L − A·H. Scale the cold spectrum to the hot one using a window that is free of any candidate nuclide, then subtract (A1).

**L3. Net count-rate map per nuclide (15 pts).**
- *Baseline: windows plus stripping* (TECDOC eqs. 4.10-4.12 and 10.3, A1). Measure the stripping ratios from the data itself: take each nuclide's spill-down into lower windows from the hot-minus-cold spectra. The literature ratios in TECDOC Table 4.1 are for a 3"×3" detector, and ours is 2"×2".
- *Stripping order:* go from high to low energy, as in the TECDOC cascade. That means Th 2615, U/Bi 1765, K 1461, Co-60, Cs-137, Ir-192, then Co-57. Each lower window then loses the Compton continuum of the lines above it.
- *Cross-check: per-point NNLS template fit.* Use the K, U, Th and man-made templates from L2 (A7). Fit with Poisson-correct weights, meaning iterated WLS or ML (A8), because the 180 s single-point spectra are sparse.
- The mentors use both stripping and LSQ response-function fitting, and the two agree within a few % (A5). Their ROI is about ±3σ, which equals ±1.27 FWHM.
- *Optional denoising:* NASVD or NMF before windowing (A3, A9). TECDOC warns that these methods can delete or invent rare anomalies (A1), so publish the raw-window maps alongside.
- In every map, mask or hatch points whose net rate is below L_C, and give a significance map next to each rate map.

## 2. Detection rule: present or absent

A false "present" costs as much as a miss, so test at a fixed false-positive rate per nuclide. Do not tune the threshold by eye.

1. **Hot set.** Pick the points whose gross window excess, or H*(10), lies above the cold-set distribution. **Cold set.** Pick the lowest-dose points. Both selections must be config-driven.
2. **Net counts.** For each line window, N = H − k·C. Here k is the hot/cold ratio in a reference window free of candidate nuclides (TECDOC eq. 10.2). The uncertainty is σ_N = √(H + k²·C).
3. **Decision level.** Currie L_C is 1.64σ (well-known blank) or 2.33σ (paired) at α = 0.05 (A4). With four nuclides tested, and because summed spectra over thousands of points expose systematic errors (gain drift, imperfect scaling), **declare present at N > 3σ_N (ours)**. Also report L_D so absent verdicts state what could have been missed.
4. **Consistency checks (ours).** All of these must pass:
   - The peak centroid lies within ±0.5 FWHM of the library energy.
   - Multi-line nuclides show *both* lines: Co-60 at 1173 and 1332 keV, Ir-192 at the 296/308/317 group and 468 keV. Co-57 has 122 and 136 keV, but they are not resolved at a FWHM of about 20 keV.
   - The net map shows a spatially coherent cluster, not single pixels.
5. **Known traps.**
   - Co-60 1332 keV vs K-40 1461 keV are only about 2 FWHM apart, so use windows of ±1 FWHM or narrower, plus stripping.
   - Bi-214 at 1120 and 1238 keV brackets Co-60's 1173 keV line, so check with the 1765 keV Bi line.
   - NaI cannot resolve Tl-208 583 / Bi-214 609 / Cs-137 662 keV (A7). The Cs-137 verdict must come from the stripped excess, not from a visible peak.
   - Co-57 at 122 keV sits on the backscatter and Compton continuum of everything else, so use a local side-window baseline. TECDOC used a 20 keV window there (A1).
   - Coincidence summing of Co-60 (sum peak about 2505 keV) is probably negligible at survey distances (unverified). Do not mistake a 2505 keV bump for a new nuclide.

## 3. AR and 3D stack

| Level | Choice | Why |
|---|---|---|
| L5 on-site AR (25 pts) | **Static web app: LocAR.js + three.js**, opened by QR code or link on a tablet or phone | Location-based browser AR: `locar.add(mesh, lon, lat)`, GPS filter (`gpsMinAccuracy`), compass with an iOS permission dialog and an `orientationOffset` hook (§C). No install, so it fits the mentor brief (tablet, web link). |
| Anchoring | GPS averaging, then a **one-tap heading calibration** on a landmark or reference point, plus manual nudge sliders. Optionally a printed reference marker at a surveyed point. | Phone GPS has 7-13 m error in high multipath (B11). Compass error is about 12° (B12), which at 50 m means about 10 m sideways. The mentors' own fallback is a reference point or QR code. Hansen et al. needed RTK-GPS for dig-grade overlays (B13). |
| Not chosen | WebXR geospatial, ARCore Geospatial/VPS, 8th Wall | Web has no geospatial API, and iOS Safari has no WebXR at all. ARCore Geospatial is native only. 8th Wall hosting has ended (§C, unverified dates). |
| L4 tabletop 3D (5 pts) | **three.js scene reusing the AR code.** Ground mesh from the ČÚZK DMR5G `exportImage` (GeoTIFF, reproject 5514 → 3045 with GDAL), textured with an orthophoto from WMS `GetMap` with an EPSG:3045 bbox. Isodose polygons are draped and extruded. | One codebase for L4 and L5. Data are under CC BY 4.0 (orthophoto confirmed; DMR licence unverified), with attribution "ČÚZK, [year]". Alternative: MapLibre GL `raster-dem` terrain plus a WMS raster in 3857 (§C). That needs DEM tiles in terrarium encoding (extra conversion step). |
| Data flow | The pipeline writes `results/*.geojson` (EPSG:3045 + WGS84) and PNGs. The web app fetches them at runtime. Relocation is a rigid shift and rotation from the config file. | Re-runs on the hidden dataset without a rebuild, as the assignment requires. |

**Visual encoding.** Use flat coloured ground patches with a legend, show the current zone ("you are in > 10 µSv/h"), and show the distance to the nearest red edge. A 25-person AR radiation study found no statistically best encoding, and opinions varied widely (B14). Test the app with one non-expert on site and report the measured offset error. The mentors accept a negative result if it is tested properly.

## 4. Pitfalls

- **Axis order.** pyproj without `always_xy=True` swaps lat and lon. EPSG:3045 has a northing of about 5.55·10⁶ and an easting of about 4.58·10⁵ (site centre ≈ 50.097 N, 14.415 E).
- **Orthophoto services.** The ČÚZK WMTS is S-JTSK (5514) only. Use the WMS for 3857/3045. DMR exports come back in 5514.
- **Smoothing and gridding** before contouring lower peaks and shrink the 100 µSv/h polygons, which hurts IoU.
- **Stripping ratios** borrowed from literature or another detector size make net maps negative or carry the wrong sign.
- **NASVD/NMF** can erase a single-point anomaly or create a ghost one (A1).
- **One Poisson-naive χ² weight** (1/counts) on sparse spectra biases the fits (A8).
- **Compass heading** is unreliable near metal and vehicles. iOS needs a user gesture before it grants orientation permission (LocAR `enablePermissionDialog`).
- **Hard-coded values** (channel numbers, grid step, extent, CRS) break the hidden-dataset re-run.

## 5. What the judges will check (from ASSIGNMENT.md scoring)

| Area | Points | Breakdown |
|---|---|---|
| Analysis | 40 | L0 = 5, L1 = 10, L2 = 10, L3 = 15 |
| AR | 30 | L4 = 5, L5 = 25 |
| Open source, documentation, re-runability | 30 | |

What they look at in each area:
- **Analysis.** IoU of each isoline against ground truth. A correct present/absent verdict for each of Co-57, Co-60, Cs-137 and Ir-192, with a wrong "present" penalised like a miss. Net count-rate maps that are physically sensible (continuum stripped, not just a scaled dose map).
- **AR.** Overlay alignment in the field: anchoring and calibration, plus honest error reporting. Usability for a non-expert ("where it's red, dig it out").
- **Re-runability.** One command plus a config file reproduces everything on the hidden second dataset. Methods are cited (TECDOC, Currie; Klusoň 2026 for the mentors' methods), and limitations are stated.

ISO 11929 is the formal standard for decision thresholds. It was not opened (403, paywalled), so cite Currie via NIST (A4) instead (unverified).
