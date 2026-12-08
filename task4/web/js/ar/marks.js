// Marks drawn over the overlay: the dig-gate sigma ring and the manager's session spots / measurements.
import * as THREE from 'three';
import { t } from '../i18n/i18n.js';
import { SIGMA_RING_MAX_M, doseT, fmtLen, quantRingM, rampColor, rampLut } from '../core/overlay-math.js';
import { measKeys, nearestWithin } from '../core/meas-select.js';
import { SPOT_COLORS } from '../core/palette.js';
import { canvasTexture, labelSprite, redrawLabel } from './overlay-labels.js';

/** Flat dashed annulus (radius r, width w) on the ground, merged into one geometry, facing +y. */
function dashedRingGeometry(r, w, dashes = 24, fill = 0.6, seg = 4) {
  const pos = [], idx = [];
  for (let k = 0; k < dashes; k++) {
    const a0 = (k / dashes) * 2 * Math.PI, da = (fill / dashes) * 2 * Math.PI;
    const base = pos.length / 3;
    for (let j = 0; j <= seg; j++) {
      const a = a0 + (j / seg) * da, c = Math.cos(a), sn = Math.sin(a);
      pos.push((r - w / 2) * c, 0, (r - w / 2) * sn, (r + w / 2) * c, 0, (r + w / 2) * sn);
    }
    for (let j = 0; j < seg; j++) {
      const i = base + 2 * j;
      idx.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

/** Dashed dig-gate ring around the target with a "±2σ 4.0 m" label. radiusM: guidance.js digSigmaEff (site metres);
 *  ok: green (inside the pit radius) or amber. Hidden above SIGMA_RING_MAX_M (the HUD shows it as text); the geometry is
 *  rebuilt only when the radius changes by > 5 %. */
export function setSigmaRing(root, target, radiusM, ok) {
  if (!root) return;
  let g = root.userData.sigmaRing;
  const show = !!target && Number.isFinite(target.e) && Number.isFinite(target.n) && radiusM > 0 && radiusM <= SIGMA_RING_MAX_M;
  if (!g) {
    if (!show) return;
    g = new THREE.Group();
    g.name = 'sigma-ring';
    const mat = new THREE.MeshBasicMaterial({ color: 0xffb020, side: THREE.DoubleSide, transparent: true, opacity: 0.75, depthTest: false, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.BufferGeometry(), mat);
    ring.renderOrder = 25; ring.frustumCulled = false;
    g.add(ring);
    g.userData = { ring, r: 0, text: '', label: null, ok: null };
    root.add(g);
    root.userData.sigmaRing = g;
  }
  g.visible = show;
  if (!show) return;
  const st = g.userData;
  g.position.set(target.e, 0.025, -target.n);
  if (!(Math.abs(radiusM - st.r) <= 0.05 * st.r)) {
    st.ring.geometry.dispose();
    st.ring.geometry = dashedRingGeometry(radiusM, Math.min(0.12, Math.max(0.006, 0.035 * radiusM)));
    st.r = radiusM;
    if (st.label) st.label.position.set(radiusM, 0, 0);
  }
  if (ok !== st.ok) { st.ring.material.color.set(ok ? 0x30d158 : 0xffb020); st.ok = ok; }
  const text = `±2σ ${fmtLen(quantRingM(radiusM))}`;
  if (text === st.text) return;
  st.text = text;
  const lines = [{ text, size: 30, weight: 600, color: '#fff' }], pad = { padX: 20, padY: 12 };
  if (!st.label) {
    st.label = labelSprite(lines, pad, { k: 0.04, min: 0.03, max: 0.8 });
    st.label.renderOrder = 26;
    st.label.name = 'sigma-ring-label';
    st.label.position.set(st.r, 0, 0);
    g.add(st.label);
    return;
  }
  redrawLabel(st.label, lines, pad);
}

const MEAS_DOMAIN = [0.1, 100]; // µSv/h, log scale = manage-core.js DEFAULT_DOMAIN (the manager's colours)
const MEAS_LABELS = 30, MEAS_LABEL_M = 8, MEAS_LABEL_MS = 500; // value labels: nearest 30 within 8 m, 2 Hz
const SPOT_KIND_TEXT = { source: 'Suspected source', pit: 'Pit', note: 'Note' }; // shown upper-case, translated
const fmtDose = (v) => (v >= 10 ? `${Math.round(v)}` : v >= 1 ? v.toFixed(1) : v.toPrecision(2));
const measHex = (v) => `#${rampColor(doseT(v, ...MEAS_DOMAIN)).map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')}`;

/** Manager-added session spots (diamond, ring, label) and measurements (one THREE.Points, value labels on the nearest
 *  few). Called on every plan update: rebuilds only what changed; null clears. */
export function setSessionMarks(root, session) {
  const mapper = root?.userData?.mapper;
  if (!mapper) return null;
  let g = root.getObjectByName('session-marks');
  if (!g) {
    g = new THREE.Group();
    g.name = 'session-marks';
    g.userData.st = { spots: null, meas: null, rev: null, geo: null, val: null };
    root.add(g);
  }
  const st = g.userData.st, k = mapper.markScale || 1;
  const spots = session?.spots || [], meas = session?.measurements || [];
  const spotsKey = JSON.stringify(spots);
  if (spotsKey !== st.spots) { st.spots = spotsKey; buildSpots(g, spots, mapper, k); }
  // Same array, or the same session + plan revision + count: unchanged, skip even the hash (~1 ms per 10k).
  const rev = session?.plan_rev != null ? `${session.id}|${session.plan_rev}|${meas.length}` : null;
  if (meas === st.meas || (rev && rev === st.rev)) return g;
  st.meas = meas; st.rev = rev;
  const keys = measKeys(meas);
  if (keys.geo !== st.geo) { st.geo = keys.geo; st.val = keys.val; placeMeas(g, meas, mapper, k); }
  else if (keys.val !== st.val) { st.val = keys.val; colorMeas(g, meas); }
  return g;
}

function disposeTree(o) {
  o.traverse((c) => { c.geometry?.dispose(); if (c.material) { c.material.map?.dispose(); c.material.dispose(); } });
}

function buildSpots(g, spots, mapper, k) {
  let sg = g.getObjectByName('session-spots');
  if (sg) { disposeTree(sg); sg.clear(); } else { sg = new THREE.Group(); sg.name = 'session-spots'; g.add(sg); }
  const dia = new THREE.OctahedronGeometry(0.22 * k, 0);
  for (const p of spots) {
    const enu = mapper.toEnu(p.lat, p.lon);
    if (!Number.isFinite(enu.e) || !Number.isFinite(enu.n)) continue;
    const color = SPOT_COLORS[p.kind] || SPOT_COLORS.pit, h = 1.0 * k;
    const s = new THREE.Group();
    s.name = `spot-${p.id}`;
    s.userData = { id: p.id, kind: p.kind, custom: true };
    s.position.set(enu.e, 0, -enu.n);
    const d = new THREE.Mesh(dia, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false }));
    d.scale.set(1, 1.5, 1);
    d.position.y = h;
    d.renderOrder = 27;
    const stem = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.02, 0), new THREE.Vector3(0, h, 0)]),
      new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.8, depthWrite: false }));
    stem.renderOrder = 26;
    const r = Number(p.radius_m) > 0 ? Number(p.radius_m) : 1;
    const ring = new THREE.Mesh(dashedRingGeometry(r * k, Math.min(0.1, 0.04 * r * k)), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false }));
    ring.position.y = 0.03;
    ring.renderOrder = 26;
    const lines = [{ text: t(SPOT_KIND_TEXT[p.kind] || 'Spot').toLocaleUpperCase(), size: 22, weight: 700, color, track: 2.5 },
      { text: p.label || `${t('Spot')} ${p.id}`, size: 40, weight: 600, color: '#ffffff' }];
    if (Number.isFinite(p.uSv_h)) lines.push({ text: `${fmtDose(p.uSv_h)} µSv/h`, size: 28, weight: 500, color: 'rgba(235,235,245,0.62)' });
    const label = labelSprite(lines, {}, { k: 0.05, min: 0.04, max: 1.2 });
    label.position.y = h + 0.3 * k;
    label.renderOrder = 33;
    s.add(stem, ring, d, label);
    for (const o of [d, stem, ring]) o.frustumCulled = false;
    sg.add(s);
  }
}

const _mCol = new THREE.Color(), _mCam = new THREE.Vector3(), _mInv = new THREE.Matrix4();
let _measLut = null, _dotTex = null;

/** Linear-RGB 256-step table of the dose ramp (vertex colours are linear), index = round(doseT * 255). */
function measLut() {
  if (_measLut) return _measLut;
  const lut = rampLut(256);
  _measLut = new Float32Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    _mCol.setRGB(lut[4 * i] / 255, lut[4 * i + 1] / 255, lut[4 * i + 2] / 255, THREE.SRGBColorSpace);
    _measLut[3 * i] = _mCol.r; _measLut[3 * i + 1] = _mCol.g; _measLut[3 * i + 2] = _mCol.b;
  }
  return _measLut;
}

/** Round dot sprite with a dark rim (shared by all sessions; the dot colour multiplies the white centre). */
function dotTexture() {
  if (_dotTex) return _dotTex;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#1c1c1e';
  ctx.beginPath(); ctx.arc(32, 32, 31, 0, 2 * Math.PI); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(32, 32, 25, 0, 2 * Math.PI); ctx.fill();
  return (_dotTex = canvasTexture(cv));
}

/** (Re)place the measurement dots: one THREE.Points (a vertex per reading), its geometry replaced on change. */
function placeMeas(g, meas, mapper, k) {
  const ms = g.userData.meas ??= { pts: null, labels: [], t: -Infinity };
  // xy: dot positions in the overlay plane (e, -n); src: index into session.measurements (unplaceable ones skipped)
  const xy = new Float32Array(2 * meas.length), vals = new Float32Array(meas.length), src = new Int32Array(meas.length);
  let n = 0;
  meas.forEach((m, j) => {
    const enu = mapper.toEnu(m.lat, m.lon);
    if (!Number.isFinite(enu.e) || !Number.isFinite(enu.n)) return;
    xy[2 * n] = enu.e; xy[2 * n + 1] = -enu.n; vals[n] = Number(m.uSv_h); src[n] = j;
    n++;
  });
  Object.assign(ms, { xy, vals, src, n });
  if (!ms.pts && n) {
    // Points, not meshes: in the sim 10k instanced icosahedra ran at ~9 fps, 10k points at ~50 (4x throttle).
    const mat = new THREE.PointsMaterial({ size: 0.14 * k, sizeAttenuation: true, vertexColors: true, map: dotTexture(),
      alphaTest: 0.5, transparent: true, depthTest: false, depthWrite: false });
    ms.pts = new THREE.Points(new THREE.BufferGeometry(), mat);
    ms.pts.name = 'session-meas';
    ms.pts.renderOrder = 27;
    ms.pts.onBeforeRender = (renderer, scene, camera) => {
      const now = performance.now();
      if (now - ms.t < MEAS_LABEL_MS) return;
      ms.t = now;
      measLabels(g, ms, camera, k);
    };
    g.add(ms.pts);
  }
  if (!ms.pts) return hideMeasLabels(ms);
  const pos = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) { pos[3 * i] = xy[2 * i]; pos[3 * i + 1] = 0.08 * k; pos[3 * i + 2] = xy[2 * i + 1]; }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(3 * n), 3));
  geo.computeBoundingSphere();
  ms.pts.geometry.dispose();
  ms.pts.geometry = geo;
  ms.pts.material.size = 0.14 * k;
  ms.pts.visible = n > 0;
  colorMeas(g);
}

/** Dot colours (and label texts) from the values; with meas given, the values are re-read first (same order). */
function colorMeas(g, meas = null) {
  const ms = g.userData.meas;
  if (!ms?.pts || !ms.n) return;
  if (meas) for (let i = 0; i < ms.n; i++) ms.vals[i] = Number(meas[ms.src[i]].uSv_h);
  const lut = measLut(), col = ms.pts.geometry.getAttribute('color'), a = col.array;
  for (let i = 0; i < ms.n; i++) {
    const j = 3 * Math.round(255 * doseT(ms.vals[i], ...MEAS_DOMAIN));
    a[3 * i] = lut[j]; a[3 * i + 1] = lut[j + 1]; a[3 * i + 2] = lut[j + 2];
  }
  col.needsUpdate = true;
  hideMeasLabels(ms);
}

function hideMeasLabels(ms) {
  for (const s of ms.labels) { s.visible = false; s.userData.idx = -1; }
  ms.t = -Infinity; // relabel on the next drawn frame
}

/** Value labels on the nearest dots: pooled sprites, a sprite keeps its dot while it stays in the set, canvases
 *  are redrawn only when the text / colour changes. */
function measLabels(g, ms, camera, k) {
  _mInv.copy(g.matrixWorld).invert();
  _mCam.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(_mInv);
  const worldPerUnit = g.matrixWorld.getMaxScaleOnAxis() || 1;
  const want = new Set(nearestWithin(ms.xy, ms.n, _mCam.x, _mCam.z, MEAS_LABEL_M / worldPerUnit, MEAS_LABELS));
  const free = [];
  for (const s of ms.labels) {
    if (s.visible && want.has(s.userData.idx)) want.delete(s.userData.idx);
    else free.push(s);
  }
  for (const i of want) {
    const v = ms.vals[i], text = `${fmtDose(v)} µSv/h`, dot = measHex(v), key = `${text}|${dot}`;
    const lines = [{ text, size: 30, weight: 600, color: '#ffffff' }], pad = { padX: 18, padY: 10, dot };
    let s = free.pop();
    if (!s) {
      if (ms.labels.length >= MEAS_LABELS) break;
      s = labelSprite(lines, pad, { k: 0.032, min: 0.025, max: 0.6 });
      s.name = 'session-meas-label';
      s.renderOrder = 33;
      s.userData.key = key;
      ms.labels.push(s);
      g.add(s);
    } else if (s.userData.key !== key) {
      redrawLabel(s, lines, pad);
      s.userData.key = key;
    }
    s.userData.idx = i;
    s.position.set(ms.xy[2 * i], 0.18 * k, ms.xy[2 * i + 1]);
    s.visible = true;
  }
  for (const s of free) { s.visible = false; s.userData.idx = -1; }
}
