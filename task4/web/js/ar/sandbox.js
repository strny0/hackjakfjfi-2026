// Sandbox (start screen "Freeroam AR": no session, no data): test markers to check whether a measurement
// placed in AR stays put. "Drop test marker" puts a fake reading (random 0.1–5 µSv/h, labelled TEST) on the
// ground 2–4 m ahead of the user, slightly off the line of sight. Markers are fixed in the site's ENU frame, in
// the overlay group like real session measurements: with good tracking and calibration they stay where they
// were dropped, and any tracking or calibration drift moves them visibly. Used by ar-webxr.js and ar-basic.js.
// THREE comes from the caller (no bare 'three' import here: the helpers are node-tested).
import { el, haptic } from '../ui/glass.js';
import { doseT, rampColor } from '../core/overlay-math.js';
import { t } from '../i18n/i18n.js';

const DOSE_MIN = 0.1, DOSE_MAX = 5; // µSv/h, the random test reading (log-uniform)
const COLOR_DOMAIN = [0.1, 100]; // = overlay.js MEAS_DOMAIN: the colour a real reading of that value gets
const AHEAD_M = [2, 4], SIDE_M = 0.6; // drop distance ahead, max sideways offset
const LIST_MAX = 4, UPDATE_MS = 300;
const LABEL_M = 0.25, LABEL_PX = 48; // label height: at most 0.25 m in the world and 48 CSS px on screen

/** Where and what the next test marker is: {e, n, uSv_h} from the user pose {e, n, headingDeg}; rnd() in [0, 1). */
export function testDrop(pose, rnd = Math.random) {
  const ahead = AHEAD_M[0] + (AHEAD_M[1] - AHEAD_M[0]) * rnd();
  const side = (2 * rnd() - 1) * SIDE_M;
  const h = (pose.headingDeg || 0) * Math.PI / 180; // clockwise from north: forward = (sin h, cos h) in (e, n)
  const lg = Math.log10(DOSE_MIN) + (Math.log10(DOSE_MAX) - Math.log10(DOSE_MIN)) * rnd();
  return {
    e: pose.e + ahead * Math.sin(h) + side * Math.cos(h),
    n: pose.n + ahead * Math.cos(h) - side * Math.sin(h),
    uSv_h: Math.round(10 ** lg * 100) / 100,
  };
}

export const fmtDose = (v) => (v >= 1 ? v.toFixed(1) : v.toFixed(2));
export const fmtDist = (m) => (m < 10 ? `${m.toFixed(1)} m` : `${Math.round(m)} m`);

const hex = (rgb) => `#${rgb.map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')}`;

/** World height (m) of a label d m away that is at most LABEL_M tall and LABEL_PX on a viewPx tall screen; p5 = the
 *  projection matrix's [5] = 1 / tan(vertical fov / 2). */
export function labelHeightM(d, p5, viewPx) {
  const capM = p5 > 0 && viewPx > 0 ? (LABEL_PX * 2 * d) / (p5 * viewPx) : LABEL_M;
  return Math.max(0.01, Math.min(LABEL_M, capM));
}

/** Label sprite "TEST n" / "x.xx µSv/h", anchored at its bottom centre; sized each frame (like overlay.js labels) to
 *  labelHeightM: at most LABEL_M tall, and smaller when close so it never covers the marker. */
function label(THREE, n, v, color) {
  const cv = document.createElement('canvas');
  cv.width = 360; cv.height = 150;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = 'rgba(20,20,23,0.82)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(4, 4, 352, 142, 34); else ctx.rect(4, 4, 352, 142);
  ctx.fill();
  ctx.lineWidth = 4; ctx.strokeStyle = color; ctx.stroke();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = color; ctx.font = '700 34px system-ui, sans-serif';
  ctx.fillText(`TEST ${n}`, 180, 45);
  ctx.fillStyle = '#fff'; ctx.font = '600 50px system-ui, sans-serif';
  ctx.fillText(`${fmtDose(v)} µSv/h`, 180, 102);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
  s.center.set(0.5, 0);
  s.scale.set(0.6, 0.25, 1);
  s.renderOrder = 34;
  s.frustumCulled = false;
  const cam = new THREE.Vector3(), pos = new THREE.Vector3();
  s.onBeforeRender = (renderer, scene, camera) => {
    cam.setFromMatrixPosition(camera.matrixWorld);
    pos.setFromMatrixPosition(s.matrixWorld);
    const h = labelHeightM(pos.distanceTo(cam), camera.projectionMatrix.elements[5], globalThis.innerHeight);
    s.scale.set(h * 2.4, h, 1);
    s.updateMatrix();
    if (s.parent) s.matrixWorld.multiplyMatrices(s.parent.matrixWorld, s.matrix);
  };
  return s;
}

/** One marker in the overlay frame (x = e, y = up from the ground, z = -n): ground ring and disc, pole, label. */
function markerObject(THREE, m) {
  const color = hex(rampColor(doseT(m.uSv_h, ...COLOR_DOMAIN)));
  const mat = (c, opacity = 0.95) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  const g = new THREE.Group();
  g.name = `test-marker-${m.id}`;
  g.position.set(m.e, 0, -m.n);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.36, 48).rotateX(-Math.PI / 2), mat('#ffffff', 0.9));
  ring.position.y = 0.02;
  const disc = new THREE.Mesh(new THREE.CircleGeometry(0.16, 32).rotateX(-Math.PI / 2), mat(color));
  disc.position.y = 0.025;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 1.1, 8), mat(color, 0.9));
  pole.position.y = 0.55;
  const tag = label(THREE, m.id, m.uSv_h, color);
  tag.position.y = 1.12;
  for (const [o, r] of [[ring, 28], [disc, 29], [pole, 29]]) { o.renderOrder = r; o.frustumCulled = false; }
  g.add(ring, disc, pole, tag);
  return g;
}

function disposeTree(o) {
  o.traverse((c) => { c.geometry?.dispose(); if (c.material) { c.material.map?.dispose(); c.material.dispose(); } });
}

/** Why "Drop test marker" can't be used yet, '' when it can: no position yet (camera AR before the first GPS fix),
 *  or the overlay is not drawn (WebXR before the first calibration, or after a reset: no heading, a drop would land
 *  north of the user). */
export function dropWait(pose, shown) {
  if (!pose || !Number.isFinite(pose.e) || !Number.isFinite(pose.n)) return t('Waiting for position…');
  return shown ? '' : t('Waiting for position and heading…');
}

/** The recorder event for a dropped marker m: where it is, the user pose and the XR pose at the drop. */
export function markerEvent(m, pose, xr) {
  return { k: 'event', name: 'test-marker', id: m.id, e: m.e, n: m.n, uSv_h: m.uSv_h,
    user: { e: pose.e, n: pose.n, headingDeg: pose.headingDeg, accuracyM: pose.accuracyM ?? null },
    xr: xr ? { p: xr.p, q: xr.q, yaw: xr.yaw } : null };
}

/**
 * Sandbox controls: a small panel put in the page by mount(node) ("Drop test marker", "Clear markers", each marker's distance) and the
 * markers in root (the overlay group, ENU frame). getPose() -> {e, n, headingDeg, accuracyM, ...} | null (the
 * HUD pose); getXrPose() -> {p, q, yaw} | null; rec: Recorder (a 'test-marker' event per drop); isShown(): whether
 * root is drawn yet (WebXR: after the first calibration). The panel stops updating once it leaves the page or on
 * dispose(). Both AR modes pass rec, so markers are logged (and streamed on the live link) in WebXR and camera AR.
 */
export function createSandbox({ THREE, root, mount, getPose, getXrPose = () => null, rec = null, isShown = () => true }) {
  const markers = [];
  let nextId = 1;
  const group = new THREE.Group();
  group.name = 'sandbox-markers';
  root.add(group);

  const status = el('div', { className: 'sbx-status', role: 'status' });
  const list = el('ol', { className: 'sbx-list' });
  const clearBtn = el('button', { type: 'button', className: 'chip-btn sbx-clear', textContent: t('Clear markers'), hidden: true });
  const dropBtn = el('button', { type: 'button', className: 'chip-btn chip-primary sbx-drop', textContent: t('Drop test marker') });
  const panel = el('div', { className: 'sbx glass' }, el('div', { className: 'sbx-row' }, dropBtn, clearBtn), status, list);
  mount(panel);

  function drop() {
    const pose = getPose();
    if (dropWait(pose, isShown())) { update(); return null; }
    const m = { id: nextId++, ...testDrop(pose), t: Date.now() };
    m.obj = markerObject(THREE, m);
    group.add(m.obj);
    markers.push(m);
    rec?.push(markerEvent(m, pose, getXrPose()));
    haptic(12);
    update();
    return m;
  }
  function removeAll() {
    for (const m of markers) { group.remove(m.obj); disposeTree(m.obj); }
    markers.length = 0;
  }
  function clear() {
    removeAll();
    rec?.push({ k: 'event', name: 'test-markers-clear' });
    update();
  }
  dropBtn.addEventListener('click', drop);
  clearBtn.addEventListener('click', () => { haptic(8); clear(); });

  // Runs every UPDATE_MS: the DOM is written only when something shown changed (each write re-rasterises the XR
  // DOM overlay).
  let shownKey = '';
  function update() {
    const pose = getPose();
    const wait = dropWait(pose, isShown());
    const text = wait || (markers.length ? '' : 'A fake reading 2–4 m ahead: it should stay put as you walk.');
    const ok = pose && Number.isFinite(pose.e) && Number.isFinite(pose.n);
    const rows = markers.slice(-LIST_MAX).reverse()
      .map((m) => [`TEST ${m.id}`, `${fmtDose(m.uSv_h)} µSv/h`, ok ? fmtDist(Math.hypot(m.e - pose.e, m.n - pose.n)) : '–']);
    const key = JSON.stringify([text, rows]);
    if (key === shownKey) return;
    shownKey = key;
    dropBtn.disabled = !!wait;
    clearBtn.hidden = !markers.length;
    status.textContent = text;
    list.replaceChildren(...rows.map(([name, dose, dist]) => el('li', {}, el('span', { className: 'sbx-name', textContent: name }),
      el('span', { textContent: dose }), el('strong', { textContent: dist }))));
  }
  update();
  const timer = setInterval(() => { if (panel.isConnected) update(); else clearInterval(timer); }, UPDATE_MS);

  return {
    drop, clear, markers, panel,
    /** Session end: stop updating, free the markers (no event) and take the panel and group out. */
    dispose() { clearInterval(timer); removeAll(); root.remove(group); panel.remove(); },
  };
}
