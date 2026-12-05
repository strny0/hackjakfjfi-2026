// Share QR landing page (open.html): the shared site or dig session with a short preview, and three choices: AR on
// site (the start page, as the QR code opened before), Tabletop (open-core.js tabletopPlan: the splat AR table where
// the site has a photo scan, else the indoor room test, else the simulator's tabletop view), or Cancel. A link with
// the site's share key (?key=) adds this device to the site's editors and offers a fourth choice: site management.
import { t, tn } from '../i18n/i18n.js';
import { loadResults } from '../data.js';
import { siteMapper } from '../core/geo.js';
import { apiHeaders } from './identity.js';
import { isAppleMobile } from '../ar/ios-xr.js';
import { arHref, cancelHref, joinOutcome, manageHref, parseShare, previewOf, shownSite, tabletopPlan } from './open-core.js';
import { fetchSession } from './session.js';
import { scanNearSite } from '../sim/site3d-core.js';
import { arModeText, uploadedSiteId } from '../site-picker.js';
import { listScenes } from '../sim/splat-source.js';
import { chooseArMode } from '../ar/xr-math.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const share = parseShare(location.search);
const timeout = (p, ms, v = null) => Promise.race([p, new Promise((r) => setTimeout(() => r(v), ms))]);

$('go-ar').href = arHref(location.search);
$('go-cancel').href = cancelHref();
$('open-name').textContent = t('Loading…');
if (share.session) {
  $('ar-meta').textContent = t('Join the dig session at the site: the dig plan and the survey results on the ground.');
}

/** WebXR AR here ('webxr'), in Needle's App Clip from iPhone / iPad Safari ('clip'), or none: start.js detectAr. */
async function detectXr() {
  const apple = isAppleMobile();
  for (let w = 0; !navigator.xr && apple && w < 3000; w += 250) await new Promise((r) => setTimeout(r, 250));
  let xrSupported = false;
  if (navigator.xr?.isSessionSupported) {
    xrSupported = await timeout(navigator.xr.isSessionSupported('immersive-ar').catch(() => false), 4000);
  }
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const choice = chooseArMode({ params, hasXr: !!navigator.xr, xrSupported, secure: globalThis.isSecureContext !== false,
    ios: ios && !xrSupported, tryXr: apple });
  $('ar-mode').textContent = arModeText(choice, params.get('dev') === '1');
  if (choice.mode === 'webxr') return 'webxr';
  return params.get('fakeios') === '1' || (apple && !navigator.xr) ? 'clip' : 'none';
}

/** The uploaded site's /api/sites entry (name, created, results_url), or null. */
async function apiSite(id) {
  if (!id) return null;
  const api = await fetch('/api/sites', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const listed = (Array.isArray(api?.sites) ? api.sites : []).find((s) => s?.id === id && !s.builtin);
  if (listed) return listed;
  // a view-only phone (crew QR code) does not get the site in its list: the public job status has its name
  const job = await fetch(`/api/sites/${encodeURIComponent(id)}/job`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return job?.name ? { id, name: job.name, created: job.created } : null;
}

/** Results, site and preview of the shared link: {results, resultsHref, resolved, siteId, preview}. */
async function loadShared() {
  const session = share.session ? await fetchSession(share.session) : null;
  const wanted = session?.site || share.site;
  let resultsHref = share.results || '../results/', resolved = null;
  let results = await loadResults(resultsHref);
  // A link without ?results= whose site is an uploaded one (an older session QR code): that site's results.
  let api = null;
  if (!share.results && wanted && !results.manifest.sites?.[wanted] && !['room', 'my-location'].includes(wanted)) {
    api = await apiSite(wanted);
    if (api?.results_url && api.state === 'done') {
      resolved = resultsHref = api.results_url;
      results = await loadResults(resultsHref);
    }
  }
  if (!api) api = await apiSite(uploadedSiteId(resultsHref));
  const siteId = shownSite(results.manifest, wanted);
  let hotspotsTotal = null;
  if (results.manifest.hotspots) {
    hotspotsTotal = await results.json(results.manifest.hotspots).then((g) => g?.features?.length ?? null).catch(() => null);
  }
  const preview = previewOf({ manifest: results.manifest, siteId, hotspotsTotal, apiSite: api, session, resultsHref });
  return { results, resolved, siteId, preview };
}

function showPreview(p) {
  $('open-name').textContent = p.name || t('Shared site');
  if (p.name) { const u = new URL($('go-ar').href); u.searchParams.set('name', p.name); $('go-ar').href = u.href; }
  $('open-sub').textContent = p.sub || '';
  document.title = `${p.name} · Hotspots AR`;
  const chips = [];
  if (p.hotspots != null) chips.push([tn(p.hotspots, '{n} hotspot', '{n} hotspots'), 'hot']);
  if (p.date) chips.push([p.date.toLocaleDateString(document.documentElement.lang || undefined, { day: 'numeric', month: 'short', year: 'numeric' }), '']);
  $('open-meta').replaceChildren(...chips.map(([text, cls]) => Object.assign(document.createElement('span'), { className: `open-chip ${cls}`.trim(), textContent: text })));
}

/** The site's photo scan id for the splat AR table, or null (no scan near its data, index unreachable). */
async function sceneFor(results, siteId) {
  try {
    const m = results.manifest, mapper = siteMapper(m, siteId);
    const corners = m.grid.corners_wgs84.map(([lo, la]) => mapper.toSite(la, lo));
    return scanNearSite(await timeout(listScenes(), 6000, []), corners)?.id || null;
  } catch { return null; }
}

const TABLE_TEXT = {
  splat: t('Put the 3D photo scan of the site on a table, with the dose painted on it, isolines and hotspots.'),
  room: t('Indoor test: the survey results shrunk to 3 m on the floor, placed with two tape marks.'),
  sim: t('No AR on this device: a 3D model of the site with the results, to turn on the screen.'),
};

function showTable(plan, xr) {
  const a = $('go-table');
  a.href = plan.href;
  a.classList.remove('busy');
  a.removeAttribute('aria-busy');
  a.dataset.kind = plan.kind;
  $('table-meta').textContent = TABLE_TEXT[plan.kind] + (xr === 'clip' && plan.kind !== 'sim' ? ` ${t('Opens in the App Clip.')}` : '');
  $('go-screen').hidden = !plan.alt;
  if (plan.alt) $('go-screen').href = plan.alt;
}

/** With the site's share key: add this device to the site's editors (idempotent), then offer site management; a
 *  rejected key says why and stays view only. No key: view only, nothing shown. */
async function joinSite() {
  if (!share.key || !share.site) return;
  let status = 0, body = null;
  try {
    const r = await fetch(`/api/sites/${encodeURIComponent(share.site)}/join`, { method: 'POST',
      headers: { ...apiHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ key: share.key }) });
    status = r.status;
    body = await r.json().catch(() => null);
  } catch { /* offline: view only */ }
  const { edit, reason } = joinOutcome(status, body);
  if (edit) {
    $('go-manage').href = manageHref(share.site);
    $('go-manage').hidden = false;
  } else if (!$('open-msg').textContent) { // a load error says more
    $('open-msg').textContent = reason;
  }
}

async function init() {
  const xrP = detectXr().catch(() => 'none');
  joinSite();
  let shared = null;
  try {
    shared = await loadShared();
    showPreview(shared.preview);
  } catch (e) {
    $('open-name').textContent = t('Shared site');
    $('open-msg').textContent = t('Could not load the site: {err}', { err: e?.message || e });
    $('open-msg').classList.add('err');
  }
  const [xr, scene] = await Promise.all([xrP, shared ? sceneFor(shared.results, shared.siteId) : null]);
  showTable(tabletopPlan({ search: location.search, here: location.href, siteId: shared?.siteId ?? share.site, scene, xr,
    results: shared?.resolved ?? null }), xr);
  globalThis.hotspotsOpen = { share, shared, xr, scene };
}
init();
