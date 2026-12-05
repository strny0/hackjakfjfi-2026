// Simulator mode: first-person WASD walker over Cesium (Google 3D tiles or open data), data on the ground,
// hotspot guidance, 3D minimap, tabletop orbit view (T).
import { siteMapper, enuToLl, llToEnu } from './geo.js';
import { guidance, nearestFirst, bufferRadiusM, offLimitsProximity, featuresToSite, hotspotsFromGeojson } from './guidance.js';
import { createViewer, addDataLayers, addSessionMarks, groundHeight } from './cesium-scene.js';
import { sessionHotspots } from './session.js';
import { followSession } from './manager-bar.js';
import { createMinimap } from './minimap.js';
import { createHud } from './ui.js';
import { DRAG_DEG_PER_PX, GPS_SIGMA_M, WALK_KEYS, makeGpsSimulator, stepWalk } from './walker.js';
import { parseAt, simBackHref, site3dHref, wheelPx, zoomPast } from './site3d-core.js';

const ORBIT_DPS = 6;     // tabletop auto-orbit
const MIN_RANGE = 15, MAX_RANGE = 2000;   // tabletop orbit range (m)
const PINCH_PAST_PX = 80; // pinch on past the closest tabletop range (or in, in first person) to switch views
const AT_MAX_M = 5000;   // ?at= further than this from the site is ignored
const D2R = Math.PI / 180;

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

/** Entry point used by start.js. */
export async function start({ results, siteId, googleKey = null, root = null, view = null, ionToken = null, digSession = null, editKey = null }) {
  if (root) root.hidden = true;
  return startSimulator(document.body, results, siteId, { googleKey, view, ionToken, digSession, editKey });
}

function fatal(root, err) {
  const box = document.createElement('div');
  box.className = 'fatal';
  box.textContent = `Simulator failed: ${err?.message || err}`;
  root.append(box);
}

/** startSimulator(root, results, siteId, {googleKey, ionToken, view: 'tabletop'|null, digSession, editKey}) */
export async function startSimulator(root, results, siteId, opts = {}) {
  const app = document.createElement('div');
  app.className = 'app sim';
  const viewEl = document.createElement('div');
  viewEl.className = 'view';
  const miniEl = document.createElement('div');
  miniEl.className = 'minimap';
  app.append(viewEl, miniEl);
  root.append(app);

  let layers = null, mini = null, target = null, hotspots = [];
  let hud;
  try {
    hud = createHud(app, results, {
      onLayerToggle: (id, on) => { layers?.setVisible(id, on); mini?.setVisible(id, on); },
      onTargetSelect: (hs) => { target = hs; mini?.setTarget(hs); listDirty = true; },
    });
  } catch (e) { fatal(app, e); console.error(e); throw e; }
  let listDirty = true;
  const errors = [];
  const status = (extra = {}) => hud.setStatus(extra);
  status({ message: 'Loading 3D scene…' });

  try {
    const Cs = globalThis.Cesium;
    if (!Cs) throw new Error('Cesium library not loaded (CDN blocked/offline?)');
    const m = results.manifest;
    const mapper = siteMapper(m, siteId);

    if (m.hotspots) {
      try { hotspots = hotspotsFromGeojson(await results.json(m.hotspots), mapper); } catch (e) { errors.push(`hotspots: ${e.message}`); }
    }
    let offFeatures = [];
    const isoLayer = m.layers.find((l) => l.id === 'isolines') || m.layers.find((l) => l.kind === 'lines' && l.property === 'level_uSv_h');
    if (isoLayer) {
      try { offFeatures = featuresToSite(await results.json(isoLayer.file), mapper); } catch (e) { errors.push(`isolines: ${e.message}`); }
    }
    const offLevel = Number(m.off_limits_uSv_h);

    const viewer = await createViewer(viewEl, { googleKey: opts.googleKey, ionToken: opts.ionToken });
    const info = viewer.hsInfo;
    const scene = viewer.scene;
    scene.screenSpaceCameraController.enableInputs = false;
    // Put the camera above the site at once so tiles start streaming while we set up.
    viewer.camera.setView({ destination: Cs.Cartesian3.fromDegrees(mapper.origin.lon, mapper.origin.lat, 600) });

    layers = await addDataLayers(viewer, results, mapper, { hotspots, lineWidth: 4 });
    errors.push(...layers.errors);
    // Dig session: the list is the plan (pipeline hotspots in order, then custom pits / sources); its spots and
    // measurements are drawn as extra marks and follow the manager's live edits.
    const allHs = hotspots;
    let marks = null;
    if (opts.digSession) {
      hotspots = sessionHotspots(allHs, opts.digSession, mapper);
      try { marks = await addSessionMarks(viewer, mapper); marks.update(opts.digSession); } catch (e) { errors.push(`session marks: ${e.message}`); }
    }
    target = hotspots[0] || null;

    // Site extent in local ENU (metres about the site centre).
    const cornersEnu = m.grid.corners_wgs84.map(([lon, lat]) => mapper.toEnu(lat, lon));
    const radius = Math.max(...cornersEnu.map((c) => Math.hypot(c.e, c.n)));
    const minN = Math.min(...cornersEnu.map((c) => c.n));

    // Walker state (site ENU).
    const s = { e: 0, n: minN - 6, headingDeg: 0, pitchDeg: -12, groundM: 0, groundTarget: 0, centerGroundM: 0 };
    // ?at=lat,lon[,heading] (WGS84, heading in degrees from true north) starts the walker there, e.g. from
    // site3d.html's "Open in simulator". Read here because start.js passes no start position.
    const at = parseAt(new URLSearchParams(location.search).get('at'));
    if (at) {
      const p = llToEnu(at.lat, at.lon, mapper.origin);
      if (Math.hypot(p.e, p.n) < AT_MAX_M) Object.assign(s, { e: p.e, n: p.n, headingDeg: at.headingDeg });
    }
    const exclude = () => [...layers.sources.values(), ...(marks ? [marks.source] : [])].flatMap((ds) => ds.entities.values).concat(person);

    const person = viewer.entities.add({
      show: false,
      position: Cs.Cartesian3.fromDegrees(mapper.origin.lon, mapper.origin.lat, 0.85),
      cylinder: { length: 1.7, topRadius: 0.25, bottomRadius: 0.25, material: Cs.Color.fromCssColorString('#2b8cff') },
      point: { pixelSize: 10, color: Cs.Color.fromCssColorString('#2b8cff'), outlineColor: Cs.Color.WHITE, outlineWidth: 2, disableDepthTestDistance: Number.POSITIVE_INFINITY },
    });

    async function sampleGround(lat, lon) {
      if (info.mode === 'open') return 0;
      const pts = [[0, 0], [1.2, 0], [-1.2, 0], [0, 1.2], [0, -1.2]].map(([de, dn]) => enuToLl(de, dn, { lat, lon }));
      const hs = await Promise.all(pts.map((p) => groundHeight(viewer, p.lat, p.lon, exclude()).catch(() => null)));
      const ok = hs.filter(Number.isFinite);
      return ok.length ? Math.min(...ok) : null; // min: ignore poles / tree crowns / car roofs next to the user
    }

    // Google -> open-data fallback can fire at any time (also during the initial sampling below):
    // the globe is then flat at 0 m, so drop any tile heights. The frame loop picks up s.modeChanged.
    const flatGround = () => { s.groundM = s.groundTarget = s.centerGroundM = 0; s.modeChanged = true; };
    info.onChange = flatGround;
    const startLl = enuToLl(s.e, s.n, mapper.origin);
    if (info.mode !== 'open') {
      status({ message: 'Sampling ground height…' });
      const [g0, gc] = await Promise.all([
        withTimeout(sampleGround(startLl.lat, startLl.lon), 15000).catch(() => null),
        withTimeout(sampleGround(mapper.origin.lat, mapper.origin.lon), 15000).catch(() => null),
      ]);
      if (info.mode === 'open') flatGround(); // fell back while sampling: tile heights are stale
      else {
        if (Number.isFinite(g0)) s.groundM = s.groundTarget = g0; else errors.push('ground height unknown at start (using 0 m)');
        s.centerGroundM = Number.isFinite(gc) ? gc : s.groundM;
      }
    }

    // --- Input -------------------------------------------------------------------------------------
    const keys = new Set();
    let tabletop = false, noiseOn = false;
    const orbit = { headingDeg: 0, pitchDeg: -35, range: Math.max(60, 2.4 * radius), userUntil: 0 };
    const isField = (t) => t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) && t.type !== 'checkbox';
    window.addEventListener('keydown', (e) => {
      if (isField(e.target)) return;
      if (e.code === 'KeyT' && !e.repeat) { setTabletop(!tabletop); return; }
      if (e.code === 'KeyM' && !e.repeat) { mini?.expand(!miniEl.classList.contains('expanded')); return; }
      if (WALK_KEYS.test(e.code)) {
        keys.add(e.code);
        if (e.code.startsWith('Arrow')) e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => keys.delete(e.code));
    window.addEventListener('blur', () => keys.clear());

    const canvas = viewer.canvas;
    canvas.style.touchAction = 'none';
    let drag = null, pinch = null;
    const pointers = new Map();
    const fingerGap = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    canvas.addEventListener('pointerdown', (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.setPointerCapture(e.pointerId);
      if (pointers.size === 2) { drag = null; const d = fingerGap(); pinch = { d, edge: d }; }
      else if (pointers.size === 1) drag = { x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener('pointermove', (e) => {
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pointers.size >= 2) { pinchTo(fingerGap()); return; }
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag = { x: e.clientX, y: e.clientY };
      if (tabletop) {
        orbit.headingDeg -= dx * DRAG_DEG_PER_PX;
        orbit.pitchDeg = Math.max(-89, Math.min(-5, orbit.pitchDeg - dy * DRAG_DEG_PER_PX));
        orbit.userUntil = performance.now() + 4000;
      } else {
        s.headingDeg = (s.headingDeg - dx * DRAG_DEG_PER_PX + 360) % 360;
        s.pitchDeg = Math.max(-89, Math.min(60, s.pitchDeg + dy * DRAG_DEG_PER_PX));
      }
    });
    const endDrag = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      const [rest] = pointers.values();
      drag = pointers.size === 1 ? { ...rest } : null;
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    // Zoom: the tabletop range; zooming on past the closest range stands you at the orbit target in first
    // person (same heading), zooming out in first person goes back to the tabletop. Two wheel notches past the
    // limit (zoomPast) or PINCH_PAST_PX of pinch, so the notch or pinch that reaches the limit does not switch.
    const past = { sum: 0, t: 0 };
    function standAtTarget() {
      Object.assign(s, { e: 0, n: 0, headingDeg: ((orbit.headingDeg % 360) + 360) % 360, pitchDeg: -12 });
      s.groundM = s.groundTarget = s.centerGroundM;
      lastSample.t = 0;   // sample the ground here on the next frame
      setTabletop(false);
    }
    function backToTabletop() {
      setTabletop(true);
      orbit.range = Math.max(orbit.range, 40);
    }
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const px = -wheelPx(e), now = performance.now();   // > 0: zoom in
      if (!tabletop) { if (zoomPast(past, -px, now)) backToTabletop(); return; }
      if (orbit.range <= MIN_RANGE) { if (zoomPast(past, px, now)) standAtTarget(); return; }
      past.sum = 0;
      orbit.range = Math.max(MIN_RANGE, Math.min(MAX_RANGE, orbit.range * Math.exp(-px * 0.001)));
    }, { passive: false });
    function pinchTo(d) {
      // pinch.edge: the finger gap where the limit was reached (tabletop) or the widest gap (first person).
      if (!tabletop) {
        pinch.edge = Math.max(pinch.edge, d);
        if (pinch.edge - d > PINCH_PAST_PX) { pinch = null; backToTabletop(); }
        return;
      }
      if (orbit.range <= MIN_RANGE && d > pinch.d) {
        if (d - pinch.edge > PINCH_PAST_PX) { pinch = null; standAtTarget(); }
        return;
      }
      orbit.range = Math.max(MIN_RANGE, Math.min(MAX_RANGE, orbit.range * pinch.d / Math.max(1, d)));
      orbit.userUntil = performance.now() + 4000;
      pinch.d = pinch.edge = d;
    }

    function setTabletop(on) {
      tabletop = !!on;
      person.show = tabletop;
      if (!tabletop) viewer.camera.lookAtTransform(Cs.Matrix4.IDENTITY);
      else orbit.headingDeg = s.headingDeg;
      ttBtn.textContent = tabletop ? 'First-person view (T)' : 'Tabletop view (T)';
      statusDirty = true;
    }

    // --- Simulator controls in the HUD ----------------------------------------------------------------
    const noiseCb = Object.assign(document.createElement('input'), { type: 'checkbox', id: 'sim-noise' });
    noiseCb.addEventListener('change', () => { noiseOn = noiseCb.checked; statusDirty = true; });
    const noiseLbl = document.createElement('label');
    noiseLbl.htmlFor = 'sim-noise';
    noiseLbl.append(noiseCb, ` Simulated GPS noise (σ ${GPS_SIGMA_M} m)`);
    const ttBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Tabletop view (T)' });
    ttBtn.addEventListener('click', () => { setTabletop(!tabletop); ttBtn.blur(); });
    // Walk in 3D: the same results and site on site3d.html (map -> photo scan), Back returns here.
    const zip = results.base?.protocol === 'zip:';
    const walk3d = Object.assign(document.createElement('button'), {
      type: 'button', disabled: zip,
      textContent: zip ? 'Walk in 3D (needs results from a URL, not a zip)' : 'Walk in 3D',
    });
    walk3d.addEventListener('click', () => {
      const resultsHref = results.base.href;
      const here = { ...enuToLl(s.e, s.n, mapper.origin), headingDeg: s.headingDeg };   // site3d starts walking here
      location.href = site3dHref({ resultsHref, siteId, place: m.sites?.[siteId], at: here,
        back: simBackHref(location.href, { resultsHref, siteId, at: here }) });
    });
    const help = Object.assign(document.createElement('small'), {
      className: 'help',
      textContent: 'W A S D walk · Shift ×3 · drag or arrow keys look · T tabletop · zoom in or out to switch · M / click minimap to enlarge',
    });
    hud.controls.append(noiseLbl, ttBtn, walk3d, help);

    // --- Frame loop ------------------------------------------------------------------------------------
    const gps = makeGpsSimulator();
    const listeners = new Set();
    let last = performance.now(), lastSlow = 0, statusDirty = true, sampling = false, lastSample = { t: 0, e: s.e, n: s.n };
    let pose = null;

    scene.preUpdate.addEventListener(() => {
      const now = performance.now();
      if (s.modeChanged) { s.modeChanged = false; statusDirty = true; }
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;

      stepWalk(s, keys, dt);

      const ll = enuToLl(s.e, s.n, mapper.origin);

      // Ground height (async, smoothed)
      if (!sampling && info.mode !== 'open' && (Math.hypot(s.e - lastSample.e, s.n - lastSample.n) > 0.7 || now - lastSample.t > 2000)) {
        sampling = true;
        lastSample = { t: now, e: s.e, n: s.n };
        withTimeout(sampleGround(ll.lat, ll.lon), 5000)
          .then((g) => { if (Number.isFinite(g) && info.mode !== 'open') s.groundTarget = g; })
          .catch(() => {})
          .finally(() => { sampling = false; });
      }
      s.groundM += (s.groundTarget - s.groundM) * Math.min(1, dt * 4);

      // Camera
      const eye = Number(m.eye_height_m) || 1.6;
      if (tabletop) {
        if (now > orbit.userUntil) orbit.headingDeg += ORBIT_DPS * dt;
        const center = Cs.Cartesian3.fromDegrees(mapper.origin.lon, mapper.origin.lat, s.centerGroundM);
        viewer.camera.lookAt(center, new Cs.HeadingPitchRange(orbit.headingDeg * D2R, orbit.pitchDeg * D2R, orbit.range));
        person.position = Cs.Cartesian3.fromDegrees(ll.lon, ll.lat, s.groundM + 0.85);
      } else {
        viewer.camera.setView({
          destination: Cs.Cartesian3.fromDegrees(ll.lon, ll.lat, s.groundM + eye),
          orientation: { heading: s.headingDeg * D2R, pitch: s.pitchDeg * D2R, roll: 0 },
        });
      }

      // Pose -> (GPS noise hook / fusion) -> listeners
      const truth = { lat: ll.lat, lon: ll.lon, headingDeg: s.headingDeg, pitchDeg: s.pitchDeg, groundM: s.groundM, t: now };
      pose = gps.fusePose(truth, now, noiseOn);
      for (const cb of listeners) { try { cb(pose); } catch (e) { console.error(e); } }

      // HUD (guidance every frame, list/status at 4 Hz)
      hud.setGuidance(target ? { ...guidance(pose, target), target } : null);
      if (now - lastSlow > 250 || listDirty || statusDirty) {
        lastSlow = now;
        hud.setHotspots(nearestFirst(hotspots, pose), target?.id ?? null);
        listDirty = false;
        const bufR = bufferRadiusM(pose.accuracyM); // zone grown by the GPS 1-sigma
        hud.setOffLimits(Number.isFinite(offLevel) && offLimitsProximity(pose, offFeatures, offLevel, bufR), bufR);
        if (statusDirty) {
          const notes = [...info.notes, ...errors].join(' · ');
          status({ gpsAccuracyM: pose.accuracyM, tracking: tabletop ? 'tabletop view' : 'simulated walk', message: notes, error: errors.length > 0 });
          statusDirty = false;
        }
      }
    });

    const api = {
      viewer,
      onPose(cb) { listeners.add(cb); return () => listeners.delete(cb); },
      getPose: () => pose,
      setTabletop,
      setTarget(hs) { target = hs; mini?.setTarget(hs); listDirty = true; },
      teleport(lat, lon, headingDeg = s.headingDeg) {
        const p = llToEnu(lat, lon, mapper.origin);
        s.e = p.e; s.n = p.n; s.headingDeg = headingDeg;
      },
      hotspots,
    };
    globalThis.hsSim = api; // automation hook (video recording, debugging)

    if (opts.view === 'tabletop') setTabletop(true);

    if (opts.digSession) {
      api.session = followSession({
        session: opts.digSession, editKey: opts.editKey, manifest: m, siteId, getPose: () => pose, parent: app, via: 'sim',
        onSession: (sess) => {
          marks?.update(sess);
          hotspots = sessionHotspots(allHs, sess, mapper);
          const keep = target && hotspots.find((h) => h.id === target.id);
          if (keep !== target) { target = keep || hotspots[0] || null; mini?.setTarget(target); }
          listDirty = true;
        },
      });
    }

    // Minimap: a failure must not kill the simulator.
    createMinimap(miniEl, results, mapper, { googleKey: opts.googleKey, ionToken: opts.ionToken, hotspots: allHs })
      .then((mm) => {
        mini = mm;
        for (const id of [...m.layers.map((l) => l.id), 'hotspots']) {
          const cb = document.getElementById(`lt-${id}`);
          if (cb) mm.setVisible(id, cb.checked);
        }
        mm.setTarget(target);
        api.onPose((p) => mm.update(p));
      })
      .catch((e) => { miniEl.hidden = true; errors.push(`minimap: ${e.message || e}`); statusDirty = true; console.error(e); });

    return api;
  } catch (e) {
    console.error(e);
    status({ message: `Simulator failed: ${e?.message || e}`, error: true });
    throw e;
  }
}
