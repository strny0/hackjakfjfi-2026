// REALMAP mode: first-person walk through a Gaussian-splat street (three.js + Spark), with the survey layers
// relocated onto it (manifest site "realmap") as three.js ground overlays. Own page (realmap.html) because
// Spark needs a newer three.js than the Cesium simulator / AR page pins.
// Frames: scene ENU (x = east, y = north, z = up, metres about scene.json origin); three.js (e, u, -n).
import * as THREE from 'three';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { loadResults, resultsUrlFromLocation } from './data.js';
import { siteMapper, llToEnu, enuToLl } from './geo.js';
import { guidance, nearestFirst, bufferRadiusM, offLimitsProximity, featuresToSite, hotspotsFromGeojson } from './guidance.js';
import { buildOverlay, setLayerVisible, setLineResolution } from './overlay.js';
import { createHud } from './ui.js';
import { DRAG_DEG_PER_PX, GPS_SIGMA_M, WALK_KEYS, makeGpsSimulator, stepWalk, routeProject, clampToCorridor } from './walker.js';
import { createTouchControls, wantTouchControls } from './touchpad.js';

const D2R = Math.PI / 180;
const ATTRIBUTION = 'Prague REALMAP © Mosaic, CC BY-NC 4.0';
const MASK_PX = 1024;

const params = new URLSearchParams(location.search);
const attribution = Object.assign(document.createElement('div'), { className: 'realmap-attribution', textContent: ATTRIBUTION });

/** Fade overlay parts away from the walkable corridor: the splat writes no depth, so a ground overlay
 *  under the buildings would otherwise paint over the facades. route: overlay-local [[x, y(=north)], ...]. */
function maskToCorridor(overlay, route, halfWidth) {
  const inside = (x, n) => routeProject(route, x, n).dist <= halfWidth;
  overlay.traverse((o) => {
    if (o.isMesh && o.material.map && o.geometry.attributes.uv) {
      // Raster quad [SW, SE, NE, NW] with uv (0,0) (1,0) (1,1) (0,1): affine map (x, -z) -> (u, v).
      const P = o.geometry.attributes.position;
      const c = [0, 1, 3].map((i) => [P.getX(i), -P.getZ(i)]);
      const ux = c[1][0] - c[0][0], uy = c[1][1] - c[0][1], vx = c[2][0] - c[0][0], vy = c[2][1] - c[0][1];
      const det = ux * vy - uy * vx;
      const toPx = ([x, n]) => {
        const dx = x - c[0][0], dy = n - c[0][1];
        return [((dx * vy - dy * vx) / det) * MASK_PX, (1 - (ux * dy - uy * dx) / det) * MASK_PX];
      };
      const cv = document.createElement('canvas');
      cv.width = cv.height = MASK_PX;
      const g = cv.getContext('2d');
      g.fillStyle = '#000'; g.fillRect(0, 0, MASK_PX, MASK_PX);
      g.strokeStyle = '#fff'; g.lineCap = g.lineJoin = 'round';
      g.lineWidth = (2 * halfWidth / Math.hypot(ux, uy)) * MASK_PX;
      g.beginPath();
      route.forEach((p, i) => (i ? g.lineTo(...toPx(p)) : g.moveTo(...toPx(p))));
      g.stroke();
      o.material.alphaMap = new THREE.CanvasTexture(cv);
      o.material.needsUpdate = true;
    } else if (o.material?.isLineMaterial) {
      const a = o.geometry.attributes.instanceStart.data.array; // [x0 y0 z0 x1 y1 z1] per segment
      const keep = [];
      for (let i = 0; i < a.length; i += 6) {
        if (inside(a[i], -a[i + 2]) && inside(a[i + 3], -a[i + 5])) keep.push(...a.subarray(i, i + 6));
      }
      if (keep.length) o.geometry.setPositions(keep); else o.visible = false;
    }
  });
}

async function main() {
  document.body.append(attribution);
  const app = Object.assign(document.createElement('div'), { className: 'app sim realmap' });
  const viewEl = Object.assign(document.createElement('div'), { className: 'view' });
  app.append(viewEl);
  document.body.append(app);

  const resultsUrl = resultsUrlFromLocation(location);
  const siteId = params.get('site') || 'realmap';
  const sceneUrl = new URL(params.get('scene') || '../realmap/scene.json', location.href).href;
  const errors = [];

  const results = await loadResults(resultsUrl);
  const m = results.manifest;
  let overlay = null, target = null, hotspots = [], listDirty = true, statusDirty = true;
  const hud = createHud(app, results, {
    onLayerToggle: (id, on) => { if (overlay && id !== 'hotspots') setLayerVisible(overlay, id, on); }, // pits stay hidden (unmasked)
    onTargetSelect: (hs) => { target = hs; listDirty = true; },
  });
  const status = (extra = {}) => hud.setStatus(extra);
  status({ message: 'Loading REALMAP scene…' });

  const sc = await fetch(sceneUrl)
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .catch((e) => { throw new Error(`no REALMAP scene at ${sceneUrl} (${e.message}); see docs/REALMAP.md`); });
  if (sc.frame && sc.frame !== 'ENU') throw new Error(`scene.json frame "${sc.frame}" not supported (ENU only)`);
  attribution.textContent = sc.attribution || ATTRIBUTION;
  const route = sc.route;
  const corridor = Number(sc.corridor_m) || 7;
  const eye = Number(sc.eye_height_m) || 1.6;
  const origin = sc.origin;

  // Survey data relocated to the site, then expressed in scene ENU.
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
  target = hotspots[0] || null;

  // --- three.js + Spark -------------------------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({ antialias: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  viewEl.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9db4cc);
  const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 1000);
  camera.rotation.order = 'YXZ';
  const spark = new SparkRenderer({ renderer });
  scene.add(spark);

  const world = new THREE.Group(); // ENU (e, n, u) -> three (e, u, -n)
  world.rotation.x = -Math.PI / 2;
  scene.add(world);
  const splatUrl = new URL(sc.splat, sceneUrl).href;
  let splatState = 'loading splat…';
  const splat = new SplatMesh({
    url: splatUrl,
    onProgress: (ev) => {
      if (ev.lengthComputable) { splatState = `loading splat ${Math.round((100 * ev.loaded) / ev.total)}%`; statusDirty = true; }
    },
    onLoad: () => { splatState = null; statusDirty = true; },
  });
  world.add(splat);

  // Overlay: built in site-centred ENU (overlay.js), shifted to the site centre in scene ENU; its height
  // follows the route ground under the walker each frame.
  const siteOff = llToEnu(mapper.origin.lat, mapper.origin.lon, origin);
  try {
    // The splat writes no depth and maskToCorridor only fades textured raster meshes and line materials. The HD
    // dose shader, pits and labels are not covered, so REALMAP uses the PNG dose + line contours (masked) and
    // keeps the pit / label group hidden rather than letting them paint over the facades.
    overlay = await buildOverlay(results, siteId, { hd: false });
    overlay.position.set(siteOff.e, 0, -siteOff.n);
    maskToCorridor(overlay, route.map(([x, y]) => [x - siteOff.e, y - siteOff.n]), corridor);
    for (const id of m.layers.map((l) => l.id)) {
      const cb = document.getElementById(`lt-${id}`);
      if (cb) setLayerVisible(overlay, id, cb.checked);
    }
    setLayerVisible(overlay, 'hotspots', false);
    scene.add(overlay);
  } catch (e) { errors.push(`overlay: ${e.message || e}`); console.error(e); }

  const resize = () => {
    const w = viewEl.clientWidth || innerWidth, h = viewEl.clientHeight || innerHeight;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (overlay) setLineResolution(overlay, w, h);
  };
  addEventListener('resize', resize);
  resize();

  // --- Walker (scene ENU) -------------------------------------------------------------------------
  const st = sc.start || {};
  const s = { e: Number(st.x) || route[0][0], n: Number(st.y) || route[0][1], headingDeg: Number(st.heading_deg) || 0, pitchDeg: -8, groundM: 0 };
  s.groundM = clampToCorridor(route, s.e, s.n, corridor).z;

  const keys = new Set();
  let noiseOn = false;
  const isField = (t) => t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) && t.type !== 'checkbox';
  addEventListener('keydown', (e) => {
    if (isField(e.target) || !WALK_KEYS.test(e.code)) return;
    keys.add(e.code);
    if (e.code.startsWith('Arrow')) e.preventDefault();
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  const canvas = renderer.domElement;
  canvas.style.touchAction = 'none';
  let drag = null;  // one look finger/mouse at a time (a second touch must not make the view jump)
  canvas.addEventListener('pointerdown', (e) => {
    if (drag) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    s.headingDeg = (s.headingDeg - dx * DRAG_DEG_PER_PX + 360) % 360;
    s.pitchDeg = Math.max(-89, Math.min(60, s.pitchDeg + dy * DRAG_DEG_PER_PX));
  });
  const endDrag = (e) => { if (drag && e.pointerId === drag.id) drag = null; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  const touch = wantTouchControls(params) ? createTouchControls(app) : null;
  if (touch) {
    app.classList.add('touch');
    app.querySelectorAll('.hud-panel details').forEach((d) => { d.open = false; });  // keep the street visible
  }

  const noiseCb = Object.assign(document.createElement('input'), { type: 'checkbox', id: 'sim-noise' });
  noiseCb.addEventListener('change', () => { noiseOn = noiseCb.checked; statusDirty = true; });
  const noiseLbl = document.createElement('label');
  noiseLbl.htmlFor = 'sim-noise';
  noiseLbl.append(noiseCb, ` Simulated GPS noise (σ ${GPS_SIGMA_M} m)`);
  // Free walk: no corridor clamp (the splat degrades away from the capture path; facades are not solid).
  let freeWalk = params.get('free') === '1';
  const freeCb = Object.assign(document.createElement('input'), { type: 'checkbox', id: 'free-walk', checked: freeWalk });
  freeCb.addEventListener('change', () => { freeWalk = freeCb.checked; });
  const freeLbl = document.createElement('label');
  freeLbl.htmlFor = 'free-walk';
  freeLbl.append(freeCb, ' Free walk (leave the capture corridor)');
  const help = Object.assign(document.createElement('small'), {
    className: 'help',
    textContent: touch
      ? `Stick (bottom left) walk, push to the rim to run · drag elsewhere to look · walkable ${corridor} m either side of the capture path unless Free walk`
      : `W A S D walk · Shift ×3 · drag or arrow keys look · walkable ${corridor} m either side of the capture path unless Free walk`,
  });
  hud.controls.append(noiseLbl, freeLbl, help);

  // --- Frame loop -----------------------------------------------------------------------------------
  const gps = makeGpsSimulator();
  let last = performance.now(), lastSlow = 0, pose = null;
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    stepWalk(s, keys, dt, touch?.stick);
    const c = clampToCorridor(route, s.e, s.n, freeWalk ? Infinity : corridor);
    s.e = c.x; s.n = c.y;
    s.groundM += (c.z - s.groundM) * Math.min(1, dt * 4);

    camera.position.set(s.e, s.groundM + eye, -s.n);
    camera.rotation.set(s.pitchDeg * D2R, -s.headingDeg * D2R, 0);
    if (overlay) overlay.position.y = s.groundM;
    renderer.render(scene, camera);

    const ll = enuToLl(s.e, s.n, origin);
    const truth = { lat: ll.lat, lon: ll.lon, headingDeg: s.headingDeg, pitchDeg: s.pitchDeg, groundM: s.groundM, t: now };
    pose = gps.fusePose(truth, now, noiseOn);
    hud.setGuidance(target ? { ...guidance(pose, target), target } : null);
    if (now - lastSlow > 250 || listDirty || statusDirty) {
      lastSlow = now;
      hud.setHotspots(nearestFirst(hotspots, pose), target?.id ?? null);
      listDirty = false;
      const bufR = bufferRadiusM(pose.accuracyM); // zone grown by the GPS 1-sigma
      hud.setOffLimits(Number.isFinite(offLevel) && offLimitsProximity(pose, offFeatures, offLevel, bufR), bufR);
      if (statusDirty) {
        const notes = [sc.name, splatState, ...errors].filter(Boolean).join(' · ');
        status({ gpsAccuracyM: pose.accuracyM, tracking: 'simulated walk (splat)', message: notes, error: errors.length > 0 });
        statusDirty = false;
      }
    }
  });

  // Automation hook (screenshots, debugging): scene ENU state.
  globalThis.hsRealmap = {
    state: s, scene: sc, getPose: () => pose,
    splatLoaded: () => splatState === null,
    teleport(e, n, headingDeg = s.headingDeg) { s.e = e; s.n = n; s.headingDeg = headingDeg; },
  };
}

main().catch((e) => {
  console.error(e);
  const box = Object.assign(document.createElement('div'), { className: 'fatal', textContent: `REALMAP viewer failed: ${e?.message || e}` });
  document.body.append(box);
});
