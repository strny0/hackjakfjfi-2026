# Gaussian splats and VR: worth it for these judges? (2026-12-05)

## Who judges Task 4

**The task authors and guarantors:**
- Ing. Václav Štěpán, Ph.D.
- Ing. Martin Kaschner

Both are at the CTU FNSPE Department of Dosimetry and Application of Ionising Radiation.

**Their company.** They have none. They are academics, and their "customers" are the drone and radiometry community. Their group, with Charles University, runs four Czech reference sites for UAV radiometric surveys. Manufacturers and operators use them to intercompare systems and software (TAČR SS06010467).

**Research profile:**
- Monte Carlo detector response matrices (MCNP; Štěpán also works with Geant4 and Geant4-DNA at NPI CAS / CRREAT).
- Spectrum unfolding.
- Window stripping vs response-function LSQ.
- **Statistical errors of dose quantities from small drone detectors.** This was their June 2026 talk.
- Low-cost UAV surveys (the Třebsko 2026 study).
- Štěpán has edited the *Dny radiační ochrany* proceedings for a decade, which puts him in the core of the Czech radiation-protection community.

**What the mentor said in the briefing** (knowledge-base/tema4_summary.md):
- "2D map + GPS: we can do that, we don't need it" (07:15).
- The open question is whether AR actually works in practice for a non-expert. A properly tested negative result is acceptable.
- Anchoring to real coordinates is the key requirement.
- **VR headset: no.** It is unsafe on site: the user can fall and the headset breaks (09:35).
- A tablet is preferred. Delivery is by link or QR code.

**The jury's view:** spectroscopists who trust numbers with uncertainties, reproducibility (they run intercomparisons), and field practicality for a non-expert operator. The rubric gives 0 points for photorealism. L4 asks for "3D over terrain and orthophoto, in the right place", which we already have from Google 3D Tiles (results/tabletop.mp4).

## VR

**Verdict: do not build an on-site VR mode.** The mentor ruled it out explicitly. Pitching it signals that we didn't listen.

The one framing that fits is **mixed reality in the presentation room, not on the site.** The assignment allows "a miniature of the site on a table in AR" for L4, and we already have that path:
- The `room` site (web/js/room.js) shrinks the grid between two tape marks.
- WebXR `immersive-ar` with hit-test runs in the Quest browser with passthrough, as well as on the phone.

So "VR" costs about 0 h of code: put the two tape marks ~1 m apart on the jury table during the 5-minute final and hand them the tablet. If a Quest 3 is available, the same URL works in its browser. It is a demo-day prop, not a deliverable, so rehearse it once.

**Optional, ~2 h:** a "dose as height" extrusion for the room/miniature scale only. Hotspots become hills, which reads well at table scale and is meaningless at 1:1. Only build it after everything in "Do first" below.

## Gaussian splats

**What we have:** a trained splat of 28. října street from Prague REALMAP (branch `stepan-gsplat`, viewer `web/realmap.html`). It is **CC BY-NC**, so it can't go in the MIT/CC BY-SA repo. It is a place that has nothing to do with the survey, and it is a simulator backdrop. For these judges it is a decoration, and a confusing one ("why is our brownfield in Old Town?").

**Verdict: don't ship the REALMAP splat. A splat of our own L5 field site could earn real credit, but only as a by-product of the field video and only if it serves anchoring evidence.**

1. **Anchoring evidence (the mentor's core question).**
   - Film the L5 walk-through with a second camera, as already required.
   - Put a physical cone on the relocated hotspot #2 or #3 position, measured with tape from the orthophoto landmarks.
   - Train a splat from ~2 min of phone video of the same field: RTX 3090, the pipeline from `stepan-gsplat`, ~1 h total.
   - Show the dose overlay and our recorded AR trajectory (recorder.js logs) inside the splat. Viewers then see the cone and the red zone line up from any angle.

   That is a third-person, replayable view of "the marker stays on the same physical spot". Nobody else will have it, and it speaks to the judges' own question, not to taste.

2. **Future-work slide, 0 h.** Their drones carry cameras. The same UAV flight that does the gamma survey can produce photogrammetry, then a splat, then a site twin with dose and per-nuclide layers. One slide and one screenshot. This connects to their reference-site work without claiming anything.

**Costs and risks:**
- The repo can't hold a big .ply/.spz: put it online and link it from demo/.
- Splats need a calm, textured scene. A grass field is poor; a car park or a building edge works better.
- **It must not eat the day.** The deadline is today, 23:59.

## Do first (what these judges score and probe)

1. Merge to `main`, re-run results, then the L5 field video (25 points, not recorded yet).
2. **Landmark-lock flaw:** the calibration research found that two marks 5 m apart give ~4.9° heading error, which is ~4.2 m at a hotspot 50 m away. Meanwhile σ is computed at the user and can say "precise". Gate "Dig here" on predicted σ at the hotspot. See 2026-12-06-calibration-sota.md, top 5 #1, and judge review #4/#5.
3. **Uncertainty first.** We already write `maps/*_err.tif`. A "± uncertainty" layer toggle and Currie L_C / L_D in nuclides.md speak to their June 2026 topic directly.
4. **Hotspot #1 dose-vs-spectrum mismatch:** judge review #2. A spectroscopist will see it.
5. **A 10-minute non-expert test** (time to find a hotspot, metres off). This answers the mentor's open question literally, and is worth more on stage than any splat.

Sources:
- [Methods for analysing data from in-situ ground-based and UAS-borne scintillation gamma spectrometry (Acta Polytechnica)](https://ojs.cvut.cz/ojs/index.php/ap/article/view/11511)
- [businessinfo.cz: CTU/UK reference sites for drone radiometry](https://www.businessinfo.cz/clanky/ceske-firmy-mohou-diky-vyzkumu-cvut-a-uk-presneji-testovat-drony-pro-mereni-radioaktivity/)
- [Indico FJFI 2026: reference sites talk](https://indico.fjfi.cvut.cz/event/376/contributions/6595/)
- [Indico FJFI 2026: statistical errors of airborne dose quantities](https://indico.fjfi.cvut.cz/event/376/contributions/6620/)
- [NPI CAS CRREAT team: Václav Štěpán](https://www.ujf.cas.cz/en/research-development/large-research-infrastructures-and-centres/crreat/research-team/Vaclav-Stepan.html)
- [Třebsko UAV survey 2026](https://reference-global.com/article/10.2478/nuka-2026-0002)
