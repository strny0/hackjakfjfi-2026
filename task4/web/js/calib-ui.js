// Calibration UI for WebXR AR (ar-webxr.js): accuracy chip, lock indicator, compass check, tracking-lost
// banner, "Mark landmark" flow (aim at the ground -> tap the same spot on the minimap), recalibrate, and a
// sheet listing the landmarks with their residuals. Plain DOM; the helpers at the top are DOM-free (tests).
import { residuals } from './calib.js';
import { snapToPin } from './xr-math.js';

const COMPASS_SPREAD_DEG = 25;     // circular spread of theta samples that triggers the compass check
const COMPASS_MIN_N = 10;
const COMPASS_SNOOZE_MS = 60000;
export const PIN_SNAP_M = 2.5;     // a map tap this close to a known point uses the point
export const PIN_SIGMA_M = 0.3;    // landmark sigma: surveyed calibration point / saved landmark
export const TAP_SIGMA_M = 0.4;    // ... free tap on the minimap
export const MAX_PIN_BUTTONS = 6;  // known-point buttons in the map step (nearest first)
const RUN_KEY = 'hotspots.runN';

// --- DOM-free helpers -----------------------------------------------------------------------------------

export const storageKey = (siteId) => `hotspots.calib.${siteId}`;

/** Saved landmarks of a site: [{id, q: [e, n], label, sigma}] (calibrator.toJSON() format). */
export function loadSaved(storage, siteId) {
  try {
    const j = JSON.parse(storage?.getItem(storageKey(siteId)) || 'null');
    return (j?.landmarks || []).filter((l) => l && l.id != null && Array.isArray(l.q) && l.q.every(Number.isFinite));
  } catch { return []; }
}

export function persistSaved(storage, siteId, landmarks) {
  try {
    if (!landmarks.length) storage?.removeItem(storageKey(siteId));
    else storage?.setItem(storageKey(siteId), JSON.stringify({ landmarks }));
  } catch { /* storage full / disabled */ }
}

/** Map pins: the site's calibration points plus saved landmarks that are not one of them. */
export function buildPins(calibPoints, saved, { dupM = 0.5 } = {}) {
  const pins = calibPoints.map((c) => ({ ...c, kind: 'cp' }));
  for (const s of saved) {
    const dup = pins.some((p) => p.id === s.id || Math.hypot(p.en[0] - s.q[0], p.en[1] - s.q[1]) < dupM);
    if (!dup) pins.push({ id: s.id, label: s.label || String(s.id), en: s.q, kind: 'saved', sigma: s.sigma });
  }
  return pins;
}

const fmtM = (m) => (!Number.isFinite(m) ? '?' : m < 10 ? m.toFixed(1) : String(Math.round(m)));
const fmtDeg = (d) => (!Number.isFinite(d) ? '?' : d < 1 ? d.toFixed(1) : String(Math.round(d)));

/** "± 0.4 m · ± 1°" for an estimate (null -> null). */
export function fmtAccuracy(est) {
  return est ? `± ${fmtM(est.sigmaPosM)} m · ± ${fmtDeg(est.sigmaThetaDeg)}°` : null;
}

/** The compass disagrees with itself (spread) or with the walk/landmark fit. */
export function compassNeedsCheck(est) {
  if (!est) return false;
  if (est.compassIgnored) return true;
  const c = est.compass;
  return !!c && c.n >= COMPASS_MIN_N && c.spreadDeg > COMPASS_SPREAD_DEG;
}

/** The max pins nearest to en ([e, n]; null keeps the given order). */
export function nearestPins(pins, en, max = MAX_PIN_BUTTONS) {
  if (!en) return pins.slice(0, max);
  const d = (p) => Math.hypot(p.en[0] - en[0], p.en[1] - en[1]);
  return [...pins].sort((a, b) => d(a) - d(b)).slice(0, max);
}

/** Default run name for a new AR session: R1, R2, ... (counter kept in storage). */
export function nextRunName(storage) {
  let n = 1;
  try {
    n = (parseInt(storage?.getItem(RUN_KEY), 10) || 0) + 1;
    storage?.setItem(RUN_KEY, String(n));
  } catch { /* storage disabled */ }
  return `R${n}`;
}

/** Coarse device class from a user agent string. */
export function deviceTag(ua = '') {
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && /mobile/i.test(ua))) return 'ios';
  return 'desktop';
}

/** Log label "<mode>-<site>-<run>-<device>", e.g. "webxr-ntk-r2-android" (the server slugs it again). */
export function logLabel({ mode, siteId, runName, ua }) {
  const run = String(runName || '').trim().replace(/[^\w-]+/g, '_') || 'run';
  return `${mode}-${siteId}-${run}-${deviceTag(ua)}`;
}

// --- DOM ------------------------------------------------------------------------------------------------

const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.flat()); return e; };
const btn = (text, onclick, cls = '') => el('button', { type: 'button', textContent: text, className: cls, onclick });
/** Destructive button: the first tap arms it ("Tap again …"), a second tap within 3 s runs the action.
 *  (Native confirm() dialogs are not shown inside an immersive WebXR session.) */
function armedBtn(text, armedText, action) {
  let timer = 0;
  const b = btn(text, () => {
    if (!b.classList.contains('armed')) {
      b.classList.add('armed'); b.textContent = armedText;
      timer = setTimeout(() => { b.classList.remove('armed'); b.textContent = text; }, 3000);
      return;
    }
    clearTimeout(timer); b.classList.remove('armed'); b.textContent = text;
    action();
  });
  return b;
}

/**
 * createCalibUi(app, opts) -> {update(est, cal), setTracking(state), setHit(hit|null), setPins(pins),
 *   promptRemark(n), markMode(): 'aim'|'map'|null, toast(text)}
 * opts: {getMini(), toEn({lat, lon}) -> [e, n], userEn() -> [e, n] | null, pins, runName, idleText (chip before
 *        the first estimate),
 *        onLandmark({id, xrPoint, en, sigma, label}), onRemoveLandmark(id), onRecalibrate(), onClearLandmarks(),
 *        onSaveLog(runName) -> Promise<string>, onMarkMode(mode)}
 */
export function createCalibUi(app, opts) {
  let pins = opts.pins || [];
  let hit = null, captured = null, mode = null, est = null, cal = null, tracking = 'ok';
  let compassSnoozeUntil = 0, remark = 0, freeN = 0;

  // Accuracy chip + bar
  const chipVal = el('span', { className: 'calib-acc', textContent: opts.idleText ?? 'Calibrating…' });
  const chipSrc = el('span', { className: 'calib-src' });
  const lock = el('span', { className: 'calib-lock', textContent: 'LOCKED', hidden: true });
  const chip = el('button', { type: 'button', className: 'calib-chip rough', title: 'Calibration details' }, chipVal, chipSrc, lock);
  const markBtn = btn('Mark landmark', () => (mode ? cancelMark() : startAim()), 'calib-mark');
  const recalBtn = armedBtn('Recalibrate', 'Tap again to reset', () => {
    cancelMark(); opts.onRecalibrate(); toast('Calibration reset — walk a few steps or mark landmarks');
  });
  const bar = el('div', { className: 'calib-bar' }, chip, markBtn, recalBtn);

  // Crosshair (aim mode)
  const cross = el('div', { className: 'calib-cross', hidden: true });

  // Instruction / prompt banner (one at a time) and the big tracking-lost message.
  const banner = el('div', { className: 'calib-banner', hidden: true });
  const lost = el('div', { className: 'calib-lost', hidden: true }, el('strong', { textContent: 'Tracking lost' }),
    el('div', { textContent: 'Move slowly, point at the ground' }));
  const toastEl = el('div', { className: 'calib-toast', hidden: true });

  // Details sheet
  const details = el('div', { className: 'calib-details' });
  const lmList = el('ol', { className: 'calib-landmarks' });
  const saveMsg = el('small');
  const runInput = el('input', { type: 'text', value: opts.runName || '', maxLength: 16, className: 'calib-run' });
  const saveBtn = btn('Save log', async () => {
    saveBtn.disabled = true;
    saveMsg.textContent = 'Saving…';
    try { saveMsg.textContent = await opts.onSaveLog(runInput.value); }
    catch (e) { saveMsg.textContent = `Save failed: ${e?.message || e}`; }
    finally { saveBtn.disabled = false; }
  });
  const sheet = el('div', { className: 'calib-sheet', hidden: true },
    el('h3', { textContent: 'Calibration' }), details,
    el('h4', { textContent: 'Landmarks' }), lmList,
    el('label', { className: 'calib-run-row' }, 'Run name ', runInput),
    el('div', { className: 'row' },
      armedBtn('Clear landmarks', 'Tap again: also forgets saved ones', () => { opts.onClearLandmarks(); renderSheet(); }),
      saveBtn),
    saveMsg,
    btn('Close', () => { sheet.hidden = true; }, 'primary'));
  chip.addEventListener('click', () => { sheet.hidden = !sheet.hidden; if (!sheet.hidden) renderSheet(); });

  const ui = el('div', { className: 'calib-ui' }, cross, banner, lost, toastEl, sheet, bar);
  app.append(ui);

  let toastTimer = 0;
  function toast(text, ms = 3500) {
    toastEl.textContent = text; toastEl.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
  }

  function showBanner(kind, text, ...buttons) {
    banner.dataset.kind = kind;
    banner.replaceChildren(el('div', { className: 'calib-banner-text', textContent: text }),
      buttons.length ? el('div', { className: 'row' }, buttons) : '');
    banner.hidden = false;
  }
  const hideBanner = (kind) => { if (!kind || banner.dataset.kind === kind) { banner.hidden = true; banner.dataset.kind = ''; } };

  // --- Mark landmark flow ---
  const setMode = (m) => {
    mode = m;
    app.classList.toggle('marking', !!m);
    cross.hidden = m !== 'aim';
    markBtn.textContent = m ? 'Cancel' : 'Mark landmark';
    markBtn.classList.toggle('on', !!m);
    opts.onMarkMode?.(m);
  };
  const aimMark = btn('Mark', () => {
    if (!hit) return;
    captured = [...hit.p];
    startMap();
  }, 'primary');

  function startAim() {
    sheet.hidden = true;
    setMode('aim');
    showBanner('mark', AIM_TEXT,
      aimMark, btn('Cancel', cancelMark));
    syncAim();
  }
  const AIM_TEXT = 'Put the cross on a spot on the ground you can also find on the map (a corner, post, manhole). Then tap Mark.';
  const NO_FLOOR_TEXT = 'Point at the ground until the circle turns green.';
  function syncAim() {
    aimMark.disabled = !hit || tracking !== 'ok';
    const text = banner.querySelector('.calib-banner-text');
    if (text) text.textContent = aimMark.disabled ? NO_FLOOR_TEXT : AIM_TEXT;
    cross.classList.toggle('ok', !!hit && tracking === 'ok');
  }

  function startMap() {
    const m = opts.getMini(), mini = m?.pickMode ? m : null;
    if (!mini && !pins.length) { toast('The map is not available — cannot mark landmarks'); cancelMark(); return; }
    setMode('map');
    const pinBtns = nearestPins(pins, opts.userEn?.() ?? null).map((p) => btn(p.label || String(p.id), () => finish(p.en, p), 'calib-pin'));
    // Without the map (no Cesium / tiles, e.g. indoors offline) the known points still work.
    const zoomBtns = mini ? [btn('+', () => mini.zoomPick(0.6), 'calib-zoom'), btn('−', () => mini.zoomPick(1.6), 'calib-zoom')] : [];
    showBanner('mark', !mini ? 'Pick the known point:' : pins.length ? 'Now tap the same spot on the map, or pick a known point:' : 'Now tap the same spot on the map',
      ...pinBtns, ...zoomBtns, btn('Cancel', cancelMark));
    mini?.pickMode((ll) => finish(opts.toEn(ll), null));
  }

  function finish(en, pin) {
    pin ??= snapToPin(en, pins, PIN_SNAP_M);
    const lm = pin
      ? { id: pin.id, en: [...pin.en], sigma: pin.sigma ?? PIN_SIGMA_M, label: pin.label || String(pin.id) }
      : { id: `tap${Date.now().toString(36)}`, en, sigma: TAP_SIGMA_M, label: `Point ${++freeN}` };
    opts.onLandmark({ ...lm, xrPoint: captured });
    toast(`Landmark "${lm.label}" added`);
    captured = null;
    cancelMark();
  }

  function cancelMark() {
    if (mode === 'map') opts.getMini()?.pickMode(null);
    captured = null;
    setMode(null);
    hideBanner('mark');
    refreshPrompts();
  }

  // --- Prompts (compass check, re-mark after a frame reset) ---
  function refreshPrompts() {
    if (mode) return;
    if (remark) {
      showBanner('remark', `Tracking was reset: ${remark} landmark${remark > 1 ? 's' : ''} must be marked again.`,
        btn('Mark now', () => { remark = 0; startAim(); }, 'primary'), btn('Later', () => { remark = 0; hideBanner('remark'); }));
      return;
    }
    if (compassNeedsCheck(est) && performance.now() > compassSnoozeUntil) {
      if (banner.dataset.kind !== 'compass') {
        showBanner('compass', est.compassIgnored
          ? 'The compass disagrees with where you walked and is being ignored. Wave the phone in a figure 8 away from metal, or mark landmarks.'
          : 'The compass is unsteady. Wave the phone in a figure 8, away from cars and metal.',
        el('span', { className: 'calib-fig8', textContent: '∞' }),
        btn('OK', () => { compassSnoozeUntil = performance.now() + COMPASS_SNOOZE_MS; hideBanner('compass'); }));
      }
    } else hideBanner('compass');
  }

  // --- Details sheet ---
  let listKey = '';
  function renderSheet(force = true) {
    if (sheet.hidden) return;
    const e = est;
    details.replaceChildren(...(e ? [
      el('div', { textContent: `Accuracy ${fmtAccuracy(e)} (${e.quality})` }),
      el('div', { textContent: `Source: ${e.source}${e.locked ? ' — locked by landmarks' : ''}` }),
      el('div', { textContent: `GPS pairs ${e.nGps}, landmarks ${e.nLandmarks}, fit RMS ${fmtM(e.rms)} m` }),
      el('div', { textContent: e.compass ? `Compass: ${e.compass.n} samples, spread ${fmtDeg(e.compass.spreadDeg)}°${e.compassIgnored ? ' (ignored)' : ''}` : 'Compass: no data' }),
      e.monitor?.offsetM != null ? el('div', { textContent: `GPS vs lock: ${fmtM(e.monitor.offsetM)} m${e.monitor.suspicious ? ' — suspicious, re-mark?' : ''}` }) : '',
    ] : [el('div', { textContent: 'No estimate yet: waiting for compass and GPS.' })]));
    const lms = cal ? [...cal.landmarks] : [];
    const res = e && lms.length ? residuals(e.T, lms.map(([, l]) => l)) : [];
    // Rebuilt only on change, so a periodic update cannot swallow a tap on "Remove".
    const key = lms.map(([id], i) => `${id}:${res[i] ? Math.hypot(res[i][0], res[i][1]).toFixed(1) : ''}`).join('|');
    if (!force && key === listKey) return;
    listKey = key;
    lmList.replaceChildren(...(lms.length ? lms.map(([id, l], i) => el('li', {},
      el('span', { textContent: `${l.label || id}` }),
      el('small', { textContent: res[i] ? ` off by ${fmtM(Math.hypot(res[i][0], res[i][1]))} m` : '' }),
      btn('Remove', () => { opts.onRemoveLandmark(id); renderSheet(); })))
      : [el('li', { className: 'empty', textContent: 'None yet — use "Mark landmark".' })]));
  }

  return {
    update(e, c) {
      est = e; cal = c;
      chip.classList.remove('rough', 'good', 'precise');
      chip.classList.add(e?.quality ?? 'rough');
      chipVal.textContent = fmtAccuracy(e) ?? opts.idleText ?? 'Calibrating…';
      chipSrc.textContent = e ? `${e.source}${e.monitor?.suspicious ? ' · GPS disagrees' : ''}` : '';
      lock.hidden = !e?.locked;
      refreshPrompts();
      renderSheet(false);
    },
    setTracking(state) {
      tracking = state;
      lost.hidden = state === 'ok';
      if (mode === 'aim') syncAim();
    },
    setHit(h) {
      hit = h;
      if (mode === 'aim') syncAim();
    },
    setPins(p) { pins = p; },
    promptRemark(n) { remark = n; if (mode) cancelMark(); else refreshPrompts(); },
    markMode: () => mode,
    toast,
  };
}
