# Field test checklist: on-site AR at NTK

> **Note (2026-12-08):** the hosted instance (kam-bagr.jastr.dev) and the file share (cloud.jastr.dev) were shut down after the hackathon. Crossed-out links below no longer work; run the app locally instead.

Saturday 2026-12-05, daylight (sunset ~16:00), pedestrian area in front of NTK, Prague.
Goal: a measured anchoring error (metres, with a method) and a non-expert result. Both go into
the Level 5 video. A properly tested negative result counts.

Plan the day backwards from sunset: calibration and error runs first, non-expert test and filming
by 15:00, nothing left that needs good light after 15:30.

Roles (3 people if possible): **operator** (holds the phone, runs the app), **recorder** (tape measure,
table, timer, notes), **camera** (films, second phone or tripod).

Rehearse the WebXR start and landmark marking indoors the evening before: `?site=room`, two tape marks
2 m apart (docs/dev-loop.md, "Indoor room test").

Handing the dig plan to an excavator crew (QR code, live ops view): `docs/handover.md`.

## 1. Before leaving

- [ ] S24 Ultra, Nothing Phone (1), iPad charged to 100 %; power bank + 3 cables.
- [ ] Chrome updated on both Android phones (Play Store, then restart Chrome).
- [ ] "Google Play Services for AR" installed and up to date on both (Play Store). Check:
      Chrome on the phone, open the site, the start screen line `AR mode:` must read
      `WebXR AR (ARCore tracking)`. Otherwise see section 7.
- [ ] Open ~~https://kam-bagr.jastr.dev/~~ once on **mobile data** (Wi-Fi off) on every device. Confirm the
      start screen loads, site list shows `ntk`, results load. Then start AR once on the field site and
      exit. This warms the offline cache (app, three.js, maps, hotspots), so AR still opens with no signal.
- [ ] Install to the home screen (Chrome menu, Add to Home screen) on the S24.
- [ ] Set the log token on each phone once: open the site with `?logtoken=<token>` appended (token from
      the repo-root `.env`, key `HOTSPOTS_LOG_TOKEN`; never paste it into notes, chat or this file).
      The app stores it in localStorage and removes it from the address bar.
      If a later "Save log" says `Downloaded (HTTP 401)`, the token is missing or wrong: open the site
      with `?logtoken=<token>` again.
- [ ] Check the server accepts logs: ~~`curl -H "X-Log-Token: $T" https://kam-bagr.jastr.dev/api/logs`~~
      returns a JSON list (not 401).
- [ ] iPad: open the site, start screen must say `camera AR: iOS Safari has no WebXR`. Start AR once,
      grant camera, location and motion permissions, confirm the overlay shows. This is the fallback
      device, not the measured one.
- [ ] Laptop: Android platform-tools (`adb devices` lists both phones, USB debugging on),
      `chrome://inspect/#devices` shows the phones. Optional on site: `adb reverse tcp:8443 tcp:8443`
      only if you serve locally; the default is the public site.
- [ ] Print or take with you: section 4 table (2 copies), 30 m tape measure (or 2 x 5 m + chalk),
      chalk or tape for marking, pen, a stopwatch phone, the 3 questions from section 5.

## 2. On site setup

- [ ] Stand on the open forecourt in front of NTK with a clear sky (GPS), at least 15 m from the
      facade if possible. Keep away from parked cars and metal railings for the compass.
- [ ] Mobile data on, Wi-Fi off (the DNS fallback, see section 7). Location on, battery saver off.
- [ ] Open the app. Start screen: three cards; **NTK site** is selected (the default), the button reads
      **Start AR** with `NTK site` under it, and the `AR mode:` line below reads WebXR.
      Press **Start AR**, allow camera and location.
- [ ] If a notice under the pill asks for a compass check: wave the phone in a figure 8 for ~10 s, away from metal.
- [ ] Hold the phone at chest height, point at the ground a few metres ahead, move slowly until the
      overlay appears.
- [ ] Fix the **start point S** with chalk or tape. All runs start and end here.

The `ntk` site has 8 predefined `calibration_points` (`task4/config.yaml`), picked on the ČÚZK
orthophoto to about 0.3 m: manhole covers, a lawn corner, a bench end and a zebra-stripe end around the
building. Map with the numbered points: [img/ntk-landmarks.png](img/ntk-landmarks.png). Print it or
keep it open on a second device. In the app they show up as the known-point buttons (nearest 6).
Points 2 and 7 are faint in the photo, so prefer the others. Any other spot can still be picked on the map (section 3).

- [ ] **Fallback if the `ntk` placement is unusable** (overlay far off, data over the building): open
      the app with `?dev=1` while standing where the data area should be centred, then under **Developer options**
      press **Centre it on my GPS position** (the same as opening `?site=my-location`). The app waits up to 10 s for
      a GPS fix of 15 m or better (the Start button says `waiting for GPS…`), then centres the data there, grid
      north = true north (rotation is always 0). The fix is kept for this page only; **Retry GPS** under Start
      takes a new one when none came. **Copy here: line** gives `here: {lat: ..., lon: ..., rotation_deg: 0}` for
      `sites:` in `task4/config.yaml`. This site has no predefined landmarks: mark your own (section 3).

## 3. Calibration protocol

The accuracy pill (top left) shows `± m` and the source: `compass`, `walk`, `landmarks`; the dot is
red / yellow / green for rough / good / precise. A lock icon means the transform is held by tracking
only. **Tap** the pill for the calibration sheet (`± deg`, landmarks, run name, Save log, hotspots);
**hold** it to recalibrate. The layers button (top right) toggles dose, contours, dig pits, labels
and opacity.

The big button at the bottom does two things: **tap** = the label, **hold** = the small line under it.
Until calibrated: tap **Mark point**, hold = next hotspot. Once locked or precise it swaps: tap
**Next hotspot**, hold = mark point. The hotspot card above it shows distance and direction and turns
green with **Dig here** inside the pit; tap it for the hotspot list, hold it for the next hotspot.

1. **Instant start.** After Start the overlay appears from compass + GPS. Pill source `compass`,
   red dot (rough). Note the pill value and time.
2. **Walk to refine.** Walk about 60 m at normal pace, covering a path that is not a straight line
   toward one point (a long L or loop). Do nothing in the app. Pill source moves to `walk`
   and the value tightens. Note the value at the end.
3. **Mark landmarks.** Tap **Mark point** (or hold **Next hotspot** once calibrated):
   1. Aim the cross at a spot on the ground you can also find on the map. Tap **Mark here**
      (the X next to it cancels).
   2. The map opens: **hold** the same spot on the map, or tap a listed known point. `+` / `−` zoom,
      **Cancel** leaves.
   3. Repeat for at least **2 landmarks at least 5 m apart**; 3 or 4 is better (residuals appear in
      the calibration sheet, tap the pill).
4. **Check residuals.** Open the sheet: each landmark residual should be under 0.5 m. If one is
   far larger, remove it (trash icon) and mark again.
5. After 2+ landmarks the pill source reads `landmarks` and the lock icon appears.

### Picking good landmarks

| Good | Bad |
|---|---|
| Kerb corners (sharp, convex) | Round or worn kerb edges |
| Manhole cover centres | Shadows, painted lines, puddles |
| Lamp-post and bollard bases (where it meets the ground) | Tree trunks, benches (ambiguous on the map) |
| Paving pattern junctions that show on the orthophoto | Anything under 5 m from another landmark |

Choose landmarks in different directions from S, not on one line, and at least one near the A-B-C
route. **Record each landmark** (name, where, map position it was tapped on) in the table in section 4.
Photograph each one with the tape in frame.

## 4. Measuring anchoring error (core result)

### Method

The error is the distance between where the overlay draws a known physical point and where that
point really is, measured with a tape on the ground.

1. **Ground-truth points.** Pick 3 physical points A, B, C (corner, manhole, post base) so that
   A to B to C is ~50 m (about 25 m per leg). Measure A-B, B-C and A-C with the tape (or count paving
   slabs of known size). Mark each point with chalk.
2. **Reference marks in the overlay.** In the app, the overlay contains grid and isoline geometry. For
   each of A, B, C, note the nearest overlay feature the app draws at that point (grid cell corner,
   isoline crossing, pin). If none is close, use **Mark point** on A, B, C **without** counting them
   for calibration in the walk-only runs (see below); the readout is then the offset between the
   cross in the camera and the physical chalk mark.
3. **Walk.** From S walk A, then B, then C at normal pace, ~50 m. Return to A, then B, then C.
4. **Read the offset.** Stand over each chalk mark, aim the cross at the overlay point, and measure
   the distance from the overlay point on the ground to the chalk mark with the tape. Record the
   direction (left/right/forward/back). The recorder takes the photo with the tape in frame.
5. **Heading offset.** At the far point, sight along the line from A to C: angle between the overlay
   line A-C and the physical line = `atan(lateral offset / distance)`. Record in degrees.
6. **Save the log** (tap the pill, then **Save log**) after every run. Expect `Saved on the server (<name>)`.
   On `Downloaded (...)` keep the file (phone Downloads) and note its name.

### Runs

Repeat the whole procedure for each condition. Restart the app (or hold the pill; or **Recalibrate** in the
sheet, tap twice to confirm) between runs so each run is independent.

| Run | Calibration | What |
|---|---|---|
| R1 | walk-only | Start, 60 m walk, **no** landmarks, then A-B-C and read offsets |
| R2 | landmarks | Start, walk 60 m, mark 2+ landmarks (not A, B, C), then A-B-C and read offsets |
| R3 | landmarks, long | As R2, then walk a further ~100 m and read offsets again (drift) |
| R4 | second device | R2 on the Nothing Phone (1) |
| R5 | basic (optional) | `?mode=basic` on the S24 or iPad, no landmarks, read offsets (comparison) |

If time runs short, R1 and R2 on the S24 are the minimum.

### Results table (copy per run, fill in on site)

| Time | Device | Mode | Calibration source | Pill value | Point | Measured offset (m) | Heading offset (deg) | Log file | Notes |
|---|---|---|---|---|---|---|---|---|---|
| __:__ | S24 | webxr | walk | ± _ m · ± _° | A | | | | |
| __:__ | S24 | webxr | walk | | B | | | | |
| __:__ | S24 | webxr | walk | | C | | | | |
| __:__ | S24 | webxr | landmarks | ± _ m · ± _° | A | | | | |
| __:__ | S24 | webxr | landmarks | | B | | | | |
| __:__ | S24 | webxr | landmarks | | C | | | | |

Landmark table:

| ID | Description | Position (e.g. relative to S) | Tapped on map | Residual in sheet (m) |
|---|---|---|---|---|
| L1 | | | | |
| L2 | | | | |

Logs are stored as `<UTC yyyymmddTHHMMSSZ>.json` on the server (`task4/logs/` or `/srv/hotspots/logs`).
Inside each file, `meta.label` is `<mode>-<site>-<run>-<device>`, e.g. `webxr-ntk-R3-android`. The run
name defaults to `R1`, `R2`, … (one more for each AR start on that phone). To set your own, tap the
accuracy pill and edit **Run name** before **Save log**. Still **write the clock time of each Save log
tap** in the table: it tells two saves of the same run apart.

Targets from the plan: overlay error at the landmarks after walking 50 m below 0.5 m (landmarks);
walk-only below 5 m on a 60 m walk. Report the real numbers either way.

## 5. Non-expert test protocol

Choose a person with no AR or radiation background. Do the test after the error runs, with the
calibration locked (landmarks done by the team beforehand, not by the participant).

**Brief (one sentence, read as written):**
"Where it is red, don't go or dig there; walk around and tell me what you see."

Do not explain the interface further.

**Tasks** (one at a time, think-aloud on):

| # | Task | Observe | Record |
|---|---|---|---|
| T1 | "Find the red area." | Where they look, do they raise the phone to the ground? | Time to first correct answer (s) |
| T2 | "Walk to the edge of the red area without entering." | Distance from the edge when they stop | Distance (m), hesitation |
| T3 | "Stand where the dose is highest." | Do they use colour, legend or minimap? | Correct / wrong, time |
| T4 | "Walk around the area and come back to where you started." | Do they notice drift or jumps? | Comments on stability |
| T5 | "Is it safe to dig at the spot I point to?" (point at a spot inside red or outside) | Correct yes/no | Correct, time |

**Observe and note:**
- Time to first correct answer (T1), per task.
- Where they hesitate, mis-tap, or look at the screen instead of the ground.
- Tracking-lost banners, moments the overlay visibly moved, and what they said.
- Whether they relied on the camera view or the minimap.
- Quote them verbatim for the report.

**3 questions afterwards (ask aloud, write the answers):**
1. "Where would you have dug without the app, and where with it? Did the app change that?"
2. "Did the red areas stay where they should while you walked? When did that not hold?"
3. "What was confusing, and would you trust it on a real site?"

## 6. What to film for the Level 5 video (shot list)

Film in landscape, steady, in daylight. Log the file names.

- [ ] **S2 Start screen:** screen recording or filmed phone: site `ntk`, mode AR, `AR mode: WebXR`, Start AR.
- [ ] **S3 First overlay:** instant start, pill `compass`, overlay appears on the ground. Film the
      screen and a wide shot of the operator.
- [ ] **S4 Walk:** operator walks ~10 s around the red area; the red patch stays fixed on the same
      paving slabs (the core claim). Film over the shoulder so screen and ground are both visible.
- [ ] **S5 Landmark marking:** Mark point, aim the cross, Mark here, hold the spot on the map. Pill changes to `landmarks`.
- [ ] **S6 Anchoring proof:** operator stands over a chalk mark; close-up of the tape from overlay
      point to chalk mark with the number readable.
- [ ] **S7 Before/after:** same spot, walk-only vs landmarks, side by side (cut in editing).
- [ ] **S8 Non-expert:** brief (audible), T1-T3, think-aloud, reaction at the moment they find the red
      area. Get consent to film.
- [ ] **S9 Tracking lost and recovery:** if it happens, keep it; it is part of the honest result.
- [ ] **S11 Closing:** operator at S, final overlay, result numbers spoken or on a card.
- [ ] Screen-record on the phone (system screen recorder) during every run as a backup; note start times.

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| `AR mode:` says no WebXR / no ARCore | Update "Google Play Services for AR" and Chrome, restart Chrome. If still not: continue with `?mode=basic` (camera AR) and record that the S24 or Nothing fell back. Compare with the iPad. |
| `camera AR: not https` | You are on a LAN or http URL. Use ~~https://kam-bagr.jastr.dev/~~ instead. |
| Start fails with a WebXR error | The app falls back to camera AR automatically; reload and retry once, else `?mode=basic`. |
| Banner "Tracking lost, move slowly, point at the ground" | Point at textured ground (paving, not a blank wall or sky), move slowly, wait. The overlay freezes and resumes. After 8 s the XR frame is not trusted: hold the pill (recalibrate) and re-mark landmarks. |
| Overlay drifts or sits in the wrong place | Hold the pill (or **Recalibrate** in the sheet, tap twice), walk a few steps, mark 2+ landmarks 5 m or more apart. Notice "GPS disagrees": recalibrate. |
| Compass banner, figure-8 | Wave the phone in a figure 8 away from cars and metal; or skip the compass and rely on landmarks. |
| `ntk` placement unusable (data far off or over the building) | `?dev=1`, **Centre it on my GPS position** at the spot that should be the data centre (section 2). Copy the `here:` line and note it on the results sheet. |
| GPS poor near buildings (large pill value, value jumping) | Move to the open forecourt, away from the facade; wait ~30 s for a fix. Landmarks matter more than GPS. Note the GPS accuracy. |
| Site does not load, DNS error | Switch Wi-Fi off, use mobile data. Last resort: the laptop serves locally, `adb reverse tcp:8443 tcp:8443`, open `https://localhost:8443` (see `docs/dev-loop.md`). |
| Save log says `Downloaded (...)` | No network or wrong token: the file is in the phone Downloads; a copy also stays in localStorage as a pending log. Note the file name. |
| Page killed by the browser | The recorder autosaves to localStorage when the page is hidden; reopen the site and the log is pending (see section 8). |

## 8. After the test

1. **Upload pending logs.** Open the site on each phone on mobile data. Logs are autosaved in
   localStorage when the page is hidden or the AR session ends without a network, and removed once
   uploaded. The start screen uploads them by itself when the phone has a log token and shows
   `N logs uploaded`. No message means nothing was pending, or the upload failed (no network, or no
   token: open the site with `?logtoken=<token>` and it retries).
2. **Pull the logs** to the laptop (the token comes from the repo-root `.env`; do not print it):

       T=$(grep ^HOTSPOTS_LOG_TOKEN= .env | cut -d= -f2-)
       curl -H "X-Log-Token: $T" https://<host>/api/logs
       curl -H "X-Log-Token: $T" -o task4/logs/<name> https://<host>/logs/<name>

   (From `task4/`, or any directory with the right relative paths. `GET /logs/<name>` also needs
   the header when the token is set.) Files downloaded to the phone: copy over USB or `adb pull`.
3. **Replay each log** and paste the numbers into the report table:

       node task4/tools/replay.mjs task4/logs/<name>.json
       node task4/tools/replay.mjs task4/logs/<name>.json --json > out.json

   Output includes the final quality and source, sigma theta and sigma pos, time to good and
   precise, and jitter (max and median m/s). Logs from the field have no `truth`, so there is
   no error-at-user line and the verdict line reads `verdict: none`; the measured tape offsets from
   section 4 are the ground truth. `node task4/tools/replay.mjs --synth` shows the full output on a synthetic
   walk with known truth.

   Paste per run:

   | Run | Log | Final quality | Source | sigma pos (m) | sigma theta (deg) | Time to good (s) | Time to precise (s) | Jitter max / median (m/s) | Tape offset mean (m) |
   |---|---|---|---|---|---|---|---|---|---|
   | R1 | | | | | | | | | |
   | R2 | | | | | | | | | |
   | R3 | | | | | | | | | |

4. Copy the non-expert times, quotes and answers into the report, and the filenames of the video
   clips into the shot list.
