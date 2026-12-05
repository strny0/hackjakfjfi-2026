// The share QR code's landing page (open.html, js/share/open.js) without the DOM (node tests): what the link carries and
// where each choice goes. The QR codes (hotspots/sites.py, sessions.py chooser_url) carry the start page's link with
// open.html in place of the folder, so the query is the start page's own: ?site=, ?results=, ?session=&role=.
//   Open AR on site  the start page with that query (what the QR code opened before the chooser)
//   Tabletop         the best table / floor view this device and site allow (tabletopPlan)
//   Site management  manage.html with the site selected, once the link's share key (?key=) added this device to
//                    the site's editors (POST /api/sites/<id>/join, joinOutcome); no key or a rejected one: view only
//   Cancel           the start page with nothing picked
import { t } from '../i18n/i18n.js';
import { appClipHref } from '../ar/ios-xr.js';
import { sessionIdFromSearch } from './session.js';
import { presetSite, siteTitle, uploadedSiteId } from '../site-picker.js';

/** The chooser's URL for a start page link (same query): /web/?q or /web/index.html?q -> /web/open.html?q. */
export function chooserUrl(startHref, base = globalThis.location?.href) {
  const u = new URL(startHref, base);
  u.pathname = u.pathname.replace(/\/(?:index\.html)?$/, '/open.html');
  return u.href;
}

const KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

/** What a share link names: {session, site, results, key} (null when absent; a malformed session id or key is null). */
export function parseShare(search) {
  const q = new URLSearchParams(search || '');
  const key = q.get('key');
  return { session: sessionIdFromSearch(search), site: q.get('site') || null, results: q.get('results') || null,
    key: key && KEY_RE.test(key) ? key : null };
}

/** "View / edit in site management": the sites page with this site selected (manage.js reads ?site=). */
export const manageHref = (siteId) => `manage.html?site=${encodeURIComponent(siteId)}`;

/** The join call's answer (HTTP status, JSON body; status 0: no answer) -> {edit, reason}: edit access on this device,
 *  or why not (the site can still be viewed). */
export function joinOutcome(status, body) {
  if (status === 200 && body?.ok) return { edit: true, reason: '' };
  if (status === 403) return { edit: false, reason: t('This share link is not valid any more: ask the owner for a new one. You can still view the site.') };
  if (status === 409) return { edit: false, reason: t('This site is already shared with the most devices it allows: ask the owner to make room. You can still view the site.') };
  if (status === 404) return { edit: false, reason: t('This site is not on the server any more.') };
  return { edit: false, reason: t('Could not add the site to this device: you can still view it.') };
}

const qs = (q) => { const s = q.toString(); return s ? `./?${s}` : './'; };

/** "Open AR on site": the start page with the link's query plus go=1, which strips the start page down to this
 *  site's Start AR button (start.js): one more tap, because a WebXR session cannot start without one. */
export function arHref(search) {
  const q = new URLSearchParams(search || '');
  q.set('go', '1');
  return qs(q);
}

/** Cancel: the start page with nothing picked or launched. */
export const cancelHref = () => './';

/** The site the data are shown on: the link's site when the manifest has it, else the manifest's default site (an
 *  uploaded site's id stands for it, site-picker.js uploadedSiteId). */
export function shownSite(manifest, wanted) {
  return wanted && manifest?.sites?.[wanted] ? wanted : presetSite(manifest);
}

/**
 * The Tabletop choice for this device and site: {kind, href, alt}.
 *   splat  the splat editor's AR table (splat.html?ar=1): the site's Gaussian-splat photo scan as a round diorama on
 *          a table, dose painted on it, isolines and hotspots. Only where a scan exists (scene); WebXR AR with hit test.
 *   room   the indoor room test (start page ?site=room in AR): any site's data shrunk to 3 m on the floor between
 *          two tape marks; WebXR AR (position tracking).
 *   sim    the simulator's tabletop view (start page ?mode=sim&view=tabletop): 3D on the screen, no AR, anywhere.
 * xr: 'webxr' (WebXR AR here), 'clip' (iPhone / iPad Safari: WebXR in Needle's App Clip, href opens it) or 'none'.
 * here: this page's absolute URL (App Clip links must be absolute). alt: the on-screen 3D view when kind is not sim.
 * results: the results URL when the link lacked it (resolved for an uploaded site), else null.
 */
export function tabletopPlan({ search, here, siteId, scene = null, xr = 'none', results = null }) {
  const start = new URLSearchParams(search || '');
  if (results && !start.get('results')) start.set('results', results);
  const sim = new URLSearchParams(start);
  sim.set('mode', 'sim'); sim.set('view', 'tabletop');
  if (scene) sim.set('splat', '1');
  const simHref = qs(sim);
  const clip = (href) => (xr === 'clip' ? appClipHref(new URL(href, here).href) : href);
  if (xr === 'none') return { kind: 'sim', href: simHref, alt: null };
  if (scene) {
    const q = new URLSearchParams();
    if (start.get('results')) q.set('results', start.get('results'));
    if (siteId) q.set('site', siteId);
    q.set('scene', scene); q.set('ar', '1');
    return { kind: 'splat', href: clip(`splat.html?${q}`), alt: simHref };
  }
  const room = new URLSearchParams(start);
  for (const k of ['session', 'edit', 'role', 'view', 'at', 'key']) room.delete(k);   // the room test is not a session pick
  room.set('site', 'room'); room.set('mode', 'ar');
  return { kind: 'room', href: clip(qs(room)), alt: simHref };
}

/** Date of a created / generated stamp: epoch seconds (sessions), ms, or an ISO string; null when unreadable. */
export function stampDate(v) {
  if (v == null || v === '') return null;
  const d = typeof v === 'number' ? new Date(v < 1e11 ? v * 1000 : v) : new Date(String(v));
  return Number.isFinite(d.getTime()) ? d : null;
}

/**
 * Preview card data: {name, sub, hotspots, date}.
 * manifest: the results manifest; hotspotsTotal: features in its hotspots layer (null if unknown); apiSite: the
 * /api/sites entry of an uploaded site (name, created) or null; session: the dig session or null; resultsHref: the
 * results URL (tells an uploaded site).
 */
export function previewOf({ manifest, siteId, hotspotsTotal = null, apiSite = null, session = null, resultsHref = null }) {
  const uploaded = uploadedSiteId(resultsHref);
  const siteName = apiSite?.name || (!uploaded && siteTitle(siteId) ? t(siteTitle(siteId)) : manifest?.name || siteId || '');
  const dig = Array.isArray(session?.hotspots) ? new Set(session.hotspots.map(String)).size : 0;
  return {
    name: session?.title || siteName,
    sub: session ? siteName : '',
    hotspots: dig || hotspotsTotal,
    date: stampDate(session?.created ?? apiSite?.created ?? manifest?.generated),
  };
}
