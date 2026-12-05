// Skyline heading calibration (look-around): a world-locked line of the 3D-model skyline (skyline-model.js) drawn
// ~150 m out, a manual align (drag sideways, Lock) and an auto align (turn in a circle: camera frames -> sky
// segmentation -> observed profile -> matchProfiles, skyline-core.js). Works for WebXR ('xr'), the desktop
// simulator ('xrsim', synthetic frames from the model under the hidden truth) and camera AR ('basic', <video>).
// The host passes an adapter (see createSkyline); the line theta is the frame yaw of ENU north: a model azimuth a
// is drawn at frame yaw a + theta. Background auto (WebXR / sim): while nothing else is open, camera frames are
// collected as the user looks around and a confirmed match is applied without any action (see bgFrame).
// Design: docs/plans/2026-12-05-skyline-calibration.md, docs/plans/2026-12-05-skyline-auto-and-perf.md.
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { el, haptic, section, switchRow } from './glass.js';
import { enuToXrMatrix } from './calib.js';
import {
  NBINS, ProfileAcc, binCenterDeg, frameSamples, frameUsable, matchProfiles, rotate, screenAxes, segmentSky, synthFrame, uprightFrame, yawEl,
} from './skyline-core.js';
import { createSkylineModel, fakeProfile } from './skyline-model.js';
import { t } from './i18n.js';
import { canReadAsync, createReadback, downsample2x } from './xr-readback.js';

const D2R = Math.PI / 180;
const LINE_DIST_M = 150;
const GRAB_MS = 150;              // auto: one camera frame every 150 ms
const FRAME_W = 160;              // ... downsampled to 160 px on the short side (portrait: wide, landscape: high)
const DRAG_DEG_PER_PX = 0.08;
const DRAG_EL_DEG_PER_PX = 0.04;  // vertical drag: the line's height (model eye height error)
const MAX_EL_OFF_DEG = 15;
const AXIS_LOCK_PX = 9;           // a drag moves one axis: whichever the finger went first this far
const MANUAL_SIGMA_DEG = 1.5;
const MIN_LOCK_SIGMA_DEG = 1;     // match sigma ignores position parallax and model error
const AUTO_TIMEOUT_MS = 60000;
const MATCH_EVERY_DEG = 10;       // re-match when the coverage grew this much
const FULL_DEG = 345;             // coverage at which collecting stops
const LINE_KEY = 'hotspots.skyline.line.v2'; // v2: hidden by default (v1 stored '1' after any manual align)
const AUTO_KEY = 'hotspots.skyline.auto';
// Background auto: frame cadence, when a frame adds nothing, when the collection restarts, when a lock is renewed.
const BG_GRAB_MS = 350;
const QUEUED = Symbol('readback queued'); // grabXr: the pixels arrive on a later XR frame (pollReadback)
const BG_GRAB_LOCKED_MS = 1200;   // ... for a minute after a lock
const BG_MIN_YAW_DEG = 4;         // a frame within this yaw of the last used one is skipped (unless BG_IDLE_MS passed)
const BG_IDLE_MS = 2000;
const BG_MAX_AGE_MS = 120000;     // XR yaw drift: start over after 2 min
const BG_MOVE_M = 3;              // parallax: start over after moving this far from where it started
const BG_MAX_STALE_M = 6;         // no background matching this far from the model's spot
const BG_REFRESH_MS = 45000;      // re-apply an unchanged match this often (the observation ages)
const BG_RENEW_DEG = 0.5;         // ... or when it moved this much
const BG_AGREE_GAP_DEG = 30;     // a confirming match needs this much more skyline than the candidate it agrees with
const BG_STILL_MS = 2000, BG_STILL_M = 1; // standing this still away from the model spot -> recompute the model
const STALE_M = 3;                // opening the panel this far from the model's spot re-renders it first
const HIDE_STALE_M = 15;          // ... and the line is hidden beyond this (parallax makes it misleading)
const r1 = (v, k = 10) => (Number.isFinite(v) ? Math.round(v * k) / k : undefined);
const wrap180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
const fmtSigned = (d) => `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)}°`;

const CSS = `
.skyline-panel { position: absolute; left: 50%; bottom: calc(var(--sb, 0px) + 22px); transform: translateX(-50%); width: min(calc(100vw - 24px), 440px); z-index: 40; box-sizing: border-box;
  display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border-radius: var(--r-l, 22px); background: var(--glass-strong, rgba(28, 30, 34, .78));
  -webkit-backdrop-filter: var(--blur, blur(20px)); backdrop-filter: var(--blur, blur(20px)); color: #fff; font-size: 15px; line-height: 1.35; }
.skyline-head { display: flex; align-items: center; gap: 12px; }
.skyline-ring { flex: 0 0 52px; width: 52px; height: 52px; }
.skyline-ring text { font: 600 13px var(--font, system-ui); fill: #fff; }
.skyline-txt { flex: 1 1 auto; min-width: 0; }
.skyline-title { font-weight: 600; }
.skyline-sub { color: rgba(255, 255, 255, .72); font-size: 13px; margin-top: 2px; }
.skyline-off { font-variant-numeric: tabular-nums; font-size: 20px; font-weight: 600; white-space: nowrap; text-align: right; }
.skyline-off small { display: block; font-size: 12px; font-weight: 500; color: rgba(255, 255, 255, .72); }
.skyline-btns { display: flex; gap: 8px; flex-wrap: wrap; }
.skyline-btns .chip-cancel { margin-left: auto; }
.skyline-drag { position: absolute; inset: 0; z-index: 35; touch-action: none; cursor: move; }
.skyline-drag-hint { position: absolute; left: 50%; top: 42%; transform: translateX(-50%); padding: 6px 14px; border-radius: 16px; background: rgba(0, 0, 0, .35);
  color: #fff; font-size: 14px; pointer-events: none; transition: opacity .4s; }
.skyline-drag.dragging .skyline-drag-hint { opacity: 0; }
.app.skyline-align .fab-row, .app.skyline-align .hs-card, .app.skyline-align .calib-banner, .app.skyline-align .hud-guide { display: none !important; }
.skyline-toast { position: absolute; left: 50%; top: calc(var(--st, 0px) + 72px); transform: translateX(-50%); z-index: 41; max-width: calc(100vw - 40px); padding: 9px 14px;
  border-radius: 16px; background: var(--glass-strong, rgba(28, 30, 34, .78)); color: #fff; font-size: 14px; pointer-events: none; }
.skyline-btn svg, .skyline-ico svg { width: 22px; height: 22px; }
.skyline-status { font-size: 13px; color: rgba(255, 255, 255, .72); margin: 2px 0 8px; }
/* Phone landscape: the panel moves to the bottom right so the horizon across the middle stays visible. */
@media (orientation: landscape) and (max-height: 500px) {
  .skyline-panel { left: auto; right: calc(12px + var(--sr, 0px)); bottom: calc(var(--sb, 0px) + 12px); transform: none; width: min(40vw, 380px);
    max-height: calc(100% - var(--st, 0px) - var(--sb, 0px) - 76px); overflow-y: auto; gap: 8px; padding: 12px 14px; }
}
`;
const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M2 20h20M3.5 20v-6h4v6M7.5 20V8.5h5V20M12.5 20v-4h3v4M15.5 20V5h5v15"/></svg>';
const iconEl = (cls = '') => { const s = el('span', { className: `skyline-ico ${cls}` }); s.innerHTML = ICON; return s; };

// Skyline work off the main thread: a module worker running segmentSky / matchProfiles (skyline-worker.js). Inline
// on a later task when workers are unavailable, fail to load or do not answer within MATCH_TIMEOUT_MS.
const MATCH_TIMEOUT_MS = 10000;
let matchWorker = null, workerFailed = null, jobSeq = 0;
const matchJobs = new Map();
const matchWorkerState = () => (workerFailed ? `inline (${workerFailed})`.slice(0, 80) : matchWorker ? 'worker' : 'none');
function dropMatchWorker(why) {
  workerFailed ??= why;
  try { matchWorker?.terminate(); } catch { /* gone */ }
  matchWorker = null;
  const pending = [...matchJobs.values()];
  matchJobs.clear();
  for (const j of pending) j.fallback();
}
function workerCall(msg, inlineFn, transfer = []) {
  const inline = () => new Promise((res, rej) => setTimeout(() => { try { res(inlineFn()); } catch (e) { rej(e); } }, 0));
  if (!workerFailed && !matchWorker && typeof Worker !== 'undefined') {
    try {
      matchWorker = new Worker(new URL('./skyline-worker.js', import.meta.url), { type: 'module' });
      matchWorker.onmessage = (e) => {
        const j = matchJobs.get(e.data?.id);
        if (!j) return;
        matchJobs.delete(e.data.id); clearTimeout(j.timer);
        if (e.data.error) j.reject(new Error(e.data.error)); else j.resolve(e.data.r);
      };
      matchWorker.onerror = (e) => { e.preventDefault?.(); dropMatchWorker(e.message || 'worker error'); };
    } catch (e) { workerFailed = String(e?.message || e); matchWorker = null; }
  }
  if (!matchWorker) return inline();
  return new Promise((resolve, reject) => {
    const id = ++jobSeq;
    const j = { resolve, reject, fallback: () => { clearTimeout(j.timer); inline().then(resolve, reject); } };
    j.timer = setTimeout(() => { if (matchJobs.has(id)) dropMatchWorker('worker timeout'); }, MATCH_TIMEOUT_MS);
    matchJobs.set(id, j);
    try { matchWorker.postMessage({ id, ...msg }, transfer); } catch (e) { matchJobs.delete(id); dropMatchWorker(String(e?.message || e)); j.fallback(); }
  });
}
const runMatch = (obs, model, opts) => workerCall({ op: 'match', obs, model, opts }, () => matchProfiles(obs, model, opts));
/** Sky segmentation of a frame; its rgba buffer is handed to the worker (unusable here afterwards). */
const runSeg = ({ rgba, w, h }) => workerCall({ op: 'seg', rgba, w, h }, () => segmentSky(rgba, w, h), [rgba.buffer]);

/** Line segments (three-ENU, eye at the origin) between consecutive bins with data, LINE_DIST_M out, raised elOff deg. */
export function linePositions(profile, elOff = 0) {
  const pt = (az, elDeg) => {
    const a = az * D2R, e = (elDeg + elOff) * D2R;
    return [LINE_DIST_M * Math.cos(e) * Math.sin(a), LINE_DIST_M * Math.sin(e), -LINE_DIST_M * Math.cos(e) * Math.cos(a)];
  };
  const out = [];
  for (let i = 0; i < NBINS; i++) {
    const j = (i + 1) % NBINS;
    if (Number.isFinite(profile[i]) && Number.isFinite(profile[j])) out.push(...pt(binCenterDeg(i), profile[i]), ...pt(binCenterDeg(i) + 0.5, profile[j]));
  }
  return out;
}

/**
 * @param {object} o
 * @param {HTMLElement} o.app            container (panel, drag surface and toast go here)
 * @param {THREE.Scene} o.scene          the line group is added here (XR frame, or the three-ENU world in basic)
 * @param {'xr'|'xrsim'|'basic'} o.kind
 * @param {URLSearchParams} o.params     ?skylinefake=seed (synthetic model), ?skylineworld=seed (sim: other city)
 * @param {object} o.model               {googleKey, ionToken, eyeHeightM} for skyline-model.js
 * @param {() => {lat, lon, e, n}|null} o.getPos       position for the model
 * @param {() => number[]|null} o.getEye              eye position in the scene frame
 * @param {() => number|null} o.baseThetaDeg          current calibration theta (deg); null = none yet
 * @param {(thetaDeg, sigmaDeg, how, extra) => string|null} o.apply   lock (extra: {elOffDeg}); returns a message to show instead of the default
 * @param {(name, data) => void} [o.log]  diagnostics (model status, match results, auto failures) for the recorder
 * @param {THREE.Camera} [o.camera]      xrsim / basic: projection + orientation of the frames
 * @param {HTMLVideoElement} [o.video]   basic: camera frames
 * @param {() => number} [o.simThetaDeg] xrsim: true theta for the synthetic frames
 * @param {(node) => void} [o.addSection]  sheet section (status, Align button, line switch)
 * @param {HTMLElement} [o.topRight]     round entry button goes here
 * @param {(text) => void} [o.toast]
 * @param {() => void} [o.onAlign]       called when the alignment opens (close sheets, ...)
 * @param {(pos, o) => Promise<Float32Array>} [o.render]  model renderer override
 */
export function createSkyline(o) {
  const { app, scene, kind, params = new URLSearchParams() } = o;
  if (!document.getElementById('skyline-css')) document.head.append(el('style', { id: 'skyline-css', textContent: CSS }));

  // --- Model ---
  const fakeSeed = params.get('skylinefake');
  const render = o.render ?? (fakeSeed != null && fakeSeed !== '0'
    ? async (pos, { onProgress }) => {
      for (let k = 1; k <= 4; k++) { onProgress(k / 4, `synthetic skyline ${k}/4`); await new Promise((r) => setTimeout(r, 150)); }
      return fakeProfile(Number(fakeSeed) || 1);
    } : null);
  let geomFor = null;
  const log = (name, data = {}) => { try { o.log?.(name, data); } catch { /* diagnostics only */ } };
  let lastStatus = null;
  const model = createSkylineModel({
    ...o.model, render, onChange: () => {
      refreshStatus();
      if (model.state.profile !== geomFor) rebuildLine();
      const s = model.state;
      if (s.status !== lastStatus) {
        lastStatus = s.status;
        log('skyline-model', { status: s.status, error: s.error || undefined, coverageDeg: s.status === 'ready' ? Math.round(s.coverageDeg) : undefined,
          at: s.at ? [Math.round(s.at.e * 10) / 10, Math.round(s.at.n * 10) / 10] : undefined });
      }
    },
  });
  const worldSeed = Number(params.get('skylineworld'));
  const simWorld = Number.isFinite(worldSeed) && worldSeed > 0 ? fakeProfile(worldSeed) : null; // sim: a city the model does not match

  // --- Line ---
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  group.visible = false;
  scene.add(group);
  const geo = new LineSegmentsGeometry();
  const mk = (color, width, opacity, order) => {
    const m = new LineMaterial({ color, linewidth: width, worldUnits: true, transparent: true, opacity, depthTest: false, depthWrite: false });
    const l = new LineSegments2(geo, m);
    l.renderOrder = order;
    l.frustumCulled = false;
    group.add(l);
    return m;
  };
  const outlineMat = mk(0x000000, 1.1, 0.5, 60);
  const lineMat = mk(0x00e5ff, 0.45, 0.95, 61);
  let elOff = 0, geomEl = 0; // line height offset (deg): vertical drag or the match's bias; kept for the session
  let userElOff = 0; // the user's own vertical drag: background matching searches around it, not its own last bias
  function rebuildLine() {
    geomFor = model.state.profile;
    geomEl = elOff;
    if (!geomFor) return;
    geo.setPositions(linePositions(geomFor, elOff));
  }
  const setElOff = (v) => { elOff = Math.max(-MAX_EL_OFF_DEG, Math.min(MAX_EL_OFF_DEG, v)); if (Math.abs(elOff - geomEl) > 0.01) rebuildLine(); };
  // The line shows while aligning manually (mode set) and otherwise only when switched on.
  let showLine = globalThis.localStorage?.getItem(LINE_KEY) === '1';
  let lockedUntil = 0;

  // --- Alignment state ---
  // mode: null | 'manual' | 'auto'. held = line theta while aligning (frozen; outside it follows the calibration).
  let mode = null, held = 0, auto = null, lastGrab = -Infinity, xrBinding = null, xrCamErr = null, session = null, lastModelUpdate = -Infinity, lastUpkeep = -Infinity, disposed = false;
  // Background auto (xr / xrsim only: in 'basic' a lock rotates the frame the samples were taken in).
  let autoOn = globalThis.localStorage?.getItem(AUTO_KEY) !== '0';
  let bg = null, bgApplied = null, bgSaid = false, still = null;
  const gl = { fbSrc: null, fbDst: null, rb: null, w: 0, h: 0, g: null };
  // Camera readback: 'async' (PBO + fence, collected a frame or two later) | 'sync' (readPixels; no WebGL2 sync
  // objects, or the async path failed once). Decided at the first grab.
  const readback = createReadback();
  let readMode = null;
  const lineTheta = () => (mode ? held : o.baseThetaDeg());

  // --- DOM ---
  const ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  ring.setAttribute('viewBox', '0 0 52 52');
  ring.classList.add('skyline-ring');
  ring.innerHTML = '<circle cx="26" cy="26" r="22" fill="none" stroke="rgba(255,255,255,.2)" stroke-width="5"/>'
    + '<circle class="arc" cx="26" cy="26" r="22" fill="none" stroke="#00e5ff" stroke-width="5" stroke-linecap="round" transform="rotate(-90 26 26)" stroke-dasharray="0 999"/>'
    + '<text x="26" y="30.5" text-anchor="middle"></text>';
  const arc = ring.querySelector('.arc'), ringText = ring.querySelector('text');
  const title = el('div', { className: 'skyline-title' }), sub = el('div', { className: 'skyline-sub' });
  const off = el('div', { className: 'skyline-off' });
  const btns = el('div', { className: 'skyline-btns' });
  const panel = el('div', { className: 'skyline-panel', hidden: true, role: 'dialog', 'aria-label': t('Skyline alignment') },
    el('div', { className: 'skyline-head' }, ring, el('div', { className: 'skyline-txt' }, title, sub), off), btns);
  const hint = el('div', { className: 'skyline-drag-hint', textContent: `◀ ▶  ${t('heading')}   ·   ▲ ▼  ${t('height')}` });
  const drag = el('div', { className: 'skyline-drag', hidden: true }, hint);
  const toastEl = el('div', { className: 'skyline-toast', hidden: true });
  app.append(drag, panel, toastEl);
  let toastTimer = 0;
  const toast = o.toast ?? ((text) => {
    toastEl.textContent = text; toastEl.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3500);
  });
  const chip = (text, fn, cls = '') => el('button', { type: 'button', className: `chip-btn ${cls}`, textContent: text, onclick: fn });

  // One drag moves one axis (the first AXIS_LOCK_PX decide): sideways = heading, up/down = the line's height.
  // Sideways and up are the world's (gravity's) directions on the screen, so a horizontal drag turns the line in
  // landscape and with the screen rotation locked too (screenAxes of the current view).
  let dragX = null, dragY = 0, dragX0 = 0, dragY0 = 0, axis = null, dragAcc = 0, dragAxes = null, xrViewQ = null;
  const viewQ = () => (kind === 'xr' ? xrViewQ : o.camera?.quaternion.toArray() ?? null);
  drag.addEventListener('pointerdown', (e) => {
    dragX = dragX0 = e.clientX; dragY = dragY0 = e.clientY; axis = null; dragAxes = screenAxes(viewQ());
    try { drag.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    drag.classList.add('dragging');
  });
  drag.addEventListener('pointermove', (e) => {
    if (dragX == null) return;
    const { right, up } = dragAxes;
    const along = (dx, dy) => [dx * right[0] + dy * right[1], dx * up[0] + dy * up[1]]; // [world right, world up] px
    if (!axis) {
      const [ax, ay] = along(e.clientX - dragX0, e.clientY - dragY0).map(Math.abs);
      if (Math.max(ax, ay) < AXIS_LOCK_PX) return;
      axis = ax >= ay ? 'x' : 'y';
    }
    const [dh, dv] = along(e.clientX - dragX, e.clientY - dragY);
    if (axis === 'x') {
      const before = Math.floor(held);
      held = wrap180(held + dh * DRAG_DEG_PER_PX); // finger right -> line right (clockwise)
      if (Math.floor(held) !== before) haptic(4);
      dragAcc += Math.abs(dh);
    } else {
      const before = Math.floor(elOff * 2);
      setElOff(elOff + dv * DRAG_EL_DEG_PER_PX); // finger up -> line up
      userElOff = elOff;
      if (Math.floor(elOff * 2) !== before) haptic(4);
      dragAcc += Math.abs(dv);
    }
    dragX = e.clientX; dragY = e.clientY;
    if (mode === 'auto' && dragAcc > 12) { auto = null; mode = 'manual'; } // dragging takes over from a match
    renderPanel();
  });
  const endDrag = () => { dragX = null; axis = null; dragAcc = 0; drag.classList.remove('dragging'); };
  drag.addEventListener('pointerup', endDrag);
  drag.addEventListener('pointercancel', endDrag);

  const canAuto = () => {
    if (kind === 'xrsim') return true;
    if (kind === 'basic') return (o.video?.videoWidth ?? 0) > 0;
    if (xrCamErr) return false;
    const f = session?.enabledFeatures;
    return !f || f.includes('camera-access');
  };
  const autoBlocked = () => (kind === 'xr' ? xrCamErr ?? 'this browser does not share camera frames with WebXR' : 'no camera frames');

  function renderPanel() {
    panel.hidden = !mode;
    app.classList.toggle('skyline-align', !!mode);
    if (!mode) { drag.hidden = true; return; }
    const base = o.baseThetaDeg();
    off.replaceChildren(base == null ? '' : fmtSigned(wrap180(held - base)), el('small', { textContent: `${t('height')} ${fmtSigned(elOff)}` }));
    drag.hidden = mode === 'auto' && !auto?.match && !auto?.failed; // while turning, taps go to the scene (the sim's look-drag)
    ring.style.display = mode === 'auto' ? '' : 'none';
    btns.replaceChildren();
    if (mode === 'manual') {
      title.textContent = t('Drag the line onto the rooftops');
      sub.textContent = canAuto() ? t('Sideways turns it, up/down raises it. Or tap Auto and turn slowly in a full circle')
        : t('Sideways turns it, up/down raises it; a short drag is a fraction of a degree');
      btns.append(chip(t('Lock'), () => lock('manual'), 'chip-primary'));
      if (canAuto()) btns.append(chip(t('Auto'), startAuto));
    } else {
      const cov = auto.acc.coverageDeg();
      arc.setAttribute('stroke-dasharray', `${(Math.min(360, cov) / 360) * 2 * Math.PI * 22} 999`);
      ringText.textContent = `${Math.round(Math.min(360, cov))}°`;
      if (auto.match) {
        arc.setAttribute('stroke', '#34c759');
        title.textContent = t('Matched ±{s}°', { s: Math.max(MIN_LOCK_SIGMA_DEG, auto.match.sigmaDeg).toFixed(1) });
        sub.textContent = auto.done ? t('Check that the line sits on the rooftops, then Lock (drag to adjust)')
          : t('Lock now, or keep turning to confirm ({d}°)', { d: Math.round(Math.min(360, cov)) });
        btns.append(chip(t('Lock'), () => lock('auto'), 'chip-primary'));
      } else if (auto.failed) {
        arc.setAttribute('stroke', '#ff9f0a');
        title.textContent = t('No clear match. Align by dragging');
        sub.textContent = auto.failed;
        btns.append(chip(t('Lock'), () => lock('manual'), 'chip-primary'), chip(t('Retry'), startAuto));
      } else {
        arc.setAttribute('stroke', '#00e5ff');
        title.textContent = t('Turn slowly… {d}°/360°', { d: Math.round(Math.min(360, cov)) });
        sub.textContent = auto.hint || t('Keep the horizon in view, phone upright');
        btns.append(chip(t('Drag instead'), () => { auto = null; mode = 'manual'; renderPanel(); }));
      }
    }
    btns.append(chip(t('Cancel'), cancel, 'chip-cancel'));
  }

  // The model is rendered once at the start and then only when the panel opens away from where it was rendered:
  // every render is a hidden Cesium viewer (a WebGL context and a new Google tiles session), too costly to repeat
  // every 15 s while walking in AR.
  const staleM = (pos) => (model.state.at && pos && Number.isFinite(pos.e)
    ? Math.hypot(pos.e - model.state.at.e, pos.n - model.state.at.n) : 0);
  function open() {
    if (model.state.status === 'ready' && staleM(o.getPos()) > STALE_M) {
      if (!model.state.pending) model.recompute(o.getPos());
      toast(t('Updating the skyline model for this spot. Tap again in a few seconds'));
      return;
    }
    if (model.state.status !== 'ready') { toast(statusText()); return; }
    const base = o.baseThetaDeg();
    if (base == null) { toast(t('Waiting for a first heading (compass or walk)')); return; }
    held = base;
    mode = 'manual';
    model.freeze(true);
    o.onAlign?.();
    renderPanel();
  }
  function startAuto() {
    if (!canAuto()) { toast(t('Auto align unavailable: {why}', { why: autoBlocked() })); return; }
    mode = 'auto';
    auto = { acc: new ProfileAcc(), t0: performance.now(), lastCov: 0, match: null, failed: null, done: false, hint: '', last: null, frames: 0, skipped: {} };
    log('skyline-auto', { state: 'start', thetaDeg: r1(held), elOffDeg: r1(elOff) });
    renderPanel();
  }
  function finish() {
    mode = null; auto = null;
    model.freeze(false);
    renderPanel();
  }
  function cancel() { finish(); }
  function lock(how) {
    const sigma = how === 'auto' && auto?.match ? Math.max(MIN_LOCK_SIGMA_DEG, auto.match.sigmaDeg) : MANUAL_SIGMA_DEG;
    const theta = held;
    finish();
    const msg = o.apply(theta, sigma, how, { elOffDeg: r1(elOff) });
    lockedUntil = performance.now() + 2500;
    bgApplied = { theta, t: performance.now(), how };
    bg = null;
    haptic([10, 40, 10]);
    toast(msg || t('Skyline lock ±{s}°', { s: sigma.toFixed(1) }));
  }

  // --- Auto: frames -> observed profile -> match ---
  function ingest(fr) {
    if (!fr || !auto) return;
    auto.frames++;
    const skip = (why, hint) => { auto.skipped[why] = (auto.skipped[why] || 0) + 1; auto.hint = hint; };
    if (!frameUsable(fr.q)) { skip('tilt', t('Hold the phone level with the horizon in view')); return; }
    fr = uprightFrame(fr); // sky at the top of the image, whatever way the device is held
    if (fr.turns) auto.turned = (auto.turned || 0) + 1;
    const seg = segmentSky(fr.rgba, fr.w, fr.h);
    if (!seg.ok) { skip(seg.reason, t('Skipped a frame: {reason}', { reason: seg.reason })); return; }
    auto.hint = '';
    auto.acc.addAll(frameSamples(seg.rows, fr.w, fr.h, fr.P, fr.q));
    const cov = auto.acc.coverageDeg();
    if (cov >= 90 && cov - auto.lastCov >= MATCH_EVERY_DEG) {
      auto.lastCov = cov;
      // The line height is the prior for the vertical bias: a drag up/down first lets the match accept a model
      // whose ground (eye) height is off by more than a few degrees' worth at rooftop distance.
      const r = matchProfiles(auto.acc.profile(), model.state.profile, { theta0Deg: held, biasDeg0: elOff, maxBiasDeg: 8 });
      auto.last = r;
      log('skyline-match', { ok: r.ok, reason: r.reason || undefined, covDeg: Math.round(cov), thetaDeg: r1(r.thetaDeg), sigmaDeg: r1(r.sigmaDeg),
        score: r1(r.score, 100), second: r1(r.second, 100), overlapDeg: Math.round(r.overlapDeg ?? 0), structureDeg: r1(r.structureDeg),
        biasDeg: r1(r.biasDeg), frames: auto.frames, skipped: auto.skipped, turned: auto.turned, frame: [fr.w, fr.h] });
      if (r.ok) {
        if (!auto.match) haptic(15);
        auto.match = r;
        held = r.thetaDeg;
        if (Number.isFinite(r.biasDeg)) setElOff(r.biasDeg);
        if (r.autoLock) { lock('auto'); return; }
      } else {
        auto.match = null; // more skyline no longer agrees: the earlier match was not trustworthy
      }
    }
    if (cov >= FULL_DEG) endCollect();
  }
  /** Full circle or timeout: keep a match (wait for Lock), else report why there is none. */
  function endCollect() {
    auto.done = true;
    if (!auto.match) auto.failed = auto.last?.reason ?? (auto.acc.coverageDeg() < 90 ? 'too little skyline seen (need 90°)' : 'no match');
    log('skyline-auto', { state: auto.match ? 'matched' : 'failed', reason: auto.failed || undefined, covDeg: Math.round(auto.acc.coverageDeg()),
      frames: auto.frames, skipped: auto.skipped, secs: Math.round((performance.now() - auto.t0) / 1000) });
  }
  const collecting = () => mode === 'auto' && !!auto && !auto.done;

  // --- Background auto: look-around frames -> profile -> confirmed match -> applied without user action ---
  const bgCapable = () => kind !== 'basic' && canAuto();
  const bgWanted = () => autoOn && !mode && !!model.state.profile && bgCapable() && !o.isHeld?.()
    && staleM(o.getPos()) <= BG_MAX_STALE_M;
  const bgInterval = (now) => (bgApplied && now - bgApplied.t < 60000 ? BG_GRAB_LOCKED_MS : BG_GRAB_MS);
  function bgFresh(now) {
    const p = o.getPos();
    bg = { acc: new ProfileAcc(), t0: now, at: p && Number.isFinite(p.e) ? { e: p.e, n: p.n } : null, lastCov: 0, cand: null,
      lastYaw: null, lastT: -Infinity, frames: 0, used: 0, turned: 0, skipped: {}, last: null, busy: false, segBusy: false, grabMs: 0, segMs: 0, matchMs: null };
  }
  /** Cheap gate before a background grab (the readback is the costly part): pose q of the view about to be grabbed. */
  function bgGate(q, now) {
    const p = o.getPos();
    if (!bg || now - bg.t0 > BG_MAX_AGE_MS || (bg.at && p && Number.isFinite(p.e) && Math.hypot(p.e - bg.at.e, p.n - bg.at.n) > BG_MOVE_M)) bgFresh(now);
    const skip = (why) => { bg.skipped[why] = (bg.skipped[why] || 0) + 1; return false; };
    if (!q) return skip('no pose');
    if (!frameUsable(q)) return skip('tilt');
    const yaw = yawEl(rotate(q, [0, 0, -1])).yaw;
    if (bg.lastYaw != null && Math.abs(wrap180(yaw - bg.lastYaw)) < BG_MIN_YAW_DEG && now - bg.lastT < BG_IDLE_MS) return skip('same view');
    return true;
  }
  /** Background frame that passed bgGate: segmentation and matching run in the worker (off the frame). */
  function bgFrame(fr, now) {
    if (!fr || !bg) return;
    if (bg.segBusy) { bg.skipped.busy = (bg.skipped.busy || 0) + 1; return; }
    bg.frames++;
    fr = uprightFrame(fr); // sky at the top of the image (landscape with a locked screen, upside down)
    if (fr.turns) bg.turned++;
    const job = bg, t0 = performance.now();
    job.segBusy = true;
    runSeg(fr)
      .then((seg) => {
        job.segBusy = false;
        job.segMs = Math.max(job.segMs, performance.now() - t0); // round trip incl. queueing, not main-thread time
        if (bg === job && !disposed) bgSegmented(fr, seg, now);
      })
      .catch((e) => { job.segBusy = false; log('skyline-bg', { state: 'error', error: String(e?.message || e).slice(0, 120) }); });
  }
  function bgSegmented(fr, seg, now) {
    if (!seg.ok) { bg.skipped[seg.reason] = (bg.skipped[seg.reason] || 0) + 1; return; }
    bg.lastYaw = yawEl(rotate(fr.q, [0, 0, -1])).yaw; bg.lastT = now; bg.used++; bg.frameWH = [fr.w, fr.h];
    bg.acc.addAll(frameSamples(seg.rows, fr.w, fr.h, fr.P, fr.q));
    const cov = bg.acc.coverageDeg();
    if (cov < 90 || cov - bg.lastCov < MATCH_EVERY_DEG || bg.busy) return;
    bg.lastCov = cov;
    const base = o.baseThetaDeg();
    const job = bg;
    job.busy = true;
    const tm = performance.now();
    runMatch(bg.acc.profile(), model.state.profile, { theta0Deg: base ?? 0, rangeDeg: base == null ? 180 : 45, biasDeg0: userElOff, maxBiasDeg: 8 })
      .then((r) => { job.busy = false; job.matchMs = Math.round(performance.now() - tm); if (bg === job && !disposed) bgMatched(r, cov, performance.now()); })
      .catch((e) => { job.busy = false; log('skyline-bg', { state: 'error', error: String(e?.message || e).slice(0, 120) }); });
  }
  function bgMatched(r, cov, now) {
    bg.last = r;
    // Confirmed: a confident match, or it agrees with a candidate from >= BG_AGREE_GAP_DEG less coverage (so the
    // second match rests on new skyline, not on the same samples). A disagreeing match becomes the new candidate.
    const prev = bg.cand;
    const agree = r.ok && prev && Math.abs(wrap180(r.thetaDeg - prev.r.thetaDeg)) <= Math.max(1, 2 * Math.hypot(r.sigmaDeg, prev.r.sigmaDeg));
    const confirmed = r.ok && (r.autoLock || (agree && cov - prev.cov >= BG_AGREE_GAP_DEG));
    bg.cand = !r.ok ? null : agree ? prev : { r, cov };
    log('skyline-bg', { ok: r.ok, confirmed, reason: r.reason || undefined, covDeg: Math.round(cov), thetaDeg: r1(r.thetaDeg), sigmaDeg: r1(r.sigmaDeg),
      score: r1(r.score, 100), second: r1(r.second, 100), biasDeg: r1(r.biasDeg), frames: bg.frames, used: bg.used, skipped: bg.skipped,
      turned: bg.turned || undefined, frame: bg.frameWH,
      partialModel: model.state.partial || undefined, secs: Math.round((now - bg.t0) / 1000),
      grabMs: r1(bg.grabMs), waitMs: bg.waitMs == null ? undefined : Math.round(bg.waitMs), segMs: r1(bg.segMs), matchMs: bg.matchMs,
      worker: matchWorkerState(), readback: readMode || undefined });
    bg.grabMs = 0; bg.segMs = 0; bg.waitMs = null;
    if (!confirmed) { refreshStatus(); return; }
    const sigma = Math.max(MIN_LOCK_SIGMA_DEG, r.sigmaDeg);
    const renew = !bgApplied || Math.abs(wrap180(r.thetaDeg - bgApplied.theta)) > BG_RENEW_DEG || now - bgApplied.t > BG_REFRESH_MS;
    if (!renew) { refreshStatus(); return; }
    if (Number.isFinite(r.biasDeg)) setElOff(r.biasDeg);
    const first = !bgApplied || bgApplied.how !== 'auto-bg';
    const msg = o.apply(r.thetaDeg, sigma, 'auto-bg', { elOffDeg: r1(elOff), covDeg: Math.round(cov) });
    bgApplied = { theta: r.thetaDeg, t: now, how: 'auto-bg', sigma, msg };
    lockedUntil = now + 1500;
    if (first || msg) { haptic(msg ? 8 : [10, 40, 10]); toast(msg || t('Heading locked to the skyline ±{s}°', { s: sigma.toFixed(1) })); }
    refreshStatus();
  }
  /** Standing still away from where the model was rendered: recompute it there (the hidden viewer is reused). */
  function maybeRecompute(now) {
    const p = o.getPos();
    if (!autoOn || mode || !p || !Number.isFinite(p.e) || model.state.pending || !model.state.at) return;
    if (!still || Math.hypot(p.e - still.e, p.n - still.n) > BG_STILL_M) { still = { e: p.e, n: p.n, t: now }; return; }
    if (now - still.t >= BG_STILL_MS && staleM(p) > STALE_M) { still = null; model.update(p); }
  }

  function grabSimOrVideo() {
    const cam = o.camera;
    if (!cam) return null;
    const a = cam.aspect || 1; // FRAME_W on the short side: landscape keeps the vertical resolution
    const w = a > 1 ? Math.round(FRAME_W * a) : FRAME_W, h = a > 1 ? FRAME_W : Math.max(16, Math.round(FRAME_W / a));
    const P = cam.projectionMatrix.elements, q = cam.quaternion.toArray();
    if (kind === 'xrsim') {
      return { rgba: synthFrame(simWorld ?? model.state.profile, P, q, w, h, o.simThetaDeg?.() ?? 0), w, h, P, q };
    }
    const v = o.video;
    if (!v?.videoWidth) return null;
    const va = v.videoWidth / v.videoHeight, ca = cam.aspect || 1; // object-fit: cover crop
    const sw = va > ca ? v.videoHeight * ca : v.videoWidth, sh = va > ca ? v.videoHeight : v.videoWidth / ca;
    grabSimOrVideo.cv ??= document.createElement('canvas');
    const cv = grabSimOrVideo.cv;
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, (v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh, 0, 0, w, h);
    return { rgba: ctx.getImageData(0, 0, w, h).data, w, h, P, q };
  }

  /**
   * WebXR raw camera access: blit the opaque camera texture to a small renderbuffer and read it back. Async mode
   * queues the read and returns QUEUED (meta gets the pose; pollReadback delivers the frame), sync mode returns it.
   */
  function grabXr(frame, refSpace, renderer, meta) {
    const view = frame.getViewerPose(refSpace)?.views?.[0];
    if (!view) return null;
    if (!view.camera) { xrCamErr = 'camera access not granted (needs Chrome with WebXR raw camera access)'; return null; }
    const g = renderer.getContext();
    if (!globalThis.XRWebGLBinding || !g.blitFramebuffer) { xrCamErr = 'no XRWebGLBinding / WebGL2'; return null; }
    gl.g = g;
    xrBinding ??= new XRWebGLBinding(session, g);
    const tex = xrBinding.getCameraImage(view.camera);
    if (!tex) return null;
    const cw = view.camera.width, ch = view.camera.height;
    // The image must be the view's (its projection matrix is used for the rays): in landscape both are landscape.
    // A camera image in the other orientation than the view (sensor orientation) cannot be mapped: skip, log once.
    const pm = view.projectionMatrix, va = pm[5] / pm[0];
    if (Math.abs(Math.log(cw / ch)) > 0.1 && Math.abs(Math.log(va)) > 0.1 && (cw > ch) !== (va > 1)) {
      if (!grabXr.said) { grabXr.said = true; log('skyline-bg', { state: 'camera-orientation', camera: [cw, ch], viewAspect: r1(va, 100) }); }
      return null;
    }
    const k2 = (2 * FRAME_W) / Math.min(cw, ch); // 2 x FRAME_W on the short side, then a 2x2 downsample
    const w2 = Math.max(4, Math.round((cw * k2) / 2) * 2), h2 = Math.max(4, Math.round((ch * k2) / 2) * 2);
    const prevRead = g.getParameter(g.READ_FRAMEBUFFER_BINDING), prevDraw = g.getParameter(g.DRAW_FRAMEBUFFER_BINDING);
    const scissor = g.isEnabled(g.SCISSOR_TEST);
    let out = null;
    try {
      if (!gl.fbSrc) { gl.fbSrc = g.createFramebuffer(); gl.fbDst = g.createFramebuffer(); gl.rb = g.createRenderbuffer(); }
      g.bindFramebuffer(g.DRAW_FRAMEBUFFER, gl.fbDst);
      if (gl.w !== w2 || gl.h !== h2) {
        g.bindRenderbuffer(g.RENDERBUFFER, gl.rb);
        g.renderbufferStorage(g.RENDERBUFFER, g.RGBA8, w2, h2);
        g.framebufferRenderbuffer(g.DRAW_FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.RENDERBUFFER, gl.rb);
        gl.w = w2; gl.h = h2;
      }
      g.bindFramebuffer(g.READ_FRAMEBUFFER, gl.fbSrc);
      g.framebufferTexture2D(g.READ_FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, tex, 0);
      if (g.checkFramebufferStatus(g.READ_FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE) { xrCamErr = 'camera image not readable on this device'; return null; }
      g.disable(g.SCISSOR_TEST);
      g.blitFramebuffer(0, 0, cw, ch, 0, 0, w2, h2, g.COLOR_BUFFER_BIT, g.LINEAR);
      g.framebufferTexture2D(g.READ_FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, null, 0);
      g.bindFramebuffer(g.READ_FRAMEBUFFER, gl.fbDst);
      const or = view.transform.orientation;
      const P = Array.from(view.projectionMatrix), q = [or.x, or.y, or.z, or.w]; // the pose at grab time
      if (readMode == null) { readMode = canReadAsync(g) ? 'async' : 'sync'; log('skyline-bg', { state: 'readback', mode: readMode }); }
      if (readMode === 'async') {
        try {
          meta.P = P; meta.q = q;
          if (readback.start(g, w2, h2, meta)) { out = QUEUED; return out; }
        } catch (e) { readbackFailed(e); }
      }
      const buf = new Uint8Array(w2 * h2 * 4);
      g.readPixels(0, 0, w2, h2, g.RGBA, g.UNSIGNED_BYTE, buf);
      out = { ...downsample2x(buf, w2, h2), P, q };
    } catch (e) {
      xrCamErr = `camera frame failed: ${e.message || e}`;
    } finally {
      g.bindFramebuffer(g.READ_FRAMEBUFFER, prevRead);
      g.bindFramebuffer(g.DRAW_FRAMEBUFFER, prevDraw);
      if (scissor) g.enable(g.SCISSOR_TEST);
      renderer.resetState();
    }
    return out;
  }
  /** The async path failed once (driver quirk, lost context): synchronous reads from now on. */
  function readbackFailed(e) {
    readMode = 'sync';
    try { readback.dispose(gl.g); } catch { /* lost context */ }
    log('skyline-bg', { state: 'readback', mode: 'sync', error: String(e?.message || e).slice(0, 120) });
  }
  /** Every XR frame while a read is in flight: hand finished pixels to the background or auto collection. */
  function pollReadback(renderer) {
    let r;
    try { r = readback.poll(renderer.getContext()); } catch (e) { readbackFailed(e); return; }
    if (!r) return;
    const m = r.meta;
    const job = m.purpose === 'bg' ? (bg === m.job && !collecting() ? bg : null) : null;
    if (!r.ok) { if (job) job.skipped[`readback ${r.reason}`] = (job.skipped[`readback ${r.reason}`] || 0) + 1; return; }
    if (m.purpose === 'bg' && !job) return;         // collection restarted / auto align opened meanwhile
    if (m.purpose === 'auto' && !(collecting() && auto === m.auto)) return;
    const tp = performance.now();
    const fr = { ...downsample2x(r.buf, r.w, r.h), P: m.P, q: m.q };
    if (job) {
      job.grabMs = Math.max(job.grabMs, (m.ms || 0) + performance.now() - tp);
      job.waitMs = Math.max(job.waitMs || 0, r.waitMs);
      bgFrame(fr, m.now);
    } else {
      ingest(fr);
      renderPanel();
    }
  }

  // --- Sheet section and entry button ---
  const statusText = () => {
    const s = model.state;
    if (s.status === 'loading' || (s.status === 'idle' && !s.profile)) return s.status === 'idle' ? t('Skyline model: waiting for a position') : t('Skyline model: {state} ({p} %)', { state: t(s.text || 'loading'), p: Math.round(s.progress * 100) });
    if (s.status === 'failed') return t('Skyline model unavailable: {err}', { err: s.error });
    const info = [t('{d}° of skyline', { d: Math.round(s.coverageDeg) }), s.partial && t('more loading'), s.cached && t('cached')];
    return `${t('Skyline model ready ({info})', { info: info.filter(Boolean).join(', ') })}${fakeSeed != null && fakeSeed !== '0' ? ', synthetic' : ''}`;
  };
  const bgText = () => {
    if (!autoOn) return t('Automatic lock is off');
    if (kind === 'basic') return t('Automatic lock needs WebXR');
    if (!bgCapable()) return t('Automatic lock unavailable: {why}', { why: autoBlocked() });
    const parts = [];
    if (bgApplied?.how === 'auto-bg') parts.push(t('Locked ±{s}° {n} s ago', { s: bgApplied.sigma.toFixed(1), n: Math.round((performance.now() - bgApplied.t) / 1000) }));
    else if (bgApplied) parts.push(t('Locked by hand {n} s ago', { n: Math.round((performance.now() - bgApplied.t) / 1000) }));
    if (o.isHeld?.()) parts.push(t('paused while the overlay is held'));
    else if (bg) parts.push(`${t('{d}° of skyline seen', { d: Math.round(bg.acc.coverageDeg()) })}${bg.last && !bg.last.ok ? ` (${bg.last.reason})` : ''}`);
    else if (!bgApplied) parts.push(t('look around with the horizon in view'));
    return t('Automatic: {parts}', { parts: parts.join(' · ') });
  };
  const bgStatusEl = el('div', { className: 'skyline-status' });
  const statusEl = el('div', { className: 'skyline-status' });
  const alignBtn = el('button', { type: 'button', className: 'chip-btn chip-primary', onclick: open }, t('Align with skyline'));
  const sw = switchRow(t('Show skyline line'), showLine, (on) => setShowLine(on));
  const swAuto = switchRow(t('Lock heading automatically'), autoOn, (on) => {
    autoOn = on; bg = null;
    try { globalThis.localStorage?.setItem(AUTO_KEY, on ? '1' : '0'); } catch { /* private mode */ }
    log('skyline-bg', { state: on ? 'on' : 'off' });
    refreshStatus();
  });
  function setShowLine(on) {
    showLine = on;
    if (sw.input) sw.input.checked = on;
    try { globalThis.localStorage?.setItem(LINE_KEY, on ? '1' : '0'); } catch { /* private mode */ }
  }
  o.addSection?.(section(t('Skyline'), statusEl, bgStatusEl, swAuto.el, el('div', { className: 'btn-row' }, alignBtn), sw.el));
  const entry = o.topRight ? el('button', { type: 'button', className: 'round-btn skyline-btn', 'aria-label': t('Align with skyline'), onclick: open }) : null;
  if (entry) { entry.innerHTML = ICON; o.topRight.append(entry); }
  let lastBgText = '';
  function refreshStatus() { // DOM writes only on change (called on every model progress step)
    const st = statusText();
    if (statusEl.textContent !== st) statusEl.textContent = st;
    const bt = bgText();
    if (bt !== lastBgText) { lastBgText = bt; bgStatusEl.textContent = bt; }
    const ready = model.state.status === 'ready';
    if (alignBtn.disabled !== !ready) alignBtn.disabled = !ready;
    if (entry && entry.style.opacity !== (ready ? '' : '0.5')) entry.style.opacity = ready ? '' : '0.5';
  }
  refreshStatus();

  // --- Per frame ---
  return {
    model,
    /** Every rendered frame (before render): model upkeep, frames for sim/basic, line placement. */
    onFrame(t = performance.now()) {
      const now = performance.now();
      if (!model.state.profile && now - lastModelUpdate > 1000) { lastModelUpdate = now; model.update(o.getPos()); }
      if (now - lastUpkeep > 500) { lastUpkeep = now; maybeRecompute(now); if (now - (refreshStatus.t ?? 0) > 2000) { refreshStatus.t = now; refreshStatus(); } }
      if (kind === 'xrsim' && bgWanted() && now - lastGrab >= bgInterval(now)) {
        lastGrab = now;
        try { if (bgGate(o.camera?.quaternion.toArray(), now)) bgFrame(grabSimOrVideo(), now); } catch (e) { log('skyline-bg', { state: 'error', error: String(e?.message || e).slice(0, 120) }); bg = null; }
      }
      if (collecting() && now - auto.t0 > AUTO_TIMEOUT_MS) { endCollect(); renderPanel(); }
      if (collecting() && kind !== 'xr' && now - lastGrab >= GRAB_MS) {
        lastGrab = now;
        try { ingest(grabSimOrVideo()); } catch (e) { auto.done = true; auto.failed = `camera frame failed: ${e.message || e}`; }
        renderPanel();
      }
      const th = lineTheta(), eye = o.getEye();
      group.visible = !!(showLine || mode) && !!model.state.profile && th != null && !!eye && (mode || staleM(o.getPos()) <= HIDE_STALE_M);
      if (!group.visible) return;
      const M = enuToXrMatrix({ theta: th * D2R, te: 0, tn: 0 }, 0);
      M[12] = eye[0]; M[13] = eye[1]; M[14] = eye[2];
      group.matrix.fromArray(M);
      group.matrixWorldNeedsUpdate = true;
      lineMat.color.set(now < lockedUntil ? 0x34c759 : mode ? 0xffd60a : 0x00e5ff);
      const w = app.clientWidth || innerWidth, h = app.clientHeight || innerHeight;
      lineMat.resolution.set(w, h); outlineMat.resolution.set(w, h);
    },
    /** WebXR: after renderer.render inside the XR animation frame (camera image valid only there). */
    onXrFrame(frame, refSpace, renderer, xrSession) {
      session = xrSession;
      const now = performance.now();
      if (mode) { // the drag's world directions on screen
        try { const or = frame.getViewerPose(refSpace)?.views?.[0]?.transform.orientation; if (or) xrViewQ = [or.x, or.y, or.z, or.w]; } catch { /* no pose */ }
      }
      if (readback.pending) {
        try { pollReadback(renderer); } catch (e) { log('skyline-bg', { state: 'error', error: String(e?.message || e).slice(0, 120) }); bg = null; }
        if (readback.pending) return; // one read in flight at a time
      }
      if (!collecting()) {
        if (kind !== 'xr' || !bgWanted() || now - lastGrab < bgInterval(now)) return;
        lastGrab = now;
        // Never throw out of here: an exception in the XR animation frame stops rendering for good.
        try {
          const or = frame.getViewerPose(refSpace)?.views?.[0]?.transform.orientation;
          if (!bgGate(or ? [or.x, or.y, or.z, or.w] : null, now)) return;
          const tg = performance.now(), meta = { purpose: 'bg', job: bg, now };
          const fr = grabXr(frame, refSpace, renderer, meta);
          if (fr === QUEUED) { meta.ms = performance.now() - tg; return; }
          if (bg) bg.grabMs = Math.max(bg.grabMs, performance.now() - tg);
          if (!fr && xrCamErr) { if (!bgSaid) { bgSaid = true; log('skyline-bg', { state: 'unavailable', reason: xrCamErr }); refreshStatus(); } return; }
          bgFrame(fr, now);
        } catch (e) { log('skyline-bg', { state: 'error', error: String(e?.message || e).slice(0, 120) }); bg = null; }
        return;
      }
      if (now - lastGrab < GRAB_MS) return;
      lastGrab = now;
      let fr = null;
      try { fr = grabXr(frame, refSpace, renderer, { purpose: 'auto', auto, now }); } catch (e) { xrCamErr = `camera frame failed: ${e?.message || e}`; }
      if (fr === QUEUED) return;
      if (!fr && xrCamErr) { auto.done = true; auto.failed = `Auto align unavailable: ${xrCamErr}`; log('skyline-auto', { state: 'failed', reason: auto.failed }); }
      else ingest(fr);
      renderPanel();
    },
    open, startAuto, cancel,
    /** Tracking reset / Recalibrate: the frame the background samples were taken in is gone. */
    reset() { bg = null; bgApplied = null; refreshStatus(); },
    state: () => ({ mode, held, elOff, match: auto?.match ?? null, failed: auto?.failed ?? null, coverageDeg: auto?.acc.coverageDeg() ?? 0, model: model.state.status,
      bg: bg ? { coverageDeg: bg.acc.coverageDeg(), frames: bg.frames, used: bg.used, last: bg.last && { ok: bg.last.ok, reason: bg.last.reason, thetaDeg: bg.last.thetaDeg } } : null,
      bgApplied, autoOn, partial: model.state.partial, cached: model.state.cached }),
    dispose() {
      disposed = true;
      readback.dispose(gl.g);
      model.dispose();
      scene.remove(group);
      geo.dispose(); lineMat.dispose(); outlineMat.dispose();
      panel.remove(); drag.remove(); toastEl.remove(); entry?.remove();
      app.classList.remove('skyline-align');
    },
  };
}
