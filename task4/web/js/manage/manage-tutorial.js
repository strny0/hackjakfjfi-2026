// Site management tutorial (manage.html "? Tutorial"): a few steps, each highlighting a part of the page (the first
// visible element of its selector list; none: the card stands alone in the middle) with Back / Next / Skip.
// Offered once on the first visit (localStorage). Only i18n.js; the step logic is DOM-free (node tests).
import { t } from '../i18n/i18n.js';

export const TUTORIAL_KEY = 'hotspots.manage.tutorialSeen';

export const TUTORIAL_STEPS = [
  { id: 'site', target: '[data-tut="sites"]', title: t('1 · Pick a site'),
    text: t('A site is one dataset\'s results and where they are shown. The NTK site is always there; sites you upload appear below it. Click a site to centre the map on it.') },
  { id: 'view', target: '[data-tut="site-view"], [data-tut="sites"]', title: t('2 · View a site, then walk it in 3D'),
    text: t('“Detailed view” opens the site in the simulator (a new tab): the hotspots and dose map as the phones show them. “View Photoscan” flies to the site’s photo scan and lets you walk it (greyed out at a site without one); its Back link returns here. Both work once the site is processed.') },
  { id: 'session', target: '[data-tut="sessions"]', title: t('3 · Open a session'),
    text: t('A session is a plan on the site: spots to dig, readings, the hotspot order. Click one to open it, or start a new one with “+ New session”. The site view row is the plain site without a plan.') },
  { id: 'spots', target: '[data-tut="modebar"], [data-tut="import"], [data-tut="new-session"]', title: t('4 · Add spots and readings'),
    text: t('In an open session, “Add spot” / “Add reading” at the top of the map place items with a click. “Import readings…” takes measured dose rates as CSV, GeoJSON, KML / KMZ points or a GeoTIFF; you can also drop the file on the map.') },
  { id: 'share', target: '[data-tut="share"], [data-tut="sessions"]', title: t('5 · Share the field link'),
    text: t('“Share…” in a session gives the crew link (QR code for the phones) and the manager link. Phones opening it get the session\'s plan in AR and follow your edits live.') },
  { id: 'new-site', target: '[data-tut="new-site"]', title: t('6 · Create a new site'),
    text: t('“+ New site” uploads survey data (Dataset.zip, or the GeoTIFF in Sv/h and / or the spectra CSV: the server runs the hotspot pipeline) or finished results (GeoJSON, KML / KMZ, GeoTIFF: shown as they are), and places the site on the map. When it is done, open it in AR or plan a session on it.') },
];

/** Step state: {i, open}. action: 'start' | 'next' | 'back' | 'skip' | 'done'. Next on the last step closes. */
export function tutorialStep(state, action, n = TUTORIAL_STEPS.length) {
  const s = state || { i: 0, open: false };
  if (action === 'start') return { i: 0, open: true };
  if (!s.open) return s;
  if (action === 'next') return s.i + 1 >= n ? { i: s.i, open: false } : { i: s.i + 1, open: true };
  if (action === 'back') return { i: Math.max(0, s.i - 1), open: true };
  if (action === 'skip' || action === 'done') return { i: s.i, open: false };
  return s;
}

/** Offer the tour on this visit? (not seen yet; storage off: no). */
export function shouldOfferTutorial(storage = globalThis.localStorage) {
  try { return !storage.getItem(TUTORIAL_KEY); } catch { return false; }
}
export function markTutorialSeen(storage = globalThis.localStorage) {
  try { storage.setItem(TUTORIAL_KEY, String(Date.now())); } catch { /* storage off */ }
}

/** First visible element of a selector list ('a, b': a first), or null. */
export function findTarget(selector, doc = globalThis.document) {
  for (const sel of String(selector || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    for (const e of doc.querySelectorAll(sel)) {
      const r = e.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && !e.closest('[hidden]')) return e;
    }
  }
  return null;
}

/** The tour overlay. onStep(step, index) runs before each step is shown (e.g. to open the panel it points at). */
export function createTutorial({ steps = TUTORIAL_STEPS, onStep = () => {}, doc = document } = {}) {
  let st = { i: 0, open: false }, target = null;
  const mk = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const ring = mk('div', 'tut-ring');
  const card = mk('div', 'tut-card glass');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-live', 'polite');
  const title = mk('h3', 'tut-title'), text = mk('p', 'tut-text'), count = mk('span', 'tut-count muted');
  const btn = (label, cls, action) => { const b = mk('button', cls, label); b.type = 'button'; b.addEventListener('click', () => go(action)); return b; };
  const skip = btn(t('Skip'), 'btn btn-s btn-quiet', 'skip'), back = btn(t('Back'), 'btn btn-s', 'back'), next = btn(t('Next'), 'btn btn-s btn-primary', 'next');
  const row = mk('div', 'tut-row');
  row.append(count, skip, back, next);
  const tour = mk('a', 'tut-tour', t('App tour')); tour.href = './?tour=1'; tour.title = t('Replay the guided tour of the whole app'); tour.style.cssText = 'font-size:12.5px;color:var(--accent);align-self:flex-start;padding:6px 0';
  card.append(title, text, row, tour);

  function place() {
    if (!st.open) return;
    const r = target?.getBoundingClientRect();
    const vw = doc.documentElement.clientWidth, vh = doc.documentElement.clientHeight;
    ring.hidden = !r;
    if (r) Object.assign(ring.style, { left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 12}px` });
    const cw = card.offsetWidth || 340, ch = card.offsetHeight || 180;
    let x = (vw - cw) / 2, y = (vh - ch) / 2;
    if (r) {
      if (r.right + 18 + cw <= vw) { x = r.right + 18; y = r.top; }
      else if (r.bottom + 18 + ch <= vh) { x = r.left; y = r.bottom + 18; }
      else if (r.top - 18 - ch >= 0) { x = r.left; y = r.top - 18 - ch; }
    }
    card.style.left = `${Math.max(8, Math.min(vw - cw - 8, x))}px`;
    card.style.top = `${Math.max(8, Math.min(vh - ch - 8, y))}px`;
  }
  function show() {
    const s = steps[st.i];
    onStep(s, st.i);
    target = findTarget(s.target, doc);
    target?.scrollIntoView?.({ block: 'nearest' });
    title.textContent = s.title;
    text.textContent = s.text;
    count.textContent = `${st.i + 1} / ${steps.length}`;
    back.disabled = st.i === 0;
    next.textContent = st.i === steps.length - 1 ? t('Done') : t('Next');
    place();
    requestAnimationFrame(place); // after layout of the card's new text
    next.focus();
  }
  function go(action) {
    st = tutorialStep(st, action, steps.length);
    if (st.open) show(); else close();
  }
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); go('skip'); }
    else if (e.key === 'ArrowRight') go('next');
    else if (e.key === 'ArrowLeft') go('back');
  };
  function close() {
    ring.remove(); card.remove();
    removeEventListener('resize', place);
    doc.removeEventListener('keydown', onKey, true);
    markTutorialSeen();
  }
  return {
    start() {
      if (!st.open) { doc.body.append(ring, card); addEventListener('resize', place); doc.addEventListener('keydown', onKey, true); }
      go('start');
    },
    stop: () => { if (st.open) go('skip'); },
    isOpen: () => st.open,
  };
}
