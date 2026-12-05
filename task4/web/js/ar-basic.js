// Camera AR without WebXR (iOS Safari, any Android browser): rear camera video behind a transparent
// three.js canvas. Orientation from DeviceOrientation (gyro-stable), yaw anchored to the compass,
// position from GPS through a Kalman filter (fusion.js); manual "Align" corrections on top.
// Desktop testing: ?fakegps=lat,lon&fakeheading=deg[&fakenoise=sigma_m] feeds the same fusion path.
import * as THREE from 'three';
import { buildOverlay, setLayer, setLayerVisible, setLineResolution, setRoute, setSigmaRing } from './overlay.js';
import { fmtRoute, routeTracker } from './alara.js';
import { pitRadius } from './overlay-math.js';
import { siteMapper, llToEnu, enuToLl } from './geo.js';
import { basicSigmaAt, digSigmaEff, digSpotControlled, guidance, nearestFirst, bufferRadiusM, offLimitsProximity, featuresToSite, hotspotsFromGeojson } from './guidance.js';
import { createHud, fmtDist } from './ui.js';
import { sessionHotspots } from './session.js';
import { setSessionMarks } from './overlay.js';
import { followSession } from './manager-bar.js';
import { attachSession } from './session-ui.js';
import { createSkyline } from './skyline.js';
import { coverFovDeg } from './skyline-core.js';
import { createMinimap } from './minimap.js';
import { createSandbox } from './sandbox.js';
import {
  GpsCompassFusion, aimAtOffset, orientationQuaternion, poseQuaternion, quatMul, standAtOffset, yawQuaternion, quatHeadingDeg, wrap360,
} from './fusion.js';
import { startSensors } from './sensors.js';
import { Recorder } from './recorder.js';
import { createLiveLinkUi } from './live-link-ui.js';
import { logLabel, nextRunName } from './calib-ui.js';
import { createFramePerf } from './perf.js';
import { t as tr } from './i18n.js';

const D2R = Math.PI / 180;
const DISPLAY_TAU_S = 0.4;        // camera position easing towards the fused pose (no jumps at 1 Hz fixes)
const ORIENTATION_STALE_MS = 1000;
const ROTATE_DEG_PER_PX = 0.15;
const DEFAULT_PITCH_DEG = -30;    // view used when there is no orientation sensor (desktop)
const FOV_KEY = 'arFovDeg';
const WALK_MPS = 1.4;

const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };

const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

/** Entry point used by start.js. */
export async function start({ results, siteId, googleKey = null, root = null, ionToken = null, orientationPermission = null, digSession = null, editKey = null }) {
  if (root) root.hidden = true;
  return startBasicAr(document.body, results, siteId, { googleKey, ionToken, orientationPermission, digSession, editKey });
}

/** Parses ?fakegps=lat,lon&fakeheading=deg[&fakenoise=m&fakepitch=deg&fakeeye=m] (desktop testing). */
export function fakeParams(search) {
  const p = new URLSearchParams(search);
  const g = p.get('fakegps')?.split(',').map(Number);
  const heading = p.has('fakeheading') ? Number(p.get('fakeheading')) : null;
  if (!(g?.length === 2 && g.every(Number.isFinite)) && !Number.isFinite(heading)) return null;
  return {
    gps: g?.length === 2 && g.every(Number.isFinite) ? { lat: g[0], lon: g[1] } : null,
    headingDeg: Number.isFinite(heading) ? heading : null,
    noiseM: Number(p.get('fakenoise')) || 0,
    pitchDeg: p.has('fakepitch') ? Number(p.get('fakepitch')) : null,
    eyeM: Number(p.get('fakeeye')) || null, // desktop overview shots only
  };
}

const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

/** Fake sensors with the startSensors() callback contract; WASD moves, Q/E turns. */
function startFakeSensors(fake, { onGps, onHeading }) {
  const state = { ...fake };
  const keys = new Set();
  const down = (e) => { if (!/^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName)) keys.add(e.code); };
  const up = (e) => keys.delete(e.code);
  window.addEventListener('keydown', down);
  window.addEventListener('keyup', up);
  let last = performance.now();
  const tick = setInterval(() => {
    const now = performance.now(), dt = (now - last) / 1000;
    last = now;
    if (state.headingDeg != null) {
      const turn = (keys.has('KeyE') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
      state.headingDeg = wrap360(state.headingDeg + turn * 60 * dt);
      onHeading(state.headingDeg, now);
    }
    if (state.gps) {
      const fwd = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
      const side = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
      if (fwd || side) {
        const h = (state.headingDeg ?? 0) * D2R, v = WALK_MPS * dt;
        state.gps = enuToLl(v * (fwd * Math.sin(h) + side * Math.cos(h)), v * (fwd * Math.cos(h) - side * Math.sin(h)), state.gps);
      }
    }
  }, 33);
  const fix = () => {
    if (!state.gps) return;
    const p = fake.noiseM ? enuToLl(gauss() * fake.noiseM, gauss() * fake.noiseM, state.gps) : state.gps;
    onGps({ lat: p.lat, lon: p.lon, accuracyM: fake.noiseM || 3, t: performance.now() });
  };
  fix();
  const gpsTick = setInterval(fix, 1000);
  return () => { clearInterval(tick); clearInterval(gpsTick); window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
}

async function startCamera(video) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error(globalThis.isSecureContext === false ? 'needs https' : 'getUserMedia unsupported');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  video.srcObject = stream;
  await video.play();
  return stream;
}

/** startBasicAr(root, results, siteId, {googleKey, ionToken, orientationPermission, search}) */
export async function startBasicAr(root, results, siteId, opts = {}) {
  const m = results.manifest;
  const mapper = siteMapper(m, siteId);
  const eye = Number(m.eye_height_m) || 1.6;

  // --- DOM ---
  const app = el('div', { className: 'app ar' });
  const video = el('video', { className: 'ar-video', autoplay: true, muted: true, playsInline: true });
  video.setAttribute('playsinline', ''); video.setAttribute('muted', '');
  const view = el('div', { className: 'view' });
  const miniEl = el('div', { className: 'minimap' });
  app.append(video, view, miniEl);
  root.append(app);

  // --- State ---
  const params = new URLSearchParams(opts.search ?? location.search);
  const fusion = new GpsCompassFusion();
  // Run log (recorder.js), streamed by the live link (live-link-ui.js) and autosaved when the page is hidden. Same
  // event kinds as WebXR; pose p/q are the three.js camera in the ENU world (x = e, y = up, z = -n), yaw = heading.
  const rec = new Recorder({ site: siteId, mode: 'basic' });
  const stopAutosave = rec.enableAutosave();
  const runName = nextRunName(globalThis.localStorage);
  let ended = false, lastPoseLog = -Infinity;
  // Frame-time profile (perf.js), a 'perf' event every 15 s.
  const framePerf = createFramePerf({ onSummary: (sum) => rec.push({ k: 'event', name: 'perf', ...sum }) });
  const messages = new Map(); // code -> {text, error}
  let statusDirty = true, listDirty = true;
  const note = (code, text, error = true) => { messages.set(code, { text, error }); statusDirty = true; };
  const clear = (...codes) => { for (const c of codes) if (messages.delete(c)) statusDirty = true; };
  let lastFix = null, lastOrient = null, lastRel = null, compassSeen = false, frozen = false;
  let target = null, hotspots = [], offFeatures = [], offLoaded = false, mini = null;
  const offLevel = Number(m.off_limits_uSv_h);
  // Without any GPS fix the camera starts 6 m south of the grid looking north (desktop keeps rendering).
  const cornersEnu = m.grid.corners_wgs84.map(([lon, lat]) => mapper.toEnu(lat, lon));
  const display = { e: 0, n: Math.min(...cornersEnu.map((c) => c.n)) - 6, init: false };

  let routeOn = false;
  const routeTrk = routeTracker();
  const hud = createHud(app, results, {
    onLayerToggle: (id, on) => {
      if (id === 'route') {
        routeOn = on; routeTrk.reset();
        if (overlay) { setLayer(overlay, 'route', on); if (!on) setRoute(overlay, null); }
        if (!on) hud.setRoute(null);
        return;
      }
      if (id === 'pegs') { if (overlay) setLayer(overlay, 'pegs', on); return; }
      if (overlay) setLayerVisible(overlay, id, on);
      mini?.setVisible(id, on);
    },
    onTargetSelect: (hs) => { target = hs; mini?.setTarget(hs); listDirty = true; sess?.selected(hs); },
    pegs: true,
    route: true,
  });
  let sess = null; // dig session (?session=, session-ui.js)
  hud.setStatus({ message: tr('Starting camera and sensors…') });

  // --- three.js ---
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  view.append(renderer.domElement);
  renderer.domElement.style.touchAction = 'none';
  const scene = new THREE.Scene();
  // fovDeg: the camera's FOV across the long side of its video (the vertical FOV in portrait on a phone). The
  // canvas shows the video cropped to cover it, so its vertical FOV depends on the orientation (applyFov); a fixed
  // vertical FOV made landscape ~2x too zoomed out (overlay and skyline). Before the video has a size: vertical.
  let fovDeg = Number(store.get(FOV_KEY)) || Number(m.ar_fov_deg) || 60;
  const camera = new THREE.PerspectiveCamera(fovDeg, 1, 0.1, 2000);
  const applyFov = () => {
    const w = app.clientWidth || innerWidth, h = app.clientHeight || innerHeight;
    const f = coverFovDeg(fovDeg, video.videoWidth, video.videoHeight, w, h);
    if (Math.abs(camera.fov - f) > 1e-6) { camera.fov = f; camera.updateProjectionMatrix(); }
  };
  let overlay = null;
  try {
    overlay = await buildOverlay(results, siteId);
    scene.add(overlay);
  } catch (e) { note('overlay', `Overlay failed: ${e.message || e}`); console.error(e); }

  function resize() {
    const w = app.clientWidth || innerWidth, h = app.clientHeight || innerHeight;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%'; renderer.domElement.style.height = '100%';
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    applyFov();
    if (overlay) setLineResolution(overlay, w, h);
  }
  resize();
  addEventListener('resize', resize);
  screen.orientation?.addEventListener?.('change', resize);
  addEventListener('orientationchange', () => setTimeout(resize, 200));
  // iOS turns the camera frames with the device: the video's size swaps on rotation (after the page's resize).
  video.addEventListener('loadedmetadata', applyFov);
  video.addEventListener('resize', applyFov);

  // --- Data for guidance ---
  if (m.hotspots) {
    try { hotspots = hotspotsFromGeojson(await results.json(m.hotspots), mapper); } catch (e) { note('hotspots', `hotspots: ${e.message}`); }
  }
  for (const hs of hotspots) Object.assign(hs, llToEnu(hs.lat, hs.lon, mapper.origin));
  const allHs = hotspots;
  if (opts.digSession) hotspots = sessionHotspots(allHs, opts.digSession, mapper); // the session's, in dig order, then its pits / sources
  target = hotspots[0] || null;
  const isoLayer = m.layers.find((l) => l.id === 'isolines') || m.layers.find((l) => l.kind === 'lines' && l.property === 'level_uSv_h');
  if (isoLayer) {
    try { offFeatures = featuresToSite(await results.json(isoLayer.file), mapper); offLoaded = true; } catch (e) { note('isolines', `isolines: ${e.message}`); }
  }
  // Dig spot inside off-limits: true / false, or null (unknown: no level or no isolines) which blocks "Dig here".
  for (const hs of hotspots) hs.controlled = digSpotControlled(hs, offLoaded ? offFeatures : null, offLevel);

  // --- Camera video ---
  startCamera(video).then(() => clear('camera')).catch((e) => {
    note('camera', tr('Camera unavailable ({reason})', { reason: e.name === 'NotAllowedError' ? tr('permission denied') : e.message || e.name }));
    video.hidden = true;
  });

  // --- Sensors (real or fake) ---
  const fake = fakeParams(opts.search ?? location.search);
  const onGps = ({ lat, lon, accuracyM, t }) => {
    lastFix = { lat, lon, accuracyM, t };
    clear('permission-denied', 'position-unavailable', 'gps-wait');
    const p = llToEnu(lat, lon, mapper.origin);
    rec.push({ k: 'gps', lat, lon, acc: accuracyM, e: p.e, n: p.n, ...(frozen ? { frozen: true } : {}) });
    if (!frozen) fusion.addGps({ e: p.e, n: p.n, accuracyM, t });
    statusDirty = true;
  };
  const onHeading = (deg, t, ref) => {
    fusion.addHeading(deg, t, ref);
    rec.push({ k: 'heading', deg, src: ref ?? (fake ? 'fake' : null) });
    if (!compassSeen) { compassSeen = true; clear('no-compass', 'needs-gesture'); compassBtn.hidden = true; }
  };
  const onOrientation = (o) => { lastOrient = o; };
  const onRelativeOrientation = (o) => { lastRel = o; };
  const onError = (code, message) => {
    if (code === 'no-compass' && compassSeen) return;
    note(code, message);
    if (code === 'needs-gesture') compassBtn.hidden = false;
  };
  const compassBtn = el('button', { type: 'button', textContent: tr('Enable compass'), hidden: true });
  let sensors;
  if (fake) {
    note('fake', `Fake sensors${fake.gps ? ` GPS ${fake.gps.lat.toFixed(5)},${fake.gps.lon.toFixed(5)}` : ''}${fake.headingDeg != null ? ` heading ${fake.headingDeg}°` : ''} (W A S D / Q E)`, false);
    if (!fake.gps) note('gps-wait', tr('Waiting for GPS…'), false);
    sensors = startFakeSensors(fake, { onGps, onHeading });
  } else {
    note('gps-wait', tr('Waiting for GPS…'), false);
    sensors = startSensors({ onGps, onHeading, onOrientation, onRelativeOrientation, onError, permission: opts.orientationPermission });
    compassBtn.addEventListener('click', () => { sensors.enableCompass?.(); compassBtn.hidden = true; });
  }
  navigator.wakeLock?.request?.('screen').catch(() => {});

  // --- Align panel ---
  let alignMode = null; // null | 'rotate' | 'shift'
  let pitchDeg = fake?.pitchDeg ?? DEFAULT_PITCH_DEG;
  const fovLabel = el('span', { textContent: `${Math.round(fovDeg)}°` });
  const fov = el('input', { type: 'range', min: 30, max: 90, step: 1, value: String(Math.round(fovDeg)) });
  fov.addEventListener('input', () => {
    fovDeg = Number(fov.value); fovLabel.textContent = `${fovDeg}°`;
    applyFov(); store.set(FOV_KEY, String(fovDeg));
  });
  const modeBtn = (mode, label) => {
    const b = el('button', { type: 'button', textContent: label });
    b.addEventListener('click', () => { alignMode = alignMode === mode ? null : mode; syncAlign(); });
    return b;
  };
  const rotBtn = modeBtn('rotate', tr('Rotate (drag ↔)'));
  const shiftBtn = modeBtn('shift', tr('Shift (drag ground)'));
  const hsSel = el('select', { ariaLabel: tr('Hotspot to snap to') });
  for (const hs of hotspots) hsSel.add(new Option(`#${hs.id}`, String(hs.id)));
  const snapBtn = el('button', { type: 'button', textContent: tr('I\'m standing on') });
  snapBtn.disabled = !hotspots.length;
  snapBtn.addEventListener('click', () => {
    const hs = hotspots.find((h) => String(h.id) === hsSel.value);
    const p = fusion.pose();
    if (!hs) return;
    const off = fusion.manualOffset();
    if (p.e == null) { note('align', tr('No GPS fix yet, snap applied to the start position'), false); }
    const cur = p.e == null ? display : p;
    fusion.setManualOffset({ ...off, de: off.de + (hs.e - cur.e), dn: off.dn + (hs.n - cur.n) });
    if (p.e == null) { display.e = hs.e; display.n = hs.n; }
    statusDirty = true;
  });
  const freeze = el('input', { type: 'checkbox', id: 'ar-freeze' });
  freeze.addEventListener('change', () => { frozen = freeze.checked; statusDirty = true; });
  const reset = el('button', { type: 'button', textContent: tr('Reset alignment') });
  reset.addEventListener('click', () => { fusion.setManualOffset({}); resetAnchor(); statusDirty = true; });
  const offTxt = el('small');
  const panel = el('div', { className: 'ar-align', hidden: true },
    el('div', { className: 'row' }, rotBtn, shiftBtn),
    ...(results.noData ? [] : [el('div', { className: 'row' }, snapBtn, hsSel)]), // sandbox: no known spot to stand on
    el('label', { htmlFor: 'ar-freeze' }, freeze, ` ${tr('Freeze GPS (hold position)')}`),
    el('label', {}, `${tr('Camera FOV (long side)')} `, fovLabel, fov),
    el('div', { className: 'row' }, reset, offTxt));
  const alignBtn = el('button', { type: 'button', textContent: tr('Align…') });
  alignBtn.addEventListener('click', () => { panel.hidden = !panel.hidden; if (panel.hidden) alignMode = null; syncAlign(); });
  function syncAlign() {
    rotBtn.classList.toggle('on', alignMode === 'rotate');
    shiftBtn.classList.toggle('on', alignMode === 'shift');
    app.classList.toggle('aligning', !!alignMode);
    const o = fusion.manualOffset();
    offTxt.textContent = tr('offset {e} E, {n} N, {deg}°', { e: o.de.toFixed(1), n: o.dn.toFixed(1), deg: o.dyawDeg.toFixed(0) });
  }
  syncAlign();
  hud.controls.append(compassBtn, alignBtn, panel);

  // --- One-tap anchor on the site's calibration points: "I'm standing at A" fixes the position, then "aim the
  // centre cross at B and tap" fixes the heading. Both are manual offsets (fusion.js), so Reset clears them.
  const anchors = results.noData ? [] : (m.sites?.[siteId]?.calibration_points || [])
    .filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon))
    .map((c, i) => ({ id: String(i), label: c.label || `#${i + 1}`, ...llToEnu(c.lat, c.lon, mapper.origin) })); // site coordinates, like ar-webxr
  let anchorA = null; // the point stood on, while aiming at B
  const aSel = el('select', { ariaLabel: tr('Point you are standing at') });
  const bSel = el('select', { ariaLabel: tr('Point to aim at') });
  for (const a of anchors) aSel.add(new Option(a.label, a.id));
  const standBtn = el('button', { type: 'button', className: 'chip-btn chip-primary' });
  const aimBtn = el('button', { type: 'button', className: 'chip-btn chip-primary' });
  const skipBtn = el('button', { type: 'button', className: 'chip-btn', textContent: tr('Skip') });
  const anchorReset = el('button', { type: 'button', className: 'chip-btn', textContent: tr('Reset'), hidden: true });
  const anchorMsg = el('div', { className: 'ar-anchor-msg', hidden: true });
  const aimCross = el('div', { className: 'calib-cross ok ar-aim-cross', hidden: true }, el('span', { className: 'cross-dot' }));
  const standRow = el('div', { className: 'row' }, standBtn, ...(anchors.length > 1 ? [aSel] : []));
  const aimRow = el('div', { className: 'row' }, aimBtn, skipBtn, bSel);
  const doneRow = el('div', { className: 'row' }, anchorMsg, anchorReset);
  const anchorBar = el('div', { className: 'ar-anchor glass', hidden: !anchors.length }, standRow, aimRow, doneRow);
  const byId = (id) => anchors.find((a) => a.id === id);
  const anchorSay = (text) => { anchorMsg.textContent = text; anchorMsg.hidden = !text; };
  function syncAnchor() {
    standBtn.textContent = tr('I\'m standing at {name}', { name: byId(aSel.value)?.label ?? '' });
    const aiming = !!anchorA; // compact while aiming: the centre of the view must stay clear for the cross
    standRow.hidden = aiming;
    aimRow.hidden = !aiming;
    doneRow.hidden = aiming || (anchorMsg.hidden && anchorReset.hidden);
    aimCross.hidden = !aiming;
    bSel.hidden = anchors.filter((a) => a !== anchorA).length < 2;
    if (aiming) aimBtn.textContent = tr('Aim the cross at {name}, then tap', { name: byId(bSel.value)?.label ?? '' });
  }
  function resetAnchor() { anchorA = null; anchorSay(''); anchorReset.hidden = true; syncAnchor(); }
  aSel.addEventListener('change', () => { anchorA = null; syncAnchor(); });
  bSel.addEventListener('change', syncAnchor);
  standBtn.addEventListener('click', () => {
    const a = byId(aSel.value), cur = fusion.pose();
    if (!a) return;
    if (cur.e == null) { anchorSay(tr('No GPS fix yet, wait a moment and tap again')); syncAnchor(); return; }
    const off = standAtOffset(fusion.manualOffset(), cur, a);
    fusion.setManualOffset(off);
    display.e = a.e; display.n = a.n; display.init = true;
    rec.push({ k: 'event', name: 'anchor', step: 'stand', point: a.label, de: off.de, dn: off.dn });
    const others = anchors.filter((p) => p !== a);
    anchorA = others.length ? a : null;
    if (anchorA) {
      bSel.replaceChildren(...others.map((p) => new Option(p.label, p.id)));
      anchorSay('');
    } else anchorSay(tr('Position set to {name}. Rotate in Align if the overlay is turned.', { name: a.label }));
    anchorReset.hidden = false;
    syncAnchor(); syncAlign(); statusDirty = true;
  });
  aimBtn.addEventListener('click', () => {
    const b = byId(bSel.value);
    if (!anchorA || !b || !pose) return;
    const off = aimAtOffset(fusion.manualOffset(), pose.headingDeg, anchorA, b);
    fusion.setManualOffset(off);
    rec.push({ k: 'event', name: 'anchor', step: 'aim', from: anchorA.label, to: b.label, headingDeg: pose.headingDeg, dyawDeg: off.dyawDeg });
    anchorSay(tr('Aligned: standing at {a}, facing {b}.', { a: anchorA.label, b: b.label }));
    anchorA = null;
    syncAnchor(); syncAlign(); statusDirty = true;
  });
  skipBtn.addEventListener('click', () => { anchorA = null; anchorSay(tr('Position set, heading from the compass.')); syncAnchor(); });
  anchorReset.addEventListener('click', () => { fusion.setManualOffset({}); resetAnchor(); syncAlign(); statusDirty = true; });
  syncAnchor();
  if (anchors.length) { app.querySelector('.hud-bottom')?.prepend(anchorBar); app.append(aimCross); }
  // Skyline heading lock (skyline.js): the line lives in the three-ENU world; a lock corrects the manual yaw.
  let skyline = null;
  try {
    skyline = createSkyline({
      app, scene, kind: 'basic', params, camera, video,
      model: { googleKey: opts.googleKey, ionToken: opts.ionToken, eyeHeightM: eye },
      getPos: () => pose, getEye: () => camera.position.toArray(), baseThetaDeg: () => 0,
      apply(deg, sigmaDeg, how, extra = {}) {
        rec.push({ k: 'event', name: 'skyline', deg, sigmaDeg, how, ...extra });
        const o = fusion.manualOffset();
        fusion.setManualOffset({ ...o, dyawDeg: wrap360(o.dyawDeg - deg + 180) - 180 });
        statusDirty = true;
        return null;
      },
      addSection: (node) => hud.controls.append(node),
      log: (name, data) => rec.push({ k: 'event', name, ...data }),
    });
  } catch (e) { console.error(e); note('skyline', `skyline: ${e.message || e}`, false); }

  // Drag on the canvas: rotate / shift in Align mode; look around when there is no orientation sensor.
  const ray = new THREE.Raycaster();
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const groundHit = (x, y) => {
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
    const p = new THREE.Vector3();
    return ray.ray.intersectPlane(ground, p) && p.distanceTo(camera.position) < 200 ? p : null;
  };
  let drag = null;
  const cv = renderer.domElement;
  cv.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    const o = fusion.manualOffset();
    if (alignMode === 'shift') {
      const a = groundHit(drag.x, drag.y), b = groundHit(e.clientX, e.clientY);
      // Camera moves opposite to the finger so the painted ground follows it.
      if (a && b) {
        fusion.setManualOffset({ ...o, de: o.de - (b.x - a.x), dn: o.dn + (b.z - a.z) });
        display.e -= b.x - a.x; display.n += b.z - a.z;
      }
    } else if (alignMode === 'rotate' || !orientationLive()) {
      fusion.setManualOffset({ ...o, dyawDeg: wrap360(o.dyawDeg - dx * ROTATE_DEG_PER_PX + 180) - 180 });
      if (!orientationLive()) pitchDeg = Math.max(-89, Math.min(30, pitchDeg + dy * ROTATE_DEG_PER_PX));
    }
    drag = { x: e.clientX, y: e.clientY };
    syncAlign();
  });
  const endDrag = () => { drag = null; };
  cv.addEventListener('pointerup', endDrag);
  cv.addEventListener('pointercancel', endDrag);

  // --- Minimap (failure must not stop AR) ---
  if (globalThis.Cesium) {
    createMinimap(miniEl, results, mapper, { googleKey: opts.googleKey, ionToken: opts.ionToken, hotspots })
      .then((mm) => {
        mini = mm;
        for (const id of [...m.layers.map((l) => l.id), 'hotspots']) {
          const cb = document.getElementById(`lt-${id}`);
          if (cb) mm.setVisible(id, cb.checked);
        }
        mm.setTarget(target);
      })
      .catch((e) => { miniEl.hidden = true; note('minimap', `minimap: ${e.message || e}`); console.error(e); });
  } else miniEl.hidden = true;

  // --- Frame loop ---
  const orientationLive = () => lastOrient && performance.now() - lastOrient.t < ORIENTATION_STALE_MS;
  let last = performance.now(), lastSlow = 0, lastMini = 0, pose = null;

  function cameraQuaternion(fp) {
    const manualYaw = fusion.manualOffset().dyawDeg;
    const offset = fusion.headingOffsetDeg();
    // Android with the relative event: gyro orientation + the gated compass offset, as on iOS. A non-null
    // offset on Android always comes from a relative reference, and a quiet relative stream means no rotation
    // (Chromium skips sub-0.1 deg changes), so lastRel needs no age check here.
    const useRel = offset != null && lastRel != null;
    if (useRel || orientationLive()) {
      const o = useRel ? lastRel : lastOrient;
      const q = orientationQuaternion(o.alpha, o.beta, o.gamma, o.screenAngle);
      // iOS: relative alpha + filtered compass offset; Android absolute only: alpha already north-referenced (offset null).
      const yaw = (offset ?? 0) + manualYaw;
      return quatMul(yawQuaternion(yaw), q);
    }
    return poseQuaternion(fp.headingDeg ?? manualYaw, pitchDeg);
  }

  function frame(time) {
    const now = performance.now();
    framePerf.begin(time ?? now);
    const dt = Math.min(0.5, (now - last) / 1000);
    last = now;
    const fp = fusion.pose(now);
    if (fp.e != null) {
      if (!display.init) { display.e = fp.e; display.n = fp.n; display.init = true; }
      const k = 1 - Math.exp(-dt / DISPLAY_TAU_S);
      display.e += (fp.e - display.e) * k;
      display.n += (fp.n - display.n) * k;
    }
    const q = cameraQuaternion(fp);
    camera.position.set(display.e, fake?.eyeM ?? eye, -display.n);
    camera.quaternion.set(q[0], q[1], q[2], q[3]);

    const ll = enuToLl(display.e, display.n, mapper.origin);
    const headingDeg = quatHeadingDeg(q);
    pose = { lat: ll.lat, lon: ll.lon, e: display.e, n: display.n, headingDeg, groundM: 0, accuracyM: fp.accuracyM, t: now };
    if (display.init && now - lastPoseLog >= 100) { // 10 Hz, the recorder's pose rate
      lastPoseLog = now;
      rec.push({ k: 'pose', p: camera.position.toArray(), q: [q[0], q[1], q[2], q[3]], yaw: headingDeg, e: display.e, n: display.n, acc: fp.accuracyM });
    }
    framePerf.lap('pose');
    const g = target ? guidance(pose, target) : null;
    // No calibrator here: 1-sigma position error at the target from GPS accuracy + compass heading lever arm.
    const sigmaM = g ? basicSigmaAt(fp.accuracyM, g.distanceM) : Infinity;
    const pitR = target ? pitRadius(target, mapper) : 0;
    hud.setGuidance(g ? { ...g, target, pitRadiusM: pitR, sigmaM, controlled: target.controlled } : null);
    if (routeOn && overlay && routeTrk.due(pose, target, now)) { // low-dose route: new target or moved > 3 m, max 1 Hz
      try {
        const r = overlay.userData.route?.(pose, target, pitRadius(target, mapper)) ?? null;
        setRoute(overlay, r?.points);
        hud.setRoute(r && fmtRoute(r));
      } catch (e) { console.error(e); routeOn = false; setRoute(overlay, null); hud.setRoute(null); } // fail off, keep AR running
    }

    if (mini && now - lastMini > 100) { lastMini = now; try { mini.update(pose); } catch (e) { console.error(e); } }
    if (now - lastSlow > 250 || listDirty || statusDirty) {
      lastSlow = now;
      hud.setHotspots(nearestFirst(hotspots, pose), target?.id ?? null);
      hud.setDose(fp.e != null ? overlay?.userData.doseAt?.(pose.e, pose.n) ?? null : null);
      listDirty = false;
      // Only on the transition: note() marks the status dirty, which would force a redraw every frame.
      if (fusion.compassDisturbed()) { if (!messages.has('compass-disturbed')) note('compass-disturbed', tr('Compass disturbed (steel nearby?): holding the last good heading'), false); }
      else clear('compass-disturbed');
      const bufR = bufferRadiusM(fp.accuracyM); // zone grown by the GPS 1-sigma
      hud.setOffLimits(Number.isFinite(offLevel) && fp.e != null && offLimitsProximity(pose, offFeatures, offLevel, bufR), bufR);
      setSigmaRing(overlay, target, digSigmaEff(sigmaM), digSigmaEff(sigmaM) < pitR); // same gate as digCue
      if (statusDirty || now - lastFix?.t > 5000) {
        const live = orientationLive();
        const compass = compassSeen && (live || fake);
        const tracking = fake ? 'fake sensors'
          : !lastFix ? tr('waiting for GPS')
          : frozen ? tr('GPS frozen') : compass ? tr('GPS + compass') : tr('GPS only');
        const stale = lastFix && now - lastFix.t > 5000 ? tr('GPS fix {s} s old', { s: Math.round((now - lastFix.t) / 1000) }) : null;
        const msgs = [...messages.values()];
        const o = fusion.manualOffset();
        const aligned = o.de || o.dn || o.dyawDeg ? tr('aligned {d} / {deg}°', { d: fmtDist(Math.hypot(o.de, o.dn)), deg: Math.round(o.dyawDeg) }) : null;
        hud.setStatus({
          gpsAccuracyM: lastFix?.accuracyM,
          tracking,
          notices: msgs,
          message: [stale, aligned].filter(Boolean).join(' · '),
        });
        statusDirty = false;
      }
    }
    framePerf.lap('hud');
    skyline?.onFrame(now);
    framePerf.lap('skyline');
    renderer.render(scene, camera);
    framePerf.lap('render');
    framePerf.end();
  }
  renderer.setAnimationLoop(frame);
  if (opts.digSession) {
    let secEl = null;
    sess = attachSession({
      session: opts.digSession, manifest: m, siteId, hotspots, search: location.search,
      addSection: (node) => { secEl = node; hud.controls.append(node); }, chipParent: app,
      openSheet: () => secEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }),
      toast: null, getPose: () => pose,
      getCalib: () => (lastFix ? { acc_m: lastFix.accuracyM, source: fake ? 'fake' : 'gps' } : null),
      selectTarget: (hs) => { target = hs; mini?.setTarget(hs); listDirty = true; },
      pitRadiusM: null,
    });
    if (overlay) setSessionMarks(overlay, opts.digSession);
    sess.follow = followSession({
      session: opts.digSession, editKey: opts.editKey, manifest: m, siteId, getPose: () => pose, parent: app, via: 'ar',
      onSession: (s) => {
        if (overlay) setSessionMarks(overlay, s);
        hotspots = sessionHotspots(allHs, s, mapper);
        for (const hs of hotspots) hs.controlled ??= digSpotControlled(hs, offLoaded ? offFeatures : null, offLevel);
        target = hotspots.find((h) => h.id === target?.id) || hotspots[0] || null;
        mini?.setTarget(target);
        sess.update(s, hotspots);
        listDirty = true;
      },
    });
  }
  // Sandbox: test markers. No pose before the first GPS fix (display starts at a made-up spot south of the grid).
  const sandbox = results.noData && overlay
    ? createSandbox({ THREE, root: overlay, mount: (node) => app.querySelector('.hud-panel').prepend(node), getPose: () => (display.init ? pose : null), rec })
    : null;
  const liveUi = createLiveLinkUi({ rec, runName: () => runName, params, addSection: (node) => hud.controls.append(node), isEnded: () => ended });
  rec.push({ k: 'event', name: 'start', provider: 'basic', fake: !!fake, noData: !!results.noData });

  const api = {
    fusion, camera, scene, overlay, renderer,
    getPose: () => pose,
    setTarget(hs) { target = hs; mini?.setTarget(hs); listDirty = true; },
    hotspots,
    session: () => sess,
    stop() {
      if (!ended) {
        ended = true;
        rec.push({ k: 'event', name: 'final' });
        liveUi.stop();
        stopAutosave();
        // Upload; when that fails keep it as a pending log (no file download), as WebXR does.
        rec.save({ label: logLabel({ mode: 'basic', siteId, runName, ua: navigator.userAgent }), download: () => {} })
          .then((r) => { if (r.via !== 'server') rec.autosave(); })
          .catch(() => rec.autosave());
      }
      sandbox?.dispose(); skyline?.dispose(); sess?.follow?.stop(); sess?.destroy(); hud.destroy(); renderer.setAnimationLoop(null); sensors?.(); video.srcObject?.getTracks?.().forEach((t) => t.stop()); },
  };
  globalThis.hsAr = api; // automation / debugging
  return api;
}
