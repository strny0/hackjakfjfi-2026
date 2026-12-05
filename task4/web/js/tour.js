// The first-launch tour: an offer ("Take a 1 minute tour?" Start / Skip), then one card per step that
// highlights the real element. Back / Next / Skip, step counter, Done. Esc skips, arrows step, Tab stays inside.
import { TOUR_STEPS, SKIP_NOTE, DONE_NOTE, tourStep, findTarget, tourDecision, markTourSeen } from './tour-core.js';
import { t } from './i18n/i18n.js';

export function createTour({ steps = TOUR_STEPS, doc = document } = {}) {
  let st = { i: 0, open: false }, target = null, prevFocus = null, mode = 'steps';
  const mk = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const shade = mk('div', 'tour-shade'), ring = mk('div', 'tour-ring');
  const card = mk('div', 'tour-card');
  card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-labelledby', 'tour-title'); card.tabIndex = -1;
  const title = mk('h2', 'tour-title'); title.id = 'tour-title';
  const body = mk('p', 'tour-text'); body.id = 'tour-text'; body.setAttribute('aria-live', 'polite');
  card.setAttribute('aria-describedby', 'tour-text');
  const count = mk('span', 'tour-count');
  const btn = (label, cls, fn) => { const b = mk('button', 'tour-btn-x ' + cls, label); b.type = 'button'; b.addEventListener('click', fn); return b; };
  const skip = btn(t('Skip'), 'quiet', () => finish('skip'));
  const back = btn(t('Back'), '', () => go('back'));
  const next = btn(t('Next'), 'primary', () => go('next'));
  const row = mk('div', 'tour-row'); row.append(count, skip, back, next);
  card.append(title, body, row);
  const note = mk('div', 'tour-note'); note.setAttribute('role', 'status');
  let noteTimer = 0;
  function say(t) { if (!note.isConnected) doc.body.append(note); note.textContent = t; note.classList.add('on'); clearTimeout(noteTimer); noteTimer = setTimeout(() => note.classList.remove('on'), 6000); }

  function place() {
    if (!st.open) return;
    const vw = doc.documentElement.clientWidth, vh = doc.documentElement.clientHeight;
    const r = mode === 'steps' && target ? target.getBoundingClientRect() : null;
    ring.hidden = !r;
    shade.classList.toggle('dim', !r);
    if (r) Object.assign(ring.style, { left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 12}px` });
    const cw = card.offsetWidth, ch = card.offsetHeight, g = 14, m = 8;
    let x = (vw - cw) / 2, y = (vh - ch) / 2;
    if (r) {
      if (r.bottom + g + ch <= vh - m) { x = r.left; y = r.bottom + g + 6; }
      else if (r.top - g - ch >= m) { x = r.left; y = r.top - g - ch - 6; }
      else if (r.right + g + cw <= vw - m) { x = r.right + g; y = r.top; }
      else y = (r.top + r.height / 2) > vh / 2 ? m : vh - ch - m; // no room: the half away from the target
    }
    card.style.left = `${Math.max(m, Math.min(vw - cw - m, x))}px`;
    card.style.top = `${Math.max(m, Math.min(vh - ch - m, y))}px`;
  }
  const settle = () => { place(); requestAnimationFrame(place); };

  function showOffer() {
    mode = 'offer'; target = null;
    title.textContent = t('Take a 1 minute tour?');
    body.textContent = t('A few taps show how to upload a zone, see the map, view it in AR and share it. You can skip it and replay it later with the Tour button.');
    count.textContent = ''; back.hidden = true;
    skip.textContent = t('Skip'); next.textContent = t('Start');
    settle(); next.focus();
  }
  function show() {
    mode = 'steps';
    const s = steps[st.i];
    target = s.target ? findTarget(s.target, doc) : null;
    if (target) {
      const r0 = target.getBoundingClientRect(), vh = doc.documentElement.clientHeight;
      if (r0.top < 8 || r0.bottom > vh - 8) target.scrollIntoView?.({ block: r0.height > vh / 2 ? 'start' : 'center' });
    }
    title.textContent = t(s.title); body.textContent = t(s.text);
    count.textContent = t('Step {i} of {n}', { i: st.i + 1, n: steps.length });
    back.hidden = false; back.disabled = st.i === 0;
    skip.textContent = t('Skip'); skip.hidden = st.i === steps.length - 1;
    next.textContent = t(st.i === steps.length - 1 ? 'Done' : 'Next');
    settle(); next.focus();
  }
  function go(action) {
    if (mode === 'offer') { st = { i: 0, open: true }; show(); return; }
    const was = st.i;
    st = tourStep(st, action, steps.length);
    if (st.open) show(); else close(was === steps.length - 1 ? DONE_NOTE : SKIP_NOTE);
  }
  function finish(kind) { close(kind === 'skip' ? SKIP_NOTE : DONE_NOTE); }
  const onKey = (e) => {
    if (!st.open) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish('skip'); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go('next'); }
    else if (e.key === 'ArrowLeft' && mode === 'steps') { e.preventDefault(); go('back'); }
    else if (e.key === 'Tab') {
      const f = [...card.querySelectorAll('button')].filter((b) => !b.hidden && !b.disabled);
      if (!f.length) return;
      const i = f.indexOf(doc.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && (i === -1 || i === f.length - 1)) { e.preventDefault(); f[0].focus(); }
    }
  };
  function close(msg) {
    st = { i: 0, open: false };
    shade.remove(); ring.remove(); card.remove();
    removeEventListener('resize', settle); removeEventListener('scroll', place, true);
    doc.removeEventListener('keydown', onKey, true);
    markTourSeen();
    prevFocus?.focus?.();
    if (msg) say(t(msg));
  }
  function open(first) {
    if (st.open) return;
    prevFocus = doc.activeElement;
    doc.body.append(shade, ring, card);
    addEventListener('resize', settle); addEventListener('scroll', place, true);
    doc.addEventListener('keydown', onKey, true);
    st = { i: 0, open: true };
    if (first === 'offer') showOffer(); else show();
  }
  return { offer: () => open('offer'), start: () => open('steps'), stop: () => st.open && finish('skip'), isOpen: () => st.open };
}

/** Wire the start page: the Tour button, ?tour=1, the first-visit offer. */
export function initTour(doc = document) {
  const tour = createTour({ doc });
  doc.getElementById('tour-btn')?.addEventListener('click', () => tour.start());
  const d = tourDecision(location.search);
  if (d === 'start') tour.start();
  // after the cards have laid out; not if the page already left the start screen
  else if (d === 'offer') setTimeout(() => { if (!doc.getElementById('start')?.hidden) tour.offer(); }, 400);
  return tour;
}
