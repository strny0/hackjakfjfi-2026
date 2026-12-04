// Simulator mode: first-person WASD walker over Cesium (Google 3D tiles or open data), data on the ground,
// hotspot guidance, 3D minimap, tabletop orbit view (T).
import { siteMapper, enuToLl, llToEnu } from './geo.js';
import { guidance, nearestFirst, insideOffLimits, featuresToSite, hotspotsFromGeojson } from './guidance.js';
import { createViewer, addDataLayers, groundHeight } from './cesium-scene.js';
import { createMinimap } from './minimap.js';
import { createHud } from './ui.js';
import { GpsCompassFusion } from './fusion.js';

const WALK_MPS = 1.4;
const RUN_FACTOR = 3;
const YAW_DPS = 70;      // arrow keys
const PITCH_DPS = 45;
const DRAG_DEG_PER_PX = 0.2;
const GPS_SIGMA_M = 3;
const ORBIT_DPS = 6;     // tabletop auto-orbit
const D2R = Math.PI / 180;

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

/** Entry point used by start.js. */
export async function start({ results, siteId, googleKey = null, root = null, view = null, ionToken = null }) {
  if (root) root.hidden = true;
  return startSimulator(document.body, results, siteId, { googleKey, view, ionToken });
}

// --- Simulated GPS noise hook ------------------------------------------------------------------------
// Same fusion path as camera AR (fusion.js): simulated GPS fixes (σ = 3 m, 1 Hz) and the exact simulated
// compass go into GpsCompassFusion; the fused pose (extrapolated to now) comes out. Off: exact pose.
function makeGpsSimulator() {
  let fusion = null, origin = null, tFix = -Infinity;
  return {
    fusePose(truth, nowMs, noiseOn) {
      if (!noiseOn) { fusion = null; return { ...truth, accuracyM: 0 }; }
      if (!fusion) { fusion = new GpsCompassFusion(); origin = { lat: truth.lat, lon: truth.lon }; tFix = -Infinity; }
      fusion.addHeading(truth.headingDeg, nowMs);
      if (nowMs - tFix >= 1000) {
        const p = llToEnu(truth.lat, truth.lon, origin);
        fusion.addGps({ e: p.e + gauss() * GPS_SIGMA_M, n: p.n + gauss() * GPS_SIGMA_M, accuracyM: GPS_SIGMA_M, t: nowMs });
        tFix = nowMs;
      }
      const f = fusion.pose(nowMs);
      const ll = enuToLl(f.e, f.n, origin);
      return { ...truth, lat: ll.lat, lon: ll.lon, headingDeg: f.headingDeg, accuracyM: GPS_SIGMA_M, fusedAccuracyM: f.accuracyM, truth: { lat: truth.lat, lon: truth.lon } };
    },
  };
}

function fatal(root, err) {
  const box = document.createElement('div');
  box.className = 'fatal';
  box.textContent = `Simulator failed: ${err?.message || err}`;
  root.append(box);
}

/** startSimulator(root, results, siteId, {googleKey, ionToken, view: 'tabletop'|null}) */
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
    target = hotspots[0] || null;

    // Site extent in local ENU (metres about the site centre).
    const cornersEnu = m.grid.corners_wgs84.map(([lon, lat]) => mapper.toEnu(lat, lon));
    const radius = Math.max(...cornersEnu.map((c) => Math.hypot(c.e, c.n)));
    const minN = Math.min(...cornersEnu.map((c) => c.n));

    // Walker state (site ENU).
    const s = { e: 0, n: minN - 6, headingDeg: 0, pitchDeg: -12, groundM: 0, groundTarget: 0, centerGroundM: 0 };
    const exclude = () => [...layers.sources.values()].flatMap((ds) => ds.entities.values).concat(person);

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
      if (/^(Key[WASD]|Arrow(Up|Down|Left|Right)|ShiftLeft|ShiftRight|KeyQ|KeyE)$/.test(e.code)) {
        keys.add(e.code);
        if (e.code.startsWith('Arrow')) e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => keys.delete(e.code));
    window.addEventListener('blur', () => keys.clear());

    const canvas = viewer.canvas;
    canvas.style.touchAction = 'none';
    let drag = null;
    canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointermove', (e) => {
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
    const endDrag = () => { drag = null; };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('wheel', (e) => {
      if (!tabletop) return;
      e.preventDefault();
      orbit.range = Math.max(15, Math.min(2000, orbit.range * Math.exp(e.deltaY * 0.001)));
    }, { passive: false });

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
    const help = Object.assign(document.createElement('small'), {
      className: 'help',
      textContent: 'W A S D walk · Shift ×3 · drag or arrow keys look · T tabletop · M / click minimap to enlarge',
    });
    hud.controls.append(noiseLbl, ttBtn, help);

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

      // Move
      const fwd = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
      const side = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
      if (fwd || side) {
        const v = WALK_MPS * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? RUN_FACTOR : 1) * dt / Math.hypot(fwd, side);
        const h = s.headingDeg * D2R;
        s.e += v * (fwd * Math.sin(h) + side * Math.cos(h));
        s.n += v * (fwd * Math.cos(h) - side * Math.sin(h));
      }
      const yaw = (keys.has('ArrowRight') || keys.has('KeyE') ? 1 : 0) - (keys.has('ArrowLeft') || keys.has('KeyQ') ? 1 : 0);
      const pit = (keys.has('ArrowUp') ? 1 : 0) - (keys.has('ArrowDown') ? 1 : 0);
      s.headingDeg = (s.headingDeg + yaw * YAW_DPS * dt + 360) % 360;
      s.pitchDeg = Math.max(-89, Math.min(60, s.pitchDeg + pit * PITCH_DPS * dt));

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
        hud.setOffLimits(Number.isFinite(offLevel) && insideOffLimits(pose, offFeatures, offLevel));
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

    // Minimap: a failure must not kill the simulator.
    createMinimap(miniEl, results, mapper, { googleKey: opts.googleKey, ionToken: opts.ionToken, hotspots })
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
