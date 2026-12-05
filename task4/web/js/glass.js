// Shared chrome for the AR UI (calib-ui.js, xr-hud.js, minimap.js): inline SF-Symbols-like icons,
// tap / long-press with a progress ring, a draggable bottom sheet, a popover, idle dimming and haptics.
// Plain DOM, no dependencies.

export const HOLD_MS = 450;
const MOVE_TOL_PX = 10;

export const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.includes('-')) e.setAttribute(k, v); else e[k] = v; // aria-*, data-* as attributes
  }
  e.append(...kids.flat().filter((k) => k != null && k !== false));
  return e;
};

/** Short vibration where the platform supports it (Android Chrome). */
export function haptic(pattern = 12) {
  try { navigator.vibrate?.(pattern); } catch { /* not allowed */ }
}

const P = {
  layers: '<path d="M12 3 2.5 8 12 13l9.5-5z"/><path d="m2.5 12 9.5 5 9.5-5"/><path d="m2.5 16 9.5 5 9.5-5"/>',
  scope: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><path d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4"/>',
  next: '<path d="M12 3.5 19.5 20 12 15.8 4.5 20z" fill="currentColor" stroke-linejoin="round"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  home: '<path d="M3.5 11.5 12 4l8.5 7.5"/><path d="M6 9.8V20h4.5v-5.5h3V20H18V9.8"/>',
  map: '<path d="m3 6 6-2.5 6 2.5 6-2.5v14.5L15 20l-6-2.5L3 20z"/><path d="M9 3.5v14M15 6v14"/>',
  pin: '<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  reset: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 3.5v5h5"/>',
  shovel: '<path d="m14 10 6.5-6.5M18 2l4 4"/><path d="M14.5 9.5 9.8 4.8 3.6 11a3.4 3.4 0 0 0 0 4.8l4.6 4.6a3.4 3.4 0 0 0 4.8 0l6.2-6.2z" fill="currentColor" fill-opacity=".18"/>',
  warn: '<path d="M12 3.5 2 20.5h20z" stroke-linejoin="round"/><path d="M12 10v4.5"/><circle cx="12" cy="17.4" r=".9" fill="currentColor" stroke="none"/>',
  save: '<path d="M12 3.5v11M7.5 10l4.5 4.5 4.5-4.5"/><path d="M4 16v3.5h16V16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  trash: '<path d="M4.5 7h15M10 3.5h4M6.5 7l1 13h9l1-13"/>',
  hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12m0-1.5v-6a1.5 1.5 0 0 1 3 0V12m0-5a1.5 1.5 0 0 1 3 0v7.5A6.5 6.5 0 0 1 10.5 21 6 6 0 0 1 5 17.5l-1.7-3.3a1.4 1.4 0 0 1 2.4-1.5L8 15"/>',
};
/** Inline stroke icon (24 x 24 grid). */
export function icon(name, cls = '') {
  const s = document.createElementNS?.('http://www.w3.org/2000/svg', 'svg') ?? document.createElement('svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', `ico ${cls}`.trim());
  s.innerHTML = P[name] ?? '';
  return s;
}

/**
 * Tap and long-press on one element. A ring (.hold-ring, CSS var --hold 0..1) fills while pressing.
 * onTap(e) fires on a short press, onHold(e) after `ms`; movement beyond 10 px cancels both. canHold() is
 * checked per press: when false there is no ring or hold and a long press still counts as a tap.
 * Keyboard: Enter/Space = tap, Shift+Enter = hold. Returns a disposer.
 */
export function pressable(target, { onTap, onHold, ms = HOLD_MS, ring = true, canHold = () => true } = {}) {
  let down = null, timer = 0;
  const ringEl = ring && onHold ? el('span', { className: 'hold-ring' }) : null;
  if (ringEl) { target.classList.add('has-ring'); target.append(ringEl); target.style.setProperty('--hold-ms', `${ms}ms`); }
  const stop = () => { clearTimeout(timer); target.classList.remove('pressing'); down = null; };
  // The hold is timed with setTimeout and the ring is a CSS transition: window rAF may not fire in an XR session.
  const fireHold = () => { if (!down) return; const e = down.e; stop(); haptic(18); target.classList.add('held'); setTimeout(() => target.classList.remove('held'), 260); onHold(e); };
  const onDown = (e) => {
    if (e.button > 0 || target.disabled) return;
    const armed = !!onHold && canHold();
    down = { x: e.clientX, y: e.clientY, t: performance.now(), e, id: e.pointerId, armed };
    target.classList.add('pressing');
    target.classList.toggle('armed', armed);
    if (armed) timer = setTimeout(fireHold, ms);
  };
  const onMove = (e) => { if (down && e.pointerId === down.id && Math.hypot(e.clientX - down.x, e.clientY - down.y) > MOVE_TOL_PX) stop(); };
  const onUp = (e) => {
    if (!down || e.pointerId !== down.id) return;
    const short = !down.armed || performance.now() - down.t < ms; // no hold possible: a long press is a tap
    stop();
    if (short) { haptic(6); onTap?.(e); }
  };
  const onKey = (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    if (e.shiftKey && onHold) onHold(e); else onTap?.(e);
  };
  const ctx = (e) => e.preventDefault(); // no long-press context menu / text selection callout
  target.addEventListener('pointerdown', onDown);
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onUp);
  target.addEventListener('pointercancel', stop);
  target.addEventListener('pointerleave', stop);
  target.addEventListener('keydown', onKey);
  target.addEventListener('contextmenu', ctx);
  return () => {
    stop();
    for (const [t, f] of [['pointerdown', onDown], ['pointermove', onMove], ['pointerup', onUp], ['pointercancel', stop],
      ['pointerleave', stop], ['keydown', onKey], ['contextmenu', ctx]]) target.removeEventListener(t, f);
    ringEl?.remove();
  };
}

/** Glass button with an optional icon; tap/hold handlers through pressable(). */
export function glassBtn({ text = '', iconName = null, cls = '', label = null, onTap, onHold }) {
  const b = el('button', { type: 'button', className: `g-btn ${cls}`.trim() });
  if (iconName) b.append(icon(iconName));
  if (text) b.append(el('span', { className: 'g-btn-text', textContent: text }));
  if (label) b.setAttribute('aria-label', label);
  pressable(b, { onTap, onHold });
  return b;
}

/**
 * Bottom sheet with a drag handle: drag (or swipe) down to close, tap the handle to toggle.
 * Returns {el, body, open(), close(), toggle(), isOpen(), onChange(fn)}.
 */
export function createSheet({ title = '', cls = '' } = {}) {
  const handle = el('button', { type: 'button', className: 'sheet-handle', 'aria-label': 'Close' });
  const head = el('div', { className: 'sheet-head' }, el('h2', { textContent: title }));
  const body = el('div', { className: 'sheet-body' });
  const sheet = el('section', { className: `sheet ${cls}`.trim(), hidden: true }, handle, head, body);
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-label', title);
  const listeners = [];
  let open = false;
  const set = (on) => {
    if (on === open) return;
    open = on;
    sheet.style.transform = '';
    if (on) { sheet.hidden = false; void sheet.offsetHeight; sheet.classList.add('open'); } // reflow, not rAF (XR)
    else {
      sheet.classList.remove('open');
      setTimeout(() => { if (!open) sheet.hidden = true; }, 320);
    }
    for (const f of listeners) f(on);
  };
  // Drag down from the handle or the header (or the body when it is scrolled to the top).
  let drag = null;
  const startDrag = (e) => {
    if (e.target.closest?.('button:not(.sheet-handle), input, select, a, label')) return;
    if (e.currentTarget === body && body.scrollTop > 0) return;
    drag = { y: e.clientY, t: performance.now(), dy: 0, id: e.pointerId, src: e.currentTarget };
  };
  const moveDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.dy = Math.max(0, e.clientY - drag.y);
    if (drag.dy > 6) { sheet.classList.add('dragging'); sheet.style.transform = `translateY(${drag.dy}px)`; drag.src.setPointerCapture?.(e.pointerId); }
  };
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const v = drag.dy / Math.max(1, performance.now() - drag.t);
    const { dy, src } = drag;
    drag = null;
    sheet.classList.remove('dragging');
    if (dy > 90 || (dy > 24 && v > 0.5)) set(false);
    else { sheet.style.transform = ''; if (dy < 6 && src === handle) set(false); }
  };
  for (const s of [handle, head, body]) {
    s.addEventListener('pointerdown', startDrag);
    s.addEventListener('pointermove', moveDrag);
    s.addEventListener('pointerup', endDrag);
    s.addEventListener('pointercancel', endDrag);
  }
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') set(false); });
  return {
    el: sheet, body, head,
    open: () => set(true), close: () => set(false), toggle: () => set(!open), isOpen: () => open,
    onChange: (f) => listeners.push(f),
  };
}

/** Section inside a sheet: small uppercase caption + content. */
export const section = (caption, ...kids) => el('div', { className: 'sheet-sec' },
  caption ? el('div', { className: 'sheet-cap', textContent: caption }) : null, ...kids);

/** Popover anchored by CSS; closes on outside tap. Returns {el, open(), close(), toggle(), isOpen()}. */
export function createPopover(anchor, content, cls = '') {
  const pop = el('div', { className: `popover ${cls}`.trim(), hidden: true }, content);
  pop.setAttribute('role', 'dialog');
  let open = false;
  const set = (on) => {
    open = on;
    anchor.classList.toggle('on', on);
    anchor.setAttribute('aria-expanded', String(on));
    if (on) { pop.hidden = false; void pop.offsetHeight; pop.classList.add('open'); } // reflow, not rAF (XR)
    else { pop.classList.remove('open'); setTimeout(() => { if (!open) pop.hidden = true; }, 240); }
  };
  const outside = (e) => {
    if (open && !pop.contains(e.target) && !anchor.contains(e.target)) set(false);
  };
  document.addEventListener?.('pointerdown', outside, true);
  return {
    el: pop, open: () => set(true), close: () => set(false), toggle: () => set(!open), isOpen: () => open,
    destroy: () => document.removeEventListener?.('pointerdown', outside, true),
  };
}

/** iOS-style switch row: label + checkbox styled as a switch. */
export function switchRow(text, checked, onChange, { sub = '', swatch = null } = {}) {
  const cb = el('input', { type: 'checkbox', className: 'switch', checked: !!checked });
  cb.setAttribute('role', 'switch');
  cb.addEventListener('change', () => { haptic(6); onChange(cb.checked); });
  const lbl = el('label', { className: 'switch-row' },
    swatch ? el('span', { className: 'swatch', style: `background:${swatch}` }) : null,
    el('span', { className: 'switch-text' }, text, sub ? el('small', { textContent: sub }) : null), cb);
  return { el: lbl, input: cb };
}

/**
 * Adds .idle to `root` after `ms` without any pointer/key input; input removes it at once.
 * hold(): keep awake while something important shows. Returns {wake(), dispose()}.
 */
export function idleDimmer(root, ms = 4500) {
  let timer = 0;
  const wake = () => {
    root.classList.remove('idle');
    clearTimeout(timer);
    timer = setTimeout(() => { if (!root.classList.contains('marking') && !root.querySelector('.sheet.open, .popover.open')) root.classList.add('idle'); else wake(); }, ms);
  };
  const evs = ['pointerdown', 'keydown', 'wheel'];
  for (const t of evs) root.addEventListener(t, wake, { capture: true, passive: true });
  wake();
  return { wake, dispose() { clearTimeout(timer); for (const t of evs) root.removeEventListener(t, wake, { capture: true }); } };
}

/** First-run gesture hint: shown once per browser (localStorage key), fades after ms. */
export function firstRunHint(parent, key, rows, ms = 6000) {
  try { if (globalThis.localStorage?.getItem(key)) return null; globalThis.localStorage?.setItem(key, '1'); } catch { /* storage off */ }
  const h = el('div', { className: 'hint' }, rows.map(([g, t]) => el('div', { className: 'hint-row' },
    el('span', { className: `hint-g ${g}` }), el('span', { textContent: t }))));
  h.setAttribute('role', 'note');
  parent.append(h);
  const dismiss = () => { h.classList.add('gone'); setTimeout(() => h.remove(), 400); };
  setTimeout(dismiss, ms);
  h.addEventListener('pointerdown', dismiss);
  return h;
}
