# Adversarial judge review (2026-12-05 ~04:30, HEAD 2a21a54)

A critic agent role-played the jury: a radiation physicist, a geodesist/AR person and an excavator site lead. The review was read-only, and the findings below are condensed and ranked.

Status column: what happened overnight. The morning report has the final state.

**Verdict.** The core pipeline holds up: L2 verdicts survived a fresh run, CRS handling is correct, and 101 pytest plus the node tests pass. The losses are in the deliverables, in hotspot #1's dose-vs-spectrum mismatch, and in a calibration error larger than the dig zone.

| # | Sev | Persona | Finding | Fix | Effort | Status |
|---|---|---|---|---|---|---|
| 1 | points | all | No task4/README.md. The root README is a template ("we follow your README and nothing else"). | Stranger-proof README | 2 h | docs agent overnight |
| 2 | embarrassing | physicist | **Hotspot #1 (49.6 µSv/h, "Co-60") has almost no spectral counterpart.** At the H*(10) max the detector reads ~712 cps on a smooth gradient, against ~17 400 cps at the 9.5 µSv/h Cs hotspots. The dose/cps ratio is ~90× the site norm at that one point. The 1.1–1.4 MeV window is 19.3 vs 10.2 cps 5 m away (net 14.85). A 50 µSv/h unshielded Co-60 would be ~150 MBq, around 1e4 cps. Burial attenuates dose and counts alike. hotspot_detect attaches the most prominent present nuclide without a consistency check. | Dose-vs-counts consistency check (site-wide ratio fit, flag > k·MAD). Label #1 "H*(10) anomaly, not confirmed by spectrum (weak Co-60)". Keep it off-limits. Document it: possibly the dataset's deliberate trap. | 2–3 h | queued to agy |
| 3 | embarrassing | physicist | Committed results/ and the live site are stale against the code. nuclides.md describes the old method; σ values differ (Cs 87.6 vs 254). Verdicts are unchanged. | Re-run, commit, redeploy. Test that committed verdicts and method text match a fresh run. | 0.75 h | after the agy depth work lands |
| 4 | points | geodesist | GPS+compass-only calibration has a 4.7 m median error (replay todo test, 1.7–6.1 m). The 10 µSv/h zone has an equivalent radius of ~2.8 m; the pit radius is 2.26 m. | Show a ±σ circle around the dig marker. Gate "Dig here" on sigmaPosM < pit radius or a landmark lock. Make landmarks the standard workflow. | 2–3 h | web, after the sessions merge |
| 5 | embarrassing | site lead | "Dig here" ignores calibration quality and fires together with "Off-limits — step back" (dig radius inside the 10 µSv/h polygon). | Prioritise: inside off-limits show "Controlled area: dig only with RP supervision + dosimeter". Show the dig cue only with good calibration. | 1 h | web |
| 6 | embarrassing | physicist/site | The pit depth is invented (0.3–0.6 m) when depth is unknown. | Flat footprint "depth not estimated", or a first-order estimate (d ≈ r½ − h, an underestimate). | 0.5–4 h | agy depth estimator in progress |
| 7 | points | organiser | results/tabletop.mp4 and demo/ are missing. | Record and link. | 1 h | tabletop.mp4 done (f6728b3); demo/ README by the docs agent; field video still needed |
| 8 | points / demo risk | site lead | Not usable offline: sw.js never caches /results; three/Cesium/jszip come from a CDN; Cesium loads even in AR mode. | Vendor the libs, cache results stale-while-revalidate, lazy-load Cesium. | 2–3 h | candidate |
| 9 | points (hidden set) | site lead | The off-limits warning silently disappears when off_limits_uSv_h is not one of the isoline levels (guidance.js uses an exact level match). | Validate the config, or always compute the off-limits polygon separately. | 0.5 h | queued to agy (pipeline side) |
| 10 | points | physicist/site | No radiation-safety logic: no stay time, no stop rule; the 10 µSv/h threshold has no rationale. | Stay time to a dose budget (49.6 µSv/h → 1 mSv in ~20 h). Stop rule: "dosimeter > N× mapped → stop, call RPO". Label the threshold a site-plan parameter. | 1–2 h | web |
| 11 | points (hidden set) | physicist | live_time_s = 180 is hard-coded and never validated. | Use a live-time column if present; sanity-check the spectrum sum vs the total-count column. | 0.5 h | queued to agy |
| 12 | embarrassing | physicist | Null calibration uses only 5 trials (sits around p80 of the null max). | ≥100 trials on a cached subset, or an analytic trials factor. Report the FP rate. | 1 h | queued to agy |
| 13 | embarrassing | physicist | Validation is self-generated and tuned until it passed. | 5–10 blind variants with new seeds, run once, report untuned. Include "no man-made source" and "Ir-192 at the Cs Compton edge". | 2 h | queued to agy (robustness sweep) |
| 14 | if probed | physicist | Co-57 rejection rests on a width test in the scatter hump. | Map the 100–150 keV excess and correlate it with the Cs-137 L3 map. | 1 h | queued to agy |
| 15 | points | geodesist | No compass-disturbance handling (excavator steel; 15° = 5.2 m at 20 m). | After WebXR alignment, take yaw from VIO. Detect compass vs gyro divergence and show a banner. | 2–3 h | see calibration-sota doc |
| 16 | embarrassing | geodesist | iOS falls back to GPS+compass camera AR with 3–5 m jitter. | README supported-devices table; minimap as the primary iOS view. | 0.5 h | docs agent |
| 17 | minor | geodesist | The GeoTIFF is read but never cross-checked against the CSV grid. | Assert transform and value agreement. | 0.75 h | queued to agy |
| 18 | minor | geodesist | The site mapper supports scale, which the rules forbid for on-site use. | Allow scale only for the room site; reject it for outdoor sites in config. | 0.3 h | queued to agy (config validation) |
| 19 | minor | physicist | Line intensities are hard-coded; a new config nuclide gets 100% intensity. | Move intensities to config, or error on unknown nuclides. | 0.5 h | queued to agy |
| 20 | minor | ops | /api/config serves the Maps and ion keys (normal for browser keys). | Confirm the referrer and API restrictions; drop the `?ion=` URL param. | 0.25 h | ask the user (ion "Allowed URLs") |

## Killer questions to rehearse (honest answers, updated at e031dd3)
1. **"Your top hotspot is 50 µSv/h, but the spectrometer barely sees it."** The dose and spectrum channels disagree by ~2 orders of magnitude at the grid centre. There is a weak Co-60 excess (~15 cps net). We keep it off-limits as the conservative choice and flag it for checking with a handheld dosimeter before digging.
2. **"Position error at the bucket?"** With GPS+compass only, the replay gives a 4.7 m median (1.7–6.1 m). With orthophoto landmarks the limit becomes landmark-tap accuracy. There is no end-to-end field number yet: do not claim one.
3. **"How deep do we dig?"** The burial-depth estimator reports `not_estimated:extended` for all three hotspots, so we do not give a depth. The pit drawing is a convention. Dig in lifts and re-measure; the "Before digging" panel says the same.
4. **"A weak Co-57 on the hidden set?"** The 122 keV hump is 4× the detector width and 12 keV low, and the 136 keV line is negative, so it is scatter. Our own co57 variant is detected. The detection floor is not measured.
5. **"Committed results vs code?"** `results/` was regenerated at e031dd3 with the current code. A re-run takes about 7 s and produces the same files.
6. **"Run it on our hidden set from the README."** venv → `pip install -r requirements.txt` → set `input:` (or `--input`) → `python -m hotspots run --config config.yaml`. The viewer reads results/manifest.json, so no rebuild is needed.
7. **"Phone next to 20 t of steel?"**
   - In basic mode (iOS, and Android Chrome since 9e966e3, which uses the gyro-only relative orientation event as reference) the app detects compass disturbance: the compass-minus-gyro offset jumps away from its 20 s average. It then holds the last good heading and says "Compass disturbed (steel nearby?)".
   - The thresholds are untuned, and the Android path has not been tried on a real phone yet.
   - In WebXR, ARCore tracking carries the heading. The compass only enters as a prior: the circular mean of compass − XR yaw over the last 60 samples (~12 s).
     - Its σ grows with the spread of those samples.
     - It is dropped when it disagrees with the heading from the GPS walking track by more than 3σ, and when landmarks lock the fit (`calib.js` `compassPrior`, `compassIgnored`).
     - A steady bias from parked steel that is not checked against GPS can still get through.
   - Landmarks and the manual align drag remain the fallback.
8. **"Network dies on site?"**
   - The app, the maps, the hotspots and three.js are cached after one visit. Tested by stopping the server: AR reloads.
   - Cesium and the satellite tiles are never cached (`sw.js`), so the desk map needs signal. AR mode does not.
   - `python -m hotspots pack --zip` builds a bundle that opens from device storage.
9. **"Why 10 µSv/h, and how long can my operator stay?"** It is a site-plan parameter, not a legal limit. At the mapped maximum 1 mSv takes ~20 h; at 10 µSv/h ~100 h. The real risk is after the cover soil comes off: alarming dosimeters plus a stop rule.
10. **"False-positive rate per nuclide?"** Null calibration ran 100 trials. False positives at 5σ: 0/100 for Co-60, Cs-137 and Ir-192, 1/100 for Co-57. For a cell where we report nothing, the "not proven clean" layer shows where the Currie L_D is too high to call that nuclide absent.
