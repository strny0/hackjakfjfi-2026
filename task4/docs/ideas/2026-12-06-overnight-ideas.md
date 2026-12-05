# Overnight ideas: score gaps, idea pile, morning shortlist

Written 2026-12-05 ~04:00 (branch `jakub-t4-ar`, HEAD `2a21a54`). Read-only audit. Nothing else was changed.

> **Deadline check.** `INFO.md` says the project deadline is **Sat 5 Dec 23:59** (push to `main`). The technical review is Sunday, and the finals are Monday (5 min talk + 5 min Q&A). This "morning" is Saturday morning, so every score-gap fix must be on `main` by 23:59 tonight. Demo-only features can still be built for Monday if the rules allow post-deadline changes (open question, see the end).
>
> `docs/field-test.md` says "Saturday 2026-12-06". Saturday is the **5th**. Fix the date so nobody plans around the wrong day.

---

## 1. Score gap audit

Evidence was checked on disk, in `git ls-tree main`, and against the live site (`/web/` gives 200, `/results/manifest.json` is served, `/api/logs` gives 401 without a token).

| Row (pts) | What we have | Missing / weak | Pts at risk | Fix effort |
|---|---|---|---|---|
| **Submission itself (all 100)** | 113 commits on `jakub-t4-ar` | **`main` has no `task4/` at all.** The jury clones `main`. | **100** | 0.3 h (merge + push + verify a clean clone) |
| L0 rough (5) | `results/rough.png` (contextily basemap, falls back to no basemap offline) | It is a plot, not a "screenshot on a web map". Probably fine. Check the basemap really rendered in the committed PNG. | 0–1 | 0.1 h |
| L1 isolines (10) | `isolines_total.geojson` from the raw grid, `level_uSv_h`, `isolines.md` with a smoothing justification and the levels not reached | Nothing major. The justification lives in `results/isolines.md`, not in the README (the jury "follows the README"). | 0–1 | in the README pass |
| L2 nuclides (10) | `nuclides.md` (thorough), `summary_spectrum.png`, `nuclides.json` | **The committed results are stale.** They come from `b7760f3` (12-04 20:23); L2 code changed through 03:28 today. The new code writes `maps/*_err.tif`, which `results/maps` lacks (0 err files), and the σ values differ (87.6σ committed vs 254σ in `docs/status/variants-run.md`). A jury re-run will not reproduce the committed numbers. | 1–2 | 0.3 h: re-run with `.venv/Scripts/python -m hotspots run`, commit |
| L3 unmix (15) | Per-nuclide `*_cps.tif/.geojson/.png`, side-band continuum, stripping | `Co-57_cps.geojson` is an empty FeatureCollection, which is fine while Co-57 is absent. On the hidden set, a false "absent" would also blank the map. Make sure absent nuclides still get their raster plus a note. | 0–3 (hidden-set dependent) | 0.5 h |
| L4 tabletop (5) | Simulator tabletop orbit (`T` key, auto-orbit) plus Cesium 3D (Google tiles or ČÚZK ortho) | **`results/tabletop.mp4` does not exist.** | **3–5** | 1 h |
| L5 on site (25) | WebXR + GPS/compass fusion, layered calibration, HD dose, dig pits, `ar-basic` for iPad, guidance, session logs | **No `demo/` and no video yet** (field test planned for today). The criterion "stable while walking" needs evidence: video, plus an anchoring-error number from the logs. | **8–15** (unrecorded = unjudgeable) | 4–6 h incl. field day |
| Open source (5) | Root `LICENSE` is MIT ("Chi tau upsilon"). `.gitignore` covers `.env`, `.certs`, `logs/`, `data/`, splats. REALMAP licence documented. | **No CC BY-SA 4.0 file for docs/results.** No credits for three.js / Cesium / JSZip / Google 3D tiles / ČÚZK ortho. | **2–3** | 0.3 h |
| Rules (gate) | Root `AI_USE.md` | **Still the template text.** The brief requires exactly which tools were used, for what and how (ČVUT framework). | 1–5 (rules breach) | 0.5 h |
| Documentation (10) | Good internal docs (`dev-loop.md`, `field-test.md`, `REALMAP.md`, spec, plans), `docs/report/task4.typ` | **No `task4/README.md`. Root `README.md` is the empty template.** "We follow your README and nothing else" means that today a stranger cannot install or run it. Methods per level with figures are missing from the README. | **7–9** | 2–3 h |
| Re-runability (15) | `python -m hotspots run --config config.yaml [--input X --out Y]` works on zip/dir/CSV. Grid spacing comes from the data. 7/7 synthetic variants pass. The viewer loads results at runtime (`?results=`, **Open zip**, `serve --results`). | (a) Pins (`numpy==2.5.5`, `pandas==3.1.2`, …) are tested only on Python 3.14 on Windows. `requires-python >=3.12` is unverified on a clean Linux box. (b) `config.yaml` has **no `nuclides:` list** (defaults hide in `config.py`), but the brief says "windows of the nuclides listed in the config". (c) "Load the new results in the AR viewer" is undocumented. A jury on another LAN needs either the self-signed HTTPS flow or the public site's Open zip. (d) There is no single "zip my results" step. | **4–8** | 2 h |

### Ranked by points per hour

| Rank | Fix | Pts at risk | Hours | Pts/h |
|---|---|---|---|---|
| 1 | Merge `task4/` to `main`, then verify with `git clone` into a temp dir | 100 (gate) | 0.3 | ∞ |
| 2 | LICENSE split (MIT code + CC BY-SA 4.0 docs/results) + third-party credits | 2–3 | 0.3 | ~8 |
| 3 | Fill `AI_USE.md` | 1–5 | 0.5 | ~6 |
| 4 | Re-run the pipeline, commit fresh results; explicit `nuclides:` in `config.yaml` | 2–4 | 0.4 | ~7 |
| 5 | `task4/README.md` stranger-proof + root README pointer | 7–9 (+ re-run row) | 2.5 | ~3.5 |
| 6 | `results/tabletop.mp4` from the simulator tabletop / Cesium view | 3–5 | 1 | ~4 |
| 7 | Clean-container install test (Docker `python:3.12-slim`), fix pins | 0–15 (tail risk) | 1 | high expected value |
| 8 | "New results → AR" path: `hotspots pack` → `results.zip` → Open zip on the public site | 2–3 | 1 | ~2.5 |
| 9 | L5 field video + `demo/README.md` + anchoring-error figure from logs | 8–15 | 5 | ~2.5 |
| 10 | Jupyter notebook that drives the pipeline modules ("highly recommended") | 0–2 | 2 | ~1 |

### README stranger-test gaps (the jury reads only this)
- Prerequisites: Python version (3.12+? tested on 3.14) and whether the OS matters (`rasterio` wheels). Node is *not* needed (say so).
- `cd task4`, `python -m venv .venv`, `pip install -r requirements.txt`, `pip install -e .` (or say the package runs from `task4/`). The repo memory warns against `uv run`, so give pip commands only.
- One command for the provided data, one for the hidden data: `python -m hotspots run --config config.yaml --input /path/to/Dataset2.zip --out results_hidden`.
- List the outputs and their formats (rough.png, isolines_total.geojson `level_uSv_h`, nuclides.md, maps/*), with the CRS stated: GeoTIFF in EPSG:3045, GeoJSON in WGS 84 per RFC 7946.
- Viewer, three ways: (1) `python -m hotspots serve --results results_hidden`, scan the QR, accept the self-signed cert; (2) zip `results_hidden/` and use **Open zip** at https://kam-bagr.jastr.dev/web/; (3) `?results=<url>`.
- Relocation: the `sites:` block, "Here (my location)", the rotation, and the no-scaling statement.
- Manual override: `force:` for InterSpec verdicts.
- Methods per level, each with one figure (reuse `results/*.png`, `docs/img/*`, `docs/report/task4.typ`).
- Known limits: iOS has no WebXR, so it falls back to `ar-basic`; compass interference; GPS ±3–5 m.
- Licences, credits, the AI_USE link.

---

## 2. Idea pile (52 ideas)

Legend. Effort: S ≤ 2 h, M 2–6 h, L > 6 h. Row: L1/L2/L3/L4/L5/OS/Doc/Rerun or "wow" (demo-day only).
Physics ground truth: NaI 2"×2" at h = 1.05 m, 1 m grid, 180 s spectra, 3 keV/ch. These are simulated data, so any "depth" or "activity" output must carry an uncertainty and an "equivalent point source" caveat.

### 2.1 Developer representative ("what does this cost me, and when can I build?")

| # | Pitch | Why it wows / others won't have | Eff | Row | Risks |
|---|---|---|---|---|---|
| D1 | **Remediation volume and truckloads.** Area above a cleanup level × estimated depth (from P1) → m³ of soil, number of trucks, a range in €. | Turns a dose map into a budget line. Nobody else converts to m³. | S | wow / Doc | Cleanup level in Bq/g needs a calibration we lack. Use a dose-rate proxy and label it "indicative". |
| D2 | **"When can we build here?" decay projection.** A time slider: now, +1 y, +5 y, +30 y. The per-nuclide dose share decays with T½ (Co-60 5.27 y, Cs-137 30.1 y, Ir-192 73.8 d, Co-57 272 d). | At +5 y the Co-60 hotspot is ~0.52× (49.6 → ~26 µSv/h) and Cs-137 ~0.89×. The punchline is "Co-60 waits itself out, Cs-137 must be dug". | M | wow / L3 story | Needs a dose split per nuclide: NNLS of (H10 − bkg) on the net-cps maps gives µSv/h per cps per nuclide. Show residuals. |
| D3 | **Building footprint what-if.** Drop the planned building (GeoJSON or a drawn rectangle) and get the max/mean dose inside the footprint plus the dig volume under it. | Speaks the developer's language. | M | wow | Scope creep into a CAD tool. Keep it to rectangles. |
| D4 | **Cadastral parcel overlay.** ČÚZK WMS parcels. Show which parcels are affected and their % area above 1 µSv/h. | Legal and ownership relevance, Czech open data. | S | wow / L4 | WMS CORS or availability. Cache tiles. |
| D5 | **One-page executive PDF** from the pipeline: map, 3 hotspots, nuclides, area/volume, decay curve. | A takeaway handout for the jury. | S | Doc | Typst/matplotlib only, no new deps. |
| D6 | **Before/after remediation swipe** in AR: a slider erases the dug pits from the dose field (modelled). | Visual "money shot". | M | wow | The model is crude. Label it "simulated". |

### 2.2 Construction foreman / excavator operator ("where do I dig, and how long can I stay?")

| # | Pitch | Why it wows / others won't have | Eff | Row | Risks |
|---|---|---|---|---|---|
| F1 | **AR stake-out mode.** The AR shows numbered pegs along the off-limits isoline (+1 m buffer). The crew sprays paint or hammers stakes, so the AR result becomes physical. | Solves "AR is gone when the phone is in the pocket". A real field workflow. | S | L5 usability | Peg spacing; GPS error under 1 m is not achievable. Show the anchoring σ next to the pegs. |
| F2 | **Voice guidance.** "Hotspot 1, cobalt-60, 12 metres ahead, slightly left." `speechSynthesis`, triggered by `guidance.js`. | Hands-free with gloves; nobody else talks. | S | L5 usability | Noisy site. Duplicate with haptics. Czech/English voice availability. |
| F3 | **Stay-time readout.** The HUD shows "time to 100 µSv here" and "time to 1 mSv (public annual limit)". At 49.6 µSv/h, 1 mSv = 20 h; at 10 µSv/h, 100 h. | Turns µSv/h into minutes, which operators understand. | S | L5 usability | Must say "H*(10) at 1.05 m; cab height and shielding differ". |
| F4 | **Accumulated-dose budget along a planned route/shift.** Draw a route or task list (dwell times at pits) and integrate H*(10) along the path at walking speed plus the dwell. | A planning tool, not just a viewer. | M | wow / L5 | Assumptions (speed, cab factor) must be visible and editable. |
| F5 | **Safe-path routing.** A* on the 1 m grid, cost = dose (∫H dt), off-limits polygons are walls. AR arrows follow the path to the target pit. | Visible intelligence; uses existing `insideOffLimits`. | M | L5 / wow | The "safe" label must not imply zero dose. Grid edges / site boundary. |
| F6 | **Excavation-depth guidance.** The dig pit shows the estimated burial depth (P1) as a depth gauge ("dig 0.6 ± 0.3 m"). | `overlay-math.js` `pitSpec` already consumes `depth_m`. Only the pipeline side is missing. | S (after P1) | L5 / L3 | Overconfidence. Show the CI, and "re-measure at 30 cm". |
| F7 | **Cab-mount mode.** Landscape layout, huge type, high-contrast sunlight theme, glove-sized buttons, screen-awake lock. | Usability for the real user persona. | S | L5 usability | Wake Lock API support (Chrome yes; iOS 16.4+ yes). |
| F8 | **Geofence alarm.** Vibration + tone + red flash when the phone crosses an off-limits isoline without a "permit" flag. | Safety by design. | S | L5 | False alarms from GPS jitter. Hysteresis of 2 m. |
| F9 | **Bucket-position dose.** Tap where the bucket is (AR hit-test) and get dose and nuclide at that spot, plus "this load → container B (Co-60)". | Waste segregation at the source. | M | wow | Hit-test precision on bare soil. |
| F10 | **Offline-first site pack.** The service worker pre-caches results + libs + basemap tiles, with a "ready offline" badge. | Brownfields have bad LTE. | S | L5 / Rerun | CDN libs: vendor them or cache them. Cache-busting when results change. |

### 2.3 Safety inspector ("prove it's safe, show me what you don't know")

| # | Pitch | Why it wows / others won't have | Eff | Row | Risks |
|---|---|---|---|---|---|
| S1 | **"Not proven clean" layer.** A per-nuclide MDA/significance map (net cps < 3σ shows hatched). The inspector sees where absence is unproven, not just where presence is. | Honest-uncertainty AR is rare. Uses the new `*_err.tif`. | S | L3 / L5 | Hatching readability on the ground. |
| S2 | **Zoning auto-classification.** Controlled / supervised / free zones from configurable thresholds, exported as GeoJSON + signage positions (corners, entries). | A regulatory artefact the inspector can file. | S | L1 / wow | Thresholds are jurisdiction-specific. Keep them config-only, no legal claims. |
| S3 | **Barrier-tape line in AR.** A 3D "tape" at the zone boundary, 1 m high, offset by the GPS σ outward (conservative). | Conservative by uncertainty, which is physically honest. | S | L5 | The user said no 3D fences. Make it opt-in. |
| S4 | **Residual map.** H10 measured − H10 predicted from (natural bkg + Σ k_i·cps_i). Hot residuals mean an unexplained source (missed nuclide, β, shielding). | A self-check on L2: "did we miss something?" | M | L2 / L3 | Natural K/U/Th variation in soil also shows up. Explain it. |
| S5 | **Geo-tagged evidence photos.** Snap in AR and log position + dose + heading into the session log/report. | An audit trail. | S | wow | Privacy (faces). Local only. |
| S6 | **Inspection report PDF** with a signature slot, a hash of the results, the pipeline version and the config. | Traceability; re-runability shown as a feature. | S | Doc / Rerun | — |
| S7 | **Re-survey verification.** Import a post-remediation CSV of the same format, diff it against the original, show "cleared / not cleared" per pit. | Closes the loop; same pipeline, new data. | M | Rerun / wow | Grid alignment between surveys (use EPSG:3045 snapping). |
| S8 | **Anchoring-error badge.** AR shows the live position σ (from `calib.js` `positionSigmaAt`) as a ring, so the inspector knows how far to trust a boundary. | Few teams quantify their own AR error. | S | L5 | A busy HUD. |

### 2.4 Survey physicist ("show me the spectra, convince me")

| # | Pitch | Why it wows / others won't have | Eff | Row | Risks |
|---|---|---|---|---|---|
| P1 | **Burial depth from the profile shape.** Fit the per-nuclide net-cps lateral profile with A·exp(−μ_soil·d·R/z)/R², R = √(r²+z²), z = 1.05 + d. A bare point source gives FWHM ≈ 2z ≥ 2.1 m; soil narrows it further. Emit `depth_m ± σ` into `hotspots.geojson`. | Real physics from data everyone has. The web pits already consume `depth_m`. The Cs-137 radius (~5.3 m) vs Co-60 (~2.3 m) already hints "spill vs point source". | M | L3 / L5 | Point-at-depth vs extended-surface is degenerate. Report "equivalent point-source depth (upper bound)" with a fit χ². A 1 m grid gives only 2–3 samples across a shallow source. |
| P2 | **Peak-to-valley depth cross-check.** Photopeak / (forward-scatter valley just below the peak) drops with depth (soil scatter). Compare the hotspot spectrum ratio with the background. | An independent second method; physicists love two methods agreeing. | M | L2 / L3 | Needs counts. Co-60 has a weak signal. Works best for Cs-137. |
| P3 | **Line-ratio depth (Ir-192 316/468, Co-57 122/136).** Differential attenuation, if those nuclides appear in the hidden set. | Generalises beyond this dataset. | S | L3 | Only for multi-line nuclides with a large ΔE. Co-60 1173/1332 is too close. |
| P4 | **Tap a point → spectrum in AR.** A floating panel with the local spectrum (sum of the 3×3 neighbourhood) vs the cold mean, candidate lines labelled, net cps ± σ. | "Show me the evidence" at the exact spot. | M | L2 / L5 | Data size: 10201 × 1024 counts. Ship per-hotspot mean spectra + a 256-channel rebinned uint16/32 grid (~5–10 MB gzip), or lazy-load per-tile. |
| P5 | **N42 / CHN export of the hot/cold/difference spectra** for InterSpec (which the brief recommends). | Interop with the jury's own tool; a cheap credibility win. | S | L2 / Doc | Getting the N42 schema right. Test opening it in InterSpec. |
| P6 | **Sub-grid source localisation + activity estimate.** Fit point-source positions (x, y, d, A) to the net-cps maps; report location ± σ and a relative activity. | Hotspot position better than 1 m feeds the IoU/position scoring. | M | L3 | Absolute activity needs efficiency calibration (unknown). Report cps-equivalent only. |
| P7 | **Natural background maps (K-40, U, Th windows).** Geology/fill-material layer; explains the residuals of S4. | Shows understanding of the "cold" side. | S | L2 / wow | Adds layers. Keep them in an "Advanced" group. |
| P8 | **Count-quantum / Poisson-aware smoothing.** Empirical-Bayes or Anscombe-transform smoothing of net cps; compare hot-spot max preservation vs Gaussian. | Answers the brief's "think about the cost" of smoothing explicitly. | M | L1 / L3 | May not beat raw on IoU. Keep raw as the deliverable. |
| P9 | **Automated detection-limit table per nuclide** (MDA in cps and as "would see a hotspot of X µSv/h"). | Quantifies "absent" claims, which supports the L2 verdict. | S | L2 | Wording. |
| P10 | **Synthetic-truth benchmark in CI** (IoU, verdicts, hotspot position error on the 6 variants) published as a table in the README. | Proves hidden-dataset robustness with numbers. | M | Rerun / Doc | CI minutes; Dataset.zip in CI is fine (5.8 MB). |
| P11 | **Live Bluetooth detector overlay** (e.g. a RadiaCode via Web Bluetooth): the live cps/dose dot is compared with the map at your position. | Map-vs-measurement validation in AR, the ultimate wow. | L | wow | Needs hardware (ask the FJFI mentors). Web Bluetooth is Android Chrome only. Protocol work. |

### 2.5 The jury on demo day

| # | Pitch | Why it wows / others won't have | Eff | Row | Risks |
|---|---|---|---|---|---|
| J1 | **Geiger sonification + haptics.** Click rate ∝ log(dose interpolated under the phone) via Web Audio, with a vibration burst in off-limits. | Instantly visceral; the whole room hears the hotspot. | S | wow / L5 | Must say "simulated from the map, not a live detector". iOS has no vibration. |
| J2 | **"Jury, pick a hotspot."** A juror taps a spot and nuclide. `hotspots synth` generates a new dataset, `run` takes ~6 s, the AR reloads. Live proof of re-runability. | Turns the 15-pt row into a 30-second stunt. | M | Rerun / wow | `/api/run` is disabled on the public server (`--no-run`). Run it on a laptop; rehearse; have a fallback recording. |
| J3 | **Shared session.** The presenter's phone broadcasts layer state, the focused pit and a "laser pointer" (WebSocket on FastAPI). Jury phones join by QR. | Everyone sees the same thing; no other team syncs. | M | wow | Each phone anchors independently. Pointer offsets reflect that. Venue Wi-Fi. |
| J4 | **Tabletop mini-site on the presentation table.** WebXR hit-test places a 1:100 site with extruded dose and pits; walk around it. | The brief explicitly suggests it; it doubles as the L4 deliverable live. | M | L4 / wow | Scaling is allowed for tabletop only. Keep on-site at 1:1. Needs an Android WebXR device on stage. |
| J5 | **Second-camera picture-in-picture video.** An ffmpeg script composes the phone screen recording and the external camera side by side, with a timestamp sync clap. | The brief asks for a "second camera"; makes L5 judgeable. | S | L5 | Sync. Use a visible flash/clap. |
| J6 | **Anchoring-error figure from the session logs.** Landmark residuals (m) vs time/distance walked, from `recorder.js` logs + `tools/replay.mjs`. | Quantified "stable while walking", directly the L5 criterion. | S | L5 / Doc | Needs good field logs today. |
| J7 | **Decay time-lapse animation** (D2) on the big screen: 30 years in 10 s, Co-60 fades and Cs-137 lingers. | Memorable physics storytelling. | S (after D2) | wow | — |
| J8 | **X-ray mode.** Tilt the phone down and the ground goes semi-transparent, showing pit depth (P1) as an underground glow column. | Builds on the existing pits; feels like magic. | M | wow | Over-claiming depth. Show the CI shell. |
| J9 | **Printed A2 site map + AR on it** (tabletop anchored by two taps on printed corner markers). | Works even without a WebXR table plane; a physical prop. | S | L4 / wow | Print logistics. |
| J10 | **"Blind challenge" slide.** Run on the `weak_ir192` variant live; show the 0.003 µSv/h source detected at 6.3σ with split-sample validation. | Demonstrates statistical rigour, not just graphics. | S | L2 / wow | Explain it in 20 s. |
| J11 | **Phone-free fallback: Cesium 3D flythrough** with all layers draped. Always works if WebXR dies on stage. | Risk management *is* a wow at finals. | S | L4 | — |

### 2.6 Dig session → QR handover → live dashboard: extensions only

The base is being built tonight by another agent. These are add-ons.

| # | Pitch | Why it wows | Eff | Row | Risks |
|---|---|---|---|---|---|
| X1 | **Per-pit lifecycle.** States: planned → digging → re-measured → cleared/not cleared. A state change requires a dose reading at the pit bottom (manual entry or BLE detector). | Closes the remediation loop. | M | wow | State conflicts between devices. |
| X2 | **Crew dose ledger.** Each crew phone integrates H*(10) along its GPS trace (estimate); the dashboard shows per-person µSv for today. | Real ALARA bookkeeping. | M | wow | It is an *estimate* from the map, not a dosimeter. Label it so. Privacy. |
| X3 | **Stay-time countdown per zone** pushed to the crew phone ("8 min left in zone B for today's budget"). | Operational. | S | wow | Budget values are config, not legal advice. |
| X4 | **Waste chain of custody.** Each bucket load is tagged (pit id, nuclide, estimated dose-rate class) → container label QR. | Regulator-friendly. | M | wow | Scope creep. |
| X5 | **Permit-to-work signoff.** The inspector scans the crew QR, unlocks the off-limits zone for N hours, and the geofence alarm (F8) respects it. | Ties the personas together in one flow. | M | wow | Auth model. Keep it a shared-secret QR, no accounts. |
| X6 | **Shift handover report.** One tap: what was dug, the dose ledger, open pits → PDF/Markdown. | Ends the story arc. | S | Doc / wow | — |
| X7 | **Offline queue + sync.** Crew phones log offline and sync when back in range; the dashboard shows "last seen". | Realistic site connectivity. | M | wow | Merge conflicts. Append-only log. |
| X8 | **Dashboard live map** with crew dots, the pit states, and a dose heat trail of where people actually walked vs the safe path (F5). | Supervisor's view. | M | wow | Battery drain from continuous GPS. |
| X9 | **Session = results snapshot hash.** The QR encodes the results URL + manifest hash, so the crew can't be on stale data. | Re-runability made operational. | S | Rerun | — |

Count: 6 + 10 + 8 + 11 + 11 + 9 = **55**.

---

## 3. Top 10 for the morning (in order)

Items 1–7 are score gaps and must land on `main` before **23:59**. Items 8–10 are the highest wow-per-hour.

1. **Get to `main` safely (0.3 h). Do it early, then again at the end.**
   - Merge `jakub-t4-ar` into `main` (the other tasks' folders already live there).
   - `git clone <repo> /tmp/x && cd /tmp/x/task4` and confirm that `config.yaml`, `results/` and `web/` are present.
   - Re-push at 22:00 at the latest.

2. **LICENSE split + credits + AI_USE (0.8 h).**
   - Add `task4/LICENSE` (MIT) and `task4/LICENSE-docs-results.md` (CC BY-SA 4.0, covering `docs/`, `results/`, figures). Keep the root `LICENSE`.
   - Add a "Credits" section in the README: three.js, Cesium, JSZip, contextily/OSM, ČÚZK ortho, Google 3D Tiles, REALMAP (pointing at `LICENSE-DATA.md`).
   - Fill the root `AI_USE.md`: tools (Claude Code + models, ChatGPT if used), what for (code, docs, review), and how the output was verified (tests, synthetic variants, field test).

3. **Fresh results + explicit config (0.4 h).**
   - Add a `nuclides:` block, a commented `force: {}` and `isoline_levels_uSv_h` to `task4/config.yaml`, copying `config.py` `_default_nuclides`.
   - Re-run with `.venv/Scripts/python -m hotspots run --config config.yaml`; **no `uv run`**.
   - Commit `results/`, which now includes `maps/*_err.tif` and the updated `nuclides.md`/`manifest.json`.

4. **`task4/README.md`, the stranger test (2.5 h).**
   - Sections: what it does → install (pip, Python version) → run (provided dataset / hidden dataset) → outputs table with formats and CRS → viewer (3 ways) → relocation → methods L0–L3 with one figure each (lift from `results/isolines.md`, `nuclides.md`, `docs/report/task4.typ`) → AR modes (WebXR, ar-basic, simulator, tabletop) → limits → licences/credits.
   - Root `README.md`: replace the template with a pointer to `task4/README.md`.
   - Have a teammate follow it cold.

5. **Clean-container install test (1 h, parallel with 4).**
   - `docker run --rm -v $PWD:/w python:3.12-slim sh -c "cd /w/task4 && pip install -r requirements.txt && pip install -e . && python -m hotspots run --config config.yaml --out /tmp/r"`.
   - If a pin fails on 3.12, relax `requires-python` or bump the pins.
   - Optionally commit a 10-line `task4/Dockerfile` as the documented one-command fallback.

6. **"New results → AR without rebuild" (1 h).**
   - Add `pack` to `hotspots/__main__.py`: zip `out_dir` with `manifest.json` at its root, as `loadResultsZip` in `web/js/data.js` expects.
   - Document **Open zip** on https://kam-bagr.jastr.dev/web/ plus `serve --results <dir>`.
   - Test with `results_ntk` from `config.ntk.yaml`.

7. **L4 video + L5 demo (1 h + field day).**
   - `results/tabletop.mp4`: screen-record the simulator tabletop (`T`, auto-orbit) over Cesium terrain/ortho. Aim for under 10 MB (ffmpeg `-crf 28 -vf scale=1280:-2`).
   - L5: follow `docs/field-test.md`, record the phone screen + a second camera, and compose them side by side (J5; a small `tools/pip.sh` ffmpeg script).
   - `demo/README.md` links the video (YouTube/Drive) and states the relocation transform used.
   - J6: put the anchoring-error plot in the README.

8. **P1 burial depth → real pit depths (3–4 h).**
   - New `estimate_depth()` in `hotspots/hotspot_detect.py`: take the per-nuclide net-cps patch (±6 m) from the `l3` result, fit A, d with `scipy.optimize.least_squares` using the slant-path soil attenuation (μ from a small table: 662 keV ≈ 0.124 cm⁻¹, 1.25 MeV ≈ 0.091 cm⁻¹ at ρ = 1.6 g/cm³).
   - Write `depth_m`, `depth_sigma_m` and `fit_chi2` into `hotspots.geojson`.
   - `web/js/overlay-math.js` `pitSpec` already renders `depth_m`. Add "±σ" to the label.
   - Add a test in `tests/test_hotspots.py` using a `synth.py` source at a known depth (if synth supports depth; otherwise surface only, expecting d ≈ 0).

9. **J1 + F3: Geiger sonification and stay-time HUD (2 h).**
   - New `web/js/sonify.js`: Web Audio click scheduler, rate = f(log dose). Get the dose by bilinear sampling of `decodeDoseGrid` (`overlay-math.js`) at the user's ENU position (the mapper from `siteMapper`).
   - Vibration via `haptic` in `glass.js`; a toggle in `xr-hud.js` and the `ar-basic.js` HUD.
   - Stay-time line in `xr-hud.js`: `1000 / H` hours to 1 mSv and `100 / H` hours to 100 µSv, with the caveat in small print.

10. **J2: "Jury picks the hotspot" live re-run (2 h + rehearsal).**
    - Start screen (`web/js/start.js`, behind `?demo=1`): a tap on the minimap (`minimap.js`) plus a nuclide pick POSTs to a new `/api/synth` in `hotspots/server.py`. It calls `synth.generate` (`hotspots/synth.py`), then `pipeline.run`, then the client calls `loadResults` again.
    - Laptop server only (keep `--no-run` on the public VM).
    - Record a fallback video.

**Honourable mentions if time remains:** F5 safe path (`guidance.js`), S1 "not proven clean" layer (`export_app.py` + `overlay.js`), D2/J7 decay slider, P5 N42 export (`l2_nuclides.py`), J4 tabletop WebXR on the table (`ar-webxr.js`).

---

## Unvalidated assumptions (validate today)

| Assumption | How to validate |
|---|---|
| The jury grades `main` as of 23:59 Sat | Ask the mentors on Discord. Also ask whether post-deadline commits are allowed for the finals. |
| The pins install on Python 3.12 Linux | Container test (item 5) |
| A hidden set with a different grid size or origin passes | Already 7/7 synthetic variants. Add a non-101×101 variant (e.g. a cropped 80×120). |
| A false "absent" doesn't blank the L3 deliverable | Check `l3_unmix.py`: rasters are written for all config nuclides even when absent. |
| The jury has an Android phone with ARCore, or accepts iPad `ar-basic` | State the device matrix in the README. Offer the Cesium/simulator path. |
| Public deploy matches `main` after the merge | Run `deploy/deploy.sh` with `DEPLOY_REF=main`, then compare `generated` in `/results/manifest.json`. |

## Open Questions
- [ ] Is anything committed after Sat 23:59 considered for the technical review or the finals? This decides whether items 8–10 are worth doing today or Sunday.
- [ ] Should `task4/` carry its own LICENSE/README/AI_USE, or should the root ones be filled? (The spec says `task4/`; the brief says the repo root.) Pick one and link from the other.
- [ ] Is a FJFI detector (e.g. RadiaCode) available for P11 / X1 on Monday?
- [ ] Is the L5 video filmed at NTK (relocated) or at the original Letná site? The `demo/` text must state the transform either way.
