// manage.html (site management, desktop): start-up, keyboard, sidebar and tutorial. See README.md for the modules.
import { el } from '../ui/glass.js';
import { roleFromSearch } from '../share/identity.js';
import { track } from '../share/analytics.js';
import { t } from '../i18n/i18n.js';
import { createTutorial, shouldOfferTutorial, markTutorialSeen } from './manage-tutorial.js';
import { createFlatMap } from './manage-map.js';
import { framedMap } from './manage-sites.js';
import { app, $, prefs, savePrefs, toast, hideDialog, dialog, mapEl, globeEl, toastEl, urlSite, curSite, fetchSites } from './manage-app.js';
import { route, go, onMapView, newSite } from './manage-list.js';
import { applyOverlays, renderLegend, renderLayers, set3d } from './manage-layers.js';
import { pick, onHover, onHotspot, onPlace, onMove, setMode, deleteItem, closePlaceForm } from './manage-session.js';
import { closeMenu } from './manage-io.js';
import { shareSite } from './manage-share.js';

await fetchSites();
try {
  const c0 = curSite().center;
  const raw = await createFlatMap(mapEl, {
    onPick: (ref) => pick(ref), onHover, onHotspot, center: c0 ? [c0.lon, c0.lat] : undefined,
    onPlace: (p) => onPlace(app.frame.toData(p.lat, p.lon), p), // clicks are where the site is shown; sessions keep data coordinates
    onMove: (ref, p) => onMove(ref, app.frame.toData(p.lat, p.lon)),
    onView: () => onMapView(),
  });
  app.rawMap = raw;
  app.flat = framedMap(raw, () => app.frame);
} catch (e) {
  mapEl.append(el('div', { className: 'map-fail', textContent: t('The map could not load ({msg}). Check the network connection and reload.', { msg: e.message }) }));
  const noop = () => {};
  app.flat = new Proxy({ getView: () => null }, { get: (t, k) => (k in t ? t[k] : noop) });
  app.rawMap = app.flat;
}
queueMicrotask(() => { app.overviewOn = true; }); // after the start-up below
addEventListener('popstate', route);

$('layers-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  const box = $('layers');
  box.hidden = !box.hidden;
  if (!box.hidden) renderLayers();
});
document.addEventListener('click', (e) => { const box = $('layers'); if (!box.hidden && !box.contains(e.target)) box.hidden = true; });
for (const i of document.querySelectorAll('input[name="view"]')) i.addEventListener('change', () => set3d(i.value === '3d'));

// sidebar collapse
function setSide(open) {
  prefs.side = open; savePrefs();
  document.body.classList.toggle('side-off', !open);
  $('expand').hidden = open;
  setTimeout(() => app.flat.resize(), 230);
}
$('collapse').addEventListener('click', () => setSide(false));
$('expand').addEventListener('click', () => setSide(true));

// keyboard
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!dialog.hidden) { hideDialog(); return; }
    if (closeMenu()) return;
    if (!$('layers').hidden) { $('layers').hidden = true; return; }
    if (closePlaceForm()) return;
    if (app.cur && app.cur.mode !== 'select') { setMode('select'); return; }
    if (app.cur?.selected && !e.target.closest?.('input, textarea, select')) { pick(null); return; }
    return;
  }
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]') || e.ctrlKey || e.metaKey || e.altKey || !dialog.hidden) return;
  const c = app.cur;
  if (!c?.editable) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && c.selected) {
    // only with the focus on the page or the map: Delete on a focused button or list row is not a delete
    if (e.target === document.body || e.target === document.documentElement || mapEl.contains(e.target) || globeEl.contains(e.target)) { e.preventDefault(); deleteItem(c.selected); }
    return;
  }
  const k = e.key.toLowerCase();
  if (k === 'v') setMode('select');
  else if (k === 's' && !app.is3d) setMode('spot');
  else if (k === 'r' && !app.is3d) setMode('reading');
});

// go
app.flat.setBasemap(prefs.basemap);
applyOverlays();
renderLegend();
if (!prefs.side) setSide(false);
track('page_view', { session: roleFromSearch(location.search).sessionId });
route();
{ // from the start page: ?new=1 opens "Import dataset", ?site=<id>&share=1 that site's share dialog
  const q = new URLSearchParams(location.search), wantsNew = q.get('new') === '1';
  const shareFor = q.get('share') === '1' ? app.sites.find((x) => x.id === urlSite) : null;
  if (q.has('new') || q.has('share')) { q.delete('new'); q.delete('share'); history.replaceState(null, '', `manage.html${q.size ? `?${q}` : ''}`); }
  if (wantsNew) newSite();
  else if (shareFor) shareSite(shareFor);
}

// tutorial
const tutorial = createTutorial({
  // the site / session / new-site steps point at the list: leave an open session for them
  onStep: (step) => { if (app.cur && ['site', 'view', 'session', 'new-site'].includes(step.id)) go(null); },
});
$('tut-btn').addEventListener('click', () => { toastEl.hidden = true; tutorial.start(); });
if (shouldOfferTutorial()) {
  markTutorialSeen(); // offered once; the “?” button stays
  toast(t('New here? A short tour shows how sites and sessions work.'), { ms: 20000, actions: [[t('Take the tour'), () => tutorial.start()], [t('Not now'), () => {}]] });
}
