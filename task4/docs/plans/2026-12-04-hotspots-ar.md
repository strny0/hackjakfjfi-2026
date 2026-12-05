# Show Me the Hotspots! Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A re-runnable Python pipeline (Levels 0–3 + hotspots) that writes plain files to `task4/results/`, and a static web app (Simulator with WASD + camera AR for iOS/Android) that loads those files and shows them anchored on the real (or relocated) site in Prague.

**Architecture:** `task4/hotspots/` is a Python package with a CLI (`run`, `synth`, `serve`). `run` reads `config.yaml`, writes the brief's deliverables plus `manifest.json` + PNG overlays. `serve` is a FastAPI HTTPS server for `web/` and `results/`. `web/` is plain ES modules: CesiumJS for 3D views (simulator, minimap, tabletop), three.js for the AR overlay, pure-JS `geo.js`/`fusion.js` for maths.

**Tech Stack:** Python 3.12 · numpy 2.5.5 · pandas 3.1.2 · scipy 1.18.1 · scikit-image 0.26.0 · rasterio 1.5.2 · pyproj 3.8.0 · shapely 2.2.0 · matplotlib 3.11.2 · contextily 1.7.1 · pyyaml 6.0.4 · fastapi 0.165.1 · uvicorn[standard] 0.55.0 · cryptography 51.0.1 · qrcode 8.2 · pytest 9.2.0 · httpx 0.29.0. Web (CDN, pinned): three@0.170.0, cesium@1.123.0, jszip@3.10.1. Dev only: Node ≥ 20 for `node --test`.

**Spec:** `task4/docs/specs/2026-12-04-hotspots-ar-design.md` (implements `assignments/4/ASSIGNMENT.md`).

## Global Constraints

- All work lives under `task4/`. Paths in this plan are relative to `task4/` unless they start with the repo root.
- Results files are in original coordinates: GeoTIFF in EPSG:3045, GeoJSON in WGS84 lon/lat (RFC 7946). Relocation is applied only by the app.
- pyproj transformers always `always_xy=True`.
- Grid spacing is detected from data, never hard-coded. Channel N covers 3N…3N+3 keV; centre 3N+1.5. Live time 180 s (config). Height 1.05 m.
- Units: H10 in Sv/h in inputs; isoline property `level_uSv_h` (µSv/h); per-nuclide maps in cps, property `level_cps`.
- Brief-mandated outputs: `results/rough.png`, `results/isolines_total.geojson`, `results/summary_spectrum.png`, `results/nuclides.md`, `results/maps/<nuclide>_cps.{tif,geojson}`, `results/tabletop.mp4`.
- The app reads only `manifest.json` and files it references (relative paths) → no rebuild for new data.
- No Node needed for judges; JS deps from CDN at the pinned versions above.
- Secrets (`GOOGLE_MAPS_API_KEY`) only in `task4/.env` (gitignored). Without a key the app falls back to open data (ČÚZK orthophoto WMTS + OSM buildings + terrain).
- Gitignored: `task4/data/`, `task4/.env`, `task4/.certs/`, `task4/results_*/`, `.venv/`.
- Licences: code MIT, docs/results CC BY-SA 4.0. Every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- AR overlay shows the dose map, isolines and nuclide maps flat **on the ground**; no 3D fences/beams.

## Review Focus

1. Hidden dataset with a different extent/spacing or missing grid points → grid detection still works, missing cells are NaN, nothing crashes (test in Task 1).
2. A candidate nuclide absent / net counts ≈ 0 or negative everywhere → map files still written, contour GeoJSON is a valid empty FeatureCollection, verdict "absent" (test in Task 4).
3. Isoline level never reached, or a hotspot touching the grid edge → level listed as not reached; polygons at the edge are closed and valid (test in Task 2).
4. Phone denies location/orientation permission, or page is not a secure context, or no compass (desktop) → visible message in the HUD, app keeps rendering (test in Task 10, `ui.test.mjs`).
5. Results loaded from another base URL or from a zip → all manifest paths resolve relative to the manifest location (test in Task 8).

---

### Task 1: Package scaffold, config, data loading, geo

**Files:**
- Create: `requirements.txt`, `pyproject.toml` (package `hotspots`, pytest config), `config.yaml`, `.gitignore`, `hotspots/__init__.py`, `hotspots/__main__.py`, `hotspots/config.py`, `hotspots/io.py`, `hotspots/geo.py`
- Test: `tests/conftest.py`, `tests/test_io.py`, `tests/test_geo.py`, `tests/test_config.py`

**Interfaces:**
- Produces:
  - `load_config(path: str | Path, overrides: dict | None = None) -> Config` — dataclass with fields `name: str`, `input: Path` (zip, directory, or csv; relative to config file), `out_dir: Path`, `live_time_s: float = 180`, `isoline_levels_uSv_h: list[float] = [1, 10, 100]`, `smoothing_sigma_cells: float = 1.0`, `fwhm_rel_662: float = 0.07`, `window_k: float = 1.25`, `significance_sigma: float = 5.0`, `nuclides: dict[str, list[float]]` (name → line energies keV; default = the brief's 4 candidates), `force: dict[str, bool]`, `hotspot_threshold_uSv_h: float = 1.0`, `off_limits_uSv_h: float = 10.0`, `sites: dict[str, dict]`, `default_site: str`, `eye_height_m: float = 1.6`.
  - `resolve_input(cfg: Config) -> tuple[Path, Path | None]` — returns (csv path, geotiff path or None); extracts a zip into `data/<cfg.name>/`.
  - `Grid` dataclass: `xs: np.ndarray` (eastings ascending), `ys: np.ndarray` (northings ascending), `dx: float`, `dy: float`; property `bounds -> (xmin, ymin, xmax, ymax)` of cell **edges**; `center -> (e, n)`.
  - `Survey` dataclass: `grid: Grid`, `h10: np.ndarray (ny, nx) float64 Sv/h` (NaN where missing), `spectra: np.ndarray (ny, nx, 1024) float32`, `e_lo: np.ndarray (1024,)` keV lower edges, `e_mid` property.
  - `detect_grid(x: np.ndarray, y: np.ndarray) -> Grid` — spacing = median of positive diffs of unique sorted coordinates (rounded to 1e-3 m).
  - `load_survey(csv_path: Path) -> Survey`.
  - `geo.to_wgs84(e, n) -> (lon, lat)`, `geo.from_wgs84(lon, lat) -> (e, n)` (array-friendly), `geo.convergence_deg(e, n) -> float` (true north minus grid north, via pyproj `Proj("EPSG:3045").get_factors(...).meridian_convergence`), `geo.site_transform(site: dict, grid: Grid) -> dict` returning `{center_lat, center_lon, rotation_deg}` (site forms: `{}` = original; `{lat, lon, rotation_deg}`; `{shift_e, shift_n, rotation_deg}`).
- `__main__.py` has an argparse CLI with sub-commands `run`, `synth`, `serve` (bodies wired in later tasks; here they raise `SystemExit("not implemented")`).

- [ ] **Step 1:** `uv venv -p 3.12 .venv && uv pip install -p .venv -r requirements.txt` (requirements pinned to the Tech Stack versions). Expected: installs cleanly.
- [ ] **Step 2: Write failing tests.** `conftest.py` provides fixture `tiny_csv(tmp_path)` writing a 7×5 grid, spacing 2 m, origin (458128.0, 5549483.0), H10 = 1e-7 everywhere except 5e-6 at the cell (3,2), spectra Poisson(2) with seed 0, and one row deleted (cell (0,0)).
  - `test_detect_grid_spacing`: `detect_grid` on that data → `dx == dy == 2.0`, `len(xs) == 7`, `len(ys) == 5`.
  - `test_load_survey_missing_cell_is_nan`: `np.isnan(s.h10[0, 0])`, `s.spectra.shape == (5, 7, 1024)`, `s.e_lo[1] == 3.0`.
  - `test_wgs84_roundtrip`: `to_wgs84(458178.0275, 5549533.632)` ≈ (14.41527, 50.09659) within 1e-4; `from_wgs84` returns input within 1 mm.
  - `test_convergence_sign`: `convergence_deg(458178, 5549533)` is between -0.6 and -0.3.
  - `test_site_original_and_shift`: `{}` → centre equals grid centre in WGS84, rotation 0; `{shift_e: 100, shift_n: 0, rotation_deg: 30}` → centre lon greater than original, rotation 30.
  - `test_config_relative_paths`: config in `tmp_path/sub/c.yaml` with `input: ../d.zip` → `cfg.input == tmp_path/'d.zip'`; defaults present; `overrides={'input': '/x.zip'}` wins.
- [ ] **Step 3:** `pytest -q tests` → FAIL (import errors).
- [ ] **Step 4:** Implement. `config.yaml` points `input` at `../assignments/4/Dataset.zip`, `out_dir: results`, sites `original: {}` and `ntk: {lat: 50.10395, lon: 14.39030, rotation_deg: 0}`, `default_site: original`.
- [ ] **Step 5:** `pytest -q tests` → all pass.
- [ ] **Step 6:** Commit `task4: scaffold, config, data loading, geo`.

### Task 2: Level 0 overview and Level 1 isolines

**Files:**
- Create: `hotspots/l0_overview.py`, `hotspots/l1_isolines.py`, `hotspots/rasterio_io.py`
- Test: `tests/test_l1.py`

**Interfaces:**
- Consumes: `Survey`, `Grid`, `Config`, `geo.to_wgs84`.
- Produces:
  - `rasterio_io.write_geotiff(path: Path, arr: np.ndarray, grid: Grid, nodata=np.nan)` — float32, EPSG:3045, north-up (row 0 = max northing), 1 band.
  - `l0_overview.render_rough(survey, out_png: Path) -> None` — log-scaled H10 (µSv/h) over OSM basemap (contextily, Web Mercator); on tile fetch failure, plots without basemap and logs a warning.
  - `l1_isolines.contour_polygons(arr: np.ndarray, grid: Grid, level: float) -> shapely.MultiPolygon` (EPSG:3045) — region `arr >= level`; NaN treated as below level; pad array by one cell of `-inf` so edge regions close; holes kept; `make_valid`.
  - `l1_isolines.run_l1(survey, cfg) -> dict` writing `isolines_total.geojson` (WGS84, one Feature per reached level, properties `level_uSv_h`, `area_m2`, `smoothed: bool`), `isolines.md` (table: level, reached raw?, reached smoothed?, area raw/smoothed, raw max vs smoothed max, the justification paragraph), `dose_smoothed.tif`; returns `{"reached": [...], "not_reached": [...], "max_raw_uSv_h": float, "max_smoothed_uSv_h": float}`.
  - Choice rule (from spec): polygons come from the **raw** grid; the smoothed result is reported for comparison; if smoothing removes a level, `isolines.md` says so.

- [ ] **Step 1: Failing tests** (synthetic arrays in the test, grid spacing 1 m):
  - `test_contour_area_disc`: arr = 10·exp(-r²/2/4²) on 41×41 → polygon at level 5 has area ≈ π·(4·√(2 ln 2))² ± 10 %.
  - `test_level_not_reached`: same arr, levels [1, 100] µSv/h scaled (arr·1e-6 Sv/h input) → `not_reached == [100]`.
  - `test_edge_hotspot_closed`: peak at the corner cell → polygon `is_valid` and area > 0.
  - `test_geojson_property_and_crs`: written file features have `level_uSv_h` and coordinates with lon in (14, 15), lat in (50, 51).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `pytest -q tests/test_l1.py` → PASS.
- [ ] **Step 5:** Commit `task4: L0 overview and L1 isolines`.

### Task 3: Spectra utilities and Level 2 identification

**Files:**
- Create: `hotspots/spectra.py`, `hotspots/l2_nuclides.py`
- Test: `tests/test_spectra.py`

**Interfaces:**
- Produces:
  - `spectra.fwhm_kev(e_kev: float, rel_662: float) -> float` = `rel_662*662*sqrt(e/662)`.
  - `Window` dataclass `(lo_kev, hi_kev)`; `spectra.peak_window(e, cfg) -> Window` = e ± k·FWHM; `spectra.side_windows(e, cfg) -> (Window, Window)` each 1 FWHM wide, adjacent to the peak window.
  - `spectra.channel_slice(w: Window) -> slice` (channels whose centre lies inside).
  - `spectra.net_counts(spec: np.ndarray (..., 1024), e_kev: float, cfg) -> (net, sigma)` — gross in peak window minus linear continuum estimated from the mean per-channel counts in the side windows × peak-window channel count; `sigma = sqrt(gross + (n_peak/n_side)^2 * side_total)` style Poisson propagation; vectorised over leading axes.
  - `NATURAL_LINES: dict[str, float]` (K-40 1460.8, Bi-214 609.3/1120.3/1764.5/1238.1, Tl-208 583.2/2614.5, Pb-214 351.9/295.2, Ac-228 911.2/969.0, Pb-212 238.6).
  - `l2_nuclides.run_l2(survey, cfg) -> dict[str, dict]` — per candidate `{present: bool, significance: float, lines: [{e, net, sigma}], forced: bool}`; hot set = points with H10 ≥ 90th percentile (configurable `hot_percentile`), cold = ≤ 50th percentile; difference spectrum = mean(hot) − mean(cold) per point; `present` iff main line significance ≥ `cfg.significance_sigma` and (if a second line ≥ 5 % intensity exists in the candidate list) its net > 0; `cfg.force` overrides. Writes `summary_spectrum.png` (log-y summed spectrum + hot/cold panel, candidate lines labelled, natural lines annotated grey), `nuclides.md` (verdict table + method text), `nuclides.json`.
  - Candidate defaults (spec): Co-57 [122.1, 136.5], Co-60 [1173.2, 1332.5], Cs-137 [661.7], Ir-192 [316.5, 468.1, 296.0, 308.5] (first listed = main line).
- [ ] **Step 1: Failing tests:**
  - `test_fwhm_662`: `fwhm_kev(662, 0.07) == pytest.approx(46.34)`.
  - `test_net_counts_gaussian_on_linear`: spectrum = 50 + 0.01·ch, plus Gaussian peak area 10 000 at 661.7 keV (σ = FWHM/2.355) → net within 5 % of the fraction of 10 000 inside the window (≈ 98 % for k = 1.25).
  - `test_net_counts_flat_zero`: flat spectrum → |net| < 3·sigma.
  - `test_identify_on_synthetic`: survey fixture with Cs-137 peaks added to the hot cell only → Cs-137 present, Co-60 absent.
- [ ] **Step 2–4:** fail → implement → `pytest -q tests/test_spectra.py` PASS.
- [ ] **Step 5:** Commit `task4: spectra utilities and L2 identification`.

### Task 4: Level 3 per-nuclide maps

**Files:**
- Create: `hotspots/l3_unmix.py`
- Test: `tests/test_l3.py`

**Interfaces:**
- Consumes: `spectra.net_counts`, `rasterio_io.write_geotiff`, `l1_isolines.contour_polygons`, `nuclides.json` dict from Task 3.
- Produces: `l3_unmix.run_l3(survey, cfg, verdicts: dict) -> dict[str, dict]` — for **every** candidate: net cps map from the main line (cps = net / live_time), interference handling: side windows are shifted outward to skip any `NATURAL_LINES` or other-candidate line within 1 FWHM of the window edge (Cs-137 vs Bi-214 609, Co-60 1332 vs K-40 1461); then subtract the cold-area median net cps (natural contribution) and clip at 0 for the map; smoothed with `cfg.l3_smoothing_sigma_cells` (default 1.0). Writes `maps/<nuclide>_cps.tif` (smoothed), `maps/<nuclide>_cps_raw.tif`, `maps/<nuclide>_cps.geojson` (contours at 10/25/50/75 % of smoothed max, property `level_cps`, WGS84), `maps/<nuclide>_cps.png` (preview). Returns `{name: {"max_cps": float, "levels_cps": [...], "present": bool}}`.
- [ ] **Step 1: Failing tests:**
  - `test_l3_hotspot_position`: fixture with Cs-137 peak counts ∝ 1/(r²+1.05²) around cell (4, 3) → argmax of `<Cs-137>` map at (4, 3).
  - `test_l3_absent_nuclide_writes_empty`: Ir-192 absent → files exist, GeoJSON parses with `features == []` or features all with `level_cps > 0`, no exception.
  - `test_side_windows_skip_k40`: Co-60 1332.5 upper side window does not overlap 1460.8 ± 0.5·FWHM.
- [ ] **Step 2–4:** fail → implement → PASS.
- [ ] **Step 5:** Commit `task4: L3 per-nuclide net count maps`.

### Task 5: Hotspots, app export, `run` end-to-end on the provided dataset

**Files:**
- Create: `hotspots/hotspot_detect.py`, `hotspots/export_app.py`, `hotspots/pipeline.py`; modify `hotspots/__main__.py`
- Create (committed outputs): `results/**` from the provided dataset
- Test: `tests/test_pipeline.py`

**Interfaces:**
- Produces:
  - `hotspot_detect.find_hotspots(survey, l3: dict, cfg) -> list[dict]` — local maxima of smoothed H10 (`maximum_filter`, size = `cfg.hotspot_min_separation_m / dx`, default 5 m) ≥ threshold; each `{id: int (1 = highest), e, n, lon, lat, peak_uSv_h, nuclide: str | "unknown", net_cps: float, radius_m: float}` (radius = sqrt(area/π) of the connected region ≥ half the peak); `nuclide` = present nuclide with highest `map_value / map_max` at that point. Written as `hotspots.geojson` (Points).
  - `export_app.write_manifest(cfg, survey, l1, l2, l3, hotspots) -> Path` — writes `app/dose.png` (RGBA, viridis-like ramp on log10 µSv/h between background p5 and max, transparent where NaN/below p5×1.2) and `app/<nuclide>.png` (alpha ∝ value, transparent at 0), and `manifest.json`:
    ```json
    {"version": 1, "name": "...", "crs": "EPSG:3045",
     "grid": {"bounds_3045": [xmin, ymin, xmax, ymax], "center_3045": [e, n],
              "center_wgs84": [lon, lat], "convergence_deg": -0.45,
              "corners_wgs84": [[lon,lat] x4: SW, SE, NE, NW]},
     "layers": [{"id": "dose", "title": "H*(10) rate", "kind": "raster", "file": "app/dose.png",
                 "unit": "µSv/h", "legend": {"min": .., "max": .., "scale": "log", "stops": [[v, "#rrggbb"], ...]}, "visible": true},
                {"id": "isolines", "kind": "lines", "file": "isolines_total.geojson", "property": "level_uSv_h",
                 "colors": {"1": "#ffd400", "10": "#ff7f00", "100": "#d7191c"}, "visible": true},
                {"id": "Cs-137", "kind": "raster", "file": "app/Cs-137.png", "unit": "cps", "present": true, ...},
                {"id": "Cs-137-lines", "kind": "lines", "file": "maps/Cs-137_cps.geojson", "property": "level_cps", ...}],
     "hotspots": "hotspots.geojson", "off_limits_uSv_h": 10,
     "sites": {"original": {"center_lat": .., "center_lon": .., "rotation_deg": 0}, "ntk": {...}},
     "default_site": "original", "eye_height_m": 1.6, "generated": "ISO time"}
    ```
    Layers for absent nuclides have `"present": false, "visible": false`.
  - `pipeline.run(cfg) -> Path` (calls L0–L3, hotspots, manifest in order; logs a short summary); CLI `python -m hotspots run --config config.yaml [--input PATH] [--out DIR]`.
- [ ] **Step 1: Failing test** `test_run_end_to_end(tmp_path, tiny_zip)`: `pipeline.run` on a zipped fixture → every brief-mandated file except `tabletop.mp4` exists, `manifest.json` validates (keys above, every `file` exists relative to manifest dir), `hotspots.geojson` has ≥ 1 feature with `id == 1`.
- [ ] **Step 2–4:** fail → implement → PASS.
- [ ] **Step 5:** Run on the real data: `.venv/bin/python -m hotspots run --config config.yaml`. Expected: completes < 3 min; prints verdicts and reached levels. Open `results/rough.png`, `summary_spectrum.png`, `maps/*.png` and sanity-check (raster sits in Prague; peaks labelled; maps show compact hotspots). Record the verdicts in the commit message.
- [ ] **Step 6:** Commit `task4: hotspots, manifest, end-to-end run + results for provided dataset`.

### Task 6: Synthetic NTK dataset

**Files:**
- Create: `hotspots/synth.py`, `config.ntk.yaml`
- Test: `tests/test_synth.py`

**Interfaces:**
- Consumes: `load_survey`, `l3`/`spectra` helpers, `geo.from_wgs84`.
- Produces: `synth.generate(src: Survey, out_dir: Path, center_lat=50.10395, center_lon=14.39030, sources: list[dict], seed=0) -> Path` writing `Hackathon_data.csv` (identical column layout and float formatting style), `Complete_dose_map.tif`, `readme.txt` (copied text + note "synthetic"), zipped as `Dataset_ntk.zip`. Grid: same size/spacing as `src`, centred on the NTK point. Each spectrum = Poisson(background template) + Σ_s Poisson(template_s · A_s / (r²+h²)), background template = a random cold-point spectrum of `src`; nuclide templates = mean(hot) − mean(cold) restricted to ±3 FWHM around its lines plus its continuum below (if the nuclide is absent in `src`, a Gaussian peak + flat Compton shelf model). H10 = background H10 sample + Σ k_s · A_s/(r²+h²) with k_s calibrated from `src` (H10 excess per unit template). Default `sources` in `config.ntk.yaml` (`synth:` section): Cs-137 at (+20 m E, +15 m N) strong, Co-60 at (−25, −10) medium, Cs-137 at (+5, −30) weak. CLI `python -m hotspots synth --config config.ntk.yaml` (reads source dataset from `synth.source_input`, writes to `data/ntk/`), and `config.ntk.yaml` `input: data/ntk/Dataset_ntk.zip`, `default_site: original` (data already near NTK).
- [ ] **Step 1: Failing test** `test_synth_roundtrip(tiny_survey, tmp_path)`: generated CSV loads with `load_survey`, grid centre within 1 m of `from_wgs84(14.39030, 50.10395)`, H10 argmax within 2 m of the strongest source.
- [ ] **Step 2–4:** fail → implement → PASS.
- [ ] **Step 5:** `python -m hotspots synth --config config.ntk.yaml && python -m hotspots run --config config.ntk.yaml --out results_ntk` → completes; `nuclides.json` says Cs-137 and Co-60 present; hotspots near the configured sources (±3 m).
- [ ] **Step 6:** Commit `task4: synthetic NTK dataset generator`.

### Task 7: HTTPS server with QR code

**Files:**
- Create: `hotspots/server.py`, `hotspots/certs.py`; modify `hotspots/__main__.py`
- Test: `tests/test_server.py`

**Interfaces:**
- Produces: `server.create_app(cfg: Config, results_dir: Path, web_dir: Path) -> FastAPI` with routes: `GET /` → redirect `/web/`; static `/web/` (web dir), static `/results/` (results dir, `Cache-Control: no-store`); `GET /api/config` → `{"googleMapsApiKey": str | null, "resultsUrl": "../results/"}` (key from env/`.env`); `POST /api/run` → runs `pipeline.run(cfg)` in a thread, returns `{"ok": true, "manifest": "../results/manifest.json"}`. `certs.ensure_cert(dir: Path, hosts: list[str]) -> (cert, key)` — self-signed RSA 2048, SAN = localhost, 127.0.0.1, LAN IPs; cached in `.certs/`. CLI `python -m hotspots serve --config config.yaml [--port 8443] [--results DIR] [--http]` prints `https://<lan-ip>:8443/` and an ASCII QR (qrcode `print_ascii`).
- [ ] **Step 1: Failing tests** (httpx `TestClient`): `/` redirects to `/web/`; `/results/manifest.json` served from a tmp results dir; `/api/config` returns key `None` when env unset and the value when `GOOGLE_MAPS_API_KEY=abc`; `ensure_cert` creates files and is idempotent.
- [ ] **Step 2–4:** fail → implement → PASS.
- [ ] **Step 5:** `python -m hotspots serve --config config.yaml` → curl -k `https://localhost:8443/results/manifest.json` returns JSON.
- [ ] **Step 6:** Commit `task4: HTTPS server with QR code`.

### Task 8: Web core — geo maths, data loading, overlay scene

**Files:**
- Create: `web/index.html`, `web/css/app.css`, `web/js/geo.js`, `web/js/data.js`, `web/js/overlay.js`, `web/js/libs.js` (import map consumers: re-exports `THREE`, `Cesium`, `JSZip` from CDN), `package.json` (dev only: `"test": "node --test web/js/test/"`, `"type": "module"`)
- Test: `web/js/test/geo.test.mjs`, `web/js/test/data.test.mjs`

**Interfaces:**
- Produces (pure modules, no DOM/THREE imports in `geo.js`):
  - `geo.js`: `llToEnu(lat, lon, origin {lat, lon}) -> {e, n}` and `enuToLl(e, n, origin)` (local tangent plane, WGS84 radii of curvature at origin); `bearingDeg(a, b)`, `distanceM(a, b)`; `siteMapper(manifest, siteId) -> {toSite(lat, lon) -> {lat, lon}, toEnu(lat, lon) -> {e, n}, origin}` — maps an original-site lon/lat to the relocated site: ENU relative to original grid centre → rotate by `rotation_deg` (clockwise, about the centre) → ENU at the site centre → lat/lon. `toEnu` gives coordinates relative to the site centre (the overlay frame).
  - `data.js`: `loadResults(baseUrl: string) -> Promise<Results>` where `Results = {manifest, base: URL, url(rel) -> string, json(rel) -> Promise<any>}`; `loadResultsZip(file: Blob) -> Promise<Results>` (JSZip; object URLs; `results/` prefix inside the zip optional); `resultsUrlFromLocation(loc) -> string` (`?results=` param, else `../results/`).
  - `overlay.js`: `buildOverlay(results, siteId, {visible: Set<string>}) -> Promise<THREE.Group>` in three.js coordinates `x = e, y = up, z = -n`, ground at y = 0: raster layers as textured planes (`MeshBasicMaterial`, transparent, `depthWrite: false`, polygonOffset) whose 4 corners are `corners_wgs84` mapped through `siteMapper.toEnu`; line layers as `Line2`-style thick lines (or `LineSegments`) 2 cm above the ground; hotspot markers as small ground discs + `id` label sprites; each layer is a child `Group` named by layer id; `setLayerVisible(group, id, bool)`.
  - `index.html`: start screen — mode (Simulator / AR), site selector (from manifest `sites`), results source (URL field, "open zip" button), Google key field (stored in `localStorage`, prefilled from `/api/config` when available); import map pins three@0.170.0, cesium@1.123.0 (+ its CSS), jszip@3.10.1 from cdn.jsdelivr.net.
- [ ] **Step 1: Failing tests:**
  - `geo.test.mjs`: `llToEnu` of a point 0.001° north of origin at 50.1° → `n ≈ 111.2 m ±0.5`, `e ≈ 0`; `enuToLl(llToEnu(p))` round-trips within 1e-9°; `siteMapper` with site = original returns the same point; with rotation 90° a point 10 m north of the centre maps to 10 m east of the new centre (±1 cm); `bearingDeg` north = 0, east = 90.
  - `data.test.mjs`: `resultsUrlFromLocation({search: "?results=https://x/r/"})` → `"https://x/r/"`; default `"../results/"`; `Results.url("app/dose.png")` with base `https://h/a/results/manifest.json` → `https://h/a/results/app/dose.png`.
- [ ] **Step 2:** `npm test` → FAIL. **Step 3:** implement. **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Serve, open `https://localhost:8443/` in desktop Chrome → start screen lists the sites from the manifest; no console errors.
- [ ] **Step 6:** Commit `task4: web core (geo, data loading, overlay)`.

### Task 9: Simulator mode (MVP demo) — Cesium walker, minimap, guidance, UI

**Files:**
- Create: `web/js/cesium-scene.js`, `web/js/simulator.js`, `web/js/minimap.js`, `web/js/guidance.js`, `web/js/ui.js`
- Test: `web/js/test/guidance.test.mjs`

**Interfaces:**
- Consumes: `geo.siteMapper`, `data.Results`, manifest layers.
- Produces:
  - `cesium-scene.js`: `createViewer(container, {googleKey, minimal: bool}) -> Promise<Cesium.Viewer>` — with key: `Cesium.GoogleMaps.defaultApiKey = key`, `createGooglePhotorealistic3DTileset()`, globe hidden; without: ČÚZK orthophoto WMTS (`https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/WMTS`, fallback Esri/OSM imagery), OSM buildings via `Cesium.createOsmBuildingsAsync` **only if** an ion token is configured, else extruded buildings are skipped and an orthophoto + terrain is shown (terrain: `EllipsoidTerrainProvider` fallback, noted in the HUD); `addDataLayers(viewer, results, mapper) -> {setVisible(id, bool)}` — rasters as ground polygons (`corners` from mapper) with `ImageMaterialProperty` and `stRotation` = site rotation + convergence, lines as `clampToGround` polylines coloured per manifest, hotspots as labels.
  - `simulator.js`: `startSimulator(root, results, siteId, opts)` — first-person camera at `eye_height_m` above terrain/tiles height (`scene.sampleHeightMostDetailed`, fallback 0); WASD = walk 1.4 m/s (Shift ×3), mouse drag / arrow keys = look, `T` = toggle tabletop orbit view of the site (for L4 recording); emits pose `{lat, lon, headingDeg, pitchDeg}` each frame to listeners (`onPose(cb)`); optional simulated GPS noise (σ = 3 m) via a HUD checkbox, routed through `GpsCompassFusion` from Task 10 once it exists (until then, pass-through).
  - `minimap.js`: `createMinimap(container, results, mapper, opts) -> {update(pose), setTarget(hotspot|null), expand(bool)}` — Cesium viewer (`minimal: true`) in a corner, oblique top-down camera 120 m above the user, heading-up; user marker + target highlighted; tap toggles full-screen.
  - `guidance.js` (pure): `guidance(pose {lat, lon, headingDeg}, target {lat, lon}) -> {distanceM, bearingDeg, relativeDeg, arrived: distanceM < 2}`; `nearestFirst(hotspots, pose) -> hotspot[]`; `insideOffLimits(pose, isolineFeatures, level) -> bool`.
  - `ui.js`: `createHud(root, results, {onLayerToggle, onTargetSelect}) -> {setStatus({gpsAccuracyM, tracking, confidence, message}), setGuidance(g), setOffLimits(bool)}` — layer toggles (dose, isolines, each nuclide; absent nuclides greyed under "not detected"), legend for the active raster (manifest `legend.stops`), hotspot list ("#1 Cs-137 · 38 µSv/h · 14 m"), big arrow + distance, red screen-edge warning when inside the off-limits level.
- [ ] **Step 1: Failing tests** `guidance.test.mjs`: target 10 m east, heading 0 → `distanceM ≈ 10`, `relativeDeg ≈ 90`; heading 90 → `relativeDeg ≈ 0`; `arrived` at 1 m; `nearestFirst` orders by distance; `insideOffLimits` true for a point inside a square polygon at level 10, false outside.
- [ ] **Step 2–4:** fail → implement → `npm test` PASS.
- [ ] **Step 5: Manual check** (desktop Chrome, both with and without Google key, sites `original` and `ntk`): data sits at the right place over the orthophoto (compare with `results/rough.png`), WASD walks, arrow points to the selected hotspot and distance falls when walking to it, minimap follows, layers toggle, `T` shows the tabletop view. Use the `run` skill / Chrome to screenshot both modes into `docs/img/`.
- [ ] **Step 6:** Commit `task4: simulator mode with minimap and guidance`.

### Task 10: Camera AR (GPS + compass; iOS and Android fallback)

**Files:**
- Create: `web/js/fusion.js`, `web/js/sensors.js`, `web/js/ar-basic.js`
- Test: `web/js/test/fusion.test.mjs`, `web/js/test/ui.test.mjs`

**Interfaces:**
- Produces:
  - `fusion.js` (pure): `class GpsCompassFusion { constructor({processNoise=0.5}); addGps({e, n, accuracyM, t}); addHeading(deg, t); setManualOffset({de, dn, dyawDeg}); pose() -> {e, n, headingDeg, accuracyM} }` — 2D constant-velocity Kalman filter on (e, n, ve, vn) with measurement noise = accuracy²; heading via circular low-pass (α = 0.15) handling the 359→0 wrap; manual offset applied last.
  - `sensors.js`: `startSensors({onGps, onHeading, onOrientation, onError}) -> stop()` — `watchPosition({enableHighAccuracy: true})`; on iOS calls `DeviceOrientationEvent.requestPermission()` from a user gesture and uses `webkitCompassHeading`; elsewhere `deviceorientationabsolute` (`alpha` → heading = 360 − alpha), adjusted for `screen.orientation.angle`; reports errors (`insecure-context`, `permission-denied`, `no-compass`) via `onError(code, message)`.
  - `ar-basic.js`: `startBasicAr(root, results, siteId)` — rear camera via `getUserMedia({video: {facingMode: "environment"}})` in a `<video>` behind a transparent three.js canvas; `PerspectiveCamera` FOV from config default 60° vertical (adjustable slider, persisted); camera orientation from device orientation quaternion (alpha/beta/gamma → three.js, with yaw replaced by fused compass heading); camera position = fused ENU pose at `eye_height_m`; overlay from `buildOverlay`; HUD from `ui.js`; minimap; "Align" panel: drag left/right rotates, drag on the ground shifts, "I'm standing on hotspot #N" snaps position (sets manual offset).
- [ ] **Step 1: Failing tests:**
  - `fusion.test.mjs`: stationary truth (0,0), 200 GPS fixes with σ = 4 m (seeded PRNG) → final |pose| < 1.5 m; heading samples alternating 358°/2° → `headingDeg` within 3° of 0; walking at 1 m/s east for 60 s with σ = 3 m → final error < 2 m; manual offset shifts the pose by exactly (de, dn).
  - `ui.test.mjs`: `createHud` with a minimal fake DOM (`{createElement…}` stub or `linkedom` avoided — use a tiny hand-written stub) → `setStatus({message: "Location permission denied"})` makes the message element non-empty; no throw when `results.manifest.layers` has absent nuclides.
- [ ] **Step 2–4:** fail → implement → `npm test` PASS.
- [ ] **Step 5: Manual check:** desktop Chrome with DevTools Sensors (location override + orientation) — overlay moves as expected; on a phone via the LAN HTTPS URL — camera shows, permission prompts appear, HUD shows GPS accuracy. Record findings in `docs/testing.md`.
- [ ] **Step 6:** Commit `task4: camera AR with GPS+compass fusion`.

### Task 11: Android WebXR AR with XR↔GPS fusion

**Files:**
- Create: `web/js/ar-webxr.js`; modify `web/js/fusion.js`, `web/index.html` (AR button picks WebXR when `navigator.xr.isSessionSupported('immersive-ar')`, else basic AR)
- Test: extend `web/js/test/fusion.test.mjs`

**Interfaces:**
- Produces:
  - `fusion.solveRigid2D(pairs: {a: {x, y}, b: {x, y}, w: number}[]) -> {theta, tx, ty}` — weighted 2D Procrustes mapping a → b (rotation + translation, no scale).
  - `class XrGpsFusion { constructor({windowS=120, compassWeightM=10}); addXrPose(t, {x, z, yawDeg}); addGps({e, n, accuracyM, t}); addHeading(deg, t); setManualOffset(...); transform() -> {theta, tx, ty, confidence} }` — pairs = (XR horizontal position at the GPS timestamp, GPS ENU), weights 1/accuracy²; when the XR path spans < `compassWeightM` metres, θ comes from compass − XR yaw (circular mean); beyond, from Procrustes blended with the compass prior; output smoothed (translation α = 0.1, rotation α = 0.05 per update) so the overlay never jumps more than 0.3 m / 1° per GPS fix; confidence = f(path span, residual RMS).
  - `ar-webxr.js`: `startWebXrAr(root, results, siteId)` — three.js `WebGLRenderer({alpha: true})` with `xr.enabled`; `navigator.xr.requestSession('immersive-ar', {requiredFeatures: ['local-floor'], optionalFeatures: ['hit-test', 'dom-overlay'], domOverlay: {root: hudRoot}})`; each frame sets the overlay group's transform to the inverse of the fusion transform (ENU → XR) and its y to the floor (hit-test median when available); HUD/minimap/guidance shared with Task 10; same Align panel (manual offset).
- [ ] **Step 1: Failing tests:** `solveRigid2D` recovers θ = 37°, t = (12, −5) from 20 noiseless pairs (±1e-6) and from noisy pairs σ = 3 m over a 40 m path (θ within 5°); `XrGpsFusion` with a short path (< 10 m) uses the compass: θ within 2° of (compass − yaw); simulated walk of 80 m with GPS σ = 3 m → overlay position error < 1.5 m and max per-update jump ≤ 0.3 m.
- [ ] **Step 2–4:** fail → implement → `npm test` PASS.
- [ ] **Step 5: Manual check** on an ARCore Android phone if available (otherwise Chrome WebXR emulator extension); note results in `docs/testing.md`.
- [ ] **Step 6:** Commit `task4: Android WebXR AR with XR-GPS fusion`.

### Task 12: Documentation, licences, demo, static hosting

**Files:**
- Create: `README.md`, `LICENSE` (MIT for code + CC BY-SA 4.0 notice for docs/results/data), `AI_USE.md`, `demo/README.md` (video links placeholders, demo script click-by-click + talking points), `demo/user-test.md` (non-expert protocol), `docs/methods.md` (L0–L3 methods with figures from `results/`), `docs/formats.md` (`manifest.json`, `hotspots.geojson` schema), repo-root `.github/workflows/task4-pages.yml` (builds a site from `task4/web` + `task4/results` → GitHub Pages; inactive until Pages is enabled); modify repo-root `README.md` with a pointer to `task4/`.
- [ ] **Step 1:** Write the docs. README sections: what it is, quick start (`uv venv`/`pip install -r requirements.txt`; `python -m hotspots run --config config.yaml`; `python -m hotspots serve --config config.yaml`; open the QR URL, accept the certificate), running on a new dataset (`--input path/to/Dataset.zip --out results_new` then `serve --results results_new`, or zip the results folder and open it in the hosted viewer), Google key setup (`.env`), using the app (simulator keys, AR on Android/iOS, align panel), relocation config, methods summary linking `docs/methods.md`, results table, licences, credits (three.js, Cesium, ČÚZK, OSM, Google, dataset licence).
- [ ] **Step 2:** `AI_USE.md`: tools (Claude Code, model Claude Opus 5.5), what for (design discussion, code, tests, docs), how (human-reviewed, decisions by the team), per ČVUT framework.
- [ ] **Step 3:** Verify every README command copy-pasted in a fresh shell works (done fully in Task 13).
- [ ] **Step 4:** Commit `task4: README, licences, AI use, demo script, Pages workflow`.

### Task 13: Tabletop recording and clean-checkout verification

**Files:**
- Create: `scripts/record_tabletop.py` (Playwright not in requirements — dev-only `requirements-dev.txt` with `playwright==<resolved>`), `results/tabletop.mp4`; `docs/testing.md` (update)
- [ ] **Step 1:** Try recording: Playwright Chromium (headed if headless WebGL fails) opens the simulator in tabletop mode (`?mode=sim&view=tabletop&orbit=1`), records 20 s video, convert to mp4 ≤ 10 MB with ffmpeg if available. If it fails, list it for the user in `demo/README.md` with exact steps.
- [ ] **Step 2: Clean checkout:** `git clone` the branch into the scratchpad, follow README verbatim on the provided dataset and on `results_ntk` via `--input`; also make a modified dataset (remove one hotspot by replacing its spectra with cold spectra) and run → no crash, hotspot gone. Fix any README gaps.
- [ ] **Step 3:** Full test run: `pytest -q` and `npm test` → all pass.
- [ ] **Step 4:** Commit `task4: tabletop recording and clean-checkout verification`; write the list of what's left / fragile into `demo/README.md`.
