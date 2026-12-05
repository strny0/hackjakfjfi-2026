# Dejvice Dataset Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new synthetic survey in Dejvice whose three hotspot peaks sit exactly on three user-given points, built from the Letná survey's three hotspots (same nuclides, same strengths).

**Architecture:** No new code path: the existing generator (`python -m hotspots synth`, `hotspots/synth.py`) places sources at metre offsets (EPSG:3045 east/north) from a centre and reuses the Letná background and nuclide templates. A new `config.dejvice.yaml` sets the centre to the centroid of the three points and one source per Letná hotspot; `run` on it yields `results_dejvice/`. A test pins the config's source positions to the three points.

**Tech Stack:** Python 3.12 (task4/.venv), pyproj via `hotspots.geo`, pytest.

**Spec:** the user's request in this session (2026-12-05): *"create a new dataset, move it from Letná to Dejvice at those points: 1. 50°06'13.6"N 14°23'21.1"E, 2. 50.1038882, 14.3889575, 3. 50.103978, 14.389207 — I don't care which one you move where … find the peak of the three circles and those are the points where it'll be put."*

## Global Constraints

- Target points (WGS 84): P1 = 50.1037778 N, 14.3891944 E (= 50°06'13.6"N 14°23'21.1"E); P2 = 50.1038882 N, 14.3889575 E; P3 = 50.1039780 N, 14.3892070 E.
- Assignment of Letná peaks (raw-max cells from `results/hotspots.geojson`) to points — the best rigid-fit pairing, user doesn't care: Cs-137 #3 (E 458164.028, N 5549513.632) → P1; Co-60 #1 (E 458178.028, N 5549533.632) → P2; Cs-137 #2 (E 458189.028, N 5549511.632) → P3.
- Strengths: each source's `peak_cps` = that hotspot's `net_cps` in `results/hotspots.geojson`; after generation the Dejvice peak H\*(10) of each hotspot must be within ±15 % of the Letná raw peak (49.59 / 9.94 / 9.50 µSv/h); if not, scale that source's `peak_cps` and regenerate (record the factor in the config comment).
- Centre = centroid of P1..P3 in EPSG:3045; source offsets = EPSG:3045 (E, N) of the point minus the centre, so placement is exact (no grid-vs-true-north error).
- Same grid size/spacing and statistics as Letná (generator default); counts keep the ×6 quantum.
- Generated data under `task4/data/dejvice/` and results under `task4/results_dejvice/` (both gitignored); `config.dejvice.yaml` committed.
- Commit messages end with a blank line then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A source on a grid-cell boundary → its peak cell must still be within 1 m of the point (test in Task 1, Step 6 check).
2. Two sources 20 m apart overlap in their 1 µSv/h zones → `run` must still report three separate hotspots (Task 1, Step 6).
3. The Co-60 hotspot's dose/spectrum anomaly flag (colleague's feature) → still produced on the Dejvice run (Task 1, Step 6).
4. Re-running `synth` with the same seed → identical CSV (deterministic) (Task 1, Step 2 test).
5. Serving `results_dejvice` → app opens at the original (= Dejvice) site with the three hotspots on the three points (Task 1, Step 7).

---

### Task 1: `config.dejvice.yaml`, generation and verification

**Files:**
- Create: `config.dejvice.yaml` (modelled on `config.ntk.yaml`: `name: dejvice`, `input: data/dejvice/Dataset_dejvice.zip`, `out_dir: results_dejvice`, `isoline_interpolation: log`, `default_site: original`, `sites: {original: {}}`, `synth:` with `source_input: ../assignments/4/Dataset.zip`, `source_name: hackathon`, `out_dir: data/dejvice`, `center_lat`/`center_lon` = WGS 84 of the EPSG:3045 centroid, `seed: 0`, three `sources` as in Global Constraints with a comment naming the Letná hotspot and target point each)
- Test: `tests/test_synth.py` (append)
- Modify: `README.md` (one short subsection next to the NTK synthetic dataset: purpose, the three points, commands)

**Interfaces:**
- Consumes: `hotspots.config.load_config`, `hotspots.geo.from_wgs84(lon, lat) -> (e, n)`, existing `synth` CLI.

- [ ] **Step 1: Write failing tests** appended to `tests/test_synth.py`:
  - `test_dejvice_sources_on_target_points`: load `config.dejvice.yaml` (path relative to the tests dir's parent); centre `(cx, cy) = from_wgs84(cfg.synth["center_lon"], cfg.synth["center_lat"])`; for each source `(cx + east_m, cy + north_m)` equals `from_wgs84` of its target point within 0.05 m, mapping Cs-137 (first Cs source) → P1, Co-60 → P2, Cs-137 (second) → P3; `peak_cps` of each equals the matching `net_cps` in `results/hotspots.geojson` within 1 % (or the documented scale factor).
  - `test_dejvice_synth_deterministic`: two `synth.generate` runs on the tiny fixture survey with the dejvice centre and sources and `seed=0` produce byte-identical CSVs.
- [ ] **Step 2:** `.venv/bin/python -m pytest -q tests/test_synth.py` → the dejvice tests FAIL (config file missing).
- [ ] **Step 3:** Write `config.dejvice.yaml` with values computed (one-off script in the scratchpad, not committed) from the Global Constraints.
- [ ] **Step 4:** `.venv/bin/python -m pytest -q tests/test_synth.py` → PASS.
- [ ] **Step 5:** `.venv/bin/python -m hotspots synth --config config.dejvice.yaml && .venv/bin/python -m hotspots run --config config.dejvice.yaml` → completes.
- [ ] **Step 6: Verify** from `results_dejvice/hotspots.geojson`: exactly 3 hotspots; each within 1 m of its target point (compare `e`, `n` to `from_wgs84` of the point); peak H\*(10) within ±15 % of 49.59 / 9.94 / 9.50 µSv/h (else scale `peak_cps`, regenerate, update the config comment and the test's factor); Co-60 and Cs-137 present, Co-57 and Ir-192 absent in `results_dejvice/nuclides.json`; note whether the Co-60 anomaly flag appears (the synthetic Co-60 spectrum is consistent with its dose, so the flag may legitimately vanish — report it, don't force it).
- [ ] **Step 7:** `serve --config config.dejvice.yaml --results results_dejvice --http --port 8794`, headless-Chrome screenshot of `/web/?mode=sim&site=original&view=tabletop` → hotspots on the three points; save as `docs/img/sim-dejvice.png`.
- [ ] **Step 8:** Full `.venv/bin/python -m pytest -q tests` and `npm test` PASS; README subsection added.
- [ ] **Step 9:** Commit `task4: Dejvice synthetic dataset with the Letná hotspot peaks on three given points` (`config.dejvice.yaml`, `tests/test_synth.py`, `README.md`, `docs/img/sim-dejvice.png`).
