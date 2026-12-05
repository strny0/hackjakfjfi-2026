# Calibration, heading and drift: state of the art vs. what we have

Written 2026-12-05 (branch `jakub-t4-ar`). This is a read-only research note: no code was changed.

**Question.** How should "Show Me the Hotspots!" calibrate position and heading, and keep the overlay
stable over a 100 × 100 m field, so the excavator digs in the right spot? It has to work in WebXR on
ARCore phones and in `ar-basic.js` on older phones and the iPad.

**Conventions.** Every number has one of three tags:
- a source link;
- **(own sim)**, from our replay tests;
- **(est.)**, a back-of-envelope estimate, worked out where it appears.

**(unverified)** marks a claim we read only in search snippets or second-hand sources.

---

## 1. Current state in our code

| Area | What it does | Where |
|---|---|---|
| Rigid fit | Weighted 2D Procrustes with a compass prior, then Huber IRLS. Rotation σ comes from the curvature. | `web/js/calib.js:68-116` (`solveRigid2D`), `:129-152` (`solveRobust`) |
| Position σ | Centroid term plus lever arm `d·σθ`. It is evaluated **at the user**, not at the dig targets. | `calib.js:155-162`, call at `:372-373` |
| Compass prior | Circular mean of `yaw_xr − heading`. σ = max(8°, spread/√n_eff). | `calib.js:168-183` |
| Declination | Added to the compass in `addHeading`. The default in `calib.js` is 0. WebXR passes 5.0° or the site's `declination_deg`. | `calib.js:224,272`, `ar-webxr.js:37,231,337` |
| Lock | ≥ 2 landmarks spanning ≥ `lockSpanM` = **5 m**. Once locked, GPS **and** the compass are dropped, and GPS only feeds the monitor. | `calib.js:228,345-346,383`, monitor `:398-414` |
| Landmarks | `{p, y, q, sigma, label}`. There is **no timestamp and no walked distance**, so a landmark never decays. All landmarks are dropped only on an XR reference-space reset. | `calib.js:301-303,317-322` |
| Landmark σ | 0.3 m for a pin, 0.4 m for a free tap on the map. | `calib-ui.js:13-14` |
| Compass check | Shows the figure-8 prompt when the spread exceeds 25° with n ≥ 10. | `calib-ui.js:56-61` |
| XR features | `['hit-test', 'dom-overlay']`. **No `anchors`** (the plan listed them) and no `camera-access`. | `xr-math.js:9`, plan `docs/plans/2026-12-05-webxr-calibration.md:66-67` |
| Tracking loss | After 8 s lost, the frame is reset. | `ar-webxr.js:36,503` |
| Basic-mode sensors | `watchPosition` drops `coords.heading` and `coords.speed`. Android listens **only** to `deviceorientationabsolute`. iOS uses `webkitCompassHeading`, rejecting only accuracy −1. No DeviceMotion, no Generic Sensor API. | `web/js/sensors.js:51-58,64-86` |
| Basic-mode heading | iOS: complementary filter on the compass-minus-relative-alpha offset (α = 0.15). Android: the absolute alpha goes **straight into the camera quaternion** (offset = null) with no smoothing, gating or declination. | `fusion.js:80-91`, `ar-basic.js:317-327` |
| Basic-mode position | Constant-velocity Kalman filter per axis with manoeuvre-adaptive Q, eased with a 0.4 s display filter. | `fusion.js:20-41,60-78`, `ar-basic.js:17,336` |
| Basic-mode align | Manual rotate and shift, an "I'm standing on" snap to a hotspot, and a GPS freeze. | `ar-basic.js:211-263` (snap `:229-241`) |
| Synthetic walks | `yawDriftDegPerMin` changes only the reported yaw. **XR positions never drift**, so no test exercises VIO drift. | `web/js/synth-walk.js:66-67` |
| Replay results | 60 m L walk, walk only: about 4.7 m median and 4° heading. "2 landmarks ≥ 5 m apart: < 0.5 m" is measured at the user, near the landmarks. "< 2 m walk-only" is a `todo`. | `web/js/test/calib.replay.test.mjs:34-73` |

The NTK site (`config.yaml:6-28`) has 8 orthophoto points, picked at about 0.3 m from ČÚZK zoom 20.
They span about 106 m E–W (points 1 to 7) and about 115 m N–S (points 5 to 8) (est., from the lat/lon
differences). The geometry to do much better than a 5 m baseline is already in the config.

---

## 2. Background facts that drive the design

**Declination at the NTK site.** NOAA WMM gives **5.185° E** at 50.104 N, 14.390 E on 2026-12-06,
changing +0.12°/yr ([NOAA calculator][noaa]). Our 5.0° default is close enough, but it is applied only
in WebXR. In basic mode the 5.2° is missing, which puts the overlay **4.5 m** off at 50 m
(50·tan 5.2°, est.).

**Which events carry which sensor (Chrome Android).**
- Since Chrome 50, `deviceorientation` is **relative** and `deviceorientationabsolute` carries the
  magnetometer-referenced values ([Chrome blog][chrome50]).
- Chromium maps the relative quaternion to `TYPE_GAME_ROTATION_VECTOR` (gyro + accelerometer, no
  magnetometer). The absolute one uses `TYPE_ROTATION_VECTOR` ([Chromium generic_sensor README, older
  snapshot][crsensor-old]).
- Android documents the game rotation vector as identical to the rotation vector "except it does not
  use the geomagnetic field" ([Android motion sensors][android-motion]).

**What this means.**
- The page can read both a drifting, undisturbed gyro yaw and a noisy, disturbable magnetic yaw.
- **Their difference is a magnetic-disturbance signal.** This is the quasi-static-field idea:
  a disturbance shows up as the magnetic-minus-gyro heading changing ([Afzal thesis][afzal];
  [foot-mounted QSF variant][qsf-gyro]).

**Raw magnetometer.**
- `Magnetometer` (the Generic Sensor API) is behind `#enable-generic-sensor-extra-classes`
  ([Chrome docs][generic-sensor]). It is capped at **10 Hz**; other sensors are capped at 60 Hz
  ([Chromium README HEAD][crsensor-head]).
- So the field norm |B|, the classic disturbance cue ([AHRS distortion study][ahrs-dist]), is not
  available to normal users.

**iOS.**
- `webkitCompassHeading` is relative to **magnetic** north ([caniuse data via MDN mirror][ios-compass],
  unverified against Apple docs).
- `webkitCompassAccuracy` is a ± deviation in degrees, "usually 10" (same source, unverified).

**Hard and soft iron.**
- Calibration is done by the OS (the figure-8 motion). A page cannot read or reset it.
- Close steel (an excavator, rebar, cars) is a local field the OS calibration cannot remove.
- It falls off roughly as a dipole, 1/r³ (physics; no field-specific number found).
- So the practical rule is: **trust the compass only away from the machine, and detect disturbance
  rather than model it.**

**Gyro drift.**
- We found **no citable heading-drift number for phone game-rotation-vector yaw**.
- The analogues are a non-phone MEMS IMU with about 150° of azimuth drift in 10 h ([Pi attitude
  sensor][pi-imu]), and phone gyro bias specs of about ±5 °/s before calibration ([review via search
  snippet][pi-imu-search], unverified).
- Measure it instead. See the bench test in §5, rec 3.

**Phone GNSS.**
- "Typically accurate to within a 4.9 m radius under open sky" ([gps.gov][gpsgov]).
- Dual-frequency phones (Xiaomi Mi 8):
  - code SPP: about 4.6–5.4 m;
  - static carrier-phase relative positioning: 1–2 m 2DRMS;
  - static PPP: decimetre;
  - kinematic PPP: only metre-level ([Robustelli 2019][robustelli], [Wu 2019 PPP][wu-ppp]);
  - L5 DGNSS + Doppler: 1.75 m horizontal, with about 102 min to converge to 1 m ([Yun 2022][yun]).
- All of that needs **raw measurements** (`GnssMeasurement`), which are mandatory since Android 10
  ([Android raw GNSS][android-gnss]).
- The browser Geolocation API exposes only processed fields (lat, lon, accuracy, heading, speed;
  [MDN GeolocationCoordinates][mdn-coords]). **Raw GNSS is not reachable from a web page**, and
  L1/L5 helps only through whatever the OS fix already does.

**Correlated GNSS error.**
- Our model is AR(1) with τ = 20 s. With it, averaging N fixes over T seconds gives only about
  1 + T/τ independent samples.
- So 60 s of static averaging buys a factor of about √4 = 2, not √60 (est., the same model as
  `gpsInflation`, `calib.js:388-394`).
- The 60 m walk-only result of 4.7 m median is at this information limit (own sim).

**VIO drift.**
- Feigl et al. measured ARCore, ARKit and HoloLens in a 1,600 m² dynamic industrial hall. They report
  an average error of **about 17 m per 120 m** and a scale error of up to 14.4 cm/m
  ([Feigl 2020][feigl]).
- That is a hard environment. An open, textured field is likely better (est., not measured).
- A short-range walk-away-and-return test found 3.4 cm mean drift for ARCore and 25.1 cm for ARKit
  ([NSF PAR paper][nsf-drift]).
- Our plan's "~1 % of distance" (`docs/plans/2026-12-05-webxr-calibration.md:142`) is **unverified**.
  We have to measure it (rec 2).

**Registration geometry (the key result).**
- Fitzpatrick, West and Maurer: TRE²(r) ≈ FLE²/N · (1 + ⅓ Σₖ dₖ²/fₖ²) in 3D
  ([review quoting it][tre-review]; [original][fitzpatrick]).
- In 2D with per-axis landmark σ, our `solveRigid2D` gives σθ = 1/√(Σ wᵢ|qᵢ−c|²). At a target at
  distance D from the landmark centroid, the error is σ_pos(D) ≈ √(2σ²/N + D²σθ²).

| Landmark layout (σ = 0.3 m) | σθ | Radial σ at 50 m from the centroid |
|---|---|---|
| 2 points, 5 m apart (our lock minimum) | 0.3·√2/5 rad = **4.9°** | **4.2 m** (est.) |
| 2 points, 20 m apart | 1.2° | 1.1 m (est.) |
| 4 points on a ring of radius 25 m around the dig area | 0.3/(2·25) rad = 0.34° | 0.33 m; at the centre 0.21 m (est.) |

Five metres "locks" a transform that can be **worse than walk-only GPS** at the far side of the field.

**What production systems do.**
- Trimble SiteVision pairs the phone with an external RTK GNSS receiver: Catalyst DA2, about
  1 cm H / 2 cm V RTK spec ([Trimble][trimble]). Without the receiver, Trimble says "the low accuracy
  of phone GNSS and compass" makes alignment hard (same source).
- Its placement modes include automatic placement (high-accuracy GNSS) and a measured **two-point
  calibration**.
- vGIS lists supported external GNSS receivers (Leica, EOS Arrow, Trimble R/Catalyst) and claims
  centimetre accuracy ([vGIS App Store][vgis], [Esri listing][vgis-esri]). Its alignment method is not
  public.
- Patents in the space align AR and GNSS by matching the GNSS vector with the AR vector between two
  points ([US10819938][pat-align]) and by sighting reference markers to correct drift
  ([US11711565][pat-marker]). Neither patent is confirmed to be what vGIS ships.
- Leica: not reviewed.
- ARCore Geospatial / VPS: native only, not exposed to WebXR. Its sample uses a 10 m horizontal-accuracy
  threshold ([ARCore Geospatial quickstart][arcore-geo]). It is not an option for a web app.

**What a browser can replicate.** Three of the four building blocks:
- multi-point alignment;
- GNSS vector alignment (our walk layer);
- marker sighting.

The fourth, cm-level GNSS, is reachable only through an external receiver over Web Serial / Bluetooth
(§3).

---

## 3. Method catalogue

Hours are our implementation estimates (est.). "Buys" is the accuracy at the dig spot it can deliver
when it works.

| Method | Accuracy it buys | Phone / browser support | Cost (h) | Sources |
|---|---|---|---|---|
| **Heading** | | | | |
| Raw absolute compass (Android `deviceorientationabsolute`) | 5–15° in clean conditions, 10–30° near steel (est.; the plan's risk estimate) | Chrome Android, all phones with a magnetometer | 0 (have it) | [chrome50] |
| iOS `webkitCompassHeading` + accuracy | Same order; accuracy field "usually 10" (unverified) | iOS Safari after permission | 0 (have it) | [ios-compass] |
| Declination correction | Removes a 5.2° bias (4.5 m at 50 m) | Everywhere (it is a constant) | 0.5 | [noaa] |
| Gyro + compass complementary filter on the offset | Removes compass jitter. Accuracy is still the compass bias. | Android (relative event) and iOS (already done) | 3 | [chrome50], [android-motion] |
| Disturbance gating (abs − rel offset rate; innovation gate; iOS accuracy; \|B\| if exposed) | Holds the last good heading through a disturbance instead of following it | Android and iOS; \|B\| only behind a flag | 4 | [afzal], [qsf-gyro], [ahrs-dist], [generic-sensor] |
| Mahony / Madgwick filter on raw IMU | Same as above, plus our own tilt. No gain over the OS fusion for yaw. | Needs DeviceMotion or Generic Sensor at ≤ 60 Hz; magnetometer flagged | 8 | [madgwick], [ahrs-madgwick] |
| GPS course over ground while walking straight | About 3–4° over a 50 m straight walk at σ = 3 m, τ = 20 s (est.: √2·2.1 m / 50 m). Doppler `coords.heading` is chipset-dependent (no walking-speed study found). | Everywhere with GPS; `coords.heading` is null when stationary | 3 | [mdn-coords], [isprs-doppler] |
| Sighting a distant surveyed pin (crosshair on a pin 30–60 m away) | About 1° if aimed within ±0.5 m at 30 m (est.) | Everywhere with a camera; the needed pins exist in `config.yaml` | 3 | [pat-marker] (concept) |
| Sun azimuth sighting | About 1° plus aiming error (est.). Needs a visible sun and an accurate clock; sunset at about 16:00 in December. | Everywhere | 4 | not researched |
| XR VIO yaw (WebXR) | Gyro-grade over minutes; the absolute heading still comes from the fit | ARCore phones | 0 (have it) | [feigl] |
| **Position** | | | | |
| Phone GNSS, single fix | About 4.9 m radius, open sky | Everywhere | 0 | [gpsgov] |
| L1/L5 phone (OS fix) | Some gain in multipath (Mi 8 E5 SPP 4.6 m DRMS). Not controllable from the web. | Dual-frequency phones only | 0 | [robustelli] |
| Raw GNSS / PPP / DGNSS | 0.1–2 m static, after minutes to hours | **Native apps only**; not in browsers | n/a | [android-gnss], [wu-ppp], [yun] |
| Static averaging at the dig spot | About ½σ per minute under AR(1), τ = 20 s (est.) | Everywhere | 2 | own model |
| Walk-to-refine (2D Procrustes on GPS vs XR) | 4.7 m median on a 60 m walk, < 4 m on a 180 m loop | WebXR only (needs VIO) | 0 (have it) | own sim |
| Pedestrian dead reckoning in JS | PDR "tracks well over short to medium periods" but needs absolute fixes. Step-length errors miss corners. | DeviceMotion everywhere (60 Hz on Chrome Android, unverified) | 10–15 | [harle], [pdr-overview], [pdr-steplen] |
| Orthophoto landmarks via hit-test (have) | σ about 0.3 m per point; result set by geometry (§2 table) | WebXR (hit-test) | 0 | [fitzpatrick] |
| Landmarks with surrounding geometry + guidance | 0.2–0.5 m over the whole field (est., §2 table) | WebXR | 5 | [fitzpatrick] |
| Printed ArUco / AprilTag pegs at surveyed points | Automatic, repeatable marking. Absolute accuracy = peg survey (0.3 m from the orthophoto, cm with RTK). | js-aruco2 (pure JS) on getUserMedia frames: all phones. In XR: `camera-access` (Chrome Android) | 8–12 | [js-aruco2], [apriltag-wasm], [raw-cam] |
| WebXR image tracking | Same as pegs, done natively | Chrome Android **behind `#webxr-incubations`** | 4 | [marker-spec], [needle-img] |
| WebXR anchors | Lets ARCore move landmark points as its map is refined | Chrome Android, `anchors` feature | 2 | [anchors-spec], [mdn-anchor] |
| RTK receiver over Web Serial (Bluetooth SPP) + NTRIP proxy | Centimetre-level when fixed (Trimble DA2 spec 1 cm H) | Chrome Android ≥ 137 per intent to ship (unverified milestone); paired devices only; not in WebView | 8 + hardware | [serial-bt], [serial-i2s], [trimble] |
| Image localisation against the orthophoto (cross-view) | Research-grade; not reliable on grass fields (est.) | Would need WASM ML | > 40 | not researched |
| **Fusion** | | | | |
| Complementary filter | Good enough for heading offset with gating | Everywhere | 2–3 | [madgwick] (section on Mahony's filter) |
| Error-state / extended Kalman filter | Principled σ; the gain over the current Procrustes + gating is small for a 2D rigid transform (est.) | Everywhere | 10+ | Solà, *Quaternion kinematics for the error-state Kalman filter*, arXiv:1711.02508 (not fetched) |
| Anchor decay (inflate landmark σ with distance walked since marking) | Turns silent drift into a visible σ and a re-mark prompt | WebXR | 4 | [feigl] |

---

## 4. Gaps, ranked by impact on "dig in the right place"

1. **The landmark lock ignores where the targets are.**
   - Two marks 5 m apart lock the transform and drop GPS and the compass (`calib.js:345-346`).
   - At a hotspot 50 m away this predicts σ ≈ 4.2 m (§2), and the chip shows "precise", because σ is
     evaluated at the user (`:372-376`).
   - The replay test that passes (< 0.5 m) measures at the user, near the landmarks.
   - **Impact:** a confident overlay that can be metres off exactly where we dig.
2. **There is no drift model after the lock.**
   - Landmarks never decay. GPS only raises "suspicious" at > 3σ over 30 s (`:398-414`), with the
     floor at 2 m, so the monitor can fire only once the error is already about ≥ 6 m.
   - Feigl's worst case is 17 m per 120 m.
   - `synth-walk.js` cannot produce position drift, so no test covers it.
   - **Impact:** after walking from the landmarks to the far hotspot and back, the error is unknown and
     unreported.
3. **Basic mode (iPad, older Android) heading.**
   - No declination: 4.5 m at 50 m.
   - Raw absolute alpha on Android: no smoothing and no gating.
   - When the excavator is near, the overlay rotates with the steel.
   - **Impact:** systematic metre-level error on every non-ARCore device.
4. **No disturbance detection anywhere.**
   - WebXR is mostly protected after landmarks, because the compass is dropped.
   - But instant start and walk mode blend a compass that can be 30° off. Only the 3σ conflict gate
     catches it, and only once the walk fit is confident.
5. **Basic mode has no precise layer.**
   - The only absolute fix is "I'm standing on" a hotspot, which fixes position but not heading.
   - There is no way to fix heading better than the compass.
6. **The GPS fields `coords.heading` and `coords.speed` are thrown away** (`sensors.js:52`). They are
   free inputs for walk-based compass-bias estimation in basic mode.
7. **Marking landmarks is manual and slow** (tap pin, aim, Mark). Fiducial pegs would make
   re-anchoring cheap enough to do at every dig spot.
8. **No cm-level option.** Not needed to "dig in roughly the right place" (the dose maps are 1 m
   pixels or coarser), but it is the honest answer to "how would you get to centimetres?".

---

## 5. Top 5 recommendations

Each recommendation lists the code changes, the tests, and a way to verify it without a field trip.
All tests run with `node --test web/js/test/*.test.mjs`.

### Rec 1. Geometry-aware lock and "next landmark" guidance (WebXR) · about 5 h

**Idea.** Lock on the **predicted σ at the dig targets**, not on a span. Tell the user which pin to
mark next to shrink that σ.

```js
// calib.js (new, pure)
export function landmarkGeometry(lms /* [{q:[e,n], sigma}] */) {
  let sw = 0, ce = 0, cn = 0;
  for (const l of lms) { const w = 1 / l.sigma ** 2; sw += w; ce += w * l.q[0]; cn += w * l.q[1]; }
  ce /= sw; cn /= sw;
  let I = 0; for (const l of lms) I += (1 / l.sigma ** 2) * ((l.q[0] - ce) ** 2 + (l.q[1] - cn) ** 2);
  return { sumW: sw, c: [ce, cn], sigmaTheta: I > 0 ? 1 / Math.sqrt(I) : Infinity };
}
export function predictedSigmaAt(geom, en) {      // same formula as positionSigmaAt, in ENU
  const d = Math.hypot(en[0] - geom.c[0], en[1] - geom.c[1]);
  return Math.hypot(Math.sqrt(2 / geom.sumW), d * geom.sigmaTheta);
}
export function suggestNextLandmark(pins, lms, targets) {   // greedy: min over pins of max σ at targets
  return pins.filter((p) => !lms.some((l) => l.id === p.id))
    .map((p) => ({ pin: p, worst: Math.max(...targets.map((t) =>
      predictedSigmaAt(landmarkGeometry([...lms, { q: p.en, sigma: p.sigma }]), t))) }))
    .sort((a, b) => a.worst - b.worst)[0] ?? null;
}
```

**Code changes.**
- `Calibrator.setTargets(enList)`: the hotspot centres or dig pits, already available in the overlay
  data.
- In `estimate` (`calib.js:345`):
  `locked = lms.length >= 2 && span >= lockSpanM && maxσ(targets) <= o.lockSigmaM` (new default 0.5 m).
- Return `sigmaTargetM` and use it for `quality`.
- `calib-ui.js`: show "Mark pin 7 next (pavement cover E): dig-spot error 1.8 m → 0.4 m" and highlight
  the pin on the minimap.

**Tests (`calib.test.mjs`).**
- 2 points 5 m apart, σ = 0.3: `sigmaTheta` = 4.86° ± 0.05°, `predictedSigmaAt` at 50 m = 4.24 m ± 0.05.
- A 4-point ring at R = 25: σθ < 0.4°.
- `estimate` is **not** locked with 2 points 5 m apart when the target is 50 m away. It **is** locked
  with the ring.
- `suggestNextLandmark` picks the pin on the far side of the target.

**Replay test (`calib.replay.test.mjs`).**
- 10 seeds × (landmarks [[10,5],[15,5]] vs. [[10,5],[40,35],[0,40],[45,-5]]). Measure the error at a
  target [60, 60] by applying the final T to the truth uv.
- Assert the surrounding layout is < 0.6 m median.
- Assert the reported `sigmaTargetM` is within a factor of 2 of the empirical RMS (a calibration check).

**No-field verification.**
- The Monte Carlo replay above, plus `?sim` mode in the browser: mark the NTK pins in the sim provider
  and watch the chip.
- On the NTK pins, the planner should pick about 4 pins around the forecourt (est.).

### Rec 2. Landmark decay, WebXR anchors, and re-anchor prompts · about 6 h

**Idea.** Treat a landmark as an observation that ages with the **XR distance walked since it was
marked**. When σ at the user or target grows past a threshold, the lock releases (GPS re-enters
automatically) and the UI asks to re-mark the nearest pin.

**Code changes (`calib.js`).**
- `addPose` (`:262`) accumulates `this.pathM += |Δp|` (horizontal). `poses` is trimmed to a few
  seconds, so this needs its own counter.
- `setLandmark` stores `{t0: now, s0: this.pathM}`.
- In `estimate`, the effective σ is
  `σ_eff² = σ² + (o.driftPerM · (this.pathM − l.s0))² + (o.driftPerS · (t − l.t0))²`.
- Defaults: `driftPerM = 0.02` (est.; the plan's 1 % is unverified, Feigl's worst case is about 14 %).
  Expose it in the site config so field logs can tune it.
- `onFrameReset` keeps the existing behaviour.
- New `Calibrator.updateLandmarkPoint(id, xrPoint)` for anchor updates.
- `ar-webxr.js` / `xr-math.js:9`:
  - add `'anchors'` to `XR_OPTIONAL`;
  - on Mark, `hitResult.createAnchor()` ([MDN][mdn-anchor]);
  - each frame, for each landmark anchor in `frame.trackedAnchors`, read
    `frame.getPose(anchor.anchorSpace, refSpace)` and call `cal.updateLandmarkPoint`;
  - log both the raw and the anchored point so field logs show whether ARCore corrections help
    (**unverified**; the spec only promises that the pose is "kept tracked as understanding changes",
    [anchors spec][anchors-spec]).
- `calib-ui.js`: a prompt when `sigmaPosM > 0.5` and a pin is within 15 m:
  "Re-mark pin 3 (forecourt cover) to refresh the alignment". Re-marking the same id already replaces
  it (`Map.set`).

**Code changes (`synth-walk.js`).** Add `xr.posDriftPerM` and `xr.driftYawDegPerM`:
- integrate a drift vector along the path, in a seeded random direction, growing with walked distance;
- rotate later XR positions about the current point by the accumulated yaw drift.

This makes `toXrUv` time-dependent. It is the only way to test gap 2.

**Replay tests.**
- 2 landmarks marked at the start, then a 120 m loop with drift 2 %:
  - the current behaviour (no decay) ends > 1.5 m off at the far point, which documents the bug;
  - with decay, `sigmaPosM` at the end is ≥ 0.7 × the actual error (honest σ);
  - after a re-mark event at 100 m, the error is < 0.5 m.
- `pathM` is unchanged by standing still.
- Decay lets GPS back in: `locked` becomes false after enough walking.

**No-field verification.**
- The synthetic drift replay above.
- At the desk with the S24: mark two points on the floor, walk around the flat or building for about
  50 m, come back and re-mark the same points. The residual divided by `pathM` gives a first measured
  `driftPerM`.
- This is the number to quote to judges. Put it in `docs/field-test.md` as run R6.

### Rec 3. Basic-mode heading: declination, gyro + compass fusion, disturbance gating · about 5 h

**Code changes.**
- **`sensors.js:85-86`.** On Android, listen to **both** `deviceorientationabsolute` and the relative
  `deviceorientation`. Emit `onOrientation` from the relative event (smooth gyro attitude) and
  `onHeading(absHeading, t, relYaw)` from the absolute one. Android then follows the same
  offset-filter path as iOS (`fusion.js:80-87`) and `ar-basic.js:317-327` uses relative attitude plus
  the filtered offset everywhere.
- **`fusion.js` `addHeading`.** Add `declinationDeg` (constructor option; `ar-basic.js` passes
  `site.declination_deg ?? 5.0`), and gating:
  - *Innovation gate:* `|wrap180(off − offset)| > max(20°, 3σ)` → reject the sample and count the
    rejections. After 5 s of continuous rejection, re-seed the offset, because the bias really changed
    (for example the user walked away from the machine).
  - *Disturbance-rate gate (QSF idea):* keep a fast (τ = 1 s) and a slow (τ = 20 s) average of the
    offset. If `|fast − slow| > 8°` or the fast offset changes faster than 5 °/s, set `disturbed = true`
    and freeze the offset (α = 0). A static magnetic field cannot make the magnetic-minus-gyro
    difference change ([afzal], [qsf-gyro]). The thresholds are est. and need tuning on logs.
  - *iOS:* scale α by `10 / max(10, webkitCompassAccuracy)`.
  - *If `'Magnetometer' in window`* (flag only): also gate on `| |B| − B_wmm | > 15 %` (est.), with
    B_wmm from the NOAA calculator for the site.
- **UI.** Show "Compass disturbed: holding the last good heading" (amber) and a figure-8 hint. Reuse
  `compassNeedsCheck`.

**Tests (`fusion.test.mjs`).**
- Synthetic stream at 20 Hz: true heading 30°; relative yaw = true + 0.5 °/min drift (est.);
  compass = true + N(0, 5°), plus a +35° step from t = 60 to 75 s ("walking past the excavator").
  Assert:
  - heading error < 5° throughout with the gating, against > 25° without it;
  - `disturbed` is true within 2 s of the step;
  - the offset re-converges within 10 s after the step ends.
- Declination: a constant magnetic 0° gives a fused heading of 5.2°.
- An Android-shaped event pair (relative + absolute) gives the same output as the iOS path.

**No-field verification.**
- On a desk, log both events with the recorder while bringing a steel tool or a magnet near the phone.
  The disturbance flag must fire and the overlay must not rotate.
- Leave the phone still for 10 minutes logging relative alpha. That gives our own **gyro yaw drift
  number** to replace "no citable number" in §2.

### Rec 4. Basic-mode precise layer: stand-and-sight plus walk-based compass bias · about 6 h

On phones without VIO (the iPad and 2018–2020 Android without ARCore), the best affordable absolute
heading is a **sighting of a surveyed point**. The best position is standing on one.

**Stand-and-sight.** Generalise the existing "I'm standing on" snap (`ar-basic.js:229-241`) to the
`calibration_points` pins:
1. "Stand on pin A": fix the position offset (manual `de, dn` in `setManualOffset`), with optional
   30–60 s static averaging. Show the expected σ ≈ σ_gps/√(1 + T/τ) (est.).
2. "Point the crosshair at pin B": take the camera heading now, compare it with the bearing A→B from
   the config, and set `dyawDeg`. Show the expected heading σ ≈ (0.5 m aiming + 0.3 m pin) / |AB|
   (est.: about 1.5° at 30 m).
3. Prefer a B 30–60 m away. On NTK, pins 1 → 7 are about 106 m apart (est., §1).

The relative-gyro fusion from rec 3 keeps this heading stable afterwards. The compass offset filter is
then **re-seeded** from the sighting and given a strong prior. While no disturbance is flagged, only a
slow drift correction (α ≈ 0.01) runs.

**Walk-based compass bias (automatic, no pins).**
- Feed `coords.heading`, `coords.speed` (`sensors.js:52`) and the Kalman velocity into
  `GpsCompassFusion.addCourse(cogDeg, speed, t)`.
- When speed > 1 m/s for ≥ 15 s and the gyro yaw spread is < 10° (walking straight, phone held
  forward, which is an assumption), estimate `bias = wrap180(COG − fusedHeading)` with
  σ ≈ √2·σ_eff / L (est.).
- Blend it into the offset by inverse variance.
- This is the browser version of the GNSS-vector alignment in [US10819938][pat-align]. The WebXR path
  already does it implicitly through Procrustes.

**Tests (`fusion.test.mjs`, plus a new `sight.test.mjs` if cleaner).**
- `sightCalibrate({standEn, targetEn, cameraHeadingDeg})` returns the right `dyawDeg` for a known
  geometry, including the wrap at 0/360.
- Synthetic straight walk with compass bias 20°, GPS σ = 3 m, τ = 20 s: the bias is recovered within
  6° after 50 m (est. bound). No update while turning or standing still.

**No-field verification.**
- Stand-and-sight works indoors with two chalk crosses and a tape measure. Put a room site in
  `config.yaml`, like the existing indoor Room test site.
- The walk bias runs on synthetic data, and in the browser with `?fakegps=` driving a straight path.

### Rec 5. Printed fiducial pegs at surveyed points (automatic landmarks) · about 10 h; RTK stretch

**Idea.**
- Put A4 ArUco markers (ARUCO_MIP_36h12, 250 ids, Hamming distance 12, [js-aruco2][js-aruco2]) on pegs
  or the ground at 4–6 surveyed points around the field.
- Their coordinates come from the orthophoto features they sit on (about 0.3 m), or from a borrowed
  RTK rover (cm).
- When a marker is seen, the app marks the landmark itself.
- Value: σ per mark drops from 0.3–0.4 m (human aim plus map tap) to the peg-survey error. Re-anchoring
  (rec 2) becomes free, because any marker in view refreshes the alignment.

**Code changes.**
- **WebXR path.** Add `'camera-access'` to `XR_OPTIONAL` (raw camera access; Chrome Android supported
  per [caniuse][raw-cam-caniuse], spec [raw-cam]). Every 0.5 s:
  - get the camera image and run js-aruco2 on a downscaled copy in a Worker;
  - take the marker centre pixel and do a transient hit-test along that ray (or intersect the ray with
    the ground plane from `GroundEstimator`, `xr-math.js:41-53`);
  - call `cal.setLandmark('peg' + id, xrPoint, pegs[id].en, {sigma: pegs[id].sigma})`.
- Fallback where `camera-access` is absent: WebXR image tracking needs a flag ([needle-img]), so skip
  it. Use the manual flow.
- **Basic path.** js-aruco2 on `getUserMedia` frames already drawn by `ar-basic.js`. Use the marker's
  pixel position and the FOV to get a **bearing**, which gives the sighting of rec 4 automatically.
  With a known marker size, a distance as well (pose from 4 corners).
- **Config.** `pegs: [{id, lat, lon, sigma}]` per site.

**Tests.**
- `aruco.test.mjs`: render a marker into a `Uint8ClampedArray` (js-aruco2 runs in Node per its README)
  with a known homography. Check the id, and a centre pixel within 1 px.
- A calibration test: three detections feed `setLandmark` and lock with the rec 1 geometry check.

**No-field verification.** Print two markers, tape them to the floor 4 m apart, and use the Room site
with peg coordinates measured by tape. Record a log and replay it.

**Stretch: RTK receiver.**
- Web Serial over Bluetooth RFCOMM is in Chrome Android: the intent to ship names M137 (unverified),
  for paired devices only, not in WebView ([Chrome blog][serial-bt], [intent][serial-i2s]).
- An RTK board that speaks NMEA over Bluetooth SPP, plus corrections from an NTRIP caster, relayed by a
  small WebSocket proxy on our server (browsers cannot open raw TCP).
- A GGA quality-4 fix gives cm position for the **antenna**. Mount it on a pole with the phone and fit
  with GPS σ = 0.02 m: Procrustes over a 20 m walk then gives σθ well under 0.1° (est.).
- This is the SiteVision architecture ([trimble]). Cost: about 8 h plus hardware. Only worth it if
  someone already owns a receiver.

---

## 6. Older phones: graceful degradation

Capability checks, all cheap and synchronous or one promise. Log them into the session log `meta` so
every field log says which ladder rung it ran on.

```js
const caps = {
  webxrAr:   await navigator.xr?.isSessionSupported?.('immersive-ar') ?? false,
  // after requestSession: session.enabledFeatures?.includes('anchors' | 'camera-access' | 'hit-test')
  absOrient: 'ondeviceorientationabsolute' in window,                 // Chrome: abs + rel events
  iosPerm:   typeof DeviceOrientationEvent?.requestPermission === 'function',
  iosCompass: null,                       // set on first event: Number.isFinite(ev.webkitCompassHeading)
  motion:    'DeviceMotionEvent' in window,                            // PDR / step detection
  genericAbs: 'AbsoluteOrientationSensor' in window,
  magnetometer: 'Magnetometer' in window,                             // flag only
  camera:    !!navigator.mediaDevices?.getUserMedia,
  serial:    'serial' in navigator,  bluetooth: 'bluetooth' in navigator,
  gpsCourse: null,                        // set when a fix has coords.heading != null while moving
};
```

| Rung | Devices | Heading | Position | Expected dig-spot error |
|---|---|---|---|---|
| A | ARCore phone + surrounding landmarks or pegs (rec 1, 2, 5) | VIO + fit | Landmarks, decayed | < 0.5 m near landmarks (own sim); field number pending |
| B | ARCore phone, walk only | VIO + Procrustes | GPS walk | About 4–5 m (own sim) |
| C | Non-ARCore Android / iPad + stand-and-sight (rec 4) | Gyro + sighted offset | Standing on a pin, then GPS + Kalman | About 0.5 m at the pin; GPS-limited (about 3–5 m) away from it (est.) |
| D | Same, compass only (rec 3) | Gated compass + declination | GPS | 5–10 m at 50 m (est.) |
| E | No compass (old tablets) | Manual drag | GPS | Manual; show a warning |

Show the rung on the start screen and in the accuracy chip ("Rung C: precise only near pin 3").
Basic mode on rung C/D should **prefer "I'm standing on the hotspot" guidance** (walk until the red
patch is under your feet, then use local search) over a far-field overlay. That is honest about what
the sensors can do.

---

## 7. What judges might ask (honest numbers)

- **"How accurate is the overlay?"**
  - Walk-only WebXR: about 4.7 m median on a 60 m walk and < 4 m on a 180 m loop (own sim, σ_GPS = 3 m
    correlated).
  - Phone GPS alone: about 4.9 m ([gps.gov][gpsgov]).
  - With landmarks: < 0.5 m near the landmarks in simulation.
  - The far-field number depends on landmark geometry (§2 table). The field measurement is pending
    `docs/field-test.md`.
- **"Does it drift?"**
  - ARCore/ARKit drift is environment-dependent. Feigl measured about 17 m per 120 m in a dynamic
    factory hall ([feigl]).
  - We model drift as σ growing with distance walked and prompt a re-mark (rec 2). Our own measured
    drift per metre is the number to show, once logged.
- **"Why not just GPS + compass?"**
  - The compass is magnetic (5.2° declination here) and steel bends it by tens of degrees (plan
    estimate).
  - Phone GNSS errors are correlated, so averaging a minute buys only about 2× (est.).
  - That gives metre-level error at best, so we use visual landmarks.
- **"Why not centimetres?"**
  - That needs RTK: Trimble SiteVision uses an external receiver at about 1 cm ([trimble]).
  - Raw phone GNSS (PPP) is not available in a browser ([android-gnss]) and takes minutes to hours to
    converge ([yun]).
  - RTK over Web Serial is our documented stretch path.
- **"What about old phones and the iPad?"**
  - Rungs C–E, gated compass with declination, and stand-and-sight on a surveyed pin.
  - We say on screen which rung is active.
- **"How do you know your σ is honest?"** A replay test checks that the reported σ is not far below
  the actual error (`calib.replay.test.mjs:49`). Recs 1 and 2 extend that check to the dig target and
  to drift.

---

## Sources

[noaa]: https://www.ngdc.noaa.gov/geomag-web/calculators/calculateDeclination?lat1=50.104&lon1=14.390&model=WMM&startYear=2026&startMonth=12&startDay=6&resultFormat=json
[chrome50]: https://developer.chrome.com/blog/device-orientation-changes
[crsensor-old]: https://chromium.googlesource.com/chromium/src.git/+show/20e8909e694cab857da21d8fe9d5f1da170eaae2/services/device/generic_sensor/README.md
[crsensor-head]: https://chromium.googlesource.com/chromium/src.git/+show/HEAD/services/device/generic_sensor/README.md
[android-motion]: https://developer.android.com/develop/sensors-and-location/sensors/sensors_motion
[generic-sensor]: https://developer.chrome.com/docs/capabilities/web-apis/generic-sensor
[ios-compass]: https://developer.mozilla.org/en/DOM/Window.ondeviceorientation
[afzal]: https://www.ucalgary.ca/engo_webdocs/GL/11.20330_MuhammadHarisAfzal.pdf
[qsf-gyro]: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC6111556/
[ahrs-dist]: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC4279468/
[pi-imu]: https://arxiv.org/pdf/1412.6444
[pi-imu-search]: https://pmc.ncbi.nlm.nih.gov/articles/PMC4813876
[gpsgov]: https://www.gps.gov/systems/gps/performance/accuracy/
[robustelli]: https://iris.uniroma1.it/retrieve/e383531e-ab38-15e8-e053-a505fe0a3de9/Robustelli_Assessment-dual-frequency_2019.pdf
[wu-ppp]: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC6539034/
[yun]: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC9788430/
[android-gnss]: https://developer.android.com/guide/topics/sensors/gnss
[mdn-coords]: https://developer.mozilla.org/en-US/docs/Web/API/GeolocationCoordinates
[isprs-doppler]: https://isprs-archives.copernicus.org/articles/XLVI-3-W1-2022/89/2022/
[feigl]: https://www.scitepress.org/Papers/2020/89899/89899.pdf
[nsf-drift]: https://par.nsf.gov/servlets/purl/10358173
[fitzpatrick]: https://www.scilit.net/publications/ab1779edb5e54fbf8dda215d363dabaa
[tre-review]: https://pmc.ncbi.nlm.nih.gov/articles/PMC4607070
[trimble]: https://geospatial.trimble.com/en/products/software/trimble-sitevision
[vgis]: https://apps.apple.com/ca/app/vgis-ar/id1325123179
[vgis-esri]: https://www.esri.com/en-us/arcgis-marketplace/listing/products/4fcde9c4c89542079ae5e8eb57afaea9
[pat-align]: https://patents.google.com/patent/US10819938
[pat-marker]: https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/11711565
[arcore-geo]: https://developers.google.com/ar/develop/java/geospatial/quickstart
[madgwick]: https://courses.cs.washington.edu/courses/cse466/14au/labs/l4/madgwick_internal_report.pdf
[ahrs-madgwick]: https://ahrs.readthedocs.io/en/latest/filters/madgwick.html
[harle]: https://www.cl.cam.ac.uk/~rkh23/site/publication/pub35
[pdr-overview]: https://arxiv.org/html/2407.21676v1
[pdr-steplen]: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC5038701/
[js-aruco2]: https://cdn.jsdelivr.net/npm/js-aruco2@2.0.0/README.md
[apriltag-wasm]: https://github.com/conix-center/apriltag-js-standalone
[raw-cam]: https://immersive-web.github.io/raw-camera-access
[raw-cam-caniuse]: https://caniuse.com/wf-webxr-camera
[marker-spec]: https://immersive-web.github.io/marker-tracking
[needle-img]: https://engine.needle.tools/docs/how-to-guides/xr/image-tracking
[anchors-spec]: https://immersive-web.github.io/anchors/
[mdn-anchor]: https://developer.mozilla.org/docs/Web/API/XRHitTestResult/createAnchor
[serial-bt]: https://developer.chrome.com/blog/serial-over-bluetooth
[serial-i2s]: https://groups.google.com/a/chromium.org/g/blink-dev/c/BqUGCcurReE

Not fetched, cited from the literature:
- Mahony, Hamel, Pflimlin, "Nonlinear complementary filters on the special orthogonal group", IEEE
  TAC 53(5), 2008.
- Solà, "Quaternion kinematics for the error-state Kalman filter", arXiv:1711.02508.

Not researched: Leica, sun-azimuth libraries, cross-view orthophoto localisation.
