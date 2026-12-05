// WebXR AR (Android Chrome + ARCore): the phone's visual-inertial tracking holds the overlay still while
// calib.js estimates the XR -> site transform from compass, GPS-while-walking and marked landmarks.
// The overlay group (three-ENU: x = e, y = up, z = -n) is placed each frame with enuToXrMatrix(shown T,
// ground height). Tracking comes from a pluggable provider {kind, start(ctx), onFrame(cb), stop(),
// startSensors(handlers)}:
//   createWebXrProvider(session)  immersive-ar session (local-floor, hit-test, dom-overlay)
//   createSimProvider(...)        ?xrsim=1: walker + simulated XR tracking, GPS and compass (desktop)
// Frames passed to onFrame: {t (ms, frame time on the performance.now clock), pose: {p, q, emulated} | null, hit: {p, q} | null,
// reset?: true when the XR reference space was reset}.
import * as THREE from 'three';
import * as ov from './overlay.js';
import { pitRadius } from './overlay-math.js';
import { fmtRoute, routeTracker } from '../core/alara.js';
import { siteMapper, llToEnu, enuToLl } from '../core/geo.js';
import { basicSigmaAt, bufferRadiusM, digSigmaEff, digSpotControlled, guidance, nearestFirst, offLimitsProximity, featuresToSite, hotspotsFromGeojson } from './guidance.js';
import { createXrHud } from './xr-hud.js';
import { t as tr } from '../i18n/i18n.js';
import { haptic, icon, idleDimmer, section } from '../glass.js';
import { createMinimap } from '../sim/minimap.js';
import { quatHeadingDeg } from '../core/fusion.js';
import { startSensors } from './sensors.js';
import { Calibrator, R2D, applyT, enuToXrMatrix, estimateSigmaAt, invApplyT, residuals, wrap180, wrap360, xrToUv } from '../core/calib.js';
import { FRAME_RULE, STORE_KEY, deviceTier, frameReasons, nextStored, probeRenderer, readStored } from '../core/device-tier.js';
import { Recorder } from './recorder.js';
import { createLiveLinkUi } from './live-link-ui.js';
import { DRAG_DEG_PER_PX, WALK_KEYS, stepWalk } from './walker.js';
import { createTouchControls, wantTouchControls } from './touchpad.js';
import {
  GroundEstimator, HitSmoother, cameraHeadingFromOrientation, floorHit, gauss, isFloorHit, makeAr1, simXrPose, userPoseFromT,
} from './xr-math.js';
import { buildPins, createCalibUi, loadSaved, logLabel, nextRunName, persistSaved } from './calib-ui.js';
import { sessionHotspots } from '../share/session.js';
import { followSession } from '../manage/manager-bar.js';
import { attachSession } from '../share/session-ui.js';
import { createSkyline } from './skyline.js';
import { createFramePerf } from '../core/perf.js';
import { createSandbox } from './sandbox.js';
import { clampZoom, faceFromQuat, gridFrame, roomSteps, tableLayout, tableZoom, zoomStep } from './room.js';
import { addTableBuildings, addTableMap } from './table-map.js';
import { loadOsmBuildings } from './osm-buildings.js';
import { isAppleMobile } from './ios-xr.js';

// Frame-time profile of the AR loop (sections: xr, pose, overlay, hud, slow, skyline, render, skylineXr); a summary
// goes to the recorder every 15 s as a 'perf' event.
const framePerf = createFramePerf();

const ESTIMATE_MS = 500;          // calibrator.estimate() at 2 Hz
const POSE_MS = 50;               // addPose at ~20 Hz
const HEADING_MS = 200;           // compass samples at 5 Hz
const HIT_LOG_MS = 500;
const TRACKING_RESET_MS = 8000;   // tracking lost this long -> the XR frame is not trusted any more
const DEFAULT_DECLINATION_DEG = 5.0; // Czech Republic, magnetic east of true north

const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const vec = (v) => [v.x, v.y, v.z];
const quat = (q) => [q.x, q.y, q.z, q.w];

// Providers

/** WebXR immersive-ar. The session must already be granted (requested inside the Start click). */
export function createWebXrProvider(session) {
  let cb = null, renderer = null, hitSrc = null, ended = false, pendingReset = false;
  let afterRender = null; // skyline.js: camera image readback (valid only inside the XR frame)
  return {
    kind: 'webxr',
    async start({ renderer: r, scene, camera, view, onEnd }) {
      renderer = r;
      renderer.xr.enabled = true;
      // iOS WebXR wrappers draw the XR frames into the page's own canvas, composited over the native camera view:
      // it has to be in the page, full screen, under the HUD. Chrome on Android uses its own XR layer instead.
      if (isAppleMobile() && view && !renderer.domElement.isConnected) {
        Object.assign(renderer.domElement.style, { width: '100%', height: '100%', display: 'block' });
        view.append(renderer.domElement);
      }
      renderer.xr.setReferenceSpaceType('local-floor');
      // iOS WebXR wrappers (XR Browser, Needle App Clip) draw the camera natively behind a transparent web view: the
      // page's own backgrounds must be see-through while the session runs (css/app.css html.xr-session).
      document.documentElement.classList.add('xr-session');
      session.addEventListener('end', () => { ended = true; document.documentElement.classList.remove('xr-session'); renderer.setAnimationLoop(null); onEnd?.(); });
      await renderer.xr.setSession(session);
      // iOS wrappers lay out their camera layer on a resize (seen on iPad: the camera only appeared after resizing
      // the app): nudge them a few times once the session runs. Harmless elsewhere (resize() skips XR sizing).
      if (isAppleMobile()) for (const ms of [0, 250, 1000, 2500]) setTimeout(() => dispatchEvent(new Event('resize')), ms);
      const refSpace = renderer.xr.getReferenceSpace();
      // The UA re-centred the space (tracking recovered elsewhere): the XR frame jumped. iOS WebXR wrappers (XR Browser,
      // the Needle App Clip) give reference spaces without addEventListener: no reset event there.
      try {
        if (typeof refSpace?.addEventListener === 'function') refSpace.addEventListener('reset', () => { pendingReset = true; });
        else if (refSpace && 'onreset' in refSpace) refSpace.onreset = () => { pendingReset = true; };
      } catch (e) { console.warn('reference space reset event unavailable', e); }
      try {
        const viewer = await session.requestReferenceSpace('viewer');
        hitSrc = await session.requestHitTestSource({ space: viewer });
      } catch (e) { console.warn('hit-test unavailable', e); }
      renderer.setAnimationLoop((time, frame) => {
        if (!frame) return;
        framePerf.begin(time);
        const vp = frame.getViewerPose(refSpace);
        const pose = vp ? { p: vec(vp.transform.position), q: quat(vp.transform.orientation), emulated: !!vp.emulatedPosition } : null;
        let hit = null;
        if (hitSrc && vp) {
          let hp = null;
          try { hp = frame.getHitTestResults(hitSrc)[0]?.getPose(refSpace); } catch { /* wrapper without hit results this frame */ }
          if (hp) hit = { p: vec(hp.transform.position), q: quat(hp.transform.orientation) };
        }
        const reset = pendingReset;
        pendingReset = false;
        framePerf.lap('xr');
        cb?.({ t: time, pose, hit, reset });
        framePerf.lap('rest');
        renderer.render(scene, camera);
        framePerf.lap('render');
        afterRender?.(frame, refSpace, renderer, session);
        framePerf.lap('skylineXr');
        framePerf.end();
      });
      return {
        hitTest: !!hitSrc,
        domOverlay: session.domOverlayState?.type ?? null,
        features: session.enabledFeatures ?? null,
      };
    },
    onFrame(f) { cb = f; },
    onAfterRender(f) { afterRender = f; },
    startSensors({ onGps, onCameraHeading, onError, permission }) {
      return startSensors({
        onGps, onError, permission,
        // The view direction of the camera, not the phone's top edge: from the full absolute orientation.
        onOrientation: (o) => { const h = cameraHeadingFromOrientation(o); if (h != null) onCameraHeading(h, o.t, 'compass'); },
      });
    },
    stop() {
      renderer?.setAnimationLoop(null);
      hitSrc?.cancel?.();
      if (!ended) session.end().catch(() => {});
    },
  };
}

/**
 * ?xrsim=1: desktop stand-in for WebXR. A walker (WASD/arrows/QE, touch stick, drag to look) moves through
 * the true site; its XR pose is the true pose under a hidden transform truthT (XR origin at the start,
 * rotated by ?xrsimtheta, default 35°). Floor hits come from the camera ray, GPS has correlated noise
 * (?simgps=sigma_m, default 3) and the compass a bias + noise (?simcompass=bias,sigma, default 5,4).
 * Keys: L toggles a tracking loss, R fires a reference-space reset.
 */
export function createSimProvider({ startEn, params, pins = [], declinationDeg = 0 }) {
  const thetaDeg = Number(params.get('xrsimtheta') ?? 35);
  const truthT = { theta: (Number.isFinite(thetaDeg) ? thetaDeg : 35) / R2D, te: startEn[0], tn: startEn[1] };
  const gpsSigma = Math.max(0, Number(params.get('simgps') ?? 3) || 0);
  const [cBias, cSigma] = (params.get('simcompass') ?? '5,4').split(',').map(Number);
  const s = { e: startEn[0], n: startEn[1], headingDeg: 0, pitchDeg: -25 };
  const keys = new Set();
  let cb = null, renderer = null, running = false, lost = false, pendingReset = false, touch = null;
  const stops = [];
  const listen = (target, type, fn, o) => { target.addEventListener(type, fn, o); stops.push(() => target.removeEventListener(type, fn, o)); };
  const pose = () => simXrPose(s, truthT);

  return {
    kind: 'xrsim',
    truthT,
    async start({ renderer: r, scene, camera, view, app }) {
      renderer = r;
      renderer.setClearColor(0x26303b, 1);
      view.append(renderer.domElement);
      // XR-frame scenery: floor grid and true positions of the known points (posts).
      const grid = new THREE.GridHelper(400, 400, 0x4a5a6c, 0x34414f);
      scene.add(grid);
      const postMat = new THREE.MeshBasicMaterial({ color: 0xff4fd8 });
      for (const p of pins) {
        const [u, v] = invApplyT(truthT, p.en);
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.2, 12), postMat);
        post.position.set(u, 0.6, -v);
        scene.add(post);
      }
      listen(window, 'keydown', (e) => {
        if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName)) return;
        if (WALK_KEYS.test(e.code)) { keys.add(e.code); e.preventDefault(); }
        if (e.code === 'KeyL' && !e.repeat) lost = !lost;
        if (e.code === 'KeyR' && !e.repeat) pendingReset = true;
      });
      listen(window, 'keyup', (e) => keys.delete(e.code));
      listen(window, 'blur', () => keys.clear());
      if (wantTouchControls(params)) { touch = createTouchControls(app); app.classList.add('touch'); }
      const cv = renderer.domElement;
      cv.style.touchAction = 'none';
      let drag = null;
      listen(cv, 'pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId); });
      listen(cv, 'pointermove', (e) => {
        if (!drag) return;
        s.headingDeg = (s.headingDeg - (e.clientX - drag.x) * DRAG_DEG_PER_PX + 360) % 360;
        s.pitchDeg = Math.max(-89, Math.min(60, s.pitchDeg + (e.clientY - drag.y) * DRAG_DEG_PER_PX));
        drag = { x: e.clientX, y: e.clientY };
      });
      listen(cv, 'pointerup', () => { drag = null; });
      listen(cv, 'pointercancel', () => { drag = null; });

      running = true;
      let last = performance.now();
      renderer.setAnimationLoop((t) => {
        if (!running) return;
        framePerf.begin(t);
        const dt = Math.min(0.1, Math.max(0, t - last) / 1000);
        last = t;
        stepWalk(s, keys, dt, touch?.stick);
        const ps = pose();
        camera.position.set(...ps.p);
        camera.quaternion.set(...ps.q);
        const h = floorHit(ps.p, ps.q, 0);
        const reset = pendingReset;
        pendingReset = false;
        framePerf.lap('xr');
        cb?.({ t, pose: lost ? null : { ...ps, emulated: false }, hit: !lost && h ? { p: h, q: [0, 0, 0, 1] } : null, reset });
        framePerf.lap('rest');
        renderer.render(scene, camera);
        framePerf.lap('render');
        framePerf.end();
      });
      return { hitTest: true, domOverlay: 'sim', truthT };
    },
    onFrame(f) { cb = f; },
    /** Simulated sensors with the real callbacks' contract; GPS in true site ENU -> lat/lon via origin. */
    startSensors({ onGps, onCameraHeading, origin }) {
      const ne = makeAr1(gpsSigma, 20, gauss), nn = makeAr1(gpsSigma, 20, gauss);
      const fix = () => {
        const { lat, lon } = enuToLl(s.e + ne(1), s.n + nn(1), origin);
        onGps({ lat, lon, accuracyM: Math.max(1, gpsSigma * 1.3), t: performance.now() });
      };
      const comp = () => {
        if (lost) return;
        // Magnetic heading: true heading minus the declination calib.js adds back, plus bias and noise.
        const h = s.headingDeg - declinationDeg + (cBias || 0) + (cSigma || 0) * gauss();
        onCameraHeading(wrap360(h), performance.now(), 'sim');
      };
      const a = setInterval(fix, 1000), b = setInterval(comp, 200);
      return () => { clearInterval(a); clearInterval(b); };
    },
    stop() {
      running = false;
      renderer?.setAnimationLoop(null);
      for (const f of stops.splice(0)) f();
    },
  };
}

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
  let routeOn = false;
  const routeTrk = routeTracker();
  const applyLayer = (name, on) => {
    if (!overlay) return;
    ov.setLayer(overlay, name, on);
    if (name === 'route') { routeOn = on; routeTrk.reset(); if (!on) { ov.setRoute(overlay, null); hud?.setRoute(null); } }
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
    ? createSimProvider({ startEn, params, pins: table ? [] : calibPoints, declinationDeg }) // tabletop: no site posts, any corners do
    : createWebXrProvider(opts.session);
  const calOpts = { declinationDeg, ...(site.lock_span_m > 0 ? { lockSpanM: site.lock_span_m } : {}) };
  const cal = new Calibrator(calOpts);
  const rec = new Recorder({ site: siteId, mode: provider.kind, calib: calOpts, ...(provider.truthT ? { truth: provider.truthT } : {}) });
  const stopAutosave = rec.enableAutosave(); // the browser may kill the tab without warning
  // Tabletop: the data grid's frame (fit and base map), the base map under the data, the view direction at each mark.
  const tableGrid = table ? gridFrame(cornersEnu) : null;
  const tableFaces = new Map(), tableScale = new THREE.Matrix4();
  // tableBase: the fit between the corners; tableFit: that fit zoomed by tableZoomK (room.js tableZoom), as drawn.
  let tableBase = null, tableFit = null, tableKey = '', tableMapSrc = null, tableZoomK = 1, tableBld = null;
  const bldAbort = typeof AbortController === 'function' ? new AbortController() : null;
  if (table && overlay) {
    addTableMap(overlay, { grid: tableGrid, origin: mapper.origin, scale: mapper.scale, px: lowTier ? 1024 : 2048 })
      .then((src) => { tableMapSrc = src; statusDirty = true; rec.push({ k: 'event', name: 'table-map', src }); })
      .catch((e) => { console.error(e); note('table-map', `base map: ${e.message || e}`, false); });
    // 3D buildings (osm-buildings.js): Cesium OSM Buildings with an ion token, else none (no notice). ?buildings=0: off.
    if (params.get('buildings') !== '0') {
      loadOsmBuildings({ ionToken: opts.ionToken, grid: tableGrid, origin: mapper.origin, scale: mapper.scale, signal: bldAbort?.signal })
        .then((b) => {
          rec.push({ k: 'event', name: 'table-buildings', n: b?.buildings ?? 0, tiles: b?.tiles ?? 0, bytes: b?.bytes ?? 0 });
          if (!b || ended) return;
          tableBld = addTableBuildings(overlay, b);
          bldBtn.hidden = false;
          bldBtn.classList.add('on');
          statusDirty = true;
        })
        .catch((e) => { if (e?.name !== 'AbortError') { console.warn('table buildings', e); rec.push({ k: 'event', name: 'table-buildings', error: String(e?.message || e) }); } });
    }
  }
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
  let lastPoseAdd = -Infinity, lastHeadingAdd = -Infinity, lastHitLog = -Infinity, lastEstT = -Infinity, lastFrameT = null;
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
      // Landmark fit check: each landmark's residual under the estimate (a mis-marked point stands out) and
      // the mean residual of the recent GPS fixes (landmarks vs GPS disagreement).
      const lmRes = est.nLandmarks ? [...cal.landmarks].map(([id, l]) => {
        const [de, dn] = residuals(est.T, [{ p: l.p, q: l.q }])[0];
        return { id, r: Math.round(Math.hypot(de, dn) * 100) / 100 };
      }) : undefined;
      const g = cal.gps.slice(-10);
      const gpsResM = est.nLandmarks && g.length ? residuals(est.T, g).reduce((a, [de, dn]) => a + Math.hypot(de, dn), 0) / g.length : undefined;
      const accs = g.map((x) => x.acc).filter(Number.isFinite).sort((a, b) => a - b);
      lastGpsRes = gpsResM === undefined ? null : { m: gpsResM, accM: accs.length ? accs[accs.length >> 1] : 5, n: g.length };
      rec.push({ k: 'calib', T: est.T, sigmaThetaDeg: est.sigmaThetaDeg, sigmaPosM: est.sigmaPosM, source: est.source, quality: est.quality,
        shown: cal.shown, held: cal.held, driftM: dr?.dM, driftDeg: dr?.dDeg, nGps: est.nGps, nLm: est.nLandmarks,
        rms: est.rms, lmRes, gpsResM,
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
      if (table && lastPose) tableFaces.set(id, faceFromQuat(lastPose.q));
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
      if (gr && gr.n >= 3 && gr.m > Math.max(12, 3 * gr.accM)) {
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
    if (overlay) ov.setSessionMarks(overlay, opts.digSession);
    sess.follow = followSession({
      session: opts.digSession, editKey: opts.editKey, manifest: m, siteId, getPose: () => pose, parent: app, via: 'ar', toast: ui.toast,
      onSession: (s) => {
        if (overlay) ov.setSessionMarks(overlay, s);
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

  // Tabletop fit: once both corners are marked (again after a redo), the map scaled into their rectangle.
  const tableText = () => (tableFit
    ? tr('Map 1:{n}: the {w} × {h} m site is {mw} × {mh} m on the table', {
      n: Math.round(1 / (mapper.scale * tableFit.f)), w: Math.round(tableGrid.w / mapper.scale), h: Math.round(tableGrid.h / mapper.scale),
      mw: (tableGrid.w * tableFit.f).toFixed(2), mh: (tableGrid.h * tableFit.f).toFixed(2) })
    : tr('Mark two opposite corners of the table'));
  function tableFitNow() {
    const ids = calibPoints.slice(0, 2).map((p) => p.id);
    const ls = ids.map((id) => cal.landmarks.get(id));
    if (ls.length < 2 || ls.some((l) => !l)) {
      if (tableFit) statusDirty = true;
      tableBase = tableFit = null; tableKey = '';
      if (zoomBtns) zoomBtns.hidden = true;
      return null;
    }
    const key = ls.map((l) => l.p.join()).join(';');
    if (key === tableKey) return tableFit;
    const face = ids.map((id) => tableFaces.get(id) || [0, 0])
      .reduce((a, v) => { const L = Math.hypot(v[0], v[1]) || 1; return [a[0] + v[0] / L, a[1] + v[1] / L]; }, [0, 0]);
    tableKey = key;
    tableBase = tableLayout(ls[0].p, ls[1].p, face, tableGrid);
    tableFit = tableZoom(tableBase, tableGrid, tableZoomK);
    rec.push({ k: 'event', name: 'table-fit', f: tableBase.f, zoom: tableZoomK, rect: tableBase.rect, size: tableBase.size, phiDeg: tableBase.phi * R2D });
    if (zoomBtns) zoomBtns.hidden = false;
    ui.toast(tableText());
    statusDirty = true;
    return tableFit;
  }
  // Tabletop zoom: − / + (√2 steps), back to the fit, a two-finger pinch on the free screen; the map grows or
  // shrinks about the table centre (and runs past the table when zoomed in). Buildings on / off when there are some.
  function setTableZoom(k, toast = true) {
    tableZoomK = clampZoom(k);
    if (tableBase) tableFit = tableZoom(tableBase, tableGrid, tableZoomK);
    zoomLabel.textContent = `${tableZoomK < 1 ? tableZoomK.toFixed(2).replace(/0$/, '') : Number(tableZoomK.toFixed(1))}×`;
    statusDirty = true;
    if (!toast) return;
    rec.push({ k: 'event', name: 'table-zoom', zoom: tableZoomK, how: 'button' });
    if (tableFit) ui.toast(tableText());
  }
  const zoomLabel = el('span', { className: 'table-zoom-k' });
  const roundBtn = (label, ico, fn) => {
    const b = el('button', { type: 'button', className: 'round-btn', 'aria-label': label, title: label }, typeof ico === 'string' ? icon(ico) : ico);
    b.addEventListener('click', () => { haptic(8); fn(); });
    return b;
  };
  const bldBtn = table ? roundBtn(tr('3D buildings on / off'), 'buildings', () => {
    if (!tableBld) return;
    tableBld.visible = !tableBld.visible;
    bldBtn.classList.toggle('on', tableBld.visible);
    rec.push({ k: 'event', name: 'table-buildings-shown', on: tableBld.visible });
  }) : null;
  const zoomBtns = table ? el('div', { className: 'table-zoom', hidden: true },
    roundBtn(tr('Zoom in'), 'plus', () => setTableZoom(zoomStep(tableZoomK, 1))),
    roundBtn(tr('Zoom out'), 'minus', () => setTableZoom(zoomStep(tableZoomK, -1))),
    roundBtn(tr('Fit to the table'), zoomLabel, () => setTableZoom(1)),
    bldBtn) : null;
  if (zoomBtns) {
    bldBtn.hidden = true;
    ui.topRight.append(zoomBtns);
    setTableZoom(1, false);
    // Pinch: two fingers on the camera view (not on a control or a sheet) scale the zoom by their spread.
    // touch-action none on the full-screen view: the browser must not take the two-finger gesture (pointercancel).
    view.style.touchAction = 'none';
    const touches = new Map();
    let pinch0 = null;
    const free = (e) => !e.target.closest?.('button, input, select, textarea, a, .sheet, .glass, [role=dialog]');
    const spread = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    app.addEventListener('pointerdown', (e) => {
      if (!tableBase || !free(e)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) pinch0 = { d: Math.max(1, spread()), k: tableZoomK };
    });
    app.addEventListener('pointermove', (e) => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch0 && touches.size === 2) setTableZoom(pinch0.k * (spread() / pinch0.d), false);
    });
    const lift = (e) => {
      if (!touches.delete(e.pointerId)) return;
      if (pinch0 && touches.size < 2) { pinch0 = null; rec.push({ k: 'event', name: 'table-zoom', zoom: tableZoomK, how: 'pinch' }); if (tableFit) ui.toast(tableText()); }
    };
    app.addEventListener('pointerup', lift);
    app.addEventListener('pointercancel', lift);
  }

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
  // Diagnostics every 15 s and on context loss / Google fallback: tile counters, mode, ground height (grey-map reports).
  let lastMiniDiag = 0;
  const logMiniDiag = (why = 'tick') => { try { rec.push({ k: 'event', name: 'minimap', why, ...mini.diag() }); } catch { /* diagnostics only */ } };
  // Disposed when AR ends (minimap.js: its own render loop would keep ticking and could rebuild a context).
  const miniAbort = typeof AbortController === 'function' ? new AbortController() : null;
  const disposeMini = () => { try { miniAbort?.abort(); mini?.dispose?.(); } catch { /* best effort */ } };
  // Room test: a plain map (no data, no site points: they are at the NTK grid, not here) at the phone's real
  // GPS position. Geolocation feeds only this map, never the calibration or the pose; the map stays hidden
  // until a fix arrives (denied / unavailable / no fix: no minimap).
  function roomMinimap() {
    miniEl.hidden = true;
    const geo = globalThis.navigator?.geolocation;
    if (!globalThis.Cesium || !geo?.watchPosition) return;
    let rm = null, building = false, lastLl = null, fixes = 0;
    const say = (state, extra) => rec.push({ k: 'event', name: 'room-minimap', state, ...extra });
    const t15 = setTimeout(() => { if (!fixes) say('hidden', { why: 'no fix in 15 s' }); }, 15000);
    const onFix = ({ coords: c }) => {
      lastLl = { lat: c.latitude, lon: c.longitude, headingDeg: Number.isFinite(c.heading) ? c.heading : 0, groundM: 0 };
      if (!fixes++) say('fix', { accM: Math.round(c.accuracy) });
      miniEl.hidden = false;
      if (rm) { try { rm.update(lastLl); } catch (e) { console.error(e); } return; }
      if (building) return;
      building = true;
      createMinimap(miniEl, results, mapper, { googleKey: opts.googleKey, ionToken: opts.ionToken, plain: true, signal: miniAbort?.signal })
        .then((mm) => { rm = mm; rm.update(lastLl, true); })
        .catch((e) => { if (e?.name === 'AbortError') return; miniEl.hidden = true; say('failed', { error: String(e?.message || e) }); });
    };
    const onErr = (e) => { if (e?.code === 3) return; clearTimeout(t15); miniEl.hidden = true; say('hidden', { why: e?.code === 1 ? 'denied' : 'unavailable' }); };
    const id = geo.watchPosition(onFix, onErr, { enableHighAccuracy: true, maximumAge: 10000 });
    miniAbort?.signal.addEventListener('abort', () => { clearTimeout(t15); geo.clearWatch(id); rm?.dispose?.(); }, { once: true });
  }
  if (table) miniEl.hidden = true; // tabletop: the map is on the table
  else if (room) roomMinimap();
  else if (globalThis.Cesium) {
    createMinimap(miniEl, results, mapper, { googleKey: opts.googleKey, ionToken: opts.ionToken, hotspots, signal: miniAbort?.signal })
      .then((mm) => {
        mini = mm;
        // minimap.js rebuilds itself after a lost context: clear the note when it is back, or say it gave up.
        mm.onRebuilt = (r) => {
          logMiniDiag(r?.ok ? 'rebuilt' : 'rebuild-failed');
          if (r?.ok) clear('minimap');
          else if (r?.gaveUp) note('minimap', tr('Minimap unavailable (graphics busy). Reopen AR to restore it'), false);
        };
        logMiniDiag();
        if (mm.viewer.hsInfo) {
          mm.viewer.hsInfo.onContextLost = () => { logMiniDiag('context-lost'); note('minimap', tr('Minimap lost its graphics context (GPU busy), restoring…'), false); };
          const prev = mm.viewer.hsInfo.onChange;
          mm.viewer.hsInfo.onChange = (i) => { prev?.(i); logMiniDiag('fallback'); };
        }
        for (const [name, ids] of Object.entries(LAYER_IDS)) for (const id of ids) mm.setVisible(id, hud.prefs[name] !== false);
        mm.setTarget(target);
        syncPins();
      })
      .catch((e) => { if (e?.name === 'AbortError') return; miniEl.hidden = true; note('minimap', `minimap: ${e.message || e}`); console.error(e); });
  } else miniEl.hidden = true;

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
      rec.push({ k: 'pose', p: xp.p, q: xp.q, yaw });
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
        const lmY = room ? [...cal.landmarks.values()].map((l) => l.y) : [];
        const groundY = lmY.length ? lmY.reduce((a, b) => a + b) / lmY.length : ground.value(t) ?? 0;
        const fit = table ? tableFitNow() : null;
        if (fit) overlay.matrix.fromArray(enuToXrMatrix(fit.T, groundY)).multiply(tableScale.makeScale(fit.f, fit.f, fit.f));
        else overlay.matrix.fromArray(enuToXrMatrix(shown, groundY));
        overlay.matrixWorldNeedsUpdate = true;
        overlay.visible = !table || !!fit; // tabletop: only once both corners are marked
      }
    }
    framePerf.lap('overlay');
    reticle.visible = ui.markMode() === 'aim' && !!floor;
    if (reticle.visible) reticle.position.set(...floor.p);

    // HUD pose: calibrated XR pose, else GPS + compass until the first estimate.
    if (table) {
      // Tabletop: site metres from the fit (applyT / f); no pose until both corners are marked.
      if (tableFit && lastPose) {
        const up = userPoseFromT(tableFit.T, lastPose.p, lastPose.yaw, mapper.origin);
        const e = up.e / tableFit.f, n = up.n / tableFit.f;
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
        mini?.setZoneBuffer(bufR, overlay.userData.hd?.offRings); // no-op unless changed; picks up a late minimap
      }
      if (routeOn && overlay && routeTrk.due(pose, target, t)) { // low-dose route: new target or moved > 3 m, max 1 Hz
        try {
          const r = overlay.userData.route?.(pose, target, pitRadius(target, mapper), bufR) ?? null;
          ov.setRoute(overlay, r?.points);
          hud.setRoute(r && fmtRoute(r));
        } catch (e) { console.error(e); routeOn = false; ov.setRoute(overlay, null); hud.setRoute(null); } // fail off, keep AR running
      }
      if (mini && t - lastMini > 100) { lastMini = t; try { mini.update(pose); } catch (e) { console.error(e); } }
      if (mini && t - lastMiniDiag > 15000) { lastMiniDiag = t; logMiniDiag(); }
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
      ov.setSigmaRing(overlay, target, ringM, target ? ringM < pitRadius(target, mapper) : false);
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
    if (table) tableFitNow();
    const msgs = [...messages.values()];
    const tracking = tr('Tracking: {v}', { v: `${provider.kind === 'xrsim' ? 'simulated XR' : 'WebXR'}${trackingState === 'ok' ? '' : ` (${trackingState})`}` });
    const stale = lastFix && t - lastFix.t > 5000 ? tr('GPS fix {s} s old', { s: Math.round((t - lastFix.t) / 1000) }) : null;
    let simErr = null;
    if (provider.truthT && cal.shown && lastPose) {
      const uv = [lastPose.p[0], -lastPose.p[2]];
      const a = applyT(cal.shown, uv), b = applyT(provider.truthT, uv);
      const dth = Math.abs(wrap180((cal.shown.theta - provider.truthT.theta) * R2D));
      simErr = `sim error ${Math.hypot(a[0] - b[0], a[1] - b[1]).toFixed(1)} m / ${dth.toFixed(1)}° (L: lose tracking, R: reset)`;
    }
    const gps = lastFix ? `GPS ±${lastFix.accuracyM < 10 ? lastFix.accuracyM.toFixed(1) : Math.round(lastFix.accuracyM)} m` : null;
    hud.setStatus({
      notices: [...msgs, ...(stale ? [{ text: stale, error: false }] : [])],
      lines: [tracking, table ? tableText() : null,
        tableMapSrc === 'cuzk' ? tr('Imagery: ČÚZK orthophoto') : tableMapSrc === 'osm' ? tr('Imagery: © OpenStreetMap contributors') : null,
        tableBld ? tr('3D buildings: Cesium OSM Buildings, © OpenStreetMap contributors') : null,
        gps, simErr].filter(Boolean),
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
        disposeMini();
        bldAbort?.abort();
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
    stop() { framePerf.onSummary = null; provider.stop(); stopSensors?.(); stopAutosave(); dimmer.dispose(); skyline?.dispose(); sandbox?.dispose(); disposeMini(); bldAbort?.abort(); hud?.destroy(); sess?.follow?.stop(); sess?.destroy(); removeEventListener('resize', resize); screen.orientation?.removeEventListener?.('change', resize); },
  };
  globalThis.hsAr = api; // automation / debugging
  return api;
}
