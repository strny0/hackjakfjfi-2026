// manage.html shared state: page elements, preferences, toast, the dialog, the sites and their loaded results.
import { loadResults, resultsUrlFromLocation } from '../core/data.js';
import { el } from '../ui/glass.js';
import { fmtValue } from '../ui/hud.js';
import { hotspotName } from '../core/overlay-math.js';
import { apiHeaders } from '../share/identity.js';
import { BUILTIN_ID, ADMIN_TOKEN_KEY, shapeSites, makeFrame, filterSites } from './manage-sites.js';
import { BASEMAPS } from './manage-map.js';
import { DEFAULT_DOMAIN, readPrefs } from './manage-core.js';
import { SPOT_COLORS } from '../core/palette.js';
import { t } from '../i18n/i18n.js';

const PREFS_KEY = 'hotspots.digmap.prefs';

export const $ = (id) => document.getElementById(id);
const sideBody = $('side-body'), titleEl = $('title'), live = $('live'), dialog = $('dialog'), stage = $('stage');
const mapEl = $('map'), globeEl = $('globe'), modebar = $('modebar'), legend = $('legend'), panel = $('panel');
const toastEl = $('toast'), dropEl = $('drop'), note3d = $('note3d');
export { sideBody, titleEl, live, dialog, stage, mapEl, globeEl, modebar, legend, panel, toastEl, dropEl, note3d };

export const fmtTime = (t) => (t ? new Date(t * 1000).toLocaleString([], { year: '2-digit', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–');
export const field = (label, input, cls = 'field') => el('label', { className: cls }, el('span', { textContent: label }), input);
export const button = (text, onclick, cls = 'btn', props = {}) => el('button', { type: 'button', className: cls, textContent: text, onclick, ...props });
export const diamond = (kind) => el('i', { className: 'dia', style: `background:${SPOT_COLORS[kind] || SPOT_COLORS.pit}`, 'aria-hidden': 'true' });

export const prefs = readPrefs(() => localStorage.getItem(PREFS_KEY), BASEMAPS);
export const savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage off */ } };

let toastTimer = null;
/** actions: [[label, fn], …] as buttons after the text; a click hides the toast and calls fn. */
export function toast(msg, { err = false, ms = 4000, actions = [] } = {}) {
  toastEl.replaceChildren(el('span', { textContent: msg }),
    ...actions.map(([label, fn]) => button(label, () => { toastEl.hidden = true; clearTimeout(toastTimer); fn(); }, 'btn btn-s')));
  toastEl.classList.toggle('err', err);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
}

let dialogClosed = null; // what closing the open dialog (Esc, Close, a click outside) also does
export function hideDialog() {
  dialog.hidden = true; dialog.replaceChildren();
  const f = dialogClosed; dialogClosed = null; f?.();
}
/** Show box in the dialog. onClose: runs when it closes; modal: a click outside does not close it; stack: replace
 *  the open dialog without running its onClose (the share dialog over the New site wizard). */
export function showDialog(box, { onClose = null, modal = false, stack = false } = {}) {
  if (stack) dialogClosed = null;
  hideDialog();
  dialogClosed = onClose;
  dialog.onclick = modal ? null : (e) => { if (e.target === dialog) hideDialog(); };
  dialog.replaceChildren(box);
  dialog.hidden = false;
}

export function adminToken() { try { return sessionStorage.getItem(ADMIN_TOKEN_KEY) || ''; } catch { return ''; } }
export function setAdminToken(v) {
  try { if (v) sessionStorage.setItem(ADMIN_TOKEN_KEY, v); else sessionStorage.removeItem(ADMIN_TOKEN_KEY); } catch { /* storage off */ }
}

const BUILTIN_URL = resultsUrlFromLocation(location);
const NO_FRAME = makeFrame(null, null);
export const urlSite = new URLSearchParams(location.search).get('site');

/** Page state shared by the manage-*.js modules. */
export const app = {
  flat: null, // the flat map, drawing data where the site frame places it (manage-sites.js framedMap)
  rawMap: null, // the flat map without the site frame: real-world positions (links, overview, 3D)
  analysis: null, frame: NO_FRAME, sitesApi: null, sites: shapeSites(null, null, BUILTIN_URL),
  builtinM: null, // the built-in results manifest (the wizard's NTK preset)
  siteSel: urlSite || prefs.site || BUILTIN_ID,
  cur: null, // the open session: {id, key, s, editable, selected, tab, q, minDose, sort, mode, saving, failed, chain, ui, …}
  viewToken: 0, domain: [...DEFAULT_DOMAIN],
  is3d: false, g3d: null,
  overviewOn: false, // map events can come during the start-up awaits
  fittedSite: null, // the list centres the map on a site once, not on every return to the list
  focusTitleOnOpen: false,
};

export const curSite = () => { const l = filterSites(app.sites); return l.find((x) => x.id === app.siteSel) || l[0] || app.sites[0]; };
export const uploadedSite = (s) => app.sites.find((x) => !x.builtin && x.id === s?.site) || null;

export const siteCache = new Map(); // results URL -> Promise<analysis | null>
/** A site's results as the map shows them: {m, info, hotspots, hasDose, hasIso, doseUrl, isoUrl, isoData}, or null. */
export function loadSite(url) {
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
export async function fetchSites() {
  try {
    const r = await fetch('/api/sites', { cache: 'no-store', headers: apiHeaders() }); // the uid: own and joined sites
    app.sitesApi = r.ok ? await r.json() : null;
  } catch { app.sitesApi = null; }
  app.builtinM = (await loadSite(BUILTIN_URL))?.m ?? null;
  app.sites = shapeSites(app.sitesApi, app.builtinM, BUILTIN_URL);
  return app.sites;
}

const frames = new WeakMap(); // manifest -> Map(placement id -> frame): one frame object per placement (map caches)
export function frameOf(m, sid) {
  if (!m) return NO_FRAME;
  if (!frames.has(m)) frames.set(m, new Map());
  const per = frames.get(m);
  if (!per.has(sid)) per.set(sid, makeFrame(m, sid));
  return per.get(sid);
}
/** Manifest site that places session site s (an uploaded site's id, room: the manifest's default). */
export const placementOf = (a, s) => (a?.m.sites?.[s] ? s : a?.m.default_site ?? null);
export const siteIds = () => (app.analysis ? [...Object.keys(app.analysis.m.sites || {}), 'room'] : ['room']);
export const landmarksOf = (site, a = app.analysis) => (a?.m.sites?.[site]?.calibration_points ?? []).map((c) => ({ lat: c.lat, lon: c.lon, label: c.label ?? '' }));
