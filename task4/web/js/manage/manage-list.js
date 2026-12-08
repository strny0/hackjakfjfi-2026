// manage.html list view: routing, the sites and their sessions, the overview of every site on the map, site actions.
import { el } from '../ui/glass.js';
import { t, tn } from '../i18n/i18n.js';
import { mySessions, forgetSession, editKeyFor, roleFromSearch, apiHeaders } from '../share/identity.js';
import { fetchSession } from '../share/session.js';
import { duplicateBody, createSession, deleteSession, fetchMine } from '../share/session-edit.js';
import { track } from '../share/analytics.js';
import { listScenes } from '../ui/splat-source.js';
import {
  BUILTIN_ID, FORMATS, PLACEMENT_TEXT, siteViewLinks, siteViewReason, sessionsOfSite, siteStateText, siteOpenLink, siteFootprint, siteAt,
  sitesBounds, siteScan, ZOOM_3D_OFFER, filterSites, evictedNotice,
} from './manage-sites.js';
import { mergeSessionRows, filterSessions, ringMid, clearOffset } from './manage-core.js';
import { openSiteWizard } from './manage-wizard.js';
import {
  app, prefs, savePrefs, toast, showDialog, hideDialog, adminToken, setAdminToken, button, fmtTime, titleEl, sideBody, stage, mapEl, dialog,
  toastEl, curSite, uploadedSite, loadSite, fetchSites, siteCache, urlSite, landmarksOf,
} from './manage-app.js';
import { openSession, leaveSession } from './manage-session.js';
import { showSite, fitSite } from './manage-layers.js';
import { shareSite, exportSite } from './manage-share.js';

// routing
export function route() {
  const { sessionId, editKey } = roleFromSearch(location.search);
  const qSite = new URLSearchParams(location.search).get('site');
  if (qSite && !sessionId) app.siteSel = qSite;
  if (editKey) history.replaceState(null, '', `manage.html?session=${sessionId}`); // keep the key out of the address bar
  if (sessionId) openSession(sessionId, editKey || editKeyFor(sessionId));
  else showList();
}
export function go(id) {
  history.pushState(null, '', id ? `manage.html?session=${encodeURIComponent(id)}` : siteHref(app.siteSel));
  route();
}

const siteHref = (id) => (id && id !== BUILTIN_ID ? `manage.html?site=${encodeURIComponent(id)}` : 'manage.html');
function selectSite(id) {
  app.siteSel = id; prefs.site = id; savePrefs();
  if (app.cur) { go(null); return; }
  history.replaceState(null, '', siteHref(id));
  showList();
}

// sites + sessions list
const listState = { q: '', mine: false, sites: 'all' }; // sites: 'all' | 'mine' | 'shared' (filterSites)
let overviewFitted = false;

async function showList() {
  leaveSession();
  const token = ++app.viewToken;
  titleEl.textContent = t('Site management');
  document.title = t('Hotspots · Site management');
  const site = curSite();
  app.siteSel = site.id;
  const q = el('input', { type: 'search', placeholder: t('Search title…'), value: listState.q, 'aria-label': t('Search sessions') });
  const mine = el('input', { type: 'checkbox', checked: listState.mine });
  const siteList = el('ul', { className: 'site-list' });
  const list = el('ul', { className: 'sess-list' }, el('li', { className: 'muted pad', textContent: t('Loading…') }));
  const note = el('p', { className: 'muted small', hidden: true });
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
      el('dt', { textContent: t('Import readings… (in a session)') }), el('dd', { textContent: t(FORMATS.readings) })));
  sideBody.replaceChildren(
    el('section', { className: 'sm-sec', 'data-tut': 'sites' },
      el('div', { className: 'sm-head' }, el('h2', { textContent: t('Sites') }), el('span', { className: 'muted small', textContent: t('a dataset and where it is shown') })),
      el('p', { className: 'muted small sm-intro', textContent: t('Import a dataset to add a site. Then manage, edit and view your sites, and share them.') }),
      newSiteBtn,
      app.sites.some((x) => x.mine || x.shared) ? siteFilter : null,
      siteList),
    el('section', { className: 'sm-sec', 'data-tut': 'sessions' },
      el('div', { className: 'sm-head' }, el('h2', { textContent: t('Sessions') }), el('span', { className: 'muted small', textContent: t('on {name}', { name: site.name }) })),
      el('div', { className: 'row2' }, newBtn),
      el('div', { className: 'filter-row' }, q, el('label', { className: 'chk', title: t('Only sessions this browser can edit') }, mine, el('span', { textContent: t('Mine') }))),
      note,
      list),
    formats);

  let rows = [], scope = 'all';
  const drawSites = () => {
    const shown = filterSites(app.sites, listState.sites);
    siteList.replaceChildren(...shown.map((x) => siteCard(x, x.id === site.id, sessionsOfSite(rows, app.sites, x.id).length, scope)),
      ...(shown.length ? [] : [el('li', { className: 'muted pad', textContent: listState.sites === 'shared'
        ? t('No site is shared with you yet. Scan a site\'s share QR code to add it here.') : t('You have not uploaded a site yet: “+ Import dataset” adds one.') })]));
  };
  drawSites();
  watchSites(token);
  (async () => { // the site's results on the map
    const a = site.ready ? await loadSite(site.resultsUrl) : null;
    if (token !== app.viewToken) return;
    showSite(a, site.placement ?? null); // a named placement: the built-in results drawn where it puts them
    app.flat.setLandmarks(landmarksOf(site.placement ?? app.analysis?.m.default_site));
    drawOverview();
    const first = !overviewFitted; // only the page's first list shows every site; a picked site is fitted after that
    overviewFitted = true;
    if (app.fittedSite !== site.id) app.fittedSite = site.id; else return loadFootprints().then(() => token === app.viewToken && drawOverview());
    if (first && !urlSite && filterSites(app.sites).length > 1) { // no site asked for: every site at once
      await loadFootprints();
      if (token !== app.viewToken) return;
      drawOverview();
      fitAll();
    } else {
      fitSite(site, a);
      await loadFootprints();
      if (token === app.viewToken) drawOverview();
    }
  })();

  ({ rows, scope } = await loadSessionRows());
  if (token !== app.viewToken) return;
  drawSites();
  if (scope !== 'all') { note.hidden = false; note.textContent = t('This server lists only the sessions this browser created or holds a key for.'); }
  const siteRows = sessionsOfSite(rows, app.sites, site.id);
  const draw = () => {
    const shown = filterSessions(siteRows, listState.q, { mine: listState.mine });
    const head = siteViewRow(site);
    if (!site.ready) {
      list.replaceChildren(head, el('li', { className: 'empty', textContent: site.state === 'failed'
        ? t('Processing failed: “Log…” on the site card shows why. Delete the site and upload again.')
        : t('This site is being processed. Sessions can be planned when it is ready (“Progress…” on the site card).') }));
      return;
    }
    if (!siteRows.length) { list.replaceChildren(head, el('li', { className: 'empty', textContent: t('No sessions on {name} yet. “+ New session” plans one (spots to dig, readings).', { name: site.name }) })); return; }
    if (!shown.length) { list.replaceChildren(head, el('li', { className: 'muted pad', textContent: t('No session matches.') })); return; }
    list.replaceChildren(head, ...shown.map((r) => sessionRow(r, scope)));
  };
  q.addEventListener('input', () => { listState.q = q.value; draw(); });
  mine.addEventListener('change', () => { listState.mine = mine.checked; draw(); });
  draw();
}

// overview: every site on the map, the site under the map centre, 3D at the map centre
const footprints = {}; // site id -> its data area where it is shown ([[lon, lat]…], real world) or null
let pendingPlace = null; // the New site wizard's placement {lat, lon, landmarks}
async function loadFootprints() {
  await Promise.all(app.sites.filter((x) => x.ready && !(x.id in footprints)).map(async (x) => {
    const a = await loadSite(x.resultsUrl);
    footprints[x.id] = a ? siteFootprint(a.m, x.placement) : null;
  }));
}

function drawOverview() {
  const list = filterSites(app.sites).map((x) => ({ id: x.id, name: x.name, footprint: footprints[x.id] || null, on: x.id === app.siteSel,
    center: footprints[x.id] ? ringMid(footprints[x.id]) : x.center })).filter((x) => x.center);
  if (pendingPlace) list.push({ id: '__new', name: t('New site'), center: pendingPlace, footprint: null, pending: true, points: pendingPlace.landmarks || [] });
  app.rawMap?.setSites?.(list, (id) => { app.fittedSite = null; selectSite(id); });
  syncWalk(); // the data areas are in: a scan near one counts
}
function fitAll() {
  const b = sitesBounds(filterSites(app.sites), footprints);
  if (b) app.rawMap.fitBounds?.(b, { duration: 0, maxZoom: 18 });
}

let scenes = []; // Gaussian splat scans (splat-source.js): Walk in 3D is on for a site with one
listScenes().then((x) => { scenes = Array.isArray(x) ? x : []; syncWalk(); onMapView(); }).catch(() => {});
const hasScan = (x) => !!siteScan(x, footprints[x.id], scenes);
/** Walk in 3D of site x (site3d.html, the map turning into its scan; Back returns here): off without a scan. */
function walkButton(x, label, cls) {
  const b = button(label, (e) => { e.stopPropagation(); location.href = siteLinksHere(x).walk; }, cls, { 'data-walk': x.id });
  setWalk(b, hasScan(x));
  return b;
}
function setWalk(b, on) {
  b.disabled = !on;
  b.title = on ? t('View the photo scan of the site (its Back link returns here)') : t('No photo scan at this site');
}
/** The scans or the sites' data areas arrived: the Walk in 3D buttons on or off. */
function syncWalk() {
  for (const b of document.querySelectorAll('[data-walk]')) { const x = app.sites.find((s) => s.id === b.dataset.walk); if (x) setWalk(b, hasScan(x)); }
}

/** The map position as a simulator start (real world, heading = the map's bearing), or null. */
function mapAt() {
  const v = app.rawMap?.getView?.();
  return v && Number.isFinite(v.lat) ? { lat: v.lat, lon: v.lon, headingDeg: v.bearing || 0, zoom: v.zoom } : null;
}
/** View / Walk links of site x, starting where the map looks when it looks at x (else the site's default spot). */
function siteLinksHere(x) {
  const here = new URL(`manage.html?site=${encodeURIComponent(x.id)}`, location.href).href;
  const at = mapAt();
  const near = at && (siteAt(at, [{ ...x, ready: true }], footprints, x.id, 150) || (x.id === linkSite(at)?.id));
  return siteViewLinks(x, here, near ? { at } : {});
}
/** The site links from the map should name: the open session's (its placement on the built-in site), else the
 *  site under the map centre. */
function linkSite(at) {
  if (app.cur) {
    const up = uploadedSite(app.cur.s);
    if (up) return up;
    const b = app.sites.find((x) => x.builtin), p = app.cur.s?.site;
    return b && p && p !== 'room' && app.analysis?.m.sites?.[p] ? { ...b, id: p } : null;
  }
  return siteAt(at, app.sites, footprints, app.siteSel);
}

export const offer = el('div', { className: 'zoom-offer glass', hidden: true, role: 'region', 'aria-label': t('3D at this spot') });
stage.append(offer);
let offerOff = false; // closed: back when zoomed out and in again
function drawOffer(at) {
  if (!at || at.zoom < ZOOM_3D_OFFER) offerOff = false;
  const s = at && !app.is3d && !offerOff && at.zoom >= ZOOM_3D_OFFER ? linkSite(at) : null;
  if (!s?.ready) { offer.hidden = true; return; }
  const here = new URL(`manage.html?site=${encodeURIComponent(s.id)}`, location.href).href;
  const go = siteViewLinks(s, here, { at });
  offer.replaceChildren(
    el('span', { className: 'zo-text', textContent: t('See this spot in 3D:') }),
    el('a', { className: 'btn btn-s btn-primary', href: go.view, target: '_blank', rel: 'noopener', textContent: t('Open 3D simulator here') }),
    button('×', () => { offerOff = true; offer.hidden = true; }, 'btn btn-s btn-quiet zo-x', { 'aria-label': t('Hide'), title: t('Hide until the next zoom in') }));
  offer.hidden = false;
}
/** Map moved: the 3D offer; zoomed in on another site (no session open): show that site's detail. */
export function onMapView() {
  if (!app.overviewOn) return;
  const at = mapAt();
  drawOffer(at);
  if (!at || app.cur || app.is3d || at.zoom < 16 || !dialog.hidden) return;
  const s = siteAt(at, filterSites(app.sites), footprints, app.siteSel);
  if (s && s.id !== app.siteSel) { app.fittedSite = s.id; selectSite(s.id); } // the camera stays
}

/** While a site is queued / running, re-read the list every 5 s; a state change redraws the list. */
function watchSites(token) {
  if (!app.sites.some((x) => x.state === 'queued' || x.state === 'running')) return;
  setTimeout(async () => {
    if (token !== app.viewToken) return;
    const before = JSON.stringify(app.sites.map((x) => [x.id, x.state]));
    await fetchSites();
    if (token !== app.viewToken) return;
    if (JSON.stringify(app.sites.map((x) => [x.id, x.state])) !== before) showList(); else watchSites(token);
  }, 5000);
}

function siteCard(x, on, nSessions, scope) {
  const where = x.center ? `${x.center.lat.toFixed(5)}, ${x.center.lon.toFixed(5)}${x.rotationDeg ? ` · ${t('turned {deg}°', { deg: x.rotationDeg })}` : ''}` : t('survey coordinates');
  const count = x.ready ? (scope === 'all' ? tn(nSessions, '{n} session', '{n} sessions') : tn(nSessions, '{n} session here', '{n} sessions here')) : '';
  const stop = (e) => e.stopPropagation();
  // View / Walk in 3D on every card; off with the reason until the site is processed
  const go = x.ready ? siteViewLinks(x, new URL(`manage.html?site=${encodeURIComponent(x.id)}`, location.href).href) : null, why = siteViewReason(x);
  const acts = el('div', { className: 'sc-acts' },
    el('span', { className: 'sc-go', 'data-tut': 'site-view', ...(why ? { title: t(why) } : {}) },
      go ? el('a', { className: 'btn btn-s btn-primary', href: go.view, target: '_blank', rel: 'noopener', textContent: t('Detailed view'), title: t('Open the site in the simulator (new tab), where the map looks if it looks at the site'), onclick: (e) => { stop(e); e.currentTarget.href = siteLinksHere(x).view; } })
        : el('button', { type: 'button', className: 'btn btn-s', disabled: true, textContent: t('Detailed view') }),
      go ? walkButton(x, t('View Photoscan'), 'btn btn-s')
        : el('button', { type: 'button', className: 'btn btn-s', disabled: true, textContent: t('View Photoscan') }),
      x.ready ? el('a', { className: 'btn btn-s sc-sel', href: siteOpenLink(x, location.href), target: '_blank', rel: 'noopener', textContent: t('Open in AR'), title: t('On this device in AR, or on a table'), onclick: stop }) : null,
      why ? el('span', { className: 'sc-why muted', textContent: t(why) }) : null),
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
  const open = () => { if (!on) selectSite(x.id); else fitSite(x, app.analysis); };
  li.addEventListener('click', open);
  li.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === li) open(); });
  return li;
}

/** The plain site without a plan: what the phones show from the start screen's site card. */
function siteViewRow(site) {
  const li = el('li', { className: 'sess-row site-view', tabIndex: 0, title: t('Centre the map on the site') },
    el('div', { className: 'sr-top' }, el('span', { className: 'sr-title', textContent: `${site.name} · ${t('site view')}` }), el('span', { className: 'badge ro', textContent: t('default') })),
    el('div', { className: 'sr-meta muted', textContent: t('The site without a plan: its hotspots and dose map, as the phones show it.') }),
    site.ready ? el('div', { className: 'sr-acts show' }, el('a', { className: 'btn btn-quiet', href: siteOpenLink(site, location.href), target: '_blank', rel: 'noopener', textContent: t('Open in AR'), onclick: (e) => e.stopPropagation() }),
      button(t('Share'), (e) => { e.stopPropagation(); shareSite(site); }, 'btn btn-quiet')) : null);
  const open = () => fitSite(site, app.analysis);
  li.addEventListener('click', open);
  li.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === li) open(); });
  return li;
}

// the widest strip of map the open wizard leaves free (manage-core clearOffset)
const clearOfDialog = () => clearOffset(document.querySelector('.dlg.wz')?.getBoundingClientRect(), mapEl.getBoundingClientRect());

export function newSite(jobId = null) {
  const c = app.flat.map?.getCenter?.();
  let wiz = null, wizBox = null;
  const show = (box) => { wizBox = box; showDialog(box, { onClose: () => wiz?.close(), modal: true }); box.querySelector('input, button')?.focus(); };
  wiz = openSiteWizard({
    jobId, server: app.sitesApi, plan: jobId ? app.sitesApi?.sites?.find((s) => s.id === jobId) : null,
    show,
    close: hideDialog,
    defaults: c ? { lat: c.lat, lon: c.lng } : null,
    pickOnMap: () => new Promise((resolve) => {
      if (!app.flat.map?.once) { resolve(null); return; }
      dialog.hidden = true;
      const done = (p) => { app.flat.map.off('click', onClick); toastEl.hidden = true; dialog.hidden = false; resolve(p); };
      const onClick = (e) => done({ lat: e.lngLat.lat, lon: e.lngLat.lng });
      app.flat.map.once('click', onClick);
      toast(t('Click the map where the centre of the data area should be.'), { ms: 0, actions: [[t('Cancel'), () => done(null)]] });
    }),
    onCreated: async (id, res) => {
      const before = app.sites; // names of the evicted sites, gone from the list after the upload
      await fetchSites();
      if (!app.cur) showList();
      const msg = evictedNotice(res?.evicted, before, app.sitesApi?.upload_limit_bytes);
      if (msg) toast(msg, { ms: 15000 });
    },
    onOpenSite: (id) => { app.fittedSite = null; selectSite(id); },
    onPlanSession: async (id) => { await fetchSites(); app.fittedSite = null; selectSite(id); },
    onShare: (id) => {
      // the wizard stays open behind the share dialog; Back returns to its "Site ready" screen
      shareSite(app.sites.find((x) => x.id === id) || { id, builtin: false, name: t('the new site'), resultsUrl: `/results/sites/${encodeURIComponent(id)}/` },
        { back: () => show(wizBox) });
    },
    onPreview: (p) => {
      pendingPlace = p;
      drawOverview();
      if (p) app.rawMap.flyTo?.(p.lat, p.lon, { zoom: 17, offset: clearOfDialog() });
    },
    builtin: app.builtinM,
  });
}

async function deleteSite(x) {
  if (!confirm(t('Delete the site “{name}” and its results? Its sessions stay and are listed under {builtin}.', { name: x.name, builtin: app.sites[0].name }))) return;
  let token = adminToken();
  if (!x.mine) token = token || (prompt(t('Admin token (the server\'s HOTSPOTS_ADMIN_TOKEN):')) || '').trim(); // the uploader's device needs none
  if (!token && !x.mine) return;
  try {
    const r = await fetch(`/api/sites/${encodeURIComponent(x.id)}`, { method: 'DELETE', headers: { ...apiHeaders(), ...(token ? { 'X-Hotspots-Admin': token } : {}) } });
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) setAdminToken('');
      throw new Error((await r.json().catch(() => ({}))).detail || `HTTP ${r.status}`);
    }
    setAdminToken(token);
  } catch (e) { toast(t('Delete failed: {msg}', { msg: e.message }), { err: true }); return; }
  toast(t('Site “{name}” deleted.', { name: x.name }));
  siteCache.delete(x.resultsUrl);
  await fetchSites();
  if (app.siteSel === x.id) selectSite(BUILTIN_ID); else if (!app.cur) showList();
}

async function loadSessionRows() {
  const local = mySessions();
  // Only the admin may list every session (the server checks the log token); others go straight to their own below.
  const token = adminToken();
  if (token) try {
    const r = await fetch('/api/sessions/all', { headers: { ...apiHeaders(), 'X-Hotspots-Admin': token, 'X-Log-Token': token } });
    if (r.ok) return { rows: mergeSessionRows(await r.json(), local), scope: 'all' };
  } catch { /* offline: below */ }
  let server = [];
  try { server = await fetchMine(); } catch { /* local list only */ }
  return { rows: mergeSessionRows(server, local), scope: 'mine' };
}

function sessionRow(r, scope) {
  const missing = r.localOnly && scope === 'all';
  const meta = missing ? t('not on this server any more')
    : [r.site && !uploadedSite(r) && r.site !== BUILTIN_ID ? (PLACEMENT_TEXT[r.site] ? t(PLACEMENT_TEXT[r.site]) : app.sites.find((x) => x.placement === r.site)?.name ?? r.site) : '', fmtTime(r.updated), r.n_spots == null ? `? ${t('spots')}` : tn(r.n_spots, '{n} spot', '{n} spots'), r.n_measurements == null ? `? ${t('readings')}` : tn(r.n_measurements, '{n} reading', '{n} readings')].filter(Boolean).join(' · ');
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
  const body = { title: `${st.name} ${new Date().toISOString().slice(0, 10)}`, site, hotspots: [], notes: {}, landmarks: landmarksOf(placed, a) };
  try {
    const r = await createSession(body);
    track('session_create', { session: r.id });
    app.focusTitleOnOpen = true;
    go(r.id);
  } catch (e) { toast(t('Create failed: {msg}', { msg: e.message }), { err: true }); btn.disabled = false; }
}
