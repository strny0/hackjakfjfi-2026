# Logarithmic Isoline Interpolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Draw the H\*(10) isolines with logarithmic interpolation between neighbouring grid points (crossings placed linearly in log10 of the dose), keep the linear version for comparison, and show both in the app.

**Architecture:** Marching squares on log10(H\*(10)) at level log10(L) is exactly "logarithmic interpolation along each cell edge, crossings joined by straight segments, no smoothing". `contour_polygons` gets an `interpolation` argument; `run_l1` writes the configured method to the graded `isolines_total.geojson` and the other method to a comparison file; `isolines.md` compares the two (areas, IoU against the organisers' `Complete_dose_map.tif` when present); the manifest gets a second, initially hidden line layer, which the existing app renders without web changes.

**Tech Stack:** Python 3.12, numpy, scikit-image `find_contours`, shapely, pytest (task4/.venv).

**Spec:** the user's request in this session (2026-12-05): *"a different contour, that gets interpolated (if one grid point is at 0.5 µSv/h and the next at 1.5 µSv/h, the 1 µSv/h line sits between them) … the contour shall just connect those points, rough is fine, no smoothing … make the interpolation logarithmic."* Context: task4/docs/specs/2026-12-04-hotspots-ar-design.md, assignments/4/ASSIGNMENT.md (Level 1: `results/isolines_total.geojson`, polygons, property `level_uSv_h`; jury scores IoU against ground truth and the justification).

## Global Constraints

- Log crossing between values v0 and v1 for level L: t = (log10 L − log10 v0) / (log10 v1 − log10 v0). Example from the user: v0 = 0.5, v1 = 1.5, L = 1 → t = ln 2 / ln 3 = 0.6309 (linear gives 0.5).
- No smoothing, no resampling: contours on the measured grid only; segments straight between crossings.
- New config key `isoline_interpolation: "log" | "linear"`, default `"log"` (user's choice). Any other value → `ValueError` from `load_config` naming the allowed values.
- `results/isolines_total.geojson` = configured method (graded file; property `level_uSv_h` unchanged); every feature also gets `"interpolation": "log"|"linear"`.
- Comparison file: `results/isolines_linear.geojson` when the method is `log`, `results/isolines_log.geojson` when it is `linear`. Same schema.
- The off-limits polygon, off-limits band and hotspot logic use the configured method's polygons (unchanged code path, just the method passed through).
- Non-positive or NaN H\*(10) must not crash the log path: values ≤ 0 are clamped to 1e-6 µSv/h before log10; NaN keeps the existing below-level handling (`_LOW` padding).
- Commit messages end with a blank line then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Run from `task4/`: `.venv/bin/python -m pytest -q tests`, `npm test`.

## Review Focus

1. H\*(10) cells that are 0 or negative (hidden dataset quirks) → log path still produces valid polygons, no warnings/NaN geometry (test in Task 1).
2. A grid value exactly equal to the level → same reached/not-reached result for log and linear (test in Task 1).
3. `isoline_interpolation: Log` / typo → clear config error, not a silent default (test in Task 2).
4. Off-limits polygon follows the configured method (test in Task 2).
5. App loads both line layers from the manifest; old manifests without the new layer still load (test in Task 2, manifest check).

---

### Task 1: Logarithmic contouring in `contour_polygons`

**Files:**
- Modify: `hotspots/l1_isolines.py` (`contour_polygons`, around line 140)
- Test: `tests/test_l1.py`

**Interfaces:**
- Produces: `contour_polygons(arr: np.ndarray, grid: Grid, level: float, interpolation: str = "linear") -> MultiPolygon` (arr in µSv/h; `"log"` contours `log10(max(arr, 1e-6))` at `log10(level)`); `crossing_fraction(v0: float, v1: float, level: float, interpolation: str) -> float` (pure helper documenting the rule, used by tests and isolines.md).

- [ ] **Step 1: Write failing tests** in `tests/test_l1.py`:
  - `test_crossing_fraction_user_example`: `crossing_fraction(0.5, 1.5, 1.0, "linear") == pytest.approx(0.5)`; `crossing_fraction(0.5, 1.5, 1.0, "log") == pytest.approx(math.log(2) / math.log(3))` (0.6309).
  - `test_log_contour_on_ramp`: grid spacing 1 m, 5 rows × 2 columns, column 0 = 0.5, column 1 = 1.5 µSv/h (west→east), level 1 → the polygon's west edge (min x of the part inside the ramp) lies at x0 + 0.6309 m ± 0.01 for `"log"` and x0 + 0.5 m ± 0.01 for `"linear"`.
  - `test_log_contour_nonpositive_values`: same ramp with one cell set to 0 and one to −1 → `"log"` result `is_valid`, area > 0, no warnings (pytest runs with filterwarnings=error).
  - `test_level_equal_to_grid_value`: array containing exactly 10.0 µSv/h at one cell, level 10 → `not contour_polygons(a, g, 10, "log").is_empty == not contour_polygons(a, g, 10, "linear").is_empty`.
- [ ] **Step 2:** `.venv/bin/python -m pytest -q tests/test_l1.py` → the new tests FAIL (unexpected keyword / missing function).
- [ ] **Step 3: Implement.** In `contour_polygons`, when `interpolation == "log"`: `a = np.log10(np.clip(arr, 1e-6, None))` for finite cells (NaN stays NaN → `_LOW`), `level = np.log10(level)`; everything after `find_contours` unchanged. `"linear"` path byte-identical to today. Unknown value → `ValueError`.
- [ ] **Step 4:** `.venv/bin/python -m pytest -q tests/test_l1.py` → PASS.
- [ ] **Step 5:** Commit `task4: logarithmic interpolation option for isoline contouring`.

### Task 2: Config, outputs, report and app layer

**Files:**
- Modify: `hotspots/config.py` (new field + validation), `config.yaml`, `config.ntk.yaml` (explicit `isoline_interpolation: log` with a one-line comment), `hotspots/l1_isolines.py` (`run_l1`), `hotspots/export_app.py` (manifest layers, ~line 235), `README.md` (L1 method + outputs table), `docs/methods.md` (L1 section), `docs/formats.md` (new property/file)
- Regenerate + commit: `results/` (via `run`)
- Test: `tests/test_l1.py`, `tests/test_config.py`, `tests/test_pipeline.py`

**Interfaces:**
- Consumes: `contour_polygons(..., interpolation=...)`, `crossing_fraction` from Task 1.
- Produces: `Config.isoline_interpolation: str = "log"`; `run_l1` returns its existing dict plus `"interpolation": str` and `"comparison_file": str`; manifest layer `{"id": "isolines-<other>", "title": "Isolines (<other> interp.)", "kind": "lines", "file": "isolines_<other>.geojson", "property": "level_uSv_h", "colors": <same as isolines>, "visible": false}` placed right after the `isolines` layer; the main `isolines` layer title becomes `"Isolines (<method> interp.)"`.

- [ ] **Step 1: Write failing tests:**
  - `test_config.py::test_isoline_interpolation_default_and_validation`: default `"log"`; `"linear"` accepted; `"Log"` and `"cubic"` → `ValueError` whose message contains `"log"` and `"linear"`.
  - `test_l1.py::test_run_l1_writes_both_methods`: on the ramp fixture survey, `run_l1` with default config writes `isolines_total.geojson` whose features all have `interpolation == "log"` and `isolines_linear.geojson` with `interpolation == "linear"`; with `isoline_interpolation="linear"` the roles swap (`isolines_log.geojson`).
  - `test_l1.py::test_off_limits_polygon_follows_method`: with `off_limits_uSv_h` equal to a level, the off-limits polygon used for the band equals the configured method's polygon (compare areas to `contour_polygons(..., interpolation=cfg.isoline_interpolation)` ± 1e-6).
  - `test_l1.py::test_isolines_md_compares_methods`: `isolines.md` contains a section "Interpolation" stating the rule with the 0.5 / 1.5 → 63 % example and a table of area per level for log vs linear (and IoU vs the organisers' TIF when the input has one — assert the IoU columns appear in the real-data pipeline test only).
  - `test_pipeline.py`: manifest contains the `isolines-linear` layer with `visible: false` whose file exists; every manifest `file` exists (existing assertion keeps covering old layers).
- [ ] **Step 2:** `.venv/bin/python -m pytest -q tests/test_config.py tests/test_l1.py tests/test_pipeline.py` → new tests FAIL.
- [ ] **Step 3: Implement** config field + validation; `run_l1` computes per level `pr_main` (configured method) and `pr_other`, writes both files, keeps `reached/not_reached`, rows, off-limits and band on `pr_main`; `isolines.md` gets the "Interpolation" section (rule, `crossing_fraction(0.5, 1.5, 1, "log")` example, per-level area table log vs linear, IoU of each vs `Complete_dose_map.tif` reusing the existing TIF-IoU helper if present, and a sentence on why log: dose falls off roughly exponentially/∝1/r² so neighbouring values are better interpolated in log space); `export_app` layer as specified; docs updated.
- [ ] **Step 4:** Tests PASS; full `.venv/bin/python -m pytest -q tests` and `npm test` PASS.
- [ ] **Step 5:** `.venv/bin/python -m hotspots run --config config.yaml`; check `nuclides.json` and `hotspots.geojson` unchanged vs HEAD (`git diff --stat results/`), isoline areas changed only slightly; open the simulator (`serve --config config.yaml --http --port 8793`, `/web/?mode=sim&site=original&view=tabletop`) and confirm both line layers toggle. Report the per-level areas and IoUs.
- [ ] **Step 6:** Commit `task4: log-interpolated isolines as default, linear kept for comparison` (code, configs, docs, results).
