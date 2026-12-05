// manage.html: Site management (desktop). Left sidebar: the sites (the built-in site + uploaded ones, GET
// /api/sites; "+ New site" wizard: manage-wizard.js) and the selected site's sessions (GET /api/sessions/all; this
// browser's own when the server is older) or, with ?session=ID, one session's form, spots, readings and hotspot
// plan. "? Tutorial": manage-tutorial.js. Right: a MapLibre flat map (manage-map.js) that draws the site's data
// where the site is placed (manage-sites.js framedMap), with an optional Cesium 3D view (manage-3d.js, data frame). Spots and readings are added, moved and deleted on the map or in the lists; every edit
// is applied at once and PATCHed in order (session-edit.js). Readings import from CSV / GeoJSON files (POST
// /api/readings/parse) and export as CSV / GeoJSON; whole sessions export and import as JSON files.
// Server: hotspots/sessions.py, hotspots/readings.py.
import { loadResults, resultsUrlFromLocation } from '../data.js';
import { el } from '../glass.js';
import { fmtValue } from '../ui.js';
import { hotspotName, rampCss } from '../ar/overlay-math.js';
import { fetchSession, watchSession, KIND_TEXT } from '../share/session.js';
import { getName, setName, mySessions, rememberSession, forgetSession, editKeyFor, roleFromSearch, apiHeaders } from '../share/identity.js';
import {
  SPOT_KINDS, makeSpot, makeMeasurement, applyLocal, operatorLink, managerLink, fieldLink, duplicateBody,
  createSession, patchSession, deleteSession, fetchMine, fetchOperatorKey,
} from '../share/session-edit.js';
import { track } from './analytics.js';
import {
  BUILTIN_ID, FORMATS, ADMIN_TOKEN_KEY, shapeSites, siteViewLinks, siteViewReason, siteOfSession, sessionsOfSite, siteStateText, siteArLink, makeFrame, framedMap,
  siteShareUrl, siteFootprint, siteAt, sitesBounds, sceneNear, siteTabletopLinks, ZOOM_3D_OFFER, deliverablesZipUrl, deliverablesView, filterSites, evictedNotice,
  deliverablesRunUrl, exportRunView,
} from './manage-sites.js';
import { copyLink, downloadFile, emailLink, makeQrFile, shareQr, shareSupport } from '../share/share-qr.js';
import { chooserUrl } from '../share/open-core.js';
import { t, tn } from '../i18n/i18n.js';
import { listScenes } from '../sim/splat-source.js';
import { openSiteWizard } from './manage-wizard.js';
import { createTutorial, shouldOfferTutorial, markTutorialSeen } from './manage-tutorial.js';
import { createFlatMap, SPOT_COLORS, BASEMAPS } from './manage-map.js';
import {
  doseDomain, doseColor, decadeTicks, importBase, importMeasurements, thinEvery, chunkItems, boundsOf, doseRange, mergeSessionRows, withoutIds, validItems,
  filterSessions, filterItems, readingsCsv, readingsGeoJSON, sessionFile, parseSessionFile, sameItems, DEFAULT_DOMAIN,
} from './manage-core.js';

const MAX_READINGS = 20000; // per session, hotspots/sessions.py MAX_MEASUREMENTS
const CHUNK = { maxCount: 2500, maxBytes: 1.5 * 1024 * 1024 }; // per PATCH (server: 6 MB)
const ROW_H = 38; // readings list row height, px (virtual scroll)
const PREFS_KEY = 'hotspots.digmap.prefs';

const $ = (id) => document.getElementById(id);
const sideBody = $('side-body'), titleEl = $('title'), live = $('live'), dialog = $('dialog'), stage = $('stage');
const mapEl = $('map'), globeEl = $('globe'), modebar = $('modebar'), legend = $('legend'), panel = $('panel');
const toastEl = $('toast'), dropEl = $('drop'), note3d = $('note3d');

const fmtTime = (t) => (t ? new Date(t * 1000).toLocaleString([], { year: '2-digit', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–');
const field = (label, input, cls = 'field') => el('label', { className: cls }, el('span', { textContent: label }), input);
const button = (text, onclick, cls = 'btn', props = {}) => el('button', { type: 'button', className: cls, textContent: text, onclick, ...props });
const r7 = (v) => Math.round(v * 1e7) / 1e7;
const slug = (s) => String(s || 'session').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'session';
const diamond = (kind) => el('i', { className: 'dia', style: `background:${SPOT_COLORS[kind] || SPOT_COLORS.pit}`, 'aria-hidden': 'true' });

// preferences
// Orthophoto with isolines and pipeline hotspots by default. A stored basemap / overlay wins only when the user picked
// it (prefs.chosen); older stores saved the whole object on any change, so their values there are not a choice.
const prefs = (() => {
  const d = { basemap: 'ortho', overlays: { dose: false, iso: true, hotspots: true, landmarks: false }, side: true, site: null, chosen: {} };
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    const chosen = p.chosen && typeof p.chosen === 'object' ? p.chosen : {};
    const r = { ...d, ...p, overlays: { ...d.overlays, ...p.overlays }, chosen };
    if (!chosen.basemap || !BASEMAPS[r.basemap]) r.basemap = d.basemap;
    for (const k of ['iso', 'hotspots']) if (!chosen[k]) r.overlays[k] = d.overlays[k];
    return r;
  } catch { return { ...d, overlays: { ...d.overlays }, chosen: {} }; }
})();
const savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage off */ } };

// toast
let toastTimer = null;
/** actions: [[label, fn], …] as buttons after the text; a click hides the toast and calls fn. */
function toast(msg, { err = false, ms = 4000, actions = [] } = {}) {
  toastEl.replaceChildren(el('span', { textContent: msg }),
    ...actions.map(([label, fn]) => button(label, () => { toastEl.hidden = true; clearTimeout(toastTimer); fn(); }, 'btn btn-s')));
  toastEl.classList.toggle('err', err);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
}

// start-up: sites, the selected site's analysis results (optional) + flat map
const BUILTIN_URL = resultsUrlFromLocation(location);
const NO_FRAME = makeFrame(null, null);
let flat, analysis = null, frame = NO_FRAME, sitesApi = null, sites = shapeSites(null, null, BUILTIN_URL);
let rawMap = null; // the flat map without the site frame: real-world positions (links, overview, 3D)
let builtinM = null; // the built-in results manifest (the wizard's NTK preset)
let overviewOn = false; // the overview code below has run (map events can come during the start-up awaits)
const urlSite = new URLSearchParams(location.search).get('site');
let siteSel = urlSite || prefs.site || BUILTIN_ID;
const curSite = () => { const l = filterSites(sites); return l.find((x) => x.id === siteSel) || l[0] || sites[0]; }; // the built-in site is not listed
const uploadedSite = (s) => sites.find((x) => !x.builtin && x.id === s?.site) || null;

const siteCache = new Map(); // results URL -> Promise<analysis | null>
/** A site's results as the map shows them: {m, info, hotspots, hasDose, hasIso, doseUrl, isoUrl, isoData}, or null. */
function loadSite(url) {
  if (!siteCache.has(url)) {
    siteCache.set(url, (async () => {
      const results = await loadResults(url).catch(() => null);
      if (!results) return null;
      const m = results.manifest;
      const features = (await results.json(m.hotspots).catch(() => null))?.features ?? [];
      const abs = (rel) => new URL(results.url(rel), location.href).href;
      const layer = (id) => (m.layers || []).find((l) => l.id === id && l.present !== false);
      const dose = layer('dose'), iso = layer('isolines');
      return {
        m,
        info: new Map(features.map((f) => [String(f.properties.id), f.properties])),
        hotspots: features.map((f) => ({ id: String(f.properties.id), lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1],
          title: `#${f.properties.id} ${hotspotName(f.properties, t('unknown'))} · ${fmtValue(f.properties.peak_uSv_h)} µSv/h` })),
        hasDose: !!(dose && m.grid?.corners_wgs84), hasIso: !!iso,
        doseUrl: dose && abs(dose.file), isoUrl: iso && abs(iso.file), isoData: iso ? await results.json(iso.file).catch(() => null) : null,
      };
    })().catch(() => null).then((r) => { if (!r) siteCache.delete(url); return r; }));
  }
  return siteCache.get(url);
}

/** GET /api/sites (404 / offline: the built-in site only). */
async function fetchSites() {
  try {
    const r = await fetch('/api/sites', { cache: 'no-store', headers: apiHeaders() }); // the uid: own and joined sites
    sitesApi = r.ok ? await r.json() : null;
  } catch { sitesApi = null; }
  builtinM = (await loadSite(BUILTIN_URL))?.m ?? null;
  sites = shapeSites(sitesApi, builtinM, BUILTIN_URL);
  return sites;
}

const frames = new WeakMap(); // manifest -> Map(placement id -> frame): one frame object per placement (map caches)
function frameOf(m, sid) {
  if (!m) return NO_FRAME;
  if (!frames.has(m)) frames.set(m, new Map());
  const per = frames.get(m);
  if (!per.has(sid)) per.set(sid, makeFrame(m, sid));
  return per.get(sid);
}
/** Manifest site that places session site s (an uploaded site's id, room: the manifest's default). */
const placementOf = (a, s) => (a?.m.sites?.[s] ? s : a?.m.default_site ?? null);

/** Show results a on the map, drawn where placement siteId (a session's site; null: the default) puts them. */
function showSite(a, siteId) {
  const f = frameOf(a?.m, placementOf(a, siteId));
  if (a === analysis && f === frame) return;
  analysis = a; frame = f;
  flat.setAnalysis(a ? { corners: a.m.grid?.corners_wgs84, doseUrl: a.doseUrl, isoUrl: a.isoUrl, isoData: a.isoData, hotspots: a.hotspots } : null);
  if (!$('layers').hidden) renderLayers();
}

await fetchSites();
try {
  const c0 = curSite().center;
  const raw = await createFlatMap(mapEl, {
    onPick: (ref) => pick(ref), onHover, onHotspot, center: c0 ? [c0.lon, c0.lat] : undefined,
    onPlace: (p) => onPlace(frame.toData(p.lat, p.lon), p), // clicks are where the site is shown; sessions keep data coordinates
    onMove: (ref, p) => onMove(ref, frame.toData(p.lat, p.lon)),
    onView: () => onMapView(),
  });
  rawMap = raw;
  flat = framedMap(raw, () => frame);
} catch (e) {
  mapEl.append(el('div', { className: 'map-fail', textContent: t('The map could not load ({msg}). Check the network connection and reload.', { msg: e.message }) }));
  const noop = () => {};
  flat = new Proxy({ getView: () => null }, { get: (t, k) => (k in t ? t[k] : noop) });
  rawMap = flat;
}
const siteIds = () => (analysis ? [...Object.keys(analysis.m.sites || {}), 'room'] : ['room']);
const landmarksOf = (site, a = analysis) => (a?.m.sites?.[site]?.calibration_points ?? []).map((c) => ({ lat: c.lat, lon: c.lon, label: c.label ?? '' }));

// open session state
/** cur: {id, key, s, editable, selected, tab, q, minDose, sort, mode, saving, failed, chain, ...ui refs} or null */
let cur = null, stopWatch = null, viewToken = 0, domain = [...DEFAULT_DOMAIN];
let serverLists = true; // GET /api/sessions/all exists (newer server: also readings import / export)

// routing
function route() {
  const { sessionId, editKey } = roleFromSearch(location.search);
  const qSite = new URLSearchParams(location.search).get('site');
  if (qSite && !sessionId) siteSel = qSite;
  if (editKey) history.replaceState(null, '', `manage.html?session=${sessionId}`); // keep the key out of the address bar
  if (sessionId) openSession(sessionId, editKey || editKeyFor(sessionId));
  else showList();
}
function go(id) {
  history.pushState(null, '', id ? `manage.html?session=${encodeURIComponent(id)}` : siteHref(siteSel));
  route();
}
addEventListener('popstate', route);
const siteHref = (id) => (id && id !== BUILTIN_ID ? `manage.html?site=${encodeURIComponent(id)}` : 'manage.html');
function selectSite(id) {
  siteSel = id; prefs.site = id; savePrefs();
  if (cur) { go(null); return; }
  history.replaceState(null, '', siteHref(id));
  showList();
}

function leaveSession() {
  if (cur) flushPending(cur); // typed edits still go to the session they were made in
  stopWatch?.(); stopWatch = null;
  cur = null;
  live.hidden = true; live.classList.remove('on');
  closePlaceForm(); closePanel(); closeMenu();
  flat.setPreview(null, null);
  flat.setSelected(null);
  flat.setEditable(false);
  flat.setMode('select');
  flat.setSession({ spots: [], measurements: [] });
  flat.setPlan([]);
  flat.setLandmarks(landmarksOf(analysis?.m.default_site));
  renderModebar();
  setDomain([]);
  g3d?.update(null, null, domain);
}

// sites + sessions list
const listState = { q: '', mine: false, sites: 'all' }; // sites: 'all' | 'mine' | 'shared' (filterSites)
let overviewFitted = false;
let fittedSite = null; // the list centres the map on a site once, not on every return to the list
async function showList() {
  leaveSession();
  const token = ++viewToken;
  titleEl.textContent = t('Site management');
  document.title = t('Hotspots · Site management');
  const site = curSite();
  siteSel = site.id;
  const q = el('input', { type: 'search', placeholder: t('Search title, author…'), value: listState.q, 'aria-label': t('Search sessions') });
  const mine = el('input', { type: 'checkbox', checked: listState.mine });
  const siteList = el('ul', { className: 'site-list' });
  const list = el('ul', { className: 'sess-list' }, el('li', { className: 'muted pad', textContent: t('Loading…') }));
  const note = el('p', { className: 'muted small', hidden: true });
  const fileIn = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
  fileIn.addEventListener('change', () => { if (fileIn.files[0]) importSessionFile(fileIn.files[0]); fileIn.value = ''; });
  const name = el('input', { type: 'text', maxLength: 60, placeholder: t('shown as author'), value: getName() });
  name.addEventListener('change', () => { name.value = setName(name.value); });
  const newBtn = button(t('+ New session'), () => newSession(newBtn), 'btn btn-primary big', { 'data-tut': 'new-session', disabled: !site.ready,
    title: site.ready ? t('Plan a new session on {name}', { name: site.name }) : t('The site is not ready yet') });
  const newSiteBtn = button(t('+ Import dataset'), () => newSite(), 'btn btn-primary big', { 'data-tut': 'new-site', title: t('Upload survey data or finished results and make a site from them') });
  // Which sites: every one listed, this device's uploads, or the ones shared with it (joined with a share key)
  const siteFilter = el('div', { className: 'seg site-filter', role: 'radiogroup', 'aria-label': t('Which sites') },
    ...[['all', t('All')], ['mine', t('My uploads')], ['shared', t('Shared with you')]].map(([v, label]) => el('label', {},
      el('input', { type: 'radio', name: 'site-filter', value: v, checked: listState.sites === v,
        onchange: () => { listState.sites = v; drawSites(); } }),
      el('span', { textContent: label }))));
  const formats = el('details', { className: 'disclosure sm-formats' }, el('summary', { textContent: t('Which file goes where?') }),
    el('dl', { className: 'small' },
      el('dt', { textContent: t('+ Import dataset') }), el('dd', { textContent: t(FORMATS.dataset) }), el('dd', { textContent: t(FORMATS.results) }),
      el('dt', { textContent: t('Import readings… (in a session)') }), el('dd', { textContent: t(FORMATS.readings) }),
      el('dt', { textContent: t('Import session file…') }), el('dd', { textContent: t(FORMATS.session) })));
  sideBody.replaceChildren(
    el('section', { className: 'sm-sec', 'data-tut': 'sites' },
      el('div', { className: 'sm-head' }, el('h2', { textContent: t('Sites') }), el('span', { className: 'muted small', textContent: t('a dataset and where it is shown') })),
      el('p', { className: 'muted small sm-intro', textContent: t('Import a dataset to add a site. Then manage, edit and view your sites, and share them.') }),
      newSiteBtn,
      sites.some((x) => x.mine || x.shared) ? siteFilter : null,
      siteList),
    el('section', { className: 'sm-sec', 'data-tut': 'sessions' },
      el('div', { className: 'sm-head' }, el('h2', { textContent: t('Sessions') }), el('span', { className: 'muted small', textContent: t('on {name}', { name: site.name }) })),
      el('div', { className: 'row2' }, newBtn, button(t('Import session file…'), () => fileIn.click(), 'btn', { title: t(FORMATS.session) }), fileIn),
      el('div', { className: 'filter-row' }, q, el('label', { className: 'chk', title: t('Only sessions this browser can edit') }, mine, el('span', { textContent: t('Mine') }))),
      note,
      list),
    formats,
    el('div', { className: 'side-foot' }, field(t('Your name'), name, 'field inline')));

  let rows = [], scope = 'all';
  const drawSites = () => {
    const shown = filterSites(sites, listState.sites);
    siteList.replaceChildren(...shown.map((x) => siteCard(x, x.id === site.id, sessionsOfSite(rows, sites, x.id).length, scope)),
      ...(shown.length ? [] : [el('li', { className: 'muted pad', textContent: listState.sites === 'shared'
        ? t('No site is shared with you yet. Scan a site\'s share QR code to add it here.') : t('You have not uploaded a site yet: “+ Import dataset” adds one.') })]));
  };
  drawSites();
  watchSites(token);
  (async () => { // the site's results on the map
    const a = site.ready ? await loadSite(site.resultsUrl) : null;
    if (token !== viewToken) return;
    showSite(a, site.placement ?? null); // a named placement: the built-in results drawn where it puts them
    flat.setLandmarks(landmarksOf(site.placement ?? analysis?.m.default_site));
    drawOverview();
    const first = !overviewFitted; // only the page's first list shows every site; a picked site is fitted after that
    overviewFitted = true;
    if (fittedSite !== site.id) fittedSite = site.id; else return loadFootprints().then(() => token === viewToken && drawOverview());
    if (first && !urlSite && filterSites(sites).length > 1) { // no site asked for: every site at once
      await loadFootprints();
      if (token !== viewToken) return;
      drawOverview();
      fitAll();
    } else {
      fitSite(site, a);
      await loadFootprints();
      if (token === viewToken) drawOverview();
    }
  })();

  ({ rows, scope } = await loadSessionRows());
  if (token !== viewToken) return;
  drawSites();
  if (scope !== 'all') { note.hidden = false; note.textContent = t('This server lists only the sessions this browser created or holds a key for.'); }
  const siteRows = sessionsOfSite(rows, sites, site.id);
  const draw = () => {
    const shown = filterSessions(siteRows, listState.q, { mine: listState.mine });
    const head = siteViewRow(site);
    if (!site.ready) {
      list.replaceChildren(head, el('li', { className: 'empty', textContent: site.state === 'failed'
        ? t('Processing failed: “Log…” on the site card shows why. Delete the site and upload again.')
        : t('This site is being processed. Sessions can be planned when it is ready (“Progress…” on the site card).') }));
      return;
    }
    if (!siteRows.length) { list.replaceChildren(head, el('li', { className: 'empty', textContent: t('No sessions on {name} yet. “+ New session” plans one (spots to dig, readings); or import a session file.', { name: site.name }) })); return; }
    if (!shown.length) { list.replaceChildren(head, el('li', { className: 'muted pad', textContent: t('No session matches.') })); return; }
    list.replaceChildren(head, ...shown.map((r) => sessionRow(r, scope)));
  };
  q.addEventListener('input', () => { listState.q = q.value; draw(); });
  mine.addEventListener('change', () => { listState.mine = mine.checked; draw(); });
  draw();
}

/** Centre the map on a site: its data area where the site places it, else its centre. */
function fitSite(site, a) {
  const cs = a?.m.grid?.corners_wgs84;
  if (cs?.length) {
    flat.fitBounds({ west: Math.min(...cs.map((c) => c[0])), east: Math.max(...cs.map((c) => c[0])), south: Math.min(...cs.map((c) => c[1])), north: Math.max(...cs.map((c) => c[1])) }, { duration: 0 });
  } else if (site.center) flat.map?.jumpTo?.({ center: [site.center.lon, site.center.lat], zoom: 17 });
}

// overview: every site on the map, the site under the map centre, 3D at the map centre
const footprints = {}; // site id -> its data area where it is shown ([[lon, lat]…], real world) or null
let pendingPlace = null; // the New site wizard's placement {lat, lon, landmarks}
async function loadFootprints() {
  await Promise.all(sites.filter((x) => x.ready && !(x.id in footprints)).map(async (x) => {
    const a = await loadSite(x.resultsUrl);
    footprints[x.id] = a ? siteFootprint(a.m, x.placement) : null;
  }));
}
const ringMid = (r) => { const n = r.length - 1; return { lat: r.slice(0, n).reduce((a, p) => a + p[1], 0) / n, lon: r.slice(0, n).reduce((a, p) => a + p[0], 0) / n }; };
function drawOverview() {
  const list = filterSites(sites).map((x) => ({ id: x.id, name: x.name, footprint: footprints[x.id] || null, on: x.id === siteSel,
    center: footprints[x.id] ? ringMid(footprints[x.id]) : x.center })).filter((x) => x.center);
  if (pendingPlace) list.push({ id: '__new', name: t('New site'), center: pendingPlace, footprint: null, pending: true, points: pendingPlace.landmarks || [] });
  rawMap?.setSites?.(list, (id) => { fittedSite = null; selectSite(id); });
}
function fitAll() {
  const b = sitesBounds(filterSites(sites), footprints);
  if (b) rawMap.fitBounds?.(b, { duration: 0, maxZoom: 18 });
}

let scenes = []; // splat scans (splat-source.js): the simulator offers one near its start (?splat=1)
// The site cards' Tabletop (3D scan) button needs the scans: redraw the list once they are in.
listScenes().then((x) => { scenes = Array.isArray(x) ? x : []; onMapView(); if (scenes.length && !cur) showList(); }).catch(() => {});
// WebXR AR here (Chrome on Android): the cards' tabletops open in AR on a real table, else on the screen.
let xrAr = false;
(navigator.xr?.isSessionSupported?.('immersive-ar') ?? Promise.resolve(false)).then((ok) => { xrAr = !!ok; }).catch(() => {});
queueMicrotask(() => { overviewOn = true; });

/** The map position as a simulator start (real world, heading = the map's bearing), or null. */
function mapAt() {
  const v = rawMap?.getView?.();
  return v && Number.isFinite(v.lat) ? { lat: v.lat, lon: v.lon, headingDeg: v.bearing || 0, zoom: v.zoom } : null;
}
/** View / Walk links of site x, starting where the map looks when it looks at x (else the site's default spot). */
function siteLinksHere(x) {
  const here = new URL(`manage.html?site=${encodeURIComponent(x.id)}`, location.href).href;
  const at = mapAt();
  const near = at && (siteAt(at, [{ ...x, ready: true }], footprints, x.id, 150) || (x.id === linkSite(at)?.id));
  return siteViewLinks(x, here, near ? { at, splat: !!sceneNear(at, scenes) } : {});
}
/** The site links from the map should name: the open session's (its placement on the built-in site), else the
 *  site under the map centre. */
function linkSite(at) {
  if (cur) {
    const up = uploadedSite(cur.s);
    if (up) return up;
    const b = sites.find((x) => x.builtin), p = cur.s?.site;
    return b && p && p !== 'room' && analysis?.m.sites?.[p] ? { ...b, id: p } : null;
  }
  return siteAt(at, sites, footprints, siteSel);
}

const offer = el('div', { className: 'zoom-offer glass', hidden: true, role: 'region', 'aria-label': t('3D at this spot') });
stage.append(offer);
let offerOff = false; // closed: back when zoomed out and in again
function drawOffer(at) {
  if (!at || at.zoom < ZOOM_3D_OFFER) offerOff = false;
  const s = at && !is3d && !offerOff && at.zoom >= ZOOM_3D_OFFER ? linkSite(at) : null;
  if (!s?.ready) { offer.hidden = true; return; }
  const scene = sceneNear(at, scenes);
  const here = new URL(`manage.html?site=${encodeURIComponent(s.id)}`, location.href).href;
  const go = siteViewLinks(s, here, { at, splat: !!scene });
  offer.replaceChildren(
    el('span', { className: 'zo-text', textContent: t('See this spot in 3D:') }),
    el('a', { className: 'btn btn-s btn-primary', href: go.view, target: '_blank', rel: 'noopener', textContent: t('Open 3D simulator here') }),
    el('a', { className: 'btn btn-s', href: go.walk, textContent: t('Walk in 3D here') }),
    button('×', () => { offerOff = true; offer.hidden = true; }, 'btn btn-s btn-quiet zo-x', { 'aria-label': t('Hide'), title: t('Hide until the next zoom in') }));
  offer.hidden = false;
}
/** Map moved: the 3D offer; zoomed in on another site (no session open): show that site's detail. */
function onMapView() {
  if (!overviewOn) return;
  const at = mapAt();
  drawOffer(at);
  if (!at || cur || is3d || at.zoom < 16 || !dialog.hidden) return;
  const s = siteAt(at, filterSites(sites), footprints, siteSel);
  if (s && s.id !== siteSel) { fittedSite = s.id; selectSite(s.id); } // the camera stays
}

// share a site (no login, no install: the QR code's chooser page, open.html, on the site)
/**
 * The share dialogs' actions on the QR code (share-qr.js): Copy link, Share… (the device's share sheet, with the QR
 * image where it takes files), Download QR (PNG), Email. set(url, svgUrl) renders the PNG right away, when the dialog
 * opens: making it on the tap would await a fetch and spend the tap's user activation that the share sheet needs
 * (iOS Safari).
 */
function qrActions(name) {
  let url = '', svgUrl = '', file = null, made = null;
  const flash = (btn, text, label) => { btn.textContent = text; setTimeout(() => { btn.textContent = label; }, 1600); };
  const copyBtn = button(t('Copy link'), async () => flash(copyBtn, (await copyLink(url)) ? t('Copied') : t('Select and copy the text'), t('Copy link')), 'btn btn-primary');
  const shareBtn = button(t('Share…'), async () => {
    const r = await shareQr({ url, name, file });
    if (r === 'copied') flash(shareBtn, t('Link copied'), t('Share…'));
    else if (r === 'failed') flash(shareBtn, t('Could not share'), t('Share…'));
  }, 'btn', { hidden: !shareSupport().share, title: t('The device\'s share sheet: the QR image and the link') });
  const dlBtn = button(t('Download QR (PNG)'), async () => {
    try { downloadFile(file || await made); } catch { flash(dlBtn, t('No QR image from this server'), t('Download QR (PNG)')); }
  });
  const mailBtn = button(t('Email'), () => emailLink({ url, name }), 'btn', { title: t('An email draft with the link') });
  const btns = [copyBtn, shareBtn, dlBtn, mailBtn];
  // greyed out until the link is final (its key fetched), so nobody copies a link without it
  let wantFocus = false;
  const ready = (on) => {
    for (const b of btns) b.disabled = !on;
    if (on && wantFocus) { wantFocus = false; copyBtn.focus(); }
  };
  ready(false);
  return {
    row: el('div', { className: 'btn-row share-acts' }, ...btns),
    focus: () => { if (copyBtn.disabled) wantFocus = true; else copyBtn.focus(); },
    ready,
    set(u, qr) {
      url = u;
      if (qr === svgUrl) return;
      svgUrl = qr; file = null;
      made = makeQrFile({ svgUrl: qr, name, format: 'png' });
      made.then((f) => { if (svgUrl === qr) file = f; }, () => {});
    },
  };
}

/** The share dialog of a site: the QR code of its chooser link (open.html). The uploader's device gets the link with
 *  the site's share key (GET /api/sites/{id}/share): a device that opens it can view and edit the site. Others share
 *  the plain link (view only). */
/** Share dialog of site x. back: where closing it returns (the New site wizard's "Site ready" screen), else it
 *  just closes. */
function shareSite(x, { back = null } = {}) {
  hideDialog();
  if (back) dialogClosed = back; // Back, Esc and a click outside all return there
  const originIn = el('input', { type: 'text', value: location.origin, 'aria-label': t('Address the phone uses') });
  const img = el('img', { alt: t('QR code: {name} in Hotspots AR', { name: x.name }), width: 240, height: 240 });
  const link = el('code', { className: 'share-link' });
  const note = el('p', { className: 'muted small share-note' });
  const acts = qrActions(x.name);
  const id = encodeURIComponent(x.id);
  let token = 0;
  const refresh = async () => {
    const my = ++token, o = originIn.value.trim().replace(/\/+$/, '');
    acts.ready(false);
    let url = chooserUrl(siteShareUrl(x, `${o}${location.pathname}`)), qr = `/api/sites/${id}/qr.svg`;
    if (!x.builtin) {
      try {
        const r = await fetch(`/api/sites/${id}/share?origin=${encodeURIComponent(o)}`, { headers: apiHeaders(), cache: 'no-store' });
        if (r.ok) { const j = await r.json(); url = j.url || url; qr = j.qr || qr; }
      } catch { /* offline: the plain link */ }
    }
    if (my !== token) return;
    const src = `${qr}${qr.includes('?') ? '&' : '?'}origin=${encodeURIComponent(o)}`;
    link.textContent = url;
    img.src = src;
    acts.set(url, src);
    acts.ready(true);
    const key = /[?&]key=/.test(url);
    note.textContent = x.builtin ? '' : key
      ? t('The link carries the site\'s share key: a device that opens it gets the site in its list and can view and edit it.')
      : t('This link lets others view the site. Only the device that uploaded it can share it for editing.');
  };
  originIn.addEventListener('change', refresh);
  img.addEventListener('error', () => { img.replaceWith(el('p', { className: 'muted small', textContent: t('No QR code from this server: copy the link instead.') })); }, { once: true });
  refresh();
  const box = el('div', { className: 'dlg glass share-site', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Share {name}', { name: x.name }) },
    el('h2', { textContent: t('Share “{name}”', { name: x.name }) }),
    el('p', { className: 'muted', textContent: t('Scan with another phone, or send the link or the QR image. It opens the site: AR on site, a tabletop view, or site management. No login, no install.') }),
    el('div', { className: 'qr' }, img, link),
    note,
    acts.row,
    el('div', { className: 'btn-row' }, button(back ? t('Back') : t('Close'), hideDialog)),
    field(t('Phone opens (change to the LAN or public address)'), originIn));
  dialog.onclick = (e) => { if (e.target === dialog) hideDialog(); };
  dialog.replaceChildren(box);
  dialog.hidden = false;
  acts.focus();
}

// export a site's assignment deliverables: a fresh pipeline run (hotspots/server/deliverables.py), then the zip
async function exportSite(x) {
  hideDialog();
  const status = el('div', { className: 'wz-plan small' }, el('p', { className: 'muted', textContent: t('Reading the file list…') }));
  const body = el('div', { className: 'wz-plan small' });
  // a button, not a styled link (no underline); the server sends the zip as an attachment
  const dl = button(t('Download zip'), () => el('a', { href: deliverablesZipUrl(x), download: `${x.id}-deliverables.zip` }).click(), 'btn btn-primary', { disabled: true });
  const box = el('div', { className: 'dlg glass', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Export deliverables') },
    el('h2', { textContent: t('Export deliverables of “{name}”', { name: x.name }) }),
    el('p', { className: 'muted', textContent: t('The pipeline runs for this site and writes the files the assignment asks for, with its names and folders (results/, results/maps/), and a README.txt. Original coordinates: GeoJSON in WGS 84, GeoTIFF in the survey’s coordinate system.') }),
    status, body,
    el('div', { className: 'btn-row' }, dl, button(t('Close'), hideDialog)));
  dialog.onclick = (e) => { if (e.target === dialog) hideDialog(); };
  dialog.replaceChildren(box);
  dialog.hidden = false;
  dl.focus();
  const open = () => box.isConnected;
  const list = (rows) => el('ul', {}, ...rows.map((f) => el('li', {}, el('strong', { textContent: f.path }), ` · ${f.level} · ${f.text}`)));
  const detail = async (r) => (await r.json().catch(() => null))?.detail || `HTTP ${r.status}`;
  const say = (text, log = '', busy = false) => status.replaceChildren(...[
    el('p', { className: 'muted', textContent: text }),
    busy ? el('div', { className: 'wz-bar' }, el('i')) : null,
    log ? el('pre', { className: 'wz-log', textContent: log }) : null].filter(Boolean));
  // the file list (the fresh run's, else what the site had); the zip only when it holds a file
  async function showFiles(prefix = null) {
    try {
      const r = await fetch(`/api/sites/${encodeURIComponent(x.id)}/deliverables`, { cache: 'no-store' });
      if (!r.ok) throw new Error(await detail(r));
      const j = await r.json(), v = deliverablesView(j);
      if (!open()) return j;
      body.replaceChildren(...[prefix ? el('p', { className: 'muted', textContent: prefix }) : null,
        el('p', { className: 'muted', textContent: tn(v.files.length, 'In the zip: {n} file and README.txt', 'In the zip: {n} files and README.txt') }),
        list(v.files),
        ...(v.missing.length ? [el('p', { className: 'muted', textContent: t('Not available here, and why:') }), list(v.missing)] : [])].filter(Boolean));
      dl.disabled = !v.files.length;
      return j;
    } catch (e) {
      if (open()) body.replaceChildren(el('p', { className: 'muted', textContent: t('Could not read the file list: {msg}', { msg: e.message }) }));
      return null;
    }
  }
  const first = await showFiles();
  if (!open() || !first) return;
  if (first.runnable === false) { say(t('Results-only import: there is no analysis to run. The zip holds the uploaded layers as converted.')); return; }
  body.replaceChildren(); dl.disabled = true; // the list comes back with the fresh run
  if (!exportRunView(first.run).active) { // else: a run is on its way already, follow it
    say(t('Starting the pipeline…'), '', true);
    let token = '';
    try { token = sessionStorage.getItem(ADMIN_TOKEN_KEY) || ''; } catch { /* storage off */ }
    try {
      const r = await fetch(deliverablesRunUrl(x), { method: 'POST', headers: { ...apiHeaders(), ...(token ? { 'X-Hotspots-Admin': token } : {}) } });
      if (!r.ok) throw new Error(await detail(r));
    } catch (e) {
      if (!open()) return;
      say(t('The pipeline could not be started: {msg}', { msg: e.message }));
      await showFiles(t('The deliverables from before:'));
      return;
    }
  }
  for (;;) { // the run's progress, as the New site wizard shows a job
    let v;
    try {
      const r = await fetch(deliverablesRunUrl(x), { cache: 'no-store' });
      if (!r.ok) throw new Error(await detail(r));
      v = exportRunView(await r.json());
    } catch (e) { v = { label: t('Job status not reachable ({msg}); retrying…', { msg: e.message }), log: '', active: true }; }
    if (!open()) return;
    say(v.label, v.log, !v.finished);
    if (v.finished || !v.state) {
      await showFiles(v.failed ? t('The deliverables from before:') : null);
      return;
    }
    await new Promise((res) => setTimeout(res, 2000));
  }
}

/** While a site is queued / running, re-read the list every 5 s; a state change redraws the list. */
function watchSites(token) {
  if (!sites.some((x) => x.state === 'queued' || x.state === 'running')) return;
  setTimeout(async () => {
    if (token !== viewToken) return;
    const before = JSON.stringify(sites.map((x) => [x.id, x.state]));
    await fetchSites();
    if (token !== viewToken) return;
    if (JSON.stringify(sites.map((x) => [x.id, x.state])) !== before) showList(); else watchSites(token);
  }, 5000);
}

/** The site's two tabletops (Level 4): the map, and our 3D photo scan where one lies near the site. With WebXR AR
 *  (Android) both open on a real table, else on the screen; the links are resolved at the click (AR known by then). */
function tabletopRow(x, stop) {
  if (!x.ready) return null;
  const here = new URL(`manage.html?site=${encodeURIComponent(x.id)}`, location.href).href;
  const go = siteTabletopLinks(x, here, scenes, { xr: xrAr });
  const open = (k) => (e) => { stop(e); e.currentTarget.href = siteTabletopLinks(x, here, scenes, { xr: xrAr })[k] || e.currentTarget.href; };
  return el('span', { className: 'sc-go sc-table' },
    el('a', { className: 'btn btn-s', href: go.map, target: '_blank', rel: 'noopener', textContent: t('Tabletop: map'),
      title: t('The site as a 3D model on the table: the map with the survey layers (on Android: on a real table in AR)'), onclick: open('map') }),
    go.scan ? el('a', { className: 'btn btn-s', href: go.scan, target: '_blank', rel: 'noopener', textContent: t('Tabletop: 3D scan'),
      title: t('Our Gaussian-splat photo scan of the site with the dose painted on it (on Android: on a real table in AR)'), onclick: open('scan') }) : null);
}

function siteCard(x, on, nSessions, scope) {
  const where = x.center ? `${x.center.lat.toFixed(5)}, ${x.center.lon.toFixed(5)}${x.rotationDeg ? ` · ${t('turned {deg}°', { deg: x.rotationDeg })}` : ''}` : t('survey coordinates');
  const count = x.ready ? (scope === 'all' ? tn(nSessions, '{n} session', '{n} sessions') : tn(nSessions, '{n} session here', '{n} sessions here')) : '';
  const stop = (e) => e.stopPropagation();
  // View / Walk in 3D on every card; off with the reason until the site is processed
  const go = x.ready ? siteViewLinks(x, new URL(`manage.html?site=${encodeURIComponent(x.id)}`, location.href).href) : null, why = siteViewReason(x);
  const acts = el('div', { className: 'sc-acts' },
    el('span', { className: 'sc-go', 'data-tut': 'site-view', ...(why ? { title: t(why) } : {}) },
      go ? el('a', { className: 'btn btn-s btn-primary', href: go.view, target: '_blank', rel: 'noopener', textContent: t('View'), title: t('Open the site in the simulator (new tab), where the map looks if it looks at the site'), onclick: (e) => { stop(e); e.currentTarget.href = siteLinksHere(x).view; } })
        : el('button', { type: 'button', className: 'btn btn-s', disabled: true, textContent: t('View') }),
      go ? el('a', { className: 'btn btn-s', href: go.walk, textContent: t('Walk in 3D'), title: t('Walk the site in 3D (its Back link returns here)'), onclick: (e) => { stop(e); e.currentTarget.href = siteLinksHere(x).walk; } })
        : el('button', { type: 'button', className: 'btn btn-s', disabled: true, textContent: t('Walk in 3D') }),
      x.ready ? el('a', { className: 'btn btn-s sc-sel', href: siteArLink(x, './', 'ar'), target: '_blank', rel: 'noopener', textContent: t('Open in AR'), title: t('Starts AR on this site. On a phone with full AR (WebXR), tap Start AR once more.'), onclick: stop }) : null,
      why ? el('span', { className: 'sc-why muted', textContent: t(why) }) : null),
    tabletopRow(x, stop),
    el('span', { className: 'sc-more' },
    x.ready ? button(t('Share'), (e) => { stop(e); shareSite(x); }, 'btn btn-s sc-sel', { title: t('A link and QR code that open this site on another phone') }) : null,
    x.ready ? button(t('Export deliverables'), (e) => { stop(e); exportSite(x); }, 'btn btn-s sc-sel', { title: t('Run the pipeline for this site and download the files the assignment asks for (zip)') }) : null,
    !x.builtin && !x.ready ? button(x.state === 'failed' ? t('Log…') : t('Progress…'), (e) => { stop(e); newSite(x.id); }, 'btn btn-s sc-sel') : null,
    x.builtin || x.shared ? null : button(t('Delete'), (e) => { stop(e); deleteSite(x); }, 'btn btn-s btn-quiet btn-danger sc-sel')));
  const li = el('li', { className: `site-card${on ? ' on' : ''}`, tabIndex: 0, 'aria-current': on ? 'true' : 'false', title: on ? t('Centre the map on the site') : t('Show {name} and its sessions', { name: x.name }) },
    el('div', { className: 'sc-top' },
      el('span', { className: 'sc-name', textContent: x.name }),
      x.shared ? el('span', { className: 'badge st-shared', textContent: t('Shared with you'), title: t('Added to this device with its share link: you can view and edit it') }) : null,
      x.mine ? el('span', { className: 'badge st-mine', textContent: t('My upload') }) : null,
      el('span', { className: `badge st-${x.builtin ? 'builtin' : x.state}`, textContent: t(siteStateText(x)) })),
    el('div', { className: 'sc-meta muted', textContent: [where, count].filter(Boolean).join(' · ') }),
    acts);
  const open = () => { if (!on) selectSite(x.id); else fitSite(x, analysis); };
  li.addEventListener('click', open);
  li.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === li) open(); });
  return li;
}

/** The plain site without a plan: what the phones show from the start screen's site card. */
function siteViewRow(site) {
  const li = el('li', { className: 'sess-row site-view', tabIndex: 0, title: t('Centre the map on the site') },
    el('div', { className: 'sr-top' }, el('span', { className: 'sr-title', textContent: `${site.name} · ${t('site view')}` }), el('span', { className: 'badge ro', textContent: t('default') })),
    el('div', { className: 'sr-meta muted', textContent: t('The site without a plan: its hotspots and dose map, as the phones show it.') }),
    site.ready ? el('div', { className: 'sr-acts show' }, el('a', { className: 'btn btn-quiet', href: siteArLink(site, './', 'ar'), target: '_blank', rel: 'noopener', textContent: t('Open in AR'), onclick: (e) => e.stopPropagation() }),
      button(t('Share'), (e) => { e.stopPropagation(); shareSite(site); }, 'btn btn-quiet')) : null);
  const open = () => fitSite(site, analysis);
  li.addEventListener('click', open);
  li.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === li) open(); });
  return li;
}

// sites: new (wizard) / job progress / delete
// Pixel offset that puts a map point in the widest strip of map the open dialog leaves free (none on a phone).
function clearOfDialog() {
  const d = document.querySelector('.dlg.wz')?.getBoundingClientRect();
  const m = mapEl.getBoundingClientRect();
  if (!d || !m || d.width >= m.width * 0.8) return [0, 0];
  const left = Math.max(0, d.left - m.left), right = Math.max(0, m.right - d.right);
  const mid = left > right ? m.left + left / 2 : d.right + right / 2;
  return [Math.round(mid - (m.left + m.width / 2)), 0];
}

function newSite(jobId = null) {
  const c = flat.map?.getCenter?.();
  let wiz = null, wizBox = null;
  const show = (box) => { wizBox = box; hideDialog(); dialogClosed = () => wiz?.close(); dialog.onclick = null; dialog.replaceChildren(box); dialog.hidden = false; box.querySelector('input, button')?.focus(); };
  wiz = openSiteWizard({
    jobId, server: sitesApi, plan: jobId ? sitesApi?.sites?.find((s) => s.id === jobId) : null,
    show,
    close: hideDialog,
    defaults: c ? { lat: c.lat, lon: c.lng } : null,
    pickOnMap: () => new Promise((resolve) => {
      if (!flat.map?.once) { resolve(null); return; }
      dialog.hidden = true;
      const done = (p) => { flat.map.off('click', onClick); toastEl.hidden = true; dialog.hidden = false; resolve(p); };
      const onClick = (e) => done({ lat: e.lngLat.lat, lon: e.lngLat.lng });
      flat.map.once('click', onClick);
      toast(t('Click the map where the centre of the data area should be.'), { ms: 0, actions: [[t('Cancel'), () => done(null)]] });
    }),
    onCreated: async (id, res) => {
      const before = sites; // names of the evicted sites, gone from the list after the upload
      await fetchSites();
      if (!cur) showList();
      const msg = evictedNotice(res?.evicted, before, sitesApi?.upload_limit_bytes);
      if (msg) toast(msg, { ms: 15000 });
    },
    onOpenSite: (id) => { fittedSite = null; selectSite(id); },
    onPlanSession: async (id) => { await fetchSites(); fittedSite = null; selectSite(id); },
    onShare: (id) => {
      dialogClosed = null; // the wizard stays open behind the share dialog; Back returns to its "Site ready" screen
      shareSite(sites.find((x) => x.id === id) || { id, builtin: false, name: t('the new site'), resultsUrl: `/results/sites/${encodeURIComponent(id)}/` },
        { back: () => show(wizBox) });
    },
    onPreview: (p) => {
      pendingPlace = p;
      drawOverview();
      if (p) rawMap.flyTo?.(p.lat, p.lon, { zoom: 17, offset: clearOfDialog() });
    },
    builtin: builtinM,
  });
}

async function deleteSite(x) {
  if (!confirm(t('Delete the site “{name}” and its results? Its sessions stay and are listed under {builtin}.', { name: x.name, builtin: sites[0].name }))) return;
  let token = '';
  try { token = sessionStorage.getItem(ADMIN_TOKEN_KEY) || ''; } catch { /* storage off */ }
  if (!x.mine) token = token || (prompt(t('Admin token (the server\'s HOTSPOTS_ADMIN_TOKEN):')) || '').trim(); // the uploader's device needs none
  if (!token && !x.mine) return;
  try {
    const r = await fetch(`/api/sites/${encodeURIComponent(x.id)}`, { method: 'DELETE', headers: { ...apiHeaders(), ...(token ? { 'X-Hotspots-Admin': token } : {}) } });
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) { try { sessionStorage.removeItem(ADMIN_TOKEN_KEY); } catch { /* storage off */ } }
      throw new Error((await r.json().catch(() => ({}))).detail || `HTTP ${r.status}`);
    }
    try { sessionStorage.setItem(ADMIN_TOKEN_KEY, token); } catch { /* storage off */ }
  } catch (e) { toast(t('Delete failed: {msg}', { msg: e.message }), { err: true }); return; }
  toast(t('Site “{name}” deleted.', { name: x.name }));
  siteCache.delete(x.resultsUrl);
  await fetchSites();
  if (siteSel === x.id) selectSite(BUILTIN_ID); else if (!cur) showList();
}

async function loadSessionRows() {
  const local = mySessions();
  try {
    const r = await fetch('/api/sessions/all', { headers: apiHeaders() });
    if (r.ok) { serverLists = true; return { rows: mergeSessionRows(await r.json(), local), scope: 'all' }; }
    if (r.status === 404) serverLists = false;
  } catch { /* offline: below */ }
  let server = [];
  try { server = await fetchMine(); } catch { /* local list only */ }
  return { rows: mergeSessionRows(server, local), scope: 'mine' };
}

function sessionRow(r, scope) {
  const missing = r.localOnly && scope === 'all';
  const meta = missing ? t('not on this server any more')
    : [r.site && !uploadedSite(r) && r.site !== BUILTIN_ID ? (PLACEMENT_TEXT[r.site] ? t(PLACEMENT_TEXT[r.site]) : sites.find((x) => x.placement === r.site)?.name ?? r.site) : '', fmtTime(r.updated), r.n_spots == null ? `? ${t('spots')}` : tn(r.n_spots, '{n} spot', '{n} spots'), r.n_measurements == null ? `? ${t('readings')}` : tn(r.n_measurements, '{n} reading', '{n} readings'), r.created_by].filter(Boolean).join(' · ');
  const acts = el('div', { className: 'sr-acts' });
  if (!missing) {
    acts.append(button(t('Duplicate'), async (e) => {
      e.stopPropagation();
      e.target.disabled = true;
      try {
        const c = await createSession(duplicateBody(await fetchSession(r.id)));
        track('session_create', { session: c.id, props: { duplicate: true } });
        go(c.id);
      } catch (err) { toast(t('Duplicate failed: {msg}', { msg: err.message }), { err: true }); e.target.disabled = false; }
    }, 'btn btn-quiet'));
  }
  if (r.editKey || missing) {
    acts.append(button(missing ? t('Forget') : t('Delete'), async (e) => {
      e.stopPropagation();
      if (missing) { forgetSession(r.id); showList(); return; }
      if (!confirm(t('Delete “{title}” for everyone? Operators lose the plan.', { title: r.title || t('Session') }))) return;
      try { await deleteSession(r.id, r.editKey); showList(); } catch (err) { toast(t('Delete failed: {msg}', { msg: err.message }), { err: true }); }
    }, 'btn btn-quiet btn-danger'));
  }
  const li = el('li', { className: `sess-row${missing ? ' gone' : ''}`, tabIndex: 0 },
    el('div', { className: 'sr-top' },
      el('span', { className: 'sr-title', textContent: r.title || t('Session') }),
      r.editKey ? el('span', { className: 'badge', textContent: t('editor'), title: t('This browser holds the edit key') }) : el('span', { className: 'badge ro', textContent: t('view only') })),
    el('div', { className: 'sr-meta muted', textContent: meta }),
    acts);
  const open = () => { if (!missing) go(r.id); };
  li.addEventListener('click', open);
  li.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === li) open(); });
  return li;
}

async function newSession(btn) {
  btn.disabled = true;
  const st = curSite();
  const a = st.ready ? await loadSite(st.resultsUrl) : null;
  const placed = st.placement || a?.m.default_site || BUILTIN_ID;
  const site = st.builtin ? placed : st.id; // an uploaded site's sessions carry its id (siteOfSession)
  const body = { title: `${st.name} ${new Date().toISOString().slice(0, 10)}`, site, created_by: getName(), hotspots: [], notes: {}, landmarks: landmarksOf(placed, a) };
  try {
    const r = await createSession(body);
    track('session_create', { session: r.id });
    focusTitleOnOpen = true;
    go(r.id);
  } catch (e) { toast(t('Create failed: {msg}', { msg: e.message }), { err: true }); btn.disabled = false; }
}
let focusTitleOnOpen = false;

// session editor
async function openSession(id, key) {
  leaveSession();
  const token = ++viewToken;
  titleEl.textContent = t('Session');
  sideBody.replaceChildren(el('p', { className: 'muted pad', textContent: t('Loading…') }));
  let s;
  try { s = await fetchSession(id); } catch (e) {
    if (token !== viewToken) return;
    sideBody.replaceChildren(backRow(), el('p', { className: 'err pad', textContent: t('Could not open the session: {msg}', { msg: e.message }) }));
    return;
  }
  if (token !== viewToken) return;
  const st = sites.find((x) => x.id === siteOfSession(s, sites)) || sites[0];
  siteSel = st.id;
  const a = st.ready ? await loadSite(st.resultsUrl) : null;
  if (token !== viewToken) return;
  showSite(a, s.site);
  fittedSite = st.id;
  if (key) rememberSession(id, { editKey: key, title: s.title, updated: s.updated });
  const c = cur = {
    id, key, s, editable: !!key, selected: null, tab: (s.measurements || []).length || !(s.spots || []).length ? 'readings' : 'spots',
    q: '', minDose: 0, sort: 'added', mode: 'select', saving: 0, failed: null, chain: Promise.resolve(), pending: new Map(), drafts: new Map(),
  };
  document.title = `Hotspots · ${s.title || t('Session')}`;
  titleEl.textContent = s.title || t('Session');
  buildEditor(c);
  flat.setEditable(c.editable);
  renderModebar();
  renderAll();
  const b = boundsOf([...(s.spots || []), ...(s.measurements || [])]);
  if (b) flat.fitBounds(b, { duration: 0 }); else fitSite(st, a);
  if (focusTitleOnOpen && c.editable) { c.ui.title.focus(); c.ui.title.select(); }
  focusTitleOnOpen = false;
  live.hidden = false;
  stopWatch = watchSession(id, (srv) => {
    live.classList.add('on');
    if (cur !== c || c.saving) return;
    if (Number.isFinite(srv.plan_rev) && Number.isFinite(c.s.plan_rev) && srv.plan_rev <= c.s.plan_rev) return; // not newer
    adopt(c, srv);
  }, { planOnly: true, since: s.plan_rev ?? 1 });
  live.classList.add('on');
}

const backRow = (...kids) => el('div', { className: 'ed-top' }, button(`‹ ${curSite().name}`, () => go(null), 'btn btn-quiet back', { title: t('The sites and their sessions') }), ...kids);

/** Field-app link for session c: an uploaded site's sessions open its results, at its placement. */
function arLink(c, o) {
  const up = uploadedSite(c.s);
  const u = fieldLink(c.id, { ...o, site: up ? analysis?.m.default_site : c.s.site });
  return up ? `${u}&results=${encodeURIComponent(up.resultsUrl)}` : u;
}
const PLACEMENT_TEXT = { fjfi: 'FJFI statue site', ntk: 'NTK site', room: 'Room test (indoor)', original: 'Survey coordinates (original)' };

function buildEditor(c) {
  const s = c.s, ro = !c.editable;
  const status = el('span', { className: 'save-state muted', textContent: ro ? t('View only') : t('All changes saved') });
  const title = el('input', { type: 'text', maxLength: 120, value: s.title || '', className: 'title-in', disabled: ro, 'aria-label': t('Session title'), placeholder: t('Session title') });
  const up = uploadedSite(s);
  const site = el('select', { disabled: ro || !!up, title: up ? t('A session stays on its site') : t('Where the phones show the survey data') });
  if (up) site.add(new Option(up.name, up.id));
  else for (const sid of new Set([...siteIds(), ...(s.site ? [s.site] : [])])) site.add(new Option(PLACEMENT_TEXT[sid] ? t(PLACEMENT_TEXT[sid]) : sid, sid));
  site.value = s.site || siteIds()[0];
  const desc = el('textarea', { rows: 2, maxLength: 2000, disabled: ro, value: s.description || '', placeholder: t('Notes for the crew: access, PPE, where to tip spoil…') });
  const formChanged = () => later(c, 'form', () => {
    if (cur === c) titleEl.textContent = title.value.trim() || t('Session');
    save(c, { title: title.value.trim(), site: site.value, description: desc.value });
  }, 600);
  title.addEventListener('input', formChanged);
  desc.addEventListener('input', formChanged);
  site.addEventListener('change', formChanged);

  const link = (text, href, props = {}) => el('a', { className: 'btn btn-s', href, textContent: text, ...props });
  const links = el('div', { className: 'link-row' },
    ...(ro ? [link(t('Open as operator'), arLink(c, { operator: true }))] : [
      button(t('Share…'), () => openShare(c), 'btn btn-s btn-primary', { 'data-tut': 'share' }),
      link(t('Open in AR'), arLink(c, { editKey: c.key, mode: 'ar' }), { target: '_blank', rel: 'noopener' }),
      link(t('Simulator'), arLink(c, { editKey: c.key, mode: 'sim' }), { target: '_blank', rel: 'noopener' }),
    ]),
    link(t('Live ops'), `ops.html?session=${encodeURIComponent(c.id)}`, { target: '_blank', rel: 'noopener' }));

  const fileIn = el('input', { type: 'file', accept: '.csv,.txt,.json,.geojson,.kml,.kmz,.tif,.tiff,text/csv,application/json,application/geo+json', hidden: true });
  fileIn.addEventListener('change', () => { if (fileIn.files[0]) importReadingsFile(fileIn.files[0]); fileIn.value = ''; });
  const exportBtn = button(t('Export ▾'), (e) => { e.stopPropagation(); openExportMenu(c, e.currentTarget); }, 'btn btn-s');
  const dataRow = el('div', { className: 'link-row' },
    ro ? null : button(t('Import readings…'), () => fileIn.click(), 'btn btn-s', { title: t(FORMATS.readings), 'data-tut': 'import' }),
    exportBtn, fileIn);

  const tabs = el('div', { className: 'seg tabs', role: 'tablist' });
  const tabBody = el('div', { className: 'tab-body' });
  c.ui = { status, title, site, desc, tabs, tabBody, exportBtn };
  sideBody.replaceChildren(...[
    backRow(status),
    ro ? el('p', { className: 'ro-note', textContent: t('View only: this browser has no edit key for the session. Ask its manager for the manager link.') }) : null,
    el('div', { className: 'form' }, title, el('div', { className: 'grid2' }, field(up ? t('Site') : t('Placement'), site), field(t('Author'), el('input', { type: 'text', value: s.created_by || '–', disabled: true }))), desc),
    links, dataRow, tabs, tabBody].filter(Boolean));
}

function showStatus(c) {
  if (!c.editable) return;
  c.ui.status.textContent = c.failed ? t('Not saved: {msg}', { msg: c.failed }) : c.saving ? t('Saving…') : t('All changes saved');
  c.ui.status.classList.toggle('err', !!c.failed);
}

/** Queue fn after the session's earlier writes; returns its promise (the queue itself never rejects). */
function enqueue(c, fn) {
  const p = c.chain.then(fn);
  c.chain = p.catch(() => {});
  return p;
}

/** Run fn after ms unless called again with the same key first; flushPending(c) runs what is still waiting. */
function later(c, key, fn, ms) {
  clearTimeout(c.pending.get(key)?.timer);
  c.pending.set(key, { fn, timer: setTimeout(() => { c.pending.delete(key); fn(); }, ms) });
}
function flushPending(c) {
  const waiting = [...c.pending.values()];
  c.pending.clear();
  for (const p of waiting) { clearTimeout(p.timer); p.fn(); }
}

/** Apply to session c locally now, PATCH in order; the server's answer replaces the local copy; on failure re-read it. */
function save(c, patch, what = 'session_edit') {
  if (!c?.editable) return Promise.resolve();
  const prev = c.s;
  c.s = applyLocal(c.s, patch);
  if (!('measurements' in patch) && !patch.delete?.length) c.s.measurements = prev.measurements; // same array: no map re-upload
  c.saving++; c.failed = null;
  if (cur === c) { showStatus(c); renderAll(); }
  return enqueue(c, () => patchSession(c.id, c.key, patch)).then((srv) => {
    if (c.saving === 1 && cur === c) adopt(c, srv);
    if (what) track(what, { session: c.id });
  }).catch(async (e) => {
    c.failed = e.message;
    toast(cur === c ? t('Not saved: {msg}', { msg: e.message }) : t('Not saved in “{title}”: {msg}', { title: c.s.title || c.id, msg: e.message }), { err: true, ms: 7000 });
    try { const srv = await fetchSession(c.id); if (cur === c && c.saving === 1) adopt(c, srv); } catch { /* keep the local copy */ }
  }).finally(() => { c.saving--; if (cur === c) showStatus(c); });
}

/**
 * Take a server copy of the session (keeps the old measurements array when nothing in it changed). A slim
 * reply ({id, plan_rev, updated}, no item lists) only updates those fields of the local copy.
 */
function adopt(c, srv) {
  if (!Array.isArray(srv.measurements) || !Array.isArray(srv.spots)) srv = { ...c.s, ...srv };
  if (sameItems(c.s.measurements || [], srv.measurements || [])) srv.measurements = c.s.measurements;
  c.s = srv;
  const ui = c.ui;
  if (document.activeElement !== ui.title) ui.title.value = srv.title || '';
  if (document.activeElement !== ui.desc) ui.desc.value = srv.description || '';
  if (document.activeElement !== ui.site && srv.site) ui.site.value = srv.site;
  titleEl.textContent = srv.title || t('Session');
  rememberSession(c.id, { title: srv.title, updated: srv.updated });
  renderAll();
}

function setDomain(values) {
  const d = doseDomain(values);
  if (d[0] === domain[0] && d[1] === domain[1] && legend.childElementCount) return;
  domain = d;
  flat.setDomain(...d);
  renderLegend();
}

let lastMeasForDomain = null;
function renderAll() {
  const c = cur;
  if (!c) return;
  const s = c.s, ms = s.measurements || [];
  showSite(analysis, s.site); // the placement select moves the data (no-op when unchanged)
  if (ms !== lastMeasForDomain) { lastMeasForDomain = ms; setDomain([...ms.map((m) => m.uSv_h), ...(s.spots || []).map((p) => p.uSv_h)]); }
  flat.setSession({ spots: s.spots || [], measurements: ms });
  flat.setSelected(c.selected);
  flat.setPlan(s.hotspots || []);
  flat.setLandmarks(s.landmarks?.length ? s.landmarks : landmarksOf(s.site));
  if (is3d) g3d?.update(viewSession(s), c.selected, domain);
  renderTabs(c);
  renderTab(c);
}

// tabs: spots / readings / plan
function renderTabs(c) {
  const s = c.s;
  const tabs = [['spots', t('Spots {n}', { n: (s.spots || []).length })], ['readings', t('Readings {n}', { n: (s.measurements || []).length })], ['plan', t('Plan {n}', { n: (s.hotspots || []).length })]];
  c.ui.tabs.replaceChildren(...tabs.map(([v, t]) => el('label', {},
    el('input', { type: 'radio', name: 'tab', value: v, checked: c.tab === v, onchange: () => { c.tab = v; renderTab(c, true); } }),
    el('span', { textContent: t }))));
}

function renderTab(c, fresh = false) {
  const body = c.ui.tabBody;
  if (fresh || body.dataset.tab !== c.tab) {
    body.dataset.tab = c.tab;
    body.replaceChildren();
    c.ui.list = null;
  }
  if (c.tab === 'plan') renderPlan(c);
  else renderItems(c);
}

function renderItems(c) {
  const isSpots = c.tab === 'spots', body = c.ui.tabBody, s = c.s;
  if (!c.ui.list) {
    const q = el('input', { type: 'search', placeholder: isSpots ? t('Filter spots…') : t('Filter readings…'), value: c.q, 'aria-label': t('Filter') });
    q.addEventListener('input', () => { c.q = q.value; renderItems(c); });
    const extra = [];
    if (!isSpots) {
      const min = el('input', { type: 'number', min: '0', step: 'any', placeholder: '≥ µSv/h', value: c.minDose || '', className: 'min-in', title: t('Show readings at or above this dose rate (map and list)') });
      min.addEventListener('input', () => { c.minDose = Number(min.value) > 0 ? Number(min.value) : 0; flat.setMinDose(c.minDose); renderItems(c); });
      const sort = el('select', { title: t('Order') });
      sort.add(new Option(t('Added'), 'added')); sort.add(new Option(t('Dose ↓'), 'dose')); sort.add(new Option(t('Dose ↑'), 'dose-asc'));
      sort.value = c.sort;
      sort.addEventListener('change', () => { c.sort = sort.value; renderItems(c); });
      extra.push(min, sort);
    }
    const count = el('div', { className: 'list-count muted' });
    const detail = el('div', { className: 'detail', hidden: true });
    const scroller = el('div', { className: 'vlist', tabIndex: -1 });
    const inner = el('div', { className: 'vl-inner' });
    scroller.append(inner);
    scroller.addEventListener('scroll', () => requestAnimationFrame(() => paintList(c)), { passive: true });
    body.replaceChildren(el('div', { className: 'filter-row' }, q, ...extra), count, detail, scroller);
    c.ui.list = { q, count, detail, scroller, inner, items: [], from: -1, to: -1, sig: '' };
  }
  const L = c.ui.list;
  const all = isSpots ? (s.spots || []) : (s.measurements || []);
  let items = filterItems(all, c.q);
  if (!isSpots && c.minDose > 0) items = items.filter((m) => m.uSv_h >= c.minDose);
  if (!isSpots && c.sort !== 'added') items = [...items].sort((a, b) => (c.sort === 'dose' ? b.uSv_h - a.uSv_h : a.uSv_h - b.uSv_h));
  L.items = items;
  L.count.textContent = !all.length ? (isSpots ? t('No spots yet.') : t('No readings yet.')) + (c.editable ? (isSpots ? ` ${t('Use “Add spot” on the map.')}` : ` ${t('Use “Add reading” on the map or import a file.')}`) : '')
    : items.length === all.length ? (isSpots ? tn(all.length, '{n} spots', '{n} spots') : tn(all.length, '{n} readings', '{n} readings')) : t('{n} of {total} shown', { n: items.length, total: all.length });
  L.inner.style.height = `${items.length * ROW_H}px`;
  L.from = -1; // repaint
  paintList(c);
  renderDetail(c);
}

function paintList(c) {
  const L = c.ui.list;
  if (!L || !L.scroller.isConnected) return;
  const top = L.scroller.scrollTop, h = L.scroller.clientHeight || 400;
  const from = Math.max(0, Math.floor(top / ROW_H) - 6), to = Math.min(L.items.length, Math.ceil((top + h) / ROW_H) + 6);
  if (from === L.from && to === L.to) return;
  L.from = from; L.to = to;
  const rows = [];
  for (let i = from; i < to; i++) {
    const r = itemRow(c, L.items[i]);
    r.style.top = `${i * ROW_H}px`;
    rows.push(r);
  }
  L.inner.replaceChildren(...rows);
}

function itemRow(c, it) {
  const isSpot = c.tab === 'spots', id = String(it.id);
  const icon = isSpot ? diamond(it.kind) : el('i', { className: 'mdot', style: `background:${doseColorCss(it.uSv_h)}`, 'aria-hidden': 'true' });
  const main = isSpot
    ? el('span', { className: 'it-main' }, it.label || t(KIND_TEXT[it.kind] || 'Spot'),
      el('small', { textContent: ` ${KIND_TEXT[it.kind] ? t(KIND_TEXT[it.kind]) : ''}${Number.isFinite(it.uSv_h) ? ` · ${fmtValue(it.uSv_h)} µSv/h` : ''}${it.radius_m ? ` · r ${it.radius_m} m` : ''}` }))
    : el('span', { className: 'it-main' }, el('b', { textContent: `${fmtValue(it.uSv_h)}` }), ' µSv/h', el('small', { textContent: it.note ? ` · ${it.note}` : '' }));
  const row = el('div', { className: `vrow${id === c.selected ? ' sel' : ''}`, 'data-id': id, role: 'button', tabIndex: 0 },
    icon, main, el('code', { textContent: id }));
  if (c.editable) {
    row.append(el('button', { type: 'button', className: 'x', title: t('Delete'), 'aria-label': t('Delete {id}', { id }),
      onclick: (e) => { e.stopPropagation(); deleteItem(id); } }, '×'));
  }
  row.addEventListener('click', () => pick({ type: isSpot ? 'spot' : 'reading', id }, { fly: true }));
  row.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick({ type: isSpot ? 'spot' : 'reading', id }, { fly: true }); });
  row.addEventListener('mouseenter', () => flat.setHover(id));
  row.addEventListener('mouseleave', () => flat.setHover(null));
  return row;
}

const doseColorCss = (v) => doseColor(v, ...domain);

function scrollToSelected(c) {
  const L = c.ui.list;
  if (!L || !c.selected) return;
  const i = L.items.findIndex((it) => String(it.id) === c.selected);
  if (i < 0) return;
  const top = i * ROW_H, h = L.scroller.clientHeight;
  if (top < L.scroller.scrollTop || top + ROW_H > L.scroller.scrollTop + h) L.scroller.scrollTop = Math.max(0, top - h / 2 + ROW_H / 2);
  L.from = -1;
  paintList(c);
}

const findItem = (c, id) => {
  if (id == null) return null;
  const sp = (c.s.spots || []).find((p) => String(p.id) === id);
  if (sp) return { type: 'spot', it: sp };
  const m = (c.s.measurements || []).find((p) => String(p.id) === id);
  return m ? { type: 'reading', it: m } : null;
};

function renderDetail(c) {
  const L = c.ui.list, d = L?.detail;
  if (!d) return;
  const f = findItem(c, c.selected);
  if (!f || (f.type === 'spot') !== (c.tab === 'spots')) { d.hidden = true; d.replaceChildren(); d.dataset.id = ''; return; }
  if (d.dataset.id === c.selected && d.contains(document.activeElement)) return; // typing in it
  d.dataset.id = c.selected;
  d.hidden = false;
  const it = f.it, ro = !c.editable, key = `item:${it.id}`;
  const head = el('div', { className: 'det-head' },
    f.type === 'spot' ? diamond(it.kind) : el('i', { className: 'mdot', style: `background:${doseColorCss(it.uSv_h)}` }),
    el('strong', { textContent: f.type === 'spot' ? t('Spot {id}', { id: it.id }) : t('Reading {id}', { id: it.id }) }),
    el('small', { className: 'muted', textContent: ` · ${it.added_via || ''}${it.by ? ` · ${it.by}` : ''}${it.t ? ` · ${fmtTime(it.t)}` : ''}` }),
    el('span', { className: 'spacer' }),
    button('×', () => pick(null), 'btn btn-quiet close', { title: t('Close (Esc)') }));
  const pos = el('div', { className: 'pos muted', textContent: `${it.lat.toFixed(6)}, ${it.lon.toFixed(6)}${ro ? '' : ` · ${t('drag on the map to move')}`}` });
  const del = ro ? null : button(t('Delete'), () => deleteItem(String(it.id)), 'btn btn-s btn-danger', { title: t('Delete (Del)') });
  if (f.type === 'spot') {
    const label = el('input', { type: 'text', maxLength: 80, value: it.label || '', placeholder: t(KIND_TEXT[it.kind]), disabled: ro });
    const kind = el('select', { disabled: ro });
    for (const k of SPOT_KINDS) kind.add(new Option(t(KIND_TEXT[k]), k));
    kind.value = it.kind;
    const val = el('input', { type: 'number', min: '0', step: 'any', value: it.uSv_h ?? '', placeholder: t('optional'), disabled: ro });
    const rad = el('input', { type: 'number', min: '0.1', max: '50', step: '0.1', value: it.radius_m ?? '', placeholder: '–', disabled: ro });
    const note = el('textarea', { rows: 2, maxLength: 500, value: it.note || '', placeholder: t('note for the crew'), disabled: ro });
    const push = () => {
      const cur0 = findItem(c, String(it.id))?.it;
      if (!cur0) return; // deleted meanwhile
      const v = val.value === '' ? undefined : Number(val.value), r = rad.value === '' ? undefined : Number(rad.value);
      const next = { ...cur0, label: label.value.trim(), kind: kind.value, note: note.value };
      delete next.uSv_h; delete next.radius_m;
      if (Number.isFinite(v) && v >= 0) next.uSv_h = v;
      if (Number.isFinite(r) && r >= 0.1 && r <= 50) next.radius_m = r;
      save(c, { spots: [next] });
    };
    for (const i of [label, val, rad, note]) i.addEventListener('input', () => later(c, key, push, 500));
    kind.addEventListener('change', () => later(c, key, push, 0));
    d.replaceChildren(head, el('div', { className: 'grid2' }, field(t('Kind'), kind), field(t('Label'), label), field(t('Dose µSv/h'), val), field(t('Radius m'), rad)),
      field(t('Note'), note), el('div', { className: 'det-foot' }, pos, del));
  } else {
    const val = el('input', { type: 'number', min: '0', step: 'any', value: it.uSv_h, disabled: ro });
    const note = el('input', { type: 'text', maxLength: 500, value: it.note || '', placeholder: t('note'), disabled: ro });
    const push = () => {
      const cur0 = findItem(c, String(it.id))?.it;
      const v = Number(val.value);
      if (cur0 && val.value !== '' && v >= 0) save(c, { measurements: [{ ...cur0, uSv_h: v, note: note.value }] });
    };
    for (const i of [val, note]) i.addEventListener('input', () => later(c, key, push, 500));
    d.replaceChildren(head, el('div', { className: 'grid2' }, field(t('Dose µSv/h'), val), field(t('Note'), note)), el('div', { className: 'det-foot' }, pos, del));
  }
}

function renderPlan(c) {
  const body = c.ui.tabBody;
  if (!analysis?.info.size) {
    body.replaceChildren(el('p', { className: 'muted pad', textContent: t('No analysis hotspots on this server (results/ is not published). Spots of kind “source” or “pit” are dug as well.') }));
    return;
  }
  const focus = document.activeElement;
  if (focus?.tagName === 'TEXTAREA' && body.contains(focus)) return; // typing a note
  const refocus = body.contains(focus) ? focus.dataset.mv : null; // keep the focus on a moved row's ↑ / ↓
  const s = c.s, info = analysis.info;
  const order = (s.hotspots || []).map(String), notes = s.notes || {};
  const all = [...order, ...[...info.keys()].filter((hid) => !order.includes(hid))];
  const pickEl = el('ol', { className: 'pick' });
  pickEl.replaceChildren(...all.map((hid) => {
    const p = info.get(hid) || {}, i = order.indexOf(hid), on = i >= 0;
    const mv = (d) => { // the order as it is now, not as it was drawn
      const o = (c.s.hotspots || []).map(String), a = o.indexOf(hid), b = a + d;
      if (a < 0 || b < 0 || b >= o.length) return;
      [o[a], o[b]] = [o[b], o[a]];
      save(c, { hotspots: o });
    };
    const li = el('li', { className: on ? 'on' : '' },
      el('span', { className: 'ord', textContent: on ? String(i + 1) : '–' }),
      el('span', { className: 'name' }, `#${hid} ${hotspotName(p, t('unknown'))}`, el('small', { textContent: ` · ${fmtValue(p.peak_uSv_h)} µSv/h` })),
      el('span', { className: 'mv' }, ...(on && c.editable ? [
        el('button', { type: 'button', textContent: '↑', title: t('Earlier'), 'data-mv': `${hid}:-1`, onclick: (e) => { e.stopPropagation(); mv(-1); } }),
        el('button', { type: 'button', textContent: '↓', title: t('Later'), 'data-mv': `${hid}:1`, onclick: (e) => { e.stopPropagation(); mv(1); } }),
      ] : [])));
    li.addEventListener('click', (e) => {
      if (e.target.closest('textarea, button')) return;
      const h = analysis.hotspots.find((x) => x.id === hid);
      if (h) flyTo(h.lat, h.lon);
      if (c.editable) toggleHotspot(c, hid);
    });
    if (on) {
      const ta = el('textarea', { rows: 1, maxLength: 500, placeholder: t('note for the crew (depth, access, PPE…)'), value: c.drafts.get(hid) ?? notes[hid] ?? '', disabled: !c.editable });
      const key = `note:${hid}`;
      ta.addEventListener('input', () => {
        const v = ta.value;
        c.drafts.set(hid, v); // shown if the list is redrawn before the save
        later(c, key, () => { c.drafts.delete(hid); save(c, { notes: { ...(c.s.notes || {}), [hid]: v.trim() } }); }, 600);
      });
      li.append(ta);
    }
    return li;
  }));
  body.replaceChildren(el('p', { className: 'muted small', textContent: c.editable ? t('Click a hotspot (here or on the map) to add it to the dig order or take it out.') : t('Dig order of the pipeline hotspots.') }),
    el('div', { className: 'plan-scroll' }, pickEl));
  if (refocus) pickEl.querySelector(`[data-mv="${CSS.escape(refocus)}"]`)?.focus();
  if (!prefs.overlays.hotspots) { prefs.overlays.hotspots = true; savePrefs(); applyOverlays(); }
}

function toggleHotspot(c, hid) {
  const order = (c.s.hotspots || []).map(String);
  save(c, { hotspots: order.includes(hid) ? order.filter((x) => x !== hid) : [...order, hid] });
}

// selection / map callbacks
function pick(ref, { fly = false } = {}) {
  const c = cur;
  if (!c) return;
  c.selected = ref ? String(ref.id) : null;
  flat.setSelected(c.selected);
  if (is3d) g3d?.update(viewSession(c.s), c.selected, domain);
  if (ref) {
    const tab = ref.type === 'spot' ? 'spots' : 'readings';
    if (c.tab !== tab) { c.tab = tab; renderTabs(c); renderTab(c, true); }
  }
  renderDetail(c);
  if (c.ui.list) { c.ui.list.from = -1; paintList(c); scrollToSelected(c); }
  if (ref && fly) {
    const f = findItem(c, c.selected);
    if (f) flyTo(f.it.lat, f.it.lon);
  }
}

function flyTo(lat, lon) {
  if (is3d && g3d) { const v = frame.toView(lat, lon); g3d.flyTo(v.lat, v.lon); } // 3D is real world, like the map
  else flat.flyTo(lat, lon);
}

/** A session as the 3D view draws it: spots and readings where the site shows them (cached per array + frame). */
const viewArr = new WeakMap();
function viewSession(s) {
  if (!s || frame.identity) return s;
  const map = (arr) => {
    if (!Array.isArray(arr)) return arr;
    const hit = viewArr.get(arr);
    if (hit && hit.f === frame) return hit.out;
    const out = arr.map((o) => { const v = frame.toView(o.lat, o.lon); return { ...o, lat: v.lat, lon: v.lon }; });
    viewArr.set(arr, { f: frame, out });
    return out;
  };
  return { ...s, spots: map(s.spots), measurements: map(s.measurements) };
}

function onHover(id) {
  const L = cur?.ui.list;
  if (!L) return;
  L.inner.querySelector('.vrow.hover')?.classList.remove('hover');
  if (id) L.inner.querySelector(`.vrow[data-id="${CSS.escape(String(id))}"]`)?.classList.add('hover');
}

function onHotspot(hid) {
  const c = cur;
  const h = analysis?.hotspots.find((x) => x.id === hid);
  if (!c) { if (h) toast(h.title); return; }
  if (!c.editable) { if (h) toast(h.title); return; }
  if (c.tab !== 'plan') { c.tab = 'plan'; renderTabs(c); renderTab(c, true); }
  toggleHotspot(c, hid);
}

function onMove(ref, { lat, lon }) {
  const c = cur;
  if (!c?.editable) { renderAll(); return; }
  const f = findItem(c, String(ref.id));
  if (!f) return;
  c.selected = String(ref.id);
  const next = { ...f.it, lat: r7(lat), lon: r7(lon) };
  save(c, f.type === 'spot' ? { spots: [next] } : { measurements: [next] });
}

/** Delete a spot or reading; the toast offers Undo (puts the same item back). */
function deleteItem(id) {
  const c = cur;
  if (!c?.editable) return;
  const f = findItem(c, id);
  if (!f) return;
  clearTimeout(c.pending.get(`item:${id}`)?.timer); // an edit still waiting would add it back
  c.pending.delete(`item:${id}`);
  if (c.selected === id) c.selected = null;
  save(c, { delete: [id] });
  const what = f.type === 'spot' ? t('Spot “{name}” deleted.', { name: f.it.label || (KIND_TEXT[f.it.kind] ? t(KIND_TEXT[f.it.kind]) : id) }) : t('Reading {v} µSv/h deleted.', { v: fmtValue(f.it.uSv_h) });
  toast(what, { ms: 8000, actions: [[t('Undo'), () => {
    save(c, f.type === 'spot' ? { spots: [f.it] } : { measurements: [f.it] }, f.type === 'spot' ? 'spot_add' : 'measurement_add');
    if (cur === c) pick({ type: f.type, id });
  }]] });
}

// map modes: select / add spot / add reading
const lastPlace = { kind: 'pit', value: '' };
function setMode(m) {
  const c = cur;
  if (!c) return;
  c.mode = c.editable && !is3d ? m : 'select';
  flat.setMode(c.mode);
  closePlaceForm();
  renderModebar();
}

function renderModebar() {
  const c = cur;
  if (!c?.editable) { modebar.hidden = true; return; }
  modebar.hidden = false;
  if (is3d) { modebar.replaceChildren(el('span', { className: 'muted mb-note', textContent: t('Switch to Map to add or move spots and readings') })); return; }
  const opt = (v, text, key) => el('label', { title: `${text} (${key})` }, el('input', { type: 'radio', name: 'mode', value: v, checked: c.mode === v, onchange: () => setMode(v) }), el('span', { textContent: text }));
  modebar.replaceChildren(el('div', { className: 'seg' }, opt('select', t('Select'), 'V'), opt('spot', t('Add spot'), 'S'), opt('reading', t('Add reading'), 'R')),
    ...(c.mode !== 'select' ? [el('span', { className: 'muted mb-note', textContent: t('Click the map to place · Esc to stop') })] : []));
}

let placeForm = null, placeMove = null;
function closePlaceForm() {
  placeForm?.remove(); placeForm = null;
  if (placeMove) { flat.map?.off('move', placeMove); placeMove = null; }
}

/** {lat, lon}: data coordinates (stored); view: where the click was on the map (the form sits there). */
function onPlace({ lat, lon }, view = { lat, lon }) {
  const c = cur;
  if (!c?.editable || c.mode === 'select') return;
  closePlaceForm();
  const isSpot = c.mode === 'spot';
  const form = el('form', { className: 'place-form glass' });
  const cancel = button(t('Cancel'), () => closePlaceForm(), 'btn btn-s btn-quiet');
  const add = el('button', { type: 'submit', className: 'btn btn-s btn-primary', textContent: isSpot ? t('Add spot') : t('Add reading') });
  let first;
  if (isSpot) {
    const kind = el('select');
    for (const k of SPOT_KINDS) kind.add(new Option(t(KIND_TEXT[k]), k));
    kind.value = lastPlace.kind;
    const label = el('input', { type: 'text', maxLength: 80, placeholder: t('label (optional)') });
    const val = el('input', { type: 'number', min: '0', step: 'any', placeholder: t('µSv/h (optional)') });
    form.append(el('div', { className: 'pf-row' }, kind, label), el('div', { className: 'pf-row' }, val, cancel, add));
    first = label;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      lastPlace.kind = kind.value;
      const p = makeSpot(c.s, { lat, lon, kind: kind.value, label: label.value.trim(), uSv_h: val.value, via: 'map' });
      closePlaceForm();
      c.selected = p.id;
      save(c, { spots: [p] }, 'spot_add');
      setMode('select');
      pick({ type: 'spot', id: p.id });
    });
  } else {
    const val = el('input', { type: 'number', min: '0', step: 'any', placeholder: 'µSv/h', value: lastPlace.value, required: true, 'aria-label': t('Dose rate µSv/h') });
    const note = el('input', { type: 'text', maxLength: 500, placeholder: t('note (optional)') });
    form.append(el('div', { className: 'pf-row' }, val, note), el('div', { className: 'pf-row end' }, cancel, add));
    first = val;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const m = makeMeasurement(c.s, { lat, lon, uSv_h: val.value, note: note.value.trim(), via: 'map' });
      if (!m) { val.focus(); val.classList.add('need'); return; }
      if ((c.s.measurements || []).length >= MAX_READINGS) { toast(t('A session holds at most {n} readings.', { n: MAX_READINGS }), { err: true }); return; }
      lastPlace.value = val.value;
      closePlaceForm();
      c.selected = m.id;
      save(c, { measurements: [m] }, 'measurement_add');
      pick({ type: 'reading', id: m.id }); // stays in "Add reading" for the next one
    });
  }
  form.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePlaceForm(); } });
  const place = () => {
    const p = flat.map.project([view.lon, view.lat]);
    form.style.left = `${p.x}px`;
    form.style.top = `${p.y}px`;
  };
  place();
  placeMove = place;
  flat.map.on('move', placeMove);
  stage.append(form);
  placeForm = form;
  first.focus();
}

// legend + layers
function renderLegend() {
  const ticks = decadeTicks(...domain);
  legend.replaceChildren(
    el('div', { className: 'lg-title' }, `${t('Dose rate')} `, el('small', { textContent: 'µSv/h' })),
    el('div', { className: 'lg-bar', style: `background:${rampCss('to right')}` }),
    el('div', { className: 'lg-ticks' }, ...ticks.map((v, i) => el('span', { style: `left:${(i / (ticks.length - 1)) * 100}%`, textContent: fmtValue(v) }))),
    el('div', { className: 'lg-kinds' }, ...SPOT_KINDS.map((k) => el('span', {}, diamond(k), t(KIND_TEXT[k])))));
}

function applyOverlays() {
  flat.setOverlays(prefs.overlays);
}

function renderLayers() {
  const box = $('layers');
  const radio = (id) => el('label', { className: 'opt' }, el('input', { type: 'radio', name: 'basemap', checked: prefs.basemap === id,
    onchange: () => { prefs.basemap = id; prefs.chosen.basemap = true; savePrefs(); flat.setBasemap(id); } }), el('span', { textContent: t(BASEMAPS[id].name) }));
  const check = (key, text, enabled = true, sub = '') => el('label', { className: `opt${enabled ? '' : ' off'}`, title: enabled ? '' : t('Not available on this server') },
    el('input', { type: 'checkbox', checked: prefs.overlays[key] && enabled, disabled: !enabled,
      onchange: (e) => { prefs.overlays[key] = e.target.checked; prefs.chosen[key] = true; savePrefs(); applyOverlays(); } }),
    el('span', { textContent: text }), sub ? el('small', { textContent: sub }) : null);
  box.replaceChildren(
    el('h3', { textContent: t('Base map') }), ...Object.keys(BASEMAPS).map(radio),
    el('h3', { textContent: t('Overlays') }),
    check('dose', t('Analysis dose map'), !!analysis?.hasDose),
    check('iso', t('Isolines 1 / 10 / 100 µSv/h'), !!analysis?.hasIso),
    check('hotspots', t('Pipeline hotspots'), !!analysis?.hotspots.length),
    check('landmarks', t('Site landmarks')),
    ...(analysis ? [] : [el('p', { className: 'muted small', textContent: t('No analysis results (results/) on this server.') })]));
}

$('layers-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  const box = $('layers');
  box.hidden = !box.hidden;
  if (!box.hidden) renderLayers();
});
document.addEventListener('click', (e) => { const box = $('layers'); if (!box.hidden && !box.contains(e.target)) box.hidden = true; });

// 2D / 3D
let g3d = null, g3dLoad = null, is3d = false;
async function set3d(on) {
  if (on === is3d) return;
  for (const i of document.querySelectorAll('input[name="view"]')) i.checked = (i.value === '3d') === on;
  if (on) {
    is3d = true;
    if (cur) setMode('select');
    renderModebar();
    globeEl.hidden = false;
    note3d.hidden = false;
    try {
      g3d ??= await (g3dLoad ??= import('./manage-3d.js').then((mod) => mod.open3d(globeEl, {
        onPick: (ref) => pick(ref),
        onStatus: (t) => { note3d.textContent = t; note3d.hidden = !t || !is3d; },
      })));
    } catch (e) {
      g3dLoad = null;
      toast(t('3D view failed: {msg}', { msg: e.message }), { err: true, ms: 8000 });
      return set3d(false);
    }
    if (!is3d) return;
    g3d.update(viewSession(cur?.s ?? null), cur?.selected ?? null, domain);
    g3d.show(rawMap.getView()).catch(() => {}); // where the map looks (real world), not the survey-data frame
    offer.hidden = true;
  } else {
    is3d = false;
    const v = g3d?.hide();
    if (v && Number.isFinite(v.zoom)) rawMap.setView({ ...v, zoom: Math.min(22, Math.max(3, v.zoom)) });
    globeEl.hidden = true;
    note3d.hidden = true;
    flat.resize();
    renderModebar();
  }
}
for (const i of document.querySelectorAll('input[name="view"]')) i.addEventListener('change', () => set3d(i.value === '3d'));

// sidebar collapse
function setSide(open) {
  prefs.side = open; savePrefs();
  document.body.classList.toggle('side-off', !open);
  $('expand').hidden = open;
  setTimeout(() => flat.resize(), 230);
}
$('collapse').addEventListener('click', () => setSide(false));
$('expand').addEventListener('click', () => setSide(true));

// export
let menuEl = null;
function closeMenu() { menuEl?.remove(); menuEl = null; }
document.addEventListener('click', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });

function openExportMenu(c, anchor) {
  if (menuEl) { closeMenu(); return; }
  const filtered = c.q || c.minDose > 0;
  const item = (text, sub, fn) => el('button', { type: 'button', className: 'mi', onclick: () => { closeMenu(); fn(); } }, el('span', { textContent: text }), el('small', { textContent: sub }));
  const n = (c.s.measurements || []).length;
  menuEl = el('div', { className: 'menu glass', role: 'menu' },
    item(t('Session file (JSON)'), t('everything; import it again later'), () => exportFile(c, 'session')),
    item(t('Readings (CSV)'), tn(n, '{n} readings', '{n} readings'), () => exportFile(c, 'csv')),
    item(t('Readings (GeoJSON)'), tn(n, '{n} readings', '{n} readings'), () => exportFile(c, 'geojson')),
    filtered ? item(t('Filtered readings (CSV)'), t('{n} shown in the list', { n: filteredReadings(c).length }), () => exportFiltered(c, 'csv')) : null,
    filtered ? item(t('Filtered readings (GeoJSON)'), t('{n} shown in the list', { n: filteredReadings(c).length }), () => exportFiltered(c, 'geojson')) : null);
  const r = anchor.getBoundingClientRect();
  menuEl.style.left = `${r.left}px`;
  menuEl.style.top = `${r.bottom + 6}px`;
  document.body.append(menuEl);
  setTimeout(() => menuEl?.querySelector('button')?.focus(), 0);
}

const filteredReadings = (c) => {
  let ms = filterItems(c.s.measurements || [], c.q);
  if (c.minDose > 0) ms = ms.filter((m) => m.uSv_h >= c.minDose);
  return ms;
};

function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function exportFile(c, kind) {
  const spec = {
    session: { q: 'what=session&format=json', ext: 'json', type: 'application/json', local: () => JSON.stringify({ format: 'hotspots-session', version: 1, ...sessionFile(c.s) }) },
    csv: { q: 'what=readings&format=csv', ext: 'csv', type: 'text/csv', local: () => readingsCsv(c.s.measurements || []), suffix: '-readings' },
    geojson: { q: 'what=readings&format=geojson', ext: 'geojson', type: 'application/geo+json', local: () => JSON.stringify(readingsGeoJSON(c.s.measurements || [])), suffix: '-readings' },
  }[kind];
  const fallbackName = `${slug(c.s.title)}-${c.id.slice(0, 8)}${spec.suffix || ''}.${spec.ext}`;
  flushPending(c); // edits still being typed, then every queued save
  await c.chain;
  let r = null;
  try { r = await fetch(`/api/sessions/${encodeURIComponent(c.id)}/export?${spec.q}`, { headers: apiHeaders(c.key) }); } catch { /* network: below */ }
  if (r?.ok) {
    const name = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
    download(await r.blob(), name);
    return;
  }
  if (r && r.status !== 404 && r.status !== 405) { // the server has the export but refused: say why
    let msg = `HTTP ${r.status}`;
    try { msg = (await r.json()).detail || msg; } catch { /* not JSON */ }
    toast(t('Export failed: {msg}', { msg }), { err: true, ms: 8000 });
    return;
  }
  download(new Blob([spec.local()], { type: spec.type }), fallbackName);
  toast(r ? t('Exported from this browser (the server has no export).') : t('Exported from this browser (the server could not be reached).'));
}

function exportFiltered(c, kind) {
  const ms = filteredReadings(c);
  const name = `${slug(c.s.title)}-${c.id.slice(0, 8)}-readings-filtered.${kind === 'csv' ? 'csv' : 'geojson'}`;
  download(kind === 'csv' ? new Blob([readingsCsv(ms)], { type: 'text/csv' }) : new Blob([JSON.stringify(readingsGeoJSON(ms))], { type: 'application/geo+json' }), name);
}

// import: readings
function closePanel() {
  panel.hidden = true;
  panel.replaceChildren();
  flat.setPreview(null, null);
}

async function parseReadings(file, every = 1) {
  const fd = new FormData();
  fd.append('file', file, file.name);
  if (every > 1) fd.append('every', String(every));
  const r = await fetch('/api/readings/parse', { method: 'POST', body: fd, headers: apiHeaders() });
  if (r.status === 404 || r.status === 405) throw new Error(t('Importing readings is not available on this server.'));
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try { msg = (await r.json()).detail || msg; } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return r.json();
}

async function importReadingsFile(file) {
  const c = cur;
  if (!c?.editable) { toast(t('Open a session you can edit to import readings.'), { err: true }); return; }
  if (is3d) await set3d(false);
  setMode('select');
  closePanel();
  panel.hidden = false;
  const close = button('×', () => closePanel(), 'btn btn-quiet close', { title: t('Cancel') });
  const head = el('div', { className: 'det-head' }, el('strong', { textContent: t('Import readings') }), el('span', { className: 'spacer' }), close);
  const fileLine = el('div', { className: 'muted small', textContent: `${file.name} · ${(file.size / 1024).toFixed(0)} kB` });
  panel.replaceChildren(head, fileLine, el('p', { className: 'muted', textContent: t('Reading the file…') }));
  let res1;
  try { res1 = await parseReadings(file); } catch (e) {
    if (cur !== c) return;
    panel.replaceChildren(head, fileLine, el('p', { className: 'err', textContent: e.message }),
      el('p', { className: 'muted small', textContent: t('Readable: the survey CSV (X, Y in EPSG:3045, H10 in Sv/h), CSV with lat / lon or X / Y and a dose column (uSv_h, nSv_h, Sv_h, H10), GeoJSON or KML / KMZ points with a dose property, or a GeoTIFF dose map (its cells become readings).') }));
    return;
  }
  if (cur !== c) return;
  // n counts rows of the file. Thinned here when the server sent every row and skipped none (reading i is row
  // i then); otherwise the server reads the file again with ?every=n, only on an explicit click. A GeoTIFF comes
  // back already thinned on a 2-D cell step (cell_step) to fit the limit: its readings, not a cut, unless the
  // every-n step had to grow as well.
  const tif = res1.format === 'geotiff';
  const cut = (res) => (tif && res.every_requested != null ? res.every !== res.every_requested : !!res.truncated);
  const local = !cut(res1) && (tif || !res1.skipped);
  const parsed = new Map([[1, res1]]);
  const base = importBase(); // one id prefix per panel: a retry sends the same ids again, never new ones
  const room = () => MAX_READINGS - (c.s.measurements || []).length;
  const have = () => new Set((c.s.measurements || []).map((m) => String(m.id)));
  const autoN = () => Math.max(1, Math.ceil((local ? res1.count : res1.total_rows) / Math.max(1, room())));
  const every = el('input', { type: 'number', min: '1', max: '100000', step: '1', value: String(autoN()), className: 'every-in' });
  const stats = el('div', { className: 'imp-stats' });
  const warn = el('p', { className: 'warn', hidden: true });
  const bar = el('div', { className: 'prog', hidden: true }, el('span', { style: 'width:0%' }));
  const reparse = el('button', { type: 'button', className: 'btn btn-s', hidden: true });
  const go2 = el('button', { type: 'button', className: 'btn btn-s btn-primary', textContent: t('Add readings') });
  const cancel = button(t('Cancel'), () => closePanel(), 'btn btn-s btn-quiet');
  const alive = () => cur === c && panel.contains(go2);
  const nOf = () => Math.max(1, Math.floor(Number(every.value) || 1));
  let shown = null, prepared = null, landed = false, timer = null;

  const show = (n, res) => {
    const readings = local ? thinEvery(res1.readings, n) : res.readings || [];
    shown = { n, res, readings };
    const rng = doseRange(readings), b = boundsOf(readings);
    const w = b ? Math.round((b.east - b.west) * 111320 * Math.cos(((b.north + b.south) / 2) * Math.PI / 180)) : 0;
    const h = b ? Math.round((b.north - b.south) * 110574) : 0;
    stats.replaceChildren(
      el('div', {}, el('b', { textContent: String(readings.length) }), ` ${t('readings to add ({what})', { what: `${n > 1 ? t('every {nth} of ', { nth: nth(n) }) : ''}${tif
        ? `${t('{n} cells', { n: res1.count })}${res1.cell_step > 1 ? t(': every {nth} cell each way of {total}', { nth: nth(res1.cell_step), total: res1.total_rows }) : ''}`
        : `${t('{n} rows', { n: res1.total_rows })}${res.skipped ? t(', {n} skipped', { n: res.skipped }) : ''}`}` })}`),
      el('div', { className: 'muted small', textContent: t('Format: {f} · area {w} × {h} m · dose {dose}', { f: res.format || '?', w, h, dose: rng ? `${fmtValue(rng[0])} – ${fmtValue(rng[1])} µSv/h` : '-' }) }),
      ...(Array.isArray(res1.notes) ? res1.notes.map((t) => el('div', { className: 'muted small', textContent: String(t) })) : []));
    flat.setPreview(readings, b);
    const need = landed ? withoutIds(prepared.ms, have()).length : readings.length;
    const over = cut(res) || need > room();
    warn.hidden = !over && readings.length > 0;
    warn.textContent = !readings.length ? t('No readings in this file.') : t('The session can take {n} more readings (at most {max}). Keep fewer: raise n to {auto} or more.', { n: Math.max(0, room()), max: MAX_READINGS, auto: autoN() });
    go2.disabled = over || !readings.length;
  };
  const update = () => {
    const n = nOf();
    if (local || parsed.has(n)) { reparse.hidden = true; show(n, parsed.get(local ? 1 : n)); return; }
    go2.disabled = true;
    reparse.hidden = false; reparse.disabled = false;
    reparse.textContent = t('Read the file again keeping every {nth} row', { nth: nth(n) });
    warn.hidden = false;
    warn.textContent = t('The preview shows {what}{cut}. Read the file again to keep every {nth} row.', { what: shown.n > 1 ? t('every {nth} row', { nth: nth(shown.n) }) : t('every row'), cut: cut(shown.res) ? t(', cut at the parse limit') : '', nth: nth(n) });
  };
  every.addEventListener('input', () => { go2.disabled = true; clearTimeout(timer); timer = setTimeout(update, 250); });
  reparse.addEventListener('click', async () => {
    const n = nOf();
    reparse.disabled = true; reparse.textContent = t('Reading the file…');
    try { parsed.set(n, await parseReadings(file, n)); } catch (e) {
      if (!alive()) return;
      reparse.disabled = false; reparse.textContent = t('Try again');
      warn.hidden = false; warn.textContent = e.message;
      return;
    }
    if (alive()) update();
  });
  go2.addEventListener('click', async () => {
    const { n, readings } = shown;
    if (prepared?.n !== n) prepared = { n, ms: importMeasurements(readings, { base, by: getName() }) };
    const send = withoutIds(prepared.ms, have()); // a retry: only what has not landed yet
    if (send.length > room()) { show(n, shown.res); return; }
    go2.disabled = every.disabled = true;
    reparse.hidden = true;
    bar.hidden = false;
    try {
      await addReadings(c, send, (done, total) => { landed ||= done > 0; bar.firstChild.style.width = `${Math.round((done / total) * 100)}%`; go2.textContent = t('Adding… {done} / {total}', { done, total }); });
      if (cur !== c) return;
      closePanel();
      toast(t('Added {n} readings from {file}.', { n: prepared.ms.length, file: file.name }));
      track('measurement_add', { session: c.id, props: { import: true, n: prepared.ms.length } });
      c.tab = 'readings'; renderTabs(c); renderTab(c, true);
    } catch (e) {
      if (!alive()) return;
      const ids = have();
      landed ||= prepared.ms.some((m) => ids.has(m.id)); // landed, though the answer was lost
      every.disabled = landed; // the readings that landed belong to this n
      show(n, shown.res);
      go2.textContent = landed ? t('Add the rest') : t('Add readings');
      warn.hidden = false;
      warn.textContent = `${t('Import stopped: {msg}.', { msg: e.message })}${landed ? ` ${t('“Add the rest” sends only the readings that are missing.')}` : ''}`;
    }
  });
  panel.replaceChildren(head, fileLine, stats,
    el('label', { className: 'field inline' }, el('span', { textContent: t('Keep every n-th row of the file') }), every),
    warn, reparse, bar, el('div', { className: 'pf-row end' }, cancel, go2));
  show(1, res1);
  update();
  const fb = boundsOf(shown.readings) || res1.bounds;
  if (fb) flat.fitBounds(fb, { maxZoom: 19 });
}

const nth = (n) => {
  const h = n % 100, u = n % 10;
  return h >= 11 && h <= 13 ? t('{n}th', { n }) : u === 1 ? t('{n}st', { n }) : u === 2 ? t('{n}nd', { n }) : u === 3 ? t('{n}rd', { n }) : t('{n}th', { n });
};

/** PATCH the readings in chunks (after any earlier edits); progress(done, total). Adopts the final server copy. */
async function addReadings(c, ms, progress) {
  const chunks = chunkItems(ms, CHUNK);
  let done = 0, last = null;
  c.saving++; c.failed = null; showStatus(c);
  try {
    await enqueue(c, async () => {
      for (const [i, ch] of chunks.entries()) {
        // slim replies for all but the last chunk: the whole session (up to 20000 readings) comes back once
        last = await patchSession(c.id, c.key, { measurements: ch }, { slim: i < chunks.length - 1 });
        c.s = applyLocal(c.s, { measurements: ch }); // landed: a retry skips these even if the re-read below fails
        done += ch.length;
        progress(done, ms.length);
      }
    });
  } catch (e) {
    c.failed = e.message;
    try { last = await fetchSession(c.id); } catch { /* keep */ }
    throw new Error(done ? t('{msg} ({done} of {total} were added)', { msg: e.message, done, total: ms.length }) : e.message);
  } finally {
    c.saving--;
    if (last && cur === c && !c.saving) adopt(c, last);
    if (cur === c) showStatus(c);
  }
}

// import: session file
async function importSessionFile(file) {
  let parsed;
  try { parsed = parseSessionFile(await file.text()); } catch (e) { toast(`${file.name}: ${e.message}`, { err: true }); return; }
  const { body } = parsed;
  // the server rejects a whole request for one bad item: leave those out here and say how many
  const spots = validItems(body.spots, { measurement: false }), valid = validItems(parsed.measurements);
  body.spots = spots.items;
  if (!body.created_by) body.created_by = getName();
  toast(t('Importing {file}…', { file: file.name }), { ms: 0 });
  let r;
  try { r = await createSession(body); } catch (e) { toast(t('Import failed: {msg}', { msg: e.message }), { err: true }); return; }
  track('session_create', { session: r.id, props: { import: true } });
  const ms = valid.items.slice(0, MAX_READINGS), chunks = chunkItems(ms, CHUNK);
  let done = 0, lost = 0;
  for (let i = 0; i < chunks.length;) {
    try {
      await patchSession(r.id, r.edit_key, { measurements: chunks[i] });
      done += chunks[i].length; i++;
      toast(t('Importing {file}… {done} / {total} readings', { file: file.name, done, total: ms.length }), { ms: 0 });
    } catch (e) {
      const from = done + lost + 1, to = done + lost + chunks[i].length;
      const choice = await ask(t('Adding readings failed'), t('Readings {from}–{to} of {total} were not added: {msg}', { from, to, total: ms.length, msg: e.message }),
        [[t('Retry'), 'retry'], [t('Skip these {n}', { n: chunks[i].length }), 'skip'], [t('Stop here'), 'stop']]);
      if (choice === 'skip') { lost += chunks[i].length; i++; } else if (choice === 'stop') { lost = ms.length - done; break; }
    }
  }
  const left = [
    spots.dropped + valid.dropped ? t('{n} invalid items left out', { n: spots.dropped + valid.dropped }) : '',
    valid.items.length > ms.length ? t('{n} readings over the limit left out', { n: valid.items.length - ms.length }) : '',
    lost ? t('{n} readings not added after an error', { n: lost }) : ''].filter(Boolean);
  toast(`${t('Imported “{title}”', { title: body.title })}${done ? t(' with {n} readings', { n: done }) : ''}${left.length ? ` (${left.join('; ')})` : ''}.`, { err: !!lost, ms: left.length ? 10000 : 4000 });
  go(r.id);
}

// drag and drop
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dropEl.textContent = cur?.editable ? t('Drop to import readings (CSV, GeoJSON, KML / KMZ, GeoTIFF) or a session file') : t('Drop a session file (JSON) to import it');
  dropEl.hidden = false;
});
dropEl.addEventListener('dragleave', () => { dropEl.hidden = true; });
document.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dropEl.hidden = true;
  const f = e.dataTransfer.files[0];
  if (f) routeFile(f);
});

async function routeFile(f) {
  const name = f.name.toLowerCase();
  if (name.endsWith('.json')) {
    let raw = null;
    try { raw = JSON.parse(await f.text()); } catch { /* not JSON: let the parser report it */ }
    if (raw && raw.type !== 'FeatureCollection') { importSessionFile(f); return; }
  }
  if (!cur?.editable) { toast(t('Open a session you can edit to import readings into it.'), { err: true }); return; }
  importReadingsFile(f);
}

// keyboard
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!dialog.hidden) { hideDialog(); return; }
    if (menuEl) { closeMenu(); return; }
    if (!$('layers').hidden) { $('layers').hidden = true; return; }
    if (placeForm) { closePlaceForm(); return; }
    if (cur && cur.mode !== 'select') { setMode('select'); return; }
    if (cur?.selected && !e.target.closest?.('input, textarea, select')) { pick(null); return; }
    return;
  }
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]') || e.ctrlKey || e.metaKey || e.altKey || !dialog.hidden) return;
  const c = cur;
  if (!c?.editable) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && c.selected) {
    // only with the focus on the page or the map: Delete on a focused button or list row is not a delete
    if (e.target === document.body || e.target === document.documentElement || mapEl.contains(e.target) || globeEl.contains(e.target)) { e.preventDefault(); deleteItem(c.selected); }
    return;
  }
  const k = e.key.toLowerCase();
  if (k === 'v') setMode('select');
  else if (k === 's' && !is3d) setMode('spot');
  else if (k === 'r' && !is3d) setMode('reading');
});

// share
let dialogClosed = null; // ask(): what closing the dialog without a choice means
function hideDialog() {
  dialog.hidden = true; dialog.replaceChildren();
  const f = dialogClosed; dialogClosed = null; f?.();
}
/** Modal question; resolves with the value of the chosen [label, value]; Esc counts as the last choice. */
function ask(title, text, choices) {
  return new Promise((resolve) => {
    hideDialog();
    const box = el('div', { className: 'dlg glass', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title },
      el('h2', { textContent: title }), el('p', { className: 'muted', textContent: text }),
      el('div', { className: 'btn-row' }, ...choices.map(([label, v], i) => button(label, () => { dialogClosed = null; hideDialog(); resolve(v); }, i ? 'btn' : 'btn btn-primary'))));
    dialogClosed = () => resolve(choices.at(-1)[1]);
    dialog.onclick = null;
    dialog.replaceChildren(box);
    dialog.hidden = false;
    box.querySelector('button').focus();
  });
}
function openShare(c) {
  const { id, key, s } = c;
  const name = s.title || t('Session');
  const originIn = el('input', { type: 'text', value: location.origin, 'aria-label': t('Address the phone uses') });
  const img = el('img', { alt: t('QR code: operator link'), width: 260, height: 260 });
  const link = el('code', { className: 'share-link' });
  const acts = qrActions(name);
  const mlink = el('code', { className: 'share-link' });
  const mcopy = button(t('Copy manager link'), null);
  const loc = () => ({ origin: originIn.value.trim().replace(/\/+$/, ''), pathname: location.pathname });
  let opKey = null;   // the operator key (lets the crew's phones report progress), fetched below
  const refresh = () => {
    const o = loc();
    // the edit key (?key=) makes the server put the operator key in the QR code
    const src = `/api/sessions/${id}/qr.svg?origin=${encodeURIComponent(o.origin)}${key ? `&key=${encodeURIComponent(key)}` : ''}`;
    img.src = src;
    const up = uploadedSite(s);
    // the QR code's link: the chooser page (open.html) with the operator link's query
    link.textContent = chooserUrl(operatorLink(id, o, opKey) + (up ? `&results=${encodeURIComponent(up.resultsUrl)}` : ''));
    acts.set(link.textContent, src);
    mlink.textContent = managerLink(id, key, o);
  };
  mcopy.addEventListener('click', async () => {
    mcopy.textContent = (await copyLink(mlink.textContent)) ? t('Copied') : t('Select and copy the text');
    setTimeout(() => { mcopy.textContent = t('Copy manager link'); }, 1500);
  });
  originIn.addEventListener('change', refresh);
  refresh();
  fetchOperatorKey(id, key).then((k) => { if (k) { opKey = k; refresh(); } acts.ready(true); });
  track('share_open', { session: id });
  const box = el('div', { className: 'dlg glass share-site', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Share session') },
    el('h2', { textContent: t('Share “{name}”', { name }) }),
    el('p', { className: 'muted', textContent: t('The crew scans this with the phone camera. Operators see the plan and report progress; they cannot change it.') }),
    el('div', { className: 'qr' }, img, link),
    acts.row,
    el('div', { className: 'btn-row' }, button(t('Close'), hideDialog)),
    field(t('Phone opens (change to the LAN or public address)'), originIn),
    el('details', { className: 'disclosure inner mgr' }, el('summary', { textContent: t('Manager link (can edit)') }),
      el('div', { className: 'group' },
        el('p', { className: 'warn', textContent: t('Anyone with this link can change or delete the session. Send it only to another manager, never to the crew.') }),
        mlink, mcopy)));
  dialog.onclick = (e) => { if (e.target === dialog) hideDialog(); };
  dialog.replaceChildren(box);
  dialog.hidden = false;
  acts.focus();
}

// go
flat.setBasemap(prefs.basemap);
applyOverlays();
renderLegend();
if (!prefs.side) setSide(false);
track('page_view', { session: roleFromSearch(location.search).sessionId });
route();
{ // from the start page: ?new=1 opens "Import dataset", ?site=<id>&share=1 that site's share dialog
  const q = new URLSearchParams(location.search), wantsNew = q.get('new') === '1';
  const shareFor = q.get('share') === '1' ? sites.find((x) => x.id === urlSite) : null;
  if (q.has('new') || q.has('share')) { q.delete('new'); q.delete('share'); history.replaceState(null, '', `manage.html${q.size ? `?${q}` : ''}`); }
  if (wantsNew) newSite();
  else if (shareFor) shareSite(shareFor);
}

// tutorial
const tutorial = createTutorial({
  // the site / session / new-site steps point at the list: leave an open session for them
  onStep: (step) => { if (cur && ['site', 'view', 'session', 'new-site'].includes(step.id)) go(null); },
});
$('tut-btn').addEventListener('click', () => { toastEl.hidden = true; tutorial.start(); });
if (shouldOfferTutorial()) {
  markTutorialSeen(); // offered once; the “?” button stays
  toast(t('New here? A short tour shows how sites and sessions work.'), { ms: 20000, actions: [[t('Take the tour'), () => tutorial.start()], [t('Not now'), () => {}]] });
}
