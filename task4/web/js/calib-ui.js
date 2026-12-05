// Calibration UI for WebXR AR (ar-webxr.js): status pill (accuracy dot + value; tap = details sheet, hold =
// recalibrate), the floating primary button (Mark point / Next hotspot), compass check, tracking-lost card,
// the "Mark point" flow (aim at the ground -> hold the same spot on the minimap or pick a known point), the
// guided flow of the indoor test (opts.steps: mark spot 1, then spot 2, no map) and a bottom sheet with the
// landmarks and their residuals. Plain DOM; the helpers at the top are DOM-free (tests).
import { residuals } from './calib.js';
import { snapToPin } from './xr-math.js';
import { createSheet, el, firstRunHint, haptic, icon, pressable, section } from './glass.js';
import { t, tn } from './i18n.js';

const COMPASS_SPREAD_DEG = 25;     // circular spread of theta samples that triggers the compass check
const COMPASS_MIN_N = 10;
const COMPASS_SNOOZE_MS = 60000;
export const PIN_SNAP_M = 2.5;     // a map tap this close to a known point uses the point
export const PIN_SIGMA_M = 0.3;    // landmark sigma: surveyed calibration point / saved landmark
export const TAP_SIGMA_M = 0.4;    // ... free tap on the minimap
const STAND_SIGMA_M = 0.5;         // ... "I'm standing at": the phone is held a little ahead of the feet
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

/** Guided marking (opts.steps): index of the first step not marked yet, -1 when all are; has(id) -> marked. */
export function guidedStep(steps, has) {
  if (!steps?.length) return -1;
  return steps.findIndex((s) => !has(s.id));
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

const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const setHidden = (node, hidden) => { if (node.hidden !== hidden) node.hidden = hidden; };
const btn = (text, onclick, cls = '') => el('button', { type: 'button', textContent: text, className: cls, onclick });
/** Destructive button: the first tap arms it ("Tap again …"), a second tap within 3 s runs the action.
 *  (Native confirm() dialogs are not shown inside an immersive WebXR session.) */
function armedBtn(text, armedText, action, cls = '') {
  let timer = 0;
  const b = btn(text, () => {
    if (!b.classList.contains('armed')) {
      b.classList.add('armed'); b.textContent = armedText;
      haptic(10);
      timer = setTimeout(() => { b.classList.remove('armed'); b.textContent = text; }, 3000);
      return;
    }
    clearTimeout(timer); b.classList.remove('armed'); b.textContent = text;
    action();
  }, cls);
  return b;
}

const QUALITY_TEXT = { rough: 'Rough', good: 'Good', precise: 'Precise' };
const SOURCE_TEXT = { compass: 'Compass', walk: 'Walk', landmarks: 'Landmarks', skyline: 'Skyline lock' };

/**
 * createCalibUi(app, opts) -> {update(est, cal), setTracking(state), setHit(hit|null), setPins(pins),
 *   promptRemark(n), markMode(): 'aim'|'map'|null, toast(text), addSection(node), topRight, sheet, refreshFab()}
 * opts: {getMini(), toEn({lat, lon}) -> [e, n], userEn() -> [e, n] | null, pins, runName, idleText (pill before
 *        the first estimate), hintKey (first-run gesture hint, localStorage key), noMark (no known spots, the
 *        sandbox: no Mark point button, in the sheet or floating, and no Clear landmarks),
 *        steps ([{id, en, sigma, label, text}]: guided marking, the indoor test - each step aims the cross at
 *        the next spot and marks it as that point, no map or point list; then Done and the normal HUD),
 *        onLandmark({id, xrPoint, en, sigma, label}) -> optional warning text, onRemoveLandmark(id), onRecalibrate(), onClearLandmarks(),
 *        onSaveLog(runName) -> Promise<string>, onMarkMode(mode),
 *        nextHotspot() -> boolean (focus the next hotspot; false when there is none), hasHotspots() -> boolean,
 *        standPoints ([{id, en, sigma, label}]: one-tap "I'm standing at" points), standXrPoint() -> [x, y, z] | null}
 *
 * Layout: status pill (top left; tap = details sheet, hold = recalibrate), slot for the layers button (top
 * right), one floating primary button (bottom centre; tap = primary, hold = the other action), the
 * instruction card above it, the aim reticle, the tracking-lost card and the details sheet.
 */
export function createCalibUi(app, opts) {
  let pins = opts.pins || [];
  let hit = null, captured = null, mode = null, est = null, cal = null, tracking = 'ok';
  let compassSnoozeUntil = 0, remark = 0, freeN = 0;
  const steps = opts.steps?.length ? opts.steps : null;
  const stepNow = () => guidedStep(steps, (id) => !!cal?.landmarks.has(id));
  let shownStep = null; // step of the drawn guided banner ('done' after the last mark)

  // --- Status pill ---
  const dot = el('span', { className: 'pill-dot' });
  const pillVal = el('span', { className: 'calib-acc', textContent: opts.idleText ?? t('Calibrating') });
  const pillSrc = el('span', { className: 'calib-src' });
  const lock = el('span', { className: 'calib-lock', hidden: true }, icon('lock'));
  const pill = el('button', { type: 'button', className: 'pill calib-chip rough', 'aria-label': t('Calibration: tap for details, hold to recalibrate') },
    dot, el('span', { className: 'pill-text' }, pillVal, pillSrc), lock);
  const recalibrate = () => {
    cancelMark(); opts.onRecalibrate();
    toast(steps ? t('Calibration reset · mark spot 1 again') : t('Calibration reset · walk a few steps or mark points'));
  };
  pressable(pill, { onTap: () => toggleSheet(), onHold: recalibrate });
  const topRight = el('div', { className: 'xr-top-right' });
  const top = el('div', { className: 'xr-top' }, pill, topRight);

  // --- Reticle, instruction card, tracking lost, toast ---
  const cross = el('div', { className: 'calib-cross', hidden: true }, el('span', { className: 'cross-dot' }));
  const banner = el('div', { className: 'calib-banner glass', hidden: true });
  const lost = el('div', { className: 'calib-lost glass', hidden: true }, icon('warn', 'lost-ico'),
    el('strong', { textContent: t('Tracking lost') }), el('div', { textContent: t('Move slowly, point at the ground') }));
  const toastEl = el('div', { className: 'calib-toast glass', hidden: true, role: 'status' });

  // --- Primary floating action ---
  const fabIcon = el('span', { className: 'fab-ico' });
  const fabText = el('span', { className: 'fab-text' });
  const fabSub = el('span', { className: 'fab-sub' });
  const fab = el('button', { type: 'button', className: 'fab calib-mark' }, fabIcon, el('span', { className: 'fab-label' }, fabText, fabSub));
  const cancelBtn = el('button', { type: 'button', className: 'round-btn fab-cancel', hidden: true, 'aria-label': t('Cancel marking') }, icon('close'));
  cancelBtn.addEventListener('click', () => cancelMark());
  const fabRow = el('div', { className: 'fab-row' }, cancelBtn, fab);
  let fabKind = '';
  const calibrated = () => !!(est?.locked || est?.quality === 'precise');
  const canNext = () => !!opts.hasHotspots?.();
  const doNext = () => { if (!opts.nextHotspot?.()) toast(t('No hotspots to show')); };
  pressable(fab, {
    onTap: () => {
      if (mode === 'aim') return captureAim();
      if (fabKind === 'next') return doNext();
      startAim();
    },
    // Indoor test (steps): hold = start over, both spots (once one is marked). Otherwise no hold while aiming
    // (a long press on "Mark here" is a tap) or when it would do nothing (no hotspots).
    canHold: () => (steps ? markedSteps().length > 0 : !mode && (fabKind === 'next' || canNext())),
    onHold: () => {
      if (steps) return restartGuided();
      if (fabKind === 'next') startAim(); else doNext();
    },
  });
  function setFab(kind, iconName, text, sub, disabled = false) {
    if (fabKind !== kind) {
      fabKind = kind;
      fabIcon.replaceChildren(icon(iconName));
      fab.dataset.kind = kind;
    }
    setText(fabText, text);
    setText(fabSub, sub);
    if (fab.disabled !== disabled) fab.disabled = disabled;
  }
  function refreshFab() {
    setHidden(fabRow, mode === 'map' || !!opts.noMark);
    setHidden(cancelBtn, mode !== 'aim' || stepNow() >= 0);
    if (mode === 'aim') {
      const ok = !!hit && tracking === 'ok', i = stepNow();
      // Guided: never disabled once a spot is marked (a disabled button gets no hold); a tap without floor does nothing.
      if (i >= 0) setFab('capture', 'scope', 'Mark', i > 0 ? `${ok ? `spot ${i + 1} of ${steps.length}` : 'point at the floor'} · hold: start over`
        : ok ? `spot 1 of ${steps.length}` : 'point at the floor', !ok && i === 0);
      else setFab('capture', 'scope', t('Mark here'), ok ? t('cross is on the ground') : t('point at the ground'), !ok);
    } else if (steps) {
      // Guided flow done: tap = next hotspot (or redo the last mark), hold = start over with both spots.
      if (canNext()) setFab('next', 'next', t('Next hotspot'), t('hold: start over'));
      else setFab('mark', 'scope', t('Redo mark {n}', { n: steps.length }), t('hold: start over'));
    } else if (calibrated() && canNext()) setFab('next', 'next', t('Next hotspot'), t('hold · mark point'));
    else setFab('mark', 'scope', t('Mark point'), canNext() ? t('hold · next hotspot') : t('align with a known spot'));
  }

  // --- Details sheet ---
  const sheet = createSheet({ title: t('Calibration'), cls: 'calib-sheet' });
  const summary = el('div', { className: 'calib-summary' });
  const details = el('dl', { className: 'calib-details' });
  const lmList = el('ol', { className: 'calib-landmarks list' });
  const saveMsg = el('div', { className: 'save-msg', role: 'status' });
  const runInput = el('input', { type: 'text', value: opts.runName || '', maxLength: 16, className: 'calib-run', 'aria-label': t('Run name') });
  runInput.setAttribute('enterkeyhint', 'done');
  const saveBtn = btn(t('Save log'), async () => {
    saveBtn.disabled = true;
    saveMsg.textContent = t('Saving…');
    try { saveMsg.textContent = await opts.onSaveLog(runInput.value); haptic([8, 40, 8]); }
    catch (e) { saveMsg.textContent = t('Save failed: {msg}', { msg: e?.message || e }); }
    finally { saveBtn.disabled = false; }
  }, 'btn btn-primary calib-save');
  saveBtn.prepend(icon('save'));
  const markInSheet = btn(t('Mark point'), () => startAim(), 'btn');
  markInSheet.prepend(icon('scope'));
  markInSheet.hidden = !!opts.noMark || !!steps;
  const recalBtn = armedBtn(t('Recalibrate'), t('Tap again to reset'), recalibrate, 'btn btn-danger');
  const extra = el('div', { className: 'sheet-extra' });
  sheet.body.append(
    summary,
    section('', details),
    section(t('Landmarks'), lmList, el('div', { className: 'btn-row' }, markInSheet, recalBtn)),
    extra,
    section(t('Session log'),
      el('label', { className: 'field calib-run-row' }, el('span', { textContent: t('Run name') }), runInput),
      el('div', { className: 'btn-row' }, saveBtn, opts.noMark || steps ? null
        : armedBtn(t('Clear landmarks'), t('Tap again: also forgets saved ones'), () => { opts.onClearLandmarks(); renderSheet(); }, 'btn btn-quiet')),
      saveMsg));
  const toggleSheet = () => { sheet.toggle(); if (sheet.isOpen()) renderSheet(); };
  sheet.onChange((on) => { app.classList.toggle('sheet-open', on); if (on) renderSheet(); syncStand(); });

  // --- One tap "I'm standing at <known point>": a landmark at the floor under the phone, no aiming or map step.
  // Two of them far enough apart lock position and heading (calib.js lockSpanM). ---
  const standPts = opts.standPoints || [];
  let standPick = null; // chosen in the select, cleared after a tap
  const standBtn = btn('', () => standHere(), 'chip-btn chip-primary');
  const standSel = el('select', { 'aria-label': t('Point you are standing at') });
  for (const p of standPts) standSel.add(new Option(p.label, p.id));
  standSel.addEventListener('change', () => { standPick = standSel.value; syncStand(); });
  const standRow = el('div', { className: 'calib-stand', hidden: true }, standBtn, standPts.length > 1 ? standSel : '');
  const standNext = () => standPts.find((p) => p.id === standPick) ?? standPts.find((p) => !cal?.landmarks.has(p.id)) ?? standPts[0];
  function syncStand() {
    setHidden(standRow, !standPts.length || !!mode || sheet.isOpen());
    standBtn.classList.toggle('chip-primary', standPts.some((q) => !cal?.landmarks.has(q.id))); // quieter once all are marked
    const p = standNext();
    if (!p) return;
    setText(standBtn, t('I\'m standing at {name}', { name: p.label }));
    if (standSel.value !== p.id) standSel.value = p.id;
  }
  function standHere() {
    const p = standNext(), xr = opts.standXrPoint?.();
    if (!p) return;
    if (!xr || tracking !== 'ok') { toast(t('Tracking not ready, move the phone slowly and tap again')); return; }
    cancelMark();
    captured = xr;
    const warn = finish([...p.en], { ...p, sigma: Math.max(p.sigma ?? PIN_SIGMA_M, STAND_SIGMA_M) });
    standPick = null;
    const next = standPts.find((q) => q.id !== p.id && !cal?.landmarks.has(q.id));
    if (typeof warn !== 'string' && next) toast(t('{a} marked. Walk to {b} and tap again to lock the heading.', { a: p.label, b: next.label }), 6000);
    syncStand();
  }

  const ui = el('div', { className: 'calib-ui' }, cross, top, standRow, banner, lost, toastEl, fabRow, sheet.el);
  app.append(ui);

  firstRunHint(ui, `${opts.hintKey ?? 'hotspots.hint.v1'}${opts.noMark ? '.sandbox' : ''}`, [
    ...(opts.noMark ? [] : [['tap', t('Tap: main action')], ['hold', t('Hold: the other action (ring fills)')]]),
    ['pill', t('Status pill: tap for details, hold to recalibrate')],
  ]);

  let toastTimer = 0;
  function toast(text, ms = 3000) {
    toastEl.textContent = text; toastEl.hidden = false;
    toastEl.classList.remove('show'); void toastEl.offsetWidth; toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  function showBanner(kind, text, ...buttons) {
    banner.dataset.kind = kind;
    banner.replaceChildren(el('div', { className: 'calib-banner-text', textContent: text }),
      buttons.length ? el('div', { className: 'row' }, buttons) : '');
    banner.hidden = false;
  }
  const hideBanner = (kind) => { if (!kind || banner.dataset.kind === kind) { banner.hidden = true; banner.dataset.kind = ''; } };

  // --- Mark point flow: aim the cross at the ground -> capture -> pick the spot on the map / a known point ---
  const setMode = (m) => {
    mode = m;
    app.classList.toggle('marking', !!m);
    app.classList.toggle('aiming', m === 'aim');
    cross.hidden = m !== 'aim';
    opts.onMarkMode?.(m);
    refreshFab();
    syncStand();
  };
  const AIM_TEXT = t('Put the cross on a spot you can also find on the map: a corner, post or manhole.');
  const NO_FLOOR_TEXT = t('Point at the ground until the ring turns green.');

  function startAim() {
    if (steps) { redoLast(); return; }
    sheet.close();
    setMode('aim');
    showBanner('mark', AIM_TEXT);
    syncAim();
  }
  function syncAim() {
    const ok = !!hit && tracking === 'ok';
    if (stepNow() >= 0) {
      const sub = banner.querySelector('.calib-step-sub');
      if (sub) setHidden(sub, ok);
    } else {
      const text = banner.querySelector('.calib-banner-text');
      if (text) text.textContent = ok ? AIM_TEXT : NO_FLOOR_TEXT;
    }
    cross.classList.toggle('ok', ok);
    refreshFab();
  }
  function captureAim() {
    if (!hit || tracking !== 'ok') return;
    captured = [...hit.p];
    haptic([10, 30, 10]);
    const i = stepNow();
    if (i >= 0) { finish(steps[i].en, steps[i]); return; }
    startMap();
  }

  // --- Guided marking (opts.steps, the indoor test): aim mode stays on until every step is marked ---
  const markedSteps = () => (steps || []).filter((s) => cal?.landmarks.has(s.id));
  function redoLast() {
    const last = markedSteps().pop();
    if (!last) return;
    sheet.close();
    opts.onRemoveLandmark(last.id); // -> update() -> syncGuided(): back to that step
  }
  function restartGuided() {
    const marked = markedSteps();
    if (!marked.length) return;
    sheet.close();
    hideBanner('done');
    for (const s of marked.reverse()) opts.onRemoveLandmark(s.id); // -> syncGuided(): back to step 1
    toast(t('Starting over · mark spot 1'));
  }
  function syncGuided() {
    if (!steps) return;
    const i = stepNow();
    if (i < 0) {
      if (mode === 'aim') setMode(null);
      if (shownStep !== null && shownStep !== 'done') {
        // The last spot was just marked: done banner (the normal HUD comes back when it closes).
        showBanner('done', t('Done. The data is placed. Hold the bottom button to start over.'),
          btn(t('Redo mark {n}', { n: steps.length }), redoLast, 'chip-btn'), btn(t('OK'), () => hideBanner('done'), 'chip-btn chip-primary'));
        haptic([12, 50, 20, 50, 20]);
      }
      shownStep = 'done';
      return;
    }
    if (mode !== 'aim') setMode('aim');
    if (shownStep === i && banner.dataset.kind === 'step' && !banner.hidden) return;
    shownStep = i;
    hideBanner('done');
    banner.dataset.kind = 'step';
    banner.replaceChildren(
      el('div', { className: 'calib-step', textContent: t('Step {i} of {n}', { i: i + 1, n: steps.length }) }),
      el('div', { className: 'calib-banner-text', textContent: steps[i].text }),
      el('div', { className: 'calib-step-sub', textContent: NO_FLOOR_TEXT, hidden: !!hit && tracking === 'ok' }),
      i > 0 ? el('div', { className: 'row' }, btn(t('Undo mark {n}', { n: i }), redoLast, 'chip-btn')) : '');
    banner.hidden = false;
    refreshFab();
  }

  function startMap() {
    const m = opts.getMini(), mini = m?.pickMode ? m : null;
    if (!mini && !pins.length) { toast(t('The map is not available, cannot mark points')); cancelMark(); return; }
    setMode('map');
    const pinBtns = nearestPins(pins, opts.userEn?.() ?? null).map((p) => {
      const b = btn(p.label || String(p.id), () => finish(p.en, p), 'chip-btn calib-pin');
      b.prepend(icon('pin'));
      return b;
    });
    // Without the map (no Cesium / tiles, e.g. indoors offline) the known points still work.
    const zoomBtns = mini ? [
      el('button', { type: 'button', className: 'round-btn calib-zoom', 'aria-label': t('Zoom in'), onclick: () => mini.zoomPick(0.6) }, icon('plus')),
      el('button', { type: 'button', className: 'round-btn calib-zoom', 'aria-label': t('Zoom out'), onclick: () => mini.zoomPick(1.6) }, icon('minus')),
    ] : [];
    const cancel = btn(t('Cancel'), cancelMark, 'chip-btn chip-cancel');
    showBanner('mark', t(!mini ? 'Pick the known point' : pins.length ? 'Hold the same spot on the map, or pick a known point' : 'Hold the same spot on the map'),
      ...pinBtns, el('span', { className: 'row-gap' }), ...zoomBtns, cancel);
    mini?.pickMode((ll) => finish(opts.toEn(ll), null));
  }

  function finish(en, pin) {
    pin ??= snapToPin(en, pins, PIN_SNAP_M);
    const lm = pin
      ? { id: pin.id, en: [...pin.en], sigma: pin.sigma ?? PIN_SIGMA_M, label: pin.label || String(pin.id) }
      : { id: `tap${Date.now().toString(36)}`, en, sigma: TAP_SIGMA_M, label: t('Point {n}', { n: ++freeN }) };
    const warn = opts.onLandmark({ ...lm, xrPoint: captured }); // a string: a warning instead of the toast
    haptic(typeof warn === 'string' ? [40, 60, 40] : [12, 50, 20]);
    captured = null;
    if (steps && pin && steps.some((s) => s.id === pin.id)) {
      if (typeof warn === 'string') toast(warn, 8000);
      else if (stepNow() >= 0) toast(t('Spot {n} marked', { n: steps.findIndex((s) => s.id === pin.id) + 1 }));
      syncGuided();
      return;
    }
    toast(typeof warn === 'string' ? warn : t('Point “{label}” added', { label: lm.label }), typeof warn === 'string' ? 8000 : 3000);
    cancelMark();
    return warn;
  }

  function cancelMark() {
    if (mode === 'map') opts.getMini()?.pickMode(null);
    captured = null;
    setMode(null);
    hideBanner('mark');
    refreshPrompts();
    syncGuided();
  }

  // --- Prompts (compass check, re-mark after a frame reset) ---
  function refreshPrompts() {
    if (mode || steps) return; // guided: the step banner says what to mark; no compass indoors
    if (remark) {
      showBanner('remark', tn(remark, 'Tracking was reset: {n} point must be marked again.', 'Tracking was reset: {n} points must be marked again.'),
        btn(t('Mark now'), () => { remark = 0; startAim(); }, 'chip-btn chip-primary'), btn(t('Later'), () => { remark = 0; hideBanner('remark'); }, 'chip-btn'));
      return;
    }
    if (compassNeedsCheck(est) && performance.now() > compassSnoozeUntil) {
      if (banner.dataset.kind !== 'compass') {
        showBanner('compass', est.compassIgnored
          ? t('The compass disagrees with where you walked and is ignored. Wave the phone in a figure 8 away from metal, or mark points.')
          : t('The compass is unsteady. Wave the phone in a figure 8, away from cars and metal.'),
        el('span', { className: 'calib-fig8', textContent: '∞', 'aria-hidden': 'true' }),
        btn(t('OK'), () => { compassSnoozeUntil = performance.now() + COMPASS_SNOOZE_MS; hideBanner('compass'); }, 'chip-btn chip-primary'));
      }
    } else hideBanner('compass');
  }

  // --- Sheet content ---
  const row = (k, v) => [el('dt', { textContent: k }), el('dd', { textContent: v })];
  let listKey = '', sumKey = '';
  function renderSheet(force = true) {
    if (!sheet.isOpen()) return;
    const e = est;
    const sum = [`sum-val q-${e?.quality ?? 'none'}`, e ? `± ${fmtM(e.sigmaPosM)} m` : (opts.idleText ?? t('Calibrating')), e
      ? `${t(QUALITY_TEXT[e.quality] ?? e.quality)} · ± ${fmtDeg(e.sigmaThetaDeg)}° · ${t(SOURCE_TEXT[e.source] ?? e.source)}${e.locked ? ` · ${t('locked by landmarks')}` : ''}`
      : t('No estimate yet: waiting for compass and GPS')];
    const rows = e ? [
      [t('Accuracy'), `${fmtAccuracy(e)} (${t(e.quality)})`],
      [t('Source'), `${t(e.source)}${e.locked ? `, ${t('locked by landmarks')}` : ''}`],
      [t('Fit'), t('GPS pairs {g}, landmarks {l}, RMS {r} m', { g: e.nGps, l: e.nLandmarks, r: fmtM(e.rms) })],
      [t('Compass'), e.compass ? `${t('{n} samples, spread {s}°', { n: e.compass.n, s: fmtDeg(e.compass.spreadDeg) })}${e.compassIgnored ? ` ${t('(ignored)')}` : ''}` : t('no data')],
      ...(e.skyline ? [[t('Skyline'), `${t('locked by skyline ± {s}°', { s: fmtDeg(e.skyline.sigmaDeg) })}${e.skyline.ignored ? `, ${t('ignored, {d}° off the fit', { d: fmtDeg(Math.abs(e.skyline.conflictDeg)) })}` : ''}`]] : []),
      ...(e.monitor?.offsetM != null ? [[t('GPS vs lock'), `${fmtM(e.monitor.offsetM)} m${e.monitor.suspicious ? `, ${t('suspicious, re-mark?')}` : ''}`]] : []),
    ] : [];
    // Summary and details rebuilt only when their text changed (update() calls this at the estimate rate).
    const sk = JSON.stringify([sum, rows]);
    if (force || sk !== sumKey) {
      sumKey = sk;
      summary.replaceChildren(el('div', { className: sum[0] }, sum[1]), el('div', { className: 'sum-sub' }, sum[2]));
      details.replaceChildren(...rows.flatMap(([k, v]) => row(k, v)));
    }
    const lms = cal ? [...cal.landmarks] : [];
    const res = e && lms.length ? residuals(e.T, lms.map(([, l]) => l)) : [];
    // Rebuilt only on change, so a periodic update cannot swallow a tap on "Remove".
    const key = lms.map(([id], i) => `${id}:${res[i] ? Math.hypot(res[i][0], res[i][1]).toFixed(1) : ''}`).join('|');
    if (!force && key === listKey) return;
    listKey = key;
    lmList.replaceChildren(...(lms.length ? lms.map(([id, l], i) => {
      const r = res[i] ? Math.hypot(res[i][0], res[i][1]) : null;
      const rm = el('button', { type: 'button', className: 'icon-btn', 'aria-label': t('Remove {name}', { name: l.label || id }), onclick: () => { opts.onRemoveLandmark(id); renderSheet(); } }, icon('trash'));
      return el('li', {},
        el('span', { className: 'li-main', textContent: `${l.label || id}` }),
        el('small', { className: r != null && r > 0.5 ? 'bad' : '', textContent: r != null ? t('off by {d} m', { d: fmtM(r) }) : '' }),
        rm);
    }) : [el('li', { className: 'empty', textContent: steps ? t('None yet. Follow the steps.') : t('None yet. Tap “Mark point”.') })]));
  }

  refreshFab();
  syncGuided();
  syncStand();
  return {
    update(e, c) {
      est = e; cal = c;
      // DOM writes only on change (called at the estimate rate).
      const q = e?.quality ?? 'rough';
      if (!pill.classList.contains(q)) { pill.classList.remove('rough', 'good', 'precise'); pill.classList.add(q); }
      pill.classList.toggle('waiting', !e);
      setText(pillVal, e ? `± ${fmtM(e.sigmaPosM)} m` : opts.idleText ?? t('Calibrating'));
      setText(pillSrc, e ? `${t(SOURCE_TEXT[e.source] ?? e.source)}${c?.held ? ` · ${t('held')}` : ''}${e.monitor?.suspicious ? ` · ${t('GPS disagrees')}` : ''}` : '');
      setHidden(lock, !(e?.locked || c?.held));
      refreshPrompts();
      syncGuided();
      refreshFab();
      syncStand();
      renderSheet(false);
    },
    setTracking(state) {
      tracking = state;
      setHidden(lost, state === 'ok');
      app.classList.toggle('lost', state !== 'ok');
      if (mode === 'aim') syncAim();
    },
    setHit(h) {
      const had = !!hit;
      hit = h;
      if (mode === 'aim' && had !== !!h) syncAim();
    },
    setPins(p) { pins = p; },
    promptRemark(n) {
      if (steps) { toast(t('Tracking was reset. Mark the spots again')); shownStep = null; syncGuided(); return; }
      remark = n; if (mode) cancelMark(); else refreshPrompts();
    },
    markMode: () => mode,
    toast,
    /** Adds a section to the details sheet (above the session log). */
    addSection(node) { extra.append(node); },
    topRight,
    sheet,
    refreshFab,
  };
}
