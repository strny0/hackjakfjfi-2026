// WebXR AR (and its ?xrsim=1 desktop stand-in): the provider's tracking holds the overlay still while calib.js
// estimates the XR -> site transform from compass, GPS-while-walking and marked landmarks.
import * as THREE from 'three';
import * as ov from './overlay.js';
import { setSessionMarks, setSigmaRing } from './marks.js';
import { pitRadius } from '../core/overlay-math.js';
import { fmtRoute, routeTracker } from '../core/alara.js';
import { siteMapper, llToEnu, enuToLl } from '../core/geo.js';
import { basicSigmaAt, bufferRadiusM, digSigmaEff, digSpotControlled, guidance, nearestFirst, offLimitsProximity, featuresToSite, hotspotsFromGeojson } from '../core/guidance.js';
import { createXrHud } from './xr-hud.js';
import { t as tr } from '../i18n/i18n.js';
import { haptic, idleDimmer, section } from '../ui/glass.js';
import { quatHeadingDeg } from '../core/fusion.js';
import { Calibrator, R2D, applyT, enuToXrMatrix, estimateSigmaAt, xrToUv } from '../core/calib.js';
import { FRAME_RULE, STORE_KEY, deviceTier, frameReasons, nextStored, probeRenderer, readStored } from '../core/device-tier.js';
import { Recorder } from '../share/recorder.js';
import { createLiveLinkUi } from './live-link-ui.js';
import {
  GroundEstimator, HitSmoother, isFloorHit, userPoseFromT,
} from '../core/xr-math.js';
import { buildPins, createCalibUi, loadSaved, logLabel, nextRunName, persistSaved } from './calib-ui.js';
import { sessionHotspots } from '../share/session.js';
import { followSession } from '../share/manager-bar.js';
import { attachSession } from '../share/session-ui.js';
import { createSkyline } from './skyline.js';
import { createFramePerf } from '../core/perf.js';
import { createSandbox } from './sandbox.js';
import { faceFromQuat, roomSteps } from './room.js';
import { createTable } from './xr-table.js';
import { createXrMinimap } from './xr-minimap.js';
import { createSimProvider, createWebXrProvider } from './xr-providers.js';
import { gpsConflict, landmarkFit, simError } from './xr-fit.js';

// Frame-time profile of the AR loop (sections: xr, pose, overlay, hud, slow, skyline, render, skylineXr); a summary
// goes to the recorder every 15 s as a 'perf' event.
const framePerf = createFramePerf();

const ESTIMATE_MS = 500;          // calibrator.estimate() at 2 Hz
const POSE_MS = 50;               // addPose at ~20 Hz
const HEADING_MS = 200;           // compass samples at 5 Hz
const HIT_LOG_MS = 500;
const REC_POSE_MS = 400;          // skip the recorder below its 2 Hz pose throttle (it keeps the final say)
const TRACKING_RESET_MS = 8000;   // tracking lost this long -> the XR frame is not trusted any more
const DEFAULT_DECLINATION_DEG = 5.0; // Czech Republic, magnetic east of true north

const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

// App

/**
 * Entry point used by start.js.
 * xrSession: Promise<XRSession> requested in the Start click (WebXR), or null with sim = true.
 * overlayRoot: the element passed as domOverlay.root; becomes the app container (HUD + minimap + calib UI).
 */
export async function start({ results, siteId, googleKey = null, root = null, ionToken = null, orientationPermission = null,
  xrSession = null, overlayRoot = null, sim = false, search = location.search, digSession = null, editKey = null }) {
  const app = overlayRoot ?? el('div');
  app.classList.add('app', 'ar', 'xr');
  if (!app.isConnected) document.body.append(app);
  let session = null;
  if (!sim) {
    try { session = await xrSession; } catch (e) { app.remove(); throw new Error(tr('WebXR AR could not start: {msg}', { msg: e.message || e.name || e })); }
  }
  if (root) root.hidden = true;
  try {
    return await startXrAr(app, results, siteId, { googleKey, ionToken, orientationPermission, session, sim, search, digSession, editKey });
  } catch (e) {
    session?.end().catch(() => {});
    app.remove(); // back to the start screen (start.js offers camera AR)
    throw e;
  }
}

export async function startXrAr(app, results, siteId, opts) {
  const m = results.manifest;
  const site = m.sites[siteId];
  const mapper = siteMapper(m, siteId);
  const params = new URLSearchParams(opts.search ?? '');
  const declinationDeg = Number.isFinite(site.declination_deg) ? site.declination_deg : DEFAULT_DECLINATION_DEG;
  // Room test (room.js): indoors GPS and compass are junk, so no sensors; only the two tape marks calibrate.
  const room = !!site.room;
  // Tabletop (room.js tableSite): the same two marks are opposite corners of a table and the map is fitted between them.
  const table = !!site.table;

  // DOM
  const view = el('div', { className: 'view' });
  const miniEl = el('div', { className: 'minimap' });
  app.append(view, miniEl);
  // The overlay root covers the screen, so this turns off XR "select" input from screen taps altogether;
  // nothing here uses select events (landmarks are marked with the DOM buttons).
  app.addEventListener('beforexrselect', (e) => e.preventDefault());

  const messages = new Map();
  let statusDirty = true, listDirty = true;
  const note = (code, text, error = true) => { messages.set(code, { text, error }); statusDirty = true; };
  const clear = (...codes) => { for (const c of codes) if (messages.delete(c)) statusDirty = true; };
  let target = null, hotspots = [], offFeatures = [], offLoaded = false, mini = null, overlay = null, hud = null;
  note('starting', tr('Starting AR…'), false);

  // View layers (xr-hud.js popover) -> overlay.js setLayer (works with and without the HD dose grid; it only
  // returns false for an unknown name). The minimap follows the matching manifest layers.
  const LAYER_IDS = { dose: ['dose'], contours: ['isolines'], pits: ['hotspots'], labels: [], pegs: [], route: [], buffer: ['offlimits-buffer'] };
  let routeOn = false, routeSeq = 0;
  const routeTrk = routeTracker();
  const applyLayer = (name, on) => {
    if (!overlay) return;
    ov.setLayer(overlay, name, on);
    if (name === 'route') { routeOn = on; routeTrk.reset(); routeSeq++; if (!on) { ov.setRoute(overlay, null); hud?.setRoute(null); } }
    for (const id of LAYER_IDS[name] ?? []) mini?.setVisible(id, on);
  };
  const applyOpacity = (v) => { if (overlay) ov.setOpacity(overlay, v); };
  const focusTarget = () => { if (overlay) ov.focus(overlay, target?.id ?? null); };
  let sess = null; // dig session (?session=, session-ui.js)
  const selectTarget = (hs) => { target = hs; mini?.setTarget(hs); focusTarget(); listDirty = true; sess?.selected(hs); };

  // Known points: the site's calibration_points (+ simulated ones in the sim) and saved landmarks
  const toEnArr = ({ lat, lon }) => { const p = llToEnu(lat, lon, mapper.origin); return [p.e, p.n]; };
  // Sandbox (results.noData): no known spots - no site landmarks on the minimap, no Mark point (calib-ui noMark).
  let calibPoints = results.noData ? [] : (site.calibration_points || []).map((c, i) => ({ id: `cp${i}`, label: c.label, lat: c.lat, lon: c.lon, en: toEnArr(c), sigma: c.sigma }));
  // No grid corners (a site without survey data, "just AR"): the sim starts 6 m south of the site centre.
  const cornersEnu = (m.grid?.corners_wgs84 ?? []).map(([lon, lat]) => mapper.toEnu(lat, lon));
  const startEn = (() => {
    const g = params.get('fakegps')?.split(',').map(Number);
    if (g?.length === 2 && g.every(Number.isFinite)) return toEnArr({ lat: g[0], lon: g[1] });
    return [0, (cornersEnu.length ? Math.min(...cornersEnu.map((c) => c.n)) : 0) - 6 * mapper.markScale]; // 6 m south of the grid (less on a shrunk site)
  })();
  if (opts.sim && !calibPoints.length && !results.noData) {
    // No surveyed points: use the grid corners so the landmark flow can be exercised.
    calibPoints = cornersEnu.map((c, i) => {
      const en = [c.e, c.n];
      return { id: `sim${i}`, label: tr('Grid corner {c}', { c: ['SW', 'SE', 'NE', 'NW'][i] ?? i }), en, ...enuToLl(en[0], en[1], mapper.origin) };
    });
  }
  let saved = results.noData ? [] : loadSaved(globalThis.localStorage, siteId); // the sandbox may sit on a real site's id
  const pinsNow = () => buildPins(calibPoints, saved).map((p) => ({ ...p, ...enuToLl(p.en[0], p.en[1], mapper.origin) }));

  // device tier (device-tier.js): 'low' = XR framebuffer at 0.7 scale, no MSAA, no contour pills
  const store = globalThis.localStorage;
  let stored = null;
  try { if (params.get('tier') === 'normal') store?.removeItem(STORE_KEY); stored = readStored(store?.getItem(STORE_KEY)); } catch { /* storage blocked */ }
  const gpu = probeRenderer();
  const tier = deviceTier({ override: params.get('tier'), stored, cores: navigator.hardwareConcurrency, memGB: navigator.deviceMemory, renderer: gpu });
  const lowTier = tier.tier === 'low';
  const FB_SCALE_LOW = 0.7;

  // three.js
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: !lowTier });
  if (lowTier) renderer.xr.setFramebufferScaleFactor(FB_SCALE_LOW); // only takes effect before the session starts
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.05, 2000);
  try {
    overlay = await ov.buildOverlay(results, siteId);
    overlay.matrixAutoUpdate = false;
    overlay.visible = false; // until the first transform
    if (lowTier) ov.setDetail(overlay, 'low');
    scene.add(overlay);
    // Known points as cyan rings on the ground, in the overlay frame (they move with the calibration).
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x00e5ff, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.9 });
    for (const p of table ? [] : calibPoints) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.22 * mapper.markScale, 0.32 * mapper.markScale, 40), ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(p.en[0], 0.03, -p.en[1]);
      ring.renderOrder = 10;
      overlay.add(ring);
    }
  } catch (e) { note('overlay', `Overlay failed: ${e.message || e}`); console.error(e); }
  const reticle = new THREE.Mesh(new THREE.RingGeometry(0.12, 0.17, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }));
  reticle.renderOrder = 20;
  reticle.visible = false;
  scene.add(reticle);

  function resize() {
    const w = app.clientWidth || innerWidth, h = app.clientHeight || innerHeight;
    if (!renderer.xr.isPresenting) { // in a session the XR compositor owns the framebuffer and projection
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = '100%'; renderer.domElement.style.height = '100%';
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    if (overlay) ov.setLineResolution(overlay, w, h);
  }
  resize();
  addEventListener('resize', resize);
  screen.orientation?.addEventListener?.('change', resize); // as in ar-basic.js: a rotation can come without a resize

  // Guidance data
  if (m.hotspots) {
    try { hotspots = hotspotsFromGeojson(await results.json(m.hotspots), mapper); } catch (e) { note('hotspots', `hotspots: ${e.message}`); }
  }
  for (const hs of hotspots) Object.assign(hs, llToEnu(hs.lat, hs.lon, mapper.origin));
  const allHs = hotspots;
  if (opts.digSession) hotspots = sessionHotspots(allHs, opts.digSession, mapper); // the session's, in dig order, then its pits / sources
  target = hotspots[0] || null;
  const offLevel = Number(m.off_limits_uSv_h);
  const isoLayer = m.layers.find((l) => l.id === 'isolines') || m.layers.find((l) => l.kind === 'lines' && l.property === 'level_uSv_h');
  if (isoLayer) {
    try { offFeatures = featuresToSite(await results.json(isoLayer.file), mapper); offLoaded = true; } catch (e) { note('isolines', `isolines: ${e.message}`); }
  }
  // Dig spot inside off-limits: true / false, or null (unknown: no level or no isolines) which blocks "Dig here".
  for (const hs of hotspots) hs.controlled = digSpotControlled(hs, offLoaded ? offFeatures : null, offLevel);

  // Calibration state
  const provider = opts.sim
    ? createSimProvider({ startEn, params, pins: table ? [] : calibPoints, declinationDeg, framePerf }) // tabletop: no site posts, any corners do
    : createWebXrProvider(opts.session, framePerf);
  const calOpts = { declinationDeg, ...(site.lock_span_m > 0 ? { lockSpanM: site.lock_span_m } : {}) };
  const cal = new Calibrator(calOpts);
  const rec = new Recorder({ site: siteId, mode: provider.kind, calib: calOpts, ...(provider.truthT ? { truth: provider.truthT } : {}) });
  const stopAutosave = rec.enableAutosave(); // the browser may kill the tab without warning
  framePerf.reset();
  // Frame check on the first perf window that starts after the warm-up (warmedAt; the start-up frames include shader
  // links, the Cesium minimap build and the skyline viewer): see judgeFrames.
  let perfT0 = performance.now(), warmedAt = null, judged = false;
  framePerf.onSummary = (s) => {
    rec.push({ k: 'event', name: 'perf', ...s });
    const t0 = perfT0;
    perfT0 = performance.now();
    if (!judged && warmedAt !== null && t0 >= warmedAt && s.n >= FRAME_RULE.minFrames) { judged = true; judgeFrames(s); }
  };
  rec.push({ k: 'event', name: 'device-tier', ...tier, renderer: gpu, cores: navigator.hardwareConcurrency ?? null,
    memGB: navigator.deviceMemory ?? null, fbScale: lowTier ? FB_SCALE_LOW : 1, antialias: !lowTier });
  let ground = new GroundEstimator();
  let lastPose = null, lastFix = null, lastHeading = null, floor = null;
  const aimSmoother = new HitSmoother({ jumpM: room ? 0.3 : 0.75 });
  let lastPoseAdd = -Infinity, lastRecPose = -Infinity, lastHeadingAdd = -Infinity, lastHitLog = -Infinity, lastEstT = -Infinity, lastFrameT = null;
  let snapNext = true, trackingState = 'init', everOk = false, lostSince = null, lostReset = false, ended = false;
  let runName = nextRunName(globalThis.localStorage);
  const label = () => logLabel({ mode: provider.kind, siteId, runName, ua: navigator.userAgent });
  let pose = null, lastMini = 0, lastSlow = 0, targetSigmaM = Infinity;
  // Off-limits buffer (m): the zone grows by the effective position sigma (pose.accuracyM), re-bucketed at most every
  // 2 s. ?gpsacc=<m> forces that sigma (testing).
  let bufR = 0, lastBuf = -Infinity;
  const forceAccM = params.has('gpsacc') ? Number(params.get('gpsacc')) : NaN;

  const savedFromCal = () => {
    const byId = new Map(saved.map((s) => [s.id, s]));
    for (const l of cal.toJSON().landmarks) byId.set(l.id, l);
    saved = [...byId.values()];
    persistSaved(globalThis.localStorage, siteId, saved);
  };
  const syncPins = () => {
    const pins = pinsNow();
    ui.setPins(pins);
    mini?.setPins(pins.map((p) => ({ ...p, kind: cal.landmarks.has(p.id) ? 'landmark' : p.kind })));
  };
  let lastGpsRes = null; // {m, accM, n}: recent GPS fixes vs the landmark fit (estimateNow)
  const estimateNow = (t) => {
    lastEstT = t;
    const est = cal.estimate(t);
    if (est) {
      const dr = cal.drift();
      const fit = est.nLandmarks ? landmarkFit(est.T, cal.landmarks, cal.gps.slice(-10)) : null;
      lastGpsRes = fit?.gps ?? null;
      rec.push({ k: 'calib', T: est.T, sigmaThetaDeg: est.sigmaThetaDeg, sigmaPosM: est.sigmaPosM, source: est.source, quality: est.quality,
        shown: cal.shown, held: cal.held, driftM: dr?.dM, driftDeg: dr?.dDeg, nGps: est.nGps, nLm: est.nLandmarks,
        rms: est.rms, lmRes: fit?.lmRes, gpsResM: fit?.gps?.m,
        compassSpreadDeg: est.compass?.spreadDeg, compassIgnored: est.compassIgnored, skylineIgnored: est.skyline?.ignored });
    }
    ui.update(est, cal);
    statusDirty = true;
    return est;
  };

  function frameReset(reason) {
    const n = cal.onFrameReset().length;
    rec.push({ k: 'tracking', state: 'reset', reset: true, reason });
    ground = new GroundEstimator();
    try { skyline?.reset(); } catch { /* not created yet */ }
    snapNext = true;
    if (overlay) overlay.visible = false;
    syncPins();
    if (n) ui.promptRemark(n);
    note('reset', tr('XR tracking was reset ({reason})', { reason }), false);
  }

  const ui = createCalibUi(app, {
    pins: pinsNow(),
    getMini: () => mini,
    toEn: toEnArr,
    userEn: () => (pose ? [pose.e, pose.n] : null),
    runName,
    idleText: table ? tr('Mark 2 corners') : room ? tr('Mark 2 spots') : undefined,
    steps: room ? roomSteps(calibPoints, site.room_ab_m, table) : undefined, // indoor test: spot 1, then spot 2, no map
    noMark: !!results.noData,
    onLandmark({ id, xrPoint, en, sigma, label }) {
      if (tbl && lastPose) tbl.faces.set(id, faceFromQuat(lastPose.q));
      // Diagnostics: where the drawn overlay put this ground point before the mark (preErrM = how far off it
      // was), and how far from the phone it was hit-tested (hit-test error grows with distance).
      const pre = cal.shown ? applyT(cal.shown, xrToUv(xrPoint)) : null;
      const preErrM = pre ? Math.hypot(pre[0] - en[0], pre[1] - en[1]) : null;
      const distM = lastPose ? Math.hypot(xrPoint[0] - lastPose.p[0], xrPoint[2] - lastPose.p[2]) : null;
      cal.setLandmark(id, xrPoint, en, { sigma, label });
      const ll = enuToLl(en[0], en[1], mapper.origin);
      rec.push({ k: 'landmark', id, p: xrPoint, e: en[0], n: en[1], lat: ll.lat, lon: ll.lon, sigma, label,
        kind: String(id).startsWith('tap') ? 'map' : 'pin', preErrM, distM, nLm: cal.landmarks.size });
      savedFromCal();
      syncPins();
      snapNext = true;
      estimateNow(performance.now());
      // A wrong pin or map spot is taken as truth (sigma 0.3-1 m) and drags the whole overlay: say so when
      // the recent GPS fixes disagree with the new fit far beyond their accuracy.
      const gr = lastGpsRes;
      if (gpsConflict(gr)) {
        rec.push({ k: 'event', name: 'landmark-gps-conflict', id, gpsResM: gr.m, accM: gr.accM });
        return `“${label}” puts you ${Math.round(gr.m)} m from where GPS does: wrong spot? Remove it in the sheet if so.`;
      }
      return undefined;
    },
    onRemoveLandmark(id) {
      cal.removeLandmark(id);
      rec.push({ k: 'landmark-remove', id });
      saved = saved.filter((s) => s.id !== id);
      persistSaved(globalThis.localStorage, siteId, saved);
      syncPins();
      estimateNow(performance.now());
    },
    onClearLandmarks() {
      for (const id of cal.landmarks.keys()) rec.push({ k: 'landmark-remove', id });
      cal.clearLandmarks();
      saved = [];
      persistSaved(globalThis.localStorage, siteId, saved);
      syncPins();
      estimateNow(performance.now());
    },
    onRecalibrate() {
      cal.reset();
      skyline?.reset();
      rec.push({ k: 'event', name: 'recalibrate' });
      snapNext = true;
      if (overlay) overlay.visible = false;
      syncPins();
      estimateNow(performance.now());
    },
    async onSaveLog(name) {
      runName = name || runName;
      rec.push({ k: 'event', name: 'final', T: cal.shown, est: cal.last && { ...cal.last, compass: undefined } });
      const r = await rec.save({ label: label() });
      return r.via === 'server' ? `${tr('Saved on the server')}${r.response?.name ? ` (${r.response.name})` : ''}` : tr('Downloaded ({err})', { err: r.error });
    },
    onMarkMode() { reticle.visible = false; },
    nextHotspot: () => hud?.nextHotspot() ?? false,
    hasHotspots: () => hud?.hasHotspots() ?? false,
  });
  hud = createXrHud(app, results, ui, {
    onLayer: applyLayer,
    onOpacity: applyOpacity,
    onManifestLayer: (id, on) => { if (overlay) ov.setLayerVisible(overlay, id, on); mini?.setVisible(id, on); },
    onTarget: selectTarget,
    pitRadiusM: (hs) => pitRadius(hs, mapper), // same as the drawn pit (overlay.js pitSpec)
    hdDose: !!overlay?.userData.hd?.dose,
    order: opts.digSession ? (list) => sess?.order(list) ?? list : null,
  });
  for (const [name, on] of Object.entries(hud.prefs)) if (name in LAYER_IDS) applyLayer(name, on);
  applyOpacity(hud.prefs.opacity);
  focusTarget();
  const dimmer = idleDimmer(app);
  // Skyline heading lock (skyline.js): model skyline line, drag / look-around alignment -> cal heading observation.
  let skyline = null;
  if (!room) {
    try {
      skyline = createSkyline({
        app, scene, kind: provider.kind === 'xrsim' ? 'xrsim' : 'xr', params, camera,
        model: { googleKey: opts.googleKey, ionToken: opts.ionToken, eyeHeightM: Number(m.eye_height_m) || 1.6 },
        getPos: () => pose, getEye: () => lastPose?.p ?? null,
        baseThetaDeg: () => (cal.shown ? cal.shown.theta * R2D : null),
        isHeld: () => !!cal.held,
        simThetaDeg: () => (provider.truthT?.theta ?? 0) * R2D,
        apply(deg, sigmaDeg, how, extra = {}) {
          cal.addHeadingObservation({ deg, sigmaDeg, source: 'skyline', t: performance.now() });
          rec.push({ k: 'event', name: 'skyline', deg, sigmaDeg, how, ...extra });
          snapNext = true;
          const est = estimateNow(performance.now());
          return est?.skyline?.ignored ? tr('Skyline lock ignored: {d}° off the walk / landmark fit', { d: Math.round(Math.abs(est.skyline.conflictDeg)) }) : null;
        },
        addSection: (node) => ui.addSection(node), topRight: ui.topRight, toast: ui.toast, onAlign: () => ui.sheet.close(),
        log: (name, data) => rec.push({ k: 'event', name, ...data }),
      });
      provider.onAfterRender?.((...a) => skyline.onXrFrame(...a));
    } catch (e) { console.error(e); note('skyline', `skyline: ${e.message || e}`, false); }
  }
  // Hold: freeze the drawn alignment, so only the XR tracking moves the overlay (Calibrator.setHold). A landmark,
  // a skyline lock or Recalibrate still applies; a tracking reset releases it.
  const holdStatus = el('div', { className: 'skyline-status' });
  const holdBtn = el('button', { type: 'button', className: 'chip-btn' });
  const renderHold = () => {
    const d = cal.held ? cal.drift() : null;
    holdBtn.textContent = cal.held ? tr('Release') : tr('Hold overlay here');
    holdBtn.classList.toggle('chip-primary', cal.held);
    holdStatus.textContent = cal.held
      ? `${tr('Held: GPS and compass no longer move it')}${d ? ` · ${tr('the estimate is {m} m / {deg}° away', { m: d.dM.toFixed(1), deg: d.dDeg.toFixed(1) })}` : ''}`
      : tr('It follows GPS and compass only past their noise. Once it lines up, hold it.');
  };
  holdBtn.addEventListener('click', () => {
    haptic(8);
    cal.setHold(!cal.held);
    rec.push({ k: 'event', name: cal.held ? 'hold' : 'release' });
    renderHold();
    ui.update(cal.last, cal);
    ui.toast(cal.held ? tr('Overlay held: only the phone tracking moves it') : tr('Overlay follows the calibration again'));
  });
  ui.addSection(section(tr('Stability'), holdStatus, el('div', { className: 'btn-row' }, holdBtn)));
  renderHold();
  // Live link (live-link-ui.js): stream this run's log to the server; HOTSPOTS_LIVE / ?live= decide auto / opt-in / off.
  const liveUi = createLiveLinkUi({ rec, runName: () => runName, params, addSection: (node) => ui.addSection(node), toast: ui.toast, isEnded: () => ended });
  if (opts.digSession) {
    sess = attachSession({
      session: opts.digSession, manifest: m, siteId, hotspots, search: opts.search,
      addSection: (node) => ui.sheet.body.prepend(node), chipParent: app.querySelector('.calib-ui'),
      openSheet: () => ui.sheet.open(), toast: ui.toast,
      getPose: () => pose,
      getCalib: () => (cal.last ? { acc_m: cal.last.sigmaPosM, acc_deg: cal.last.sigmaThetaDeg, source: cal.last.source, quality: cal.last.quality } : null),
      selectTarget, pitRadiusM: (hs) => pitRadius(hs, mapper),
    });
    if (overlay) setSessionMarks(overlay, opts.digSession);
    sess.follow = followSession({
      session: opts.digSession, editKey: opts.editKey, manifest: m, siteId, getPose: () => pose, parent: app, via: 'ar', toast: ui.toast,
      onSession: (s) => {
        if (overlay) setSessionMarks(overlay, s);
        hotspots = sessionHotspots(allHs, s, mapper);
        for (const hs of hotspots) hs.controlled ??= digSpotControlled(hs, offLoaded ? offFeatures : null, offLevel);
        target = hotspots.find((h) => h.id === target?.id) || hotspots[0] || null;
        mini?.setTarget(target);
        focusTarget();
        sess.update(s, hotspots);
        listDirty = true;
      },
    });
  }
  // Sandbox: test markers in the overlay frame, to see whether they stay put. Drop waits for the overlay (calibrated).
  const sandbox = results.noData && overlay
    ? createSandbox({ THREE, root: overlay, mount: (node) => app.querySelector('.calib-ui').append(node), getPose: () => pose, getXrPose: () => lastPose, rec, isShown: () => overlay.visible })
    : null;

  const tbl = table ? createTable({
    cornersEnu, ids: calibPoints.slice(0, 2).map((p) => p.id), cal, rec, ui, app, view, overlay, mapper,
    px: lowTier ? 1024 : 2048, ionToken: opts.ionToken, buildings: params.get('buildings') !== '0', note,
    onChange: () => { statusDirty = true; }, isEnded: () => ended,
  }) : null;

  // Sensors
  const onGps = ({ lat, lon, accuracyM, t }) => {
    const { e, n } = llToEnu(lat, lon, mapper.origin);
    lastFix = { lat, lon, e, n, accuracyM, t };
    rec.push({ k: 'gps', lat, lon, acc: accuracyM, e, n });
    clear('gps-wait', 'permission-denied', 'position-unavailable');
    if (trackingState === 'ok') cal.addGps(t, e, n, accuracyM);
    statusDirty = true;
  };
  const onCameraHeading = (deg, t, src) => {
    lastHeading = { deg, t };
    clear('no-compass');
    if (trackingState !== 'ok' || !lastPose || t - lastHeadingAdd < HEADING_MS || Math.abs(t - lastPose.t) > 250) return;
    lastHeadingAdd = t;
    cal.addHeading(t, deg, lastPose.yaw);
    rec.push({ k: 'heading', deg, yaw: lastPose.yaw, src });
  };
  const onError = (code, message) => {
    if (code === 'no-compass') {
      if (!lastHeading) note(code, tr('No compass: walk a few steps in a straight line, or mark landmarks'), false);
      return;
    }
    note(code, message);
  };
  if (!room) note('gps-wait', tr('Waiting for GPS…'), false);
  const stopSensors = room ? null
    : provider.startSensors({ onGps, onCameraHeading, onError, permission: opts.orientationPermission, origin: mapper.origin });
  navigator.wakeLock?.request?.('screen').catch(() => {});

  // Minimap (failure must not stop AR)
  let lastMiniDiag = 0;
  const minimap = createXrMinimap({
    miniEl, results, mapper, hotspots, rec, note, clear, googleKey: opts.googleKey, ionToken: opts.ionToken, tier: tier.tier,
    kind: table ? 'table' : room ? 'room' : 'site',
    onReady(mm) {
      mini = mm;
      for (const [name, ids] of Object.entries(LAYER_IDS)) for (const id of ids) mm.setVisible(id, hud.prefs[name] !== false);
      mm.setTarget(target);
      syncPins();
    },
  });

  // Frame loop
  const setTracking = (state, t) => {
    if (state === trackingState) return;
    trackingState = state;
    rec.push({ k: 'tracking', state });
    ui.setTracking(state === 'ok' ? 'ok' : 'lost');
    statusDirty = true;
    // The loss timer only runs once tracking has worked: a slow ARCore start is not a lost frame.
    if (state === 'ok') { everOk = true; lostSince = null; lostReset = false; clear('reset'); } else if (everOk) lostSince ??= t;
  };

  function onFrame({ t, pose: xp, hit, reset }) {
    const dtS = lastFrameT == null ? 0 : Math.min(0.5, (t - lastFrameT) / 1000);
    lastFrameT = t;
    if (reset) frameReset('reference space reset');
    const ok = !!xp && !xp.emulated;
    setTracking(ok ? 'ok' : xp ? 'limited' : 'lost', t);
    if (!ok && lostSince != null && !lostReset && t - lostSince > TRACKING_RESET_MS) { lostReset = true; frameReset('tracking lost'); }

    floor = null;
    if (!ok || !isFloorHit(hit, xp?.p?.[1])) aimSmoother.add(t, null);
    if (ok) {
      const yaw = quatHeadingDeg(xp.q);
      lastPose = { p: xp.p, q: xp.q, yaw, t };
      if (t - lastPoseAdd >= POSE_MS) { lastPoseAdd = t; cal.addPose(t, xp.p); }
      if (t - lastRecPose >= REC_POSE_MS && rec.push({ k: 'pose', p: xp.p, q: xp.q, yaw })) lastRecPose = t;
      if (isFloorHit(hit, xp.p[1])) {
        floor = aimSmoother.add(t, hit); // reticle and Mark: steadied; the ground estimate keeps the raw hits
        ground.add(t, hit.p[1]);
        if (t - lastHitLog >= HIT_LOG_MS) { lastHitLog = t; rec.push({ k: 'hit', p: hit.p }); }
      }
    }
    ui.setHit(floor);
    if (t - lastEstT >= ESTIMATE_MS) estimateNow(t);
    framePerf.lap('pose');

    // Overlay: frozen while tracking is lost (the last matrix stays), otherwise the rate-limited transform.
    if (ok && overlay) {
      const shown = cal.step(dtS, { snap: snapNext && !!cal.last });
      if (cal.last) snapNext = false;
      if (shown) {
        // Room test: the data lies on the surface the marks were set on (floor or table), not the floor median.
        let sumY = 0, nY = 0;
        if (room) for (const l of cal.landmarks.values()) { sumY += l.y; nY++; }
        const groundY = nY ? sumY / nY : ground.value(t) ?? 0;
        if (tbl) overlay.visible = tbl.place(overlay, groundY); // tabletop: only once both corners are marked
        else { overlay.matrix.fromArray(enuToXrMatrix(shown, groundY)); overlay.visible = true; }
        overlay.matrixWorldNeedsUpdate = true;
      }
    }
    framePerf.lap('overlay');
    reticle.visible = ui.markMode() === 'aim' && !!floor;
    if (reticle.visible) reticle.position.set(...floor.p);

    // HUD pose: calibrated XR pose, else GPS + compass until the first estimate.
    if (table) {
      // Tabletop: site metres from the fit (applyT / f); no pose until both corners are marked.
      const fit = tbl?.fit();
      if (fit && lastPose) {
        const up = userPoseFromT(fit.T, lastPose.p, lastPose.yaw, mapper.origin);
        const e = up.e / fit.f, n = up.n / fit.f;
        pose = { ...up, e, n, ...enuToLl(e, n, mapper.origin), groundM: 0, accuracyM: cal.last?.sigmaPosM, t };
      } else pose = null;
    } else if (cal.shown && lastPose) {
      const up = userPoseFromT(cal.shown, lastPose.p, lastPose.yaw, mapper.origin);
      pose = { ...up, groundM: 0, accuracyM: cal.last?.sigmaPosM, t };
    } else if (lastFix) {
      pose = { lat: lastFix.lat, lon: lastFix.lon, e: lastFix.e, n: lastFix.n, headingDeg: lastHeading?.deg ?? 0, groundM: 0, accuracyM: lastFix.accuracyM, t };
    }
    if (pose) {
      const g = target ? guidance(pose, target) : null;
      // 1-sigma position error at the target: calibration rotation lever arm (calib #1), else GPS + heading.
      targetSigmaM = !g ? Infinity : cal.last ? estimateSigmaAt(cal.last, [target.e, target.n]) : basicSigmaAt(pose.accuracyM, g.distanceM);
      hud.setGuidance(g ? { ...g, target, sigmaM: targetSigmaM, rmsM: cal.last?.rms, controlled: target.controlled } : null);
      if (!g && results.noData) hud.setSandbox(pose.accuracyM); // no site data: sandbox card, not "pick a hotspot"
      if (overlay && t - lastBuf >= 2000) {
        lastBuf = t;
        // Room test: no GPS in the pose and the data is shrunk to metres, so a GPS-sized buffer is meaningless.
        const r = room ? 0 : bufferRadiusM(Number.isFinite(forceAccM) ? forceAccM : pose.accuracyM);
        if (r !== bufR) { bufR = r; ov.setZoneBuffer(overlay, r); hud.setZoneBuffer(r); routeTrk.reset(); }
        // The overlay's segments for bufR once its worker answered (within a 2 s tick); no-op unless changed, picks up a late minimap.
        mini?.setZoneBuffer(bufR, overlay.userData.hd?.bufferSegs?.get(bufR));
      }
      if (routeOn && overlay && routeTrk.due(pose, target, t)) { // low-dose route: new target or moved > 3 m, max 1 Hz
        // Off the frame (overlay.js alaraClient); only the newest request is drawn, and not after the layer is off.
        const id = ++routeSeq;
        (overlay.userData.route?.(pose, target, pitRadius(target, mapper), bufR) ?? Promise.resolve(null))
          .then((r) => { if (id === routeSeq && routeOn && !ended) { ov.setRoute(overlay, r?.points); hud.setRoute(r && fmtRoute(r)); } })
          .catch((e) => { if (id !== routeSeq || ended) return; console.error(e); routeOn = false; ov.setRoute(overlay, null); hud.setRoute(null); }); // fail off, keep AR running
      }
      if (mini && t - lastMini > 100) { lastMini = t; try { mini.update(pose); } catch (e) { console.error(e); } }
      if (mini && t - lastMiniDiag > 15000) { lastMiniDiag = t; minimap.logDiag(); }
    } else if (results.noData) hud.setSandbox(NaN);
    framePerf.lap('hud');
    if (t - lastSlow > 250 || listDirty || statusDirty) {
      lastSlow = t;
      if (pose) {
        hud.setHotspots(nearestFirst(hotspots, pose), target?.id ?? null);
        hud.setDose(overlay?.userData.doseAt?.(pose.e, pose.n) ?? null);
        hud.setOffLimits(Number.isFinite(offLevel) && offLimitsProximity(pose, offFeatures, offLevel, bufR), bufR);
      }
      // Same radius and test as the "Dig here" gate (digCue): 2 sigma, or the fit RMS when larger.
      const ringM = digSigmaEff(targetSigmaM, cal.last?.rms);
      setSigmaRing(overlay, target, ringM, target ? ringM < pitRadius(target, mapper) : false);
      listDirty = false;
      if (statusDirty || t - (lastFix?.t ?? t) > 5000) updateStatus(t);
    }
    framePerf.lap('slow');
    skyline?.onFrame(t);
    framePerf.lap('skyline');
  }
  provider.onFrame(onFrame);

  function updateStatus(t) {
    if (ui.sheet.isOpen()) renderHold();
    tbl?.fitNow();
    const msgs = [...messages.values()];
    const tracking = tr('Tracking: {v}', { v: `${provider.kind === 'xrsim' ? 'simulated XR' : 'WebXR'}${trackingState === 'ok' ? '' : ` (${trackingState})`}` });
    const stale = lastFix && t - lastFix.t > 5000 ? tr('GPS fix {s} s old', { s: Math.round((t - lastFix.t) / 1000) }) : null;
    let simErr = null;
    if (provider.truthT && cal.shown && lastPose) {
      const e = simError(cal.shown, provider.truthT, lastPose.p);
      simErr = `sim error ${e.m.toFixed(1)} m / ${e.deg.toFixed(1)}° (L: lose tracking, R: reset)`;
    }
    const gps = lastFix ? `GPS ±${lastFix.accuracyM < 10 ? lastFix.accuracyM.toFixed(1) : Math.round(lastFix.accuracyM)} m` : null;
    hud.setStatus({
      notices: [...msgs, ...(stale ? [{ text: stale, error: false }] : [])],
      lines: [tracking, ...(tbl?.statusLines() ?? []), gps, simErr].filter(Boolean),
    });
    statusDirty = false;
  }

  let info;
  try {
    info = await provider.start({
      renderer, scene, camera, view, app,
      onEnd: () => {
        if (ended) return;
        ended = true;
        stopSensors?.();
        removeEventListener('resize', resize);
        screen.orientation?.removeEventListener?.('change', resize);
        stopAutosave();
        hud?.destroy();
        sess?.destroy();
        skyline?.dispose();
        sandbox?.dispose();
        minimap.dispose();
        overlay?.userData.alara?.dispose();
        tbl?.dispose();
        rec.push({ k: 'event', name: 'final', T: cal.shown });
        liveUi.stop();
        // Upload; when that fails keep it as a pending log (no file download after the session).
        rec.save({ label: label(), download: () => {} })
          .then((r) => { if (r.via !== 'server') rec.autosave(); })
          .catch(() => rec.autosave());
        // A new XR session needs a fresh page (the scene, sensors and HUD are torn down): offer one tap to
        // reload. The URL keeps site/session, so the start screen comes back with the same choices.
        const restart = el('button', { type: 'button', className: 'btn btn-primary', textContent: tr('Restart AR') });
        restart.addEventListener('click', () => location.reload());
        document.body.append(el('div', { className: 'ar-ended glass', role: 'alertdialog' },
          el('div', { className: 'ar-ended-text', textContent: tr('AR session ended') }), restart));
        restart.focus();
        updateStatus(performance.now());
      },
    });
  } catch (e) {
    stopSensors?.();
    throw e;
  }
  clear('starting');
  if (!info.hitTest) note('hit-test', tr('No hit-test on this device: landmarks cannot be marked'), false);
  if (!opts.sim && info.domOverlay == null) note('dom-overlay', tr('No DOM overlay: controls are hidden during AR'), true);
  rec.push({ k: 'event', name: 'start', provider: provider.kind, ...info, truthT: undefined });
  // Warm-up: compile every material in the scene now (hidden layers too), not on the frame a layer first comes into
  // view - that frame took 0.4-1.4 s at 4x CPU throttle. compileAsync only starts the links; without
  // KHR_parallel_shader_compile the first draw still blocks on each, so finish them (getUniforms queries the link) and
  // upload the overlay textures one per task, between XR frames.
  try {
    const tw = performance.now();
    const tick = () => new Promise((r) => setTimeout(r, 0));
    renderer.compileAsync(scene, camera)
      .then(async () => {
        let maxMs = 0;
        const step = (fn) => { const t = performance.now(); fn(); maxMs = Math.max(maxMs, performance.now() - t); return tick(); };
        for (const p of [...(renderer.info.programs || [])]) await step(() => p.getUniforms?.());
        const tex = new Set();
        overlay?.traverse((o) => {
          for (const m of [o.material].flat()) {
            for (const v of Object.values(m || {})) if (v?.isTexture) tex.add(v);
            for (const u of Object.values(m?.uniforms || {})) if (u.value?.isTexture) tex.add(u.value);
          }
        });
        for (const t of tex) if (t.image) await step(() => renderer.initTexture(t));
        rec.push({ k: 'event', name: 'warmup', ms: Math.round(performance.now() - tw), programs: renderer.info.programs?.length, textures: tex.size, maxStepMs: Math.round(maxMs) });
      })
      .catch((e) => console.warn('warm-up', e))
      .finally(() => { warmedAt = performance.now(); });
  } catch (e) { console.warn('warm-up', e); warmedAt = performance.now(); }
  // Frame verdict (one perf window after the warm-up): a slow normal-tier session drops the overlay detail now; the
  // next sessions start in 'low' (framebuffer scale and MSAA cannot change mid-session) only after two slow sessions
  // in a row, and a stored-low session that runs comfortably clears it (device-tier.js nextStored). Not stored for
  // ?tier= or the static device rules, nor in the desktop sim (CPU throttling would leave 'low' for later checks).
  function judgeFrames(s) {
    if (ended) return;
    const reasons = frameReasons(s), slow = reasons.length > 0;
    if (slow && !lowTier && overlay) ov.setDetail(overlay, 'low');
    let stored = 'kept';
    if (!opts.sim && (tier.source === 'stored' || (tier.source === 'device' && !lowTier))) {
      try {
        const v = nextStored(store?.getItem(STORE_KEY), { tier: tier.tier, slow, cpuP95: s.cpuMs?.p95 });
        if (v === null) store?.removeItem(STORE_KEY); else store?.setItem(STORE_KEY, v);
        stored = v ?? 'cleared';
      } catch { /* storage blocked */ }
    }
    rec.push({ k: 'event', name: 'device-tier-check', tier: tier.tier, slow, reasons, n: s.n, cpuMs: s.cpuMs, intMs: s.intMs, stored,
      applied: slow && !lowTier ? 'overlay detail low now' : 'none' });
  }
  resize();

  const api = {
    provider, cal, rec, scene, camera, overlay, renderer, hotspots, perf: framePerf,
    session: () => sess,
    getPose: () => pose,
    setTarget: selectTarget,
    stop() { framePerf.onSummary = null; provider.stop(); stopSensors?.(); stopAutosave(); dimmer.dispose(); skyline?.dispose(); sandbox?.dispose(); minimap.dispose(); overlay?.userData.alara?.dispose(); tbl?.dispose(); hud?.destroy(); sess?.follow?.stop(); sess?.destroy(); removeEventListener('resize', resize); screen.orientation?.removeEventListener?.('change', resize); },
  };
  globalThis.hsAr = api; // automation / debugging
  return api;
}
