// Start page (index.html): pick a site or session, then start AR (ar/boot.js) or the simulator.
import { loadResults, loadResultsZip, resultsUrlFromLocation } from './core/data.js';
import { initLogToken, uploadPendingLogs } from './share/recorder.js';
import { hereSite, hereYaml, bestFix } from './ar/here.js';
import { roomSite } from './ar/room.js';
import { storageKey } from './core/calib-key.js';
import { fetchSession, sessionIdFromSearch } from './share/session.js';
import { fmtBuild, loadedBuild, watchBuild } from './app-version.js';
import { el, haptic } from './ui/glass.js';
import { addExitButton, setNewerBuild } from './ui/exit-button.js';
import { allSettled, permissionStates, showPermissionGuide } from './ar/permissions.js';
import { bootAr, detectAr, primeLocation, showClipPrompt } from './ar/boot.js';
import { roleFromSearch } from './share/identity.js';
import { arModeText, isDesktop, noDataResults, presetSite, presetTitle, searchWithoutSession, sessionSite, siteMeta, siteName, siteTitle, uploadedResultsUrl, uploadedSiteId } from './core/site-picker.js';
import { chooserUrl } from './share/open-core.js';
import { track } from './share/analytics.js';
import { scanForSite, site3dHref } from './core/site3d-core.js';
import { listScenes } from './ui/splat-source.js';
import { appClipHref, clipPageUrl } from './core/ios-xr.js';
import { t, tn } from './i18n/i18n.js';
import { loadCesium } from './cesium-loader.js';

function startToast(text, ms = 4000) {
  const t = Object.assign(document.createElement('div'), { className: 'start-toast', textContent: text });
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// Dig session (?session=ID from the planner's QR code, docs/handover.md): its site and hotspot order. The link
// replaces the three choices with the session's card and Start.
const sessionId = sessionIdFromSearch(location.search);
let digSession = null;
// What Start loads (core/site-picker.js): 'preset' (the site a link names), 'none' (the sandbox), 'room' (indoor test)
// or 'session'. Nothing picked (''): Start waits.
let pick = sessionId ? { kind: 'session', id: sessionId } : { kind: '' };
let siteOverride = null, siteParam = null; // ?site=<id>: wins over the pick's site
let siteNamed = false; // a site card is shown: the link named a site (or a session that did not load fell back to one)
// Role (identity.js): ?session=ID[&role=operator] is the crew (read-only plan); ?session=ID&edit=KEY is the
// manager (toolbar in the views). The key is remembered in this browser and replaced by edit=1 in the URL.
const role = roleFromSearch(location.search);
if (role.role === 'manager' && params.get('edit') !== '1') {
  const u = new URL(location.href); u.searchParams.set('edit', '1'); history.replaceState(null, '', u);
}
track('page_view', { session: sessionId, props: { role: role.role || 'none' } });
if (sessionId && role.role === 'operator') track('share_open', { session: sessionId });
const say = (el, text, err) => { el.textContent = text; el.classList.toggle('err', !!err); };
let results = null;
// Cesium (cesium-loader.js) loads once a pick is made: Start waits for it, the modes read globalThis.Cesium when their
// modules load, and the WebXR request must stay in the click, so there is no await between the click and bootAr.
let cesiumReady = !!globalThis.Cesium;
let cesiumLoad = null;
const ensureCesium = () => (cesiumLoad ||= loadCesium().then(() => { if (!cesiumReady) { cesiumReady = true; syncSummary(); } }));
let clipEligible = false; // iOS Safari: show the App Clip entry (syncClip below)

function store(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} }
function fetchStored(k) { try { return localStorage.getItem(k); } catch { return null; } }

// One GPS fix per page, in memory: the sandbox's site (GPS_SITE) and ?site=my-location (HERE: the NTK data
// around it, a site test away from the site). Landmarks saved around an earlier fix are dropped.
const HERE = 'my-location', GPS_SITE = 'gps-fix';
let gpsFix = null, gpsFixing = null, gpsMsg = '';
// Coming back from AR (home button): the last sandbox / room pick again.
if (!sessionId && params.has('back') && ['none', 'room'].includes(fetchStored('sitePick'))) pick = { kind: fetchStored('sitePick') };

// Mode: AR (WebXR when supported, else camera AR: chooseArMode below). The simulator (?mode=sim) is URL-only;
// ?dev=1 shows the developer options (mode, results source, a Google key).
const devOn = params.get('dev') === '1';
$('dev').hidden = !devOn;
{
  const m = params.get('mode') === 'basic' ? 'ar' : params.get('mode');
  const r = [...document.querySelectorAll('input[name=mode]')].find((x) => x.value === m);
  if (r) r.checked = true;
}
// ?mode=ar (open.html's two choices): the launch screen, only the site and Start AR (the WebXR tap, the permission
// guide) and a way back to the choices, not the start page's site list. Back from the tabletop names its site again.
if (params.get('mode') === 'ar' && !params.has('back')) {
  $('start').classList.add('launch');
  const back = new URL(chooserUrl(location.href));
  if (back.searchParams.get('site') === 'room' && back.searchParams.get('table')) back.searchParams.set('site', back.searchParams.get('table'));
  for (const k of ['mode', 'table']) back.searchParams.delete(k);
  $('launch-back').href = back.href;
  $('launch-back').hidden = false;
}
const modeNow = () => document.querySelector('input[name=mode]:checked')?.value ?? 'ar';
// A PC is for Site management: the AR picks stay visible but under "Open on a phone or tablet" (not with ?mode=sim,
// ?xrsim=1 or ?dev=1).
const pcOnly = isDesktop({ ua: navigator.userAgent, touch: navigator.maxTouchPoints, coarse: !!globalThis.matchMedia?.('(pointer: coarse)').matches })
  && !devOn && !params.has('xrsim') && params.get('mode') !== 'sim';
const START_TEXT = { ar: 'Start AR', sim: 'Start simulator' };
const TITLES = { none: 'Freeroam AR', room: params.has('table') ? 'Tabletop' : 'Indoor test' }; // ?table=: the AR tabletop (ar/room.js tableSite)

/** What Start loads for the current pick: {siteId, res (results), session}. */
function launchPlan() {
  const m = results.manifest;
  if (pick.kind === 'room') return { siteId: 'room', res: results, session: null };
  if (pick.kind === 'none') return { siteId: gpsFix ? GPS_SITE : presetSite(m), res: noDataResults(results), session: null };
  const session = pick.kind === 'session' ? digSession : null;
  return { siteId: siteOverride || (session ? sessionSite(session.site, m).siteId : presetSite(m)), res: results, session };
}

/** Start button label (mode) and sub line (pick, site). */
let scansIndex = null; // photo scan index (splat-source.js), for View Photoscan on or off
listScenes().then((x) => { scansIndex = Array.isArray(x) || x?.scenes ? x : []; syncSummary(); }).catch(() => { scansIndex = []; syncSummary(); });

function syncSummary() {
  const m = modeNow();
  $('start-label').textContent = t(START_TEXT[m] ?? 'Start');
  let where = '', siteId = null;
  if (results) {
    siteId = launchPlan().siteId;
    const waiting = gpsFixing ? t('waiting for GPS…') : null;
    if (siteId === HERE) where = gpsFix ? t('at your GPS position') : waiting || t('no GPS fix');
    else if (siteId === GPS_SITE) where = t('at your GPS position');
    else if (pick.kind === 'none') where = waiting || t('no GPS fix, at site {site}', { site: siteId });
    else if (pick.kind === 'session' && siteId !== presetSite(results.manifest)) where = t('site {site}', { site: siteId });
  }
  const title = pick.kind === 'session' ? digSession?.title || t('Session')
    : pick.kind === 'preset' ? pickedName() : pick.kind ? t(TITLES[pick.kind]) : t('Pick a site or an AR mode above');
  $('start-sub').textContent = pcOnly ? t('Open this page on a mobile phone') : pick.kind && !cesiumReady ? t('Loading…') : [title, where].filter(Boolean).join(' · ');
  $('ar-mode').hidden = m !== 'ar' || pcOnly;
  syncClip();
  if (pick.kind) ensureCesium();
  gpsRetry.hidden = !(siteId === HERE && !gpsFix && !gpsFixing); // ?site=my-location: Start waits for a fix
  if (siteId === HERE && gpsFix) { $('here-line').textContent = hereYaml(hereSite(gpsFix.lat, gpsFix.lon)); $('here-copy').hidden = false; }
  $('start-btn').disabled = pcOnly || !results || !pick.kind || !cesiumReady || (pick.kind === 'session' && !digSession)
    || ((pick.kind === 'none' || siteId === HERE) && !!gpsFixing) || (siteId === HERE && !gpsFix);
  // 3D site (map that turns into the photo scan, dose painted on): the loaded results and the picked site.
  const link3d = $('site3d-link');
  if (link3d) {
    const base = results?.base;
    link3d.hidden = !base || base.protocol === 'zip:' || pick.kind === 'room';
    if (!link3d.hidden) {
      const s3 = siteId && siteId !== 'room' && results.manifest.sites?.[siteId] ? siteId : null;
      link3d.href = site3dHref({ resultsHref: new URL('./', base).href, siteId: s3, back: location.href });
      // View Photoscan: greyed out when the site has no photo scan (the scan index arrives once, then this reruns)
      const on = scansIndex ? !!scanForSite(scansIndex, results.manifest, s3) : false;
      link3d.setAttribute('aria-disabled', String(!on));
      link3d.title = on ? '' : scansIndex ? t('No photo scan at this site') : t('Looking for a photo scan…');
    }
  }
}

/** Best GPS fix (here.js bestFix) for the sandbox and my-location; one at a time. */
function fixGps() {
  if (gpsFixing) return gpsFixing;
  gpsMsg = t('Waiting for GPS…');
  const geo = navigator.geolocation;
  gpsFixing = (geo ? bestFix(geo, { onFix: (b) => { gpsMsg = t('GPS ±{acc} m, waiting for ≤ 15 m…', { acc: Math.round(b.accuracyM) }); drawNone(); } })
    : Promise.reject(new Error('no geolocation in this browser')))
    .then((f) => {
      gpsFix = f;
      for (const k of [GPS_SITE, HERE]) store(storageKey(k), null);
      gpsMsg = t('GPS fix ±{acc} m.', { acc: Math.round(f.accuracyM) });
    }, (e) => { gpsMsg = t('Freeroam AR needs location: allow it and tap again ({err}).', { err: e.message || e }); })
    .finally(() => { gpsFixing = null; drawNone(); syncSummary(); });
  drawNone(); syncSummary();
  return gpsFixing;
}

// ?dev=1 "Place the data here" (= ?site=my-location) and its config.yaml line (README "Sites").
$('here-btn').onclick = () => { siteParam = HERE; siteNamed = true; drawPick(); choose({ kind: 'preset' }); if (!gpsFix) fixGps(); };
$('here-copy').onclick = () => (navigator.clipboard?.writeText($('here-line').textContent) ?? Promise.reject())
  .then(() => startToast(t('Copied')), () => startToast(t('Copy failed: select the line')));

const gpsRetry = el('button', { type: 'button', className: 'start-link gps-retry', textContent: t('Retry GPS'), hidden: true, onclick: () => fixGps() });
$('start-msg').after(gpsRetry);

// Where to go: Site management (a link: pick a site there, its Open in AR comes back here with ?site=), the site a
// link named, Freeroam AR and the indoor test (or a ?session= link's card)
const sessCard = el('section', { className: 'sess-card glass' });
let noneExtra = null; // the sandbox card's GPS line (drawNone)
let pickMsg = ''; // a ?session= link that did not load

function pickCard({ ic, cls, title, meta, badge = null, on, onPick }) {
  on &&= !pcOnly;
  return el('button', { type: 'button', className: `pick-card ${cls}${on ? ' on' : ''}`, role: 'radio', 'aria-checked': String(on), disabled: pcOnly,
    onclick: () => { haptic(8); onPick(); } },
  el('span', { className: 'pick-ic', 'aria-hidden': 'true', textContent: ic }),
  el('span', { className: 'pick-txt' },
    el('strong', {}, el('span', { textContent: t(title) }), badge ? el('span', { className: 'pick-badge', textContent: t(badge) }) : null),
    el('span', { className: 'pick-meta', textContent: t(meta) }),
    el('span', { className: 'pick-extra' })),
  el('span', { className: 'pick-check', 'aria-hidden': 'true' }));
}

/** Name of the site the 'preset' pick loads (translated). */
function pickedName() {
  if (!results) return '';
  const id = siteOverride || presetSite(results.manifest);
  if (id === HERE) return t(presetTitle(results.manifest));
  return siteName(results.manifest, id, !siteOverride && !!uploadedSiteId(results.base?.href)) || id;
}

function drawPick() {
  const m = results?.manifest;
  $('pick').hidden = pick.kind === 'session';
  const none = pickCard({ ic: '⌖', cls: 'k-none', title: TITLES.none, on: pick.kind === 'none', onPick: () => choose({ kind: 'none' }),
    meta: 'Enter AR mode and load site information later.' });
  noneExtra = none.querySelector('.pick-extra');
  $('pick-list').replaceChildren(
    ...(siteNamed && m ? [pickCard({ ic: '◎', cls: 'k-preset', title: pickedName(), on: pick.kind === 'preset',
      onPick: () => choose({ kind: 'preset' }), meta: siteMeta(siteOverride || presetSite(m)) })] : []),
    none,
    ...(!m || m.sites?.room ? [pickCard({ ic: '⌂', cls: 'k-room', title: TITLES.room, on: pick.kind === 'room', onPick: () => choose({ kind: 'room' }),
      meta: 'Enter AR mode, calibrated to work indoors.' })] : []));
  $('pick-note').textContent = pickMsg;
  drawNone();
}
if (pcOnly) $('pick-list').before(el('p', { className: 'pick-phone' },
  el('strong', { textContent: t('Open on a phone or tablet') }),
  el('span', { textContent: t('Freeroam AR and the indoor test need the camera, GPS and motion sensors of a phone or tablet. On a PC, use Site management.') })));

/** The current pick on the drawn cards, in place (a redraw would drop keyboard focus). */
function markPick() {
  for (const c of $('pick-list').children) {
    const on = !pcOnly && c.classList.contains(`k-${pick.kind}`);
    c.classList.toggle('on', on);
    c.setAttribute('aria-checked', String(on));
  }
  $('pick-note').textContent = pickMsg;
  drawNone();
}

function drawNone() {
  if (noneExtra) noneExtra.textContent = pick.kind === 'none' ? gpsMsg : '';
}

function choose(p) {
  pick = p;
  siteOverride = p.kind === 'preset' ? siteParam : null; // ?site= picks the preset's site
  pickMsg = '';
  store('sitePick', p.kind);
  markPick(); syncSummary();
  if (p.kind === 'none' && !gpsFix) fixGps();
}

/** ?site=<id> (Site management's Open in AR, share links, automation): every manifest site, room and my-location;
 *  the uploaded site the results come from (?results=/results/sites/<id>/, also without ?site=) is their default
 *  site. A named site is shown as a card and picked unless something else is (a session, the home button's pick);
 *  false for an unknown one. */
function applySiteParam(site) {
  const sites = results.manifest.sites || {};
  const uploaded = uploadedSiteId(results.base?.href);
  if (site === 'room' && !sessionId && sites.room) { if (!pick.kind) pick = { kind: 'room' }; drawPick(); syncSummary(); return true; }
  if (site === HERE || sites[site]) siteOverride = siteParam = site;
  else if (site && site !== uploaded) return false;
  else if (!site && !uploaded) return true;
  siteNamed = true;
  if (!pick.kind) pick = { kind: 'preset' };
  drawPick(); syncSummary();
  return true;
}

function populate(r) {
  results = r;
  const sites = (r.manifest.sites ||= {});
  if (r.manifest.grid?.corners_wgs84 && !sites.room) sites.room = roomSite(r.manifest, params); // indoor test: data shrunk between two tape marks
  if (pick.kind === 'room' && !sites.room) pick = { kind: '' };
  drawPick(); syncSummary();
  say($('start-msg'), '');
  say($('results-msg'), tn(r.manifest.layers.length, 'Loaded "{name}" ({n} layers).', 'Loaded "{name}" ({n} layers).', { name: r.manifest.name ?? t('results') }));
}

const loadFailed = (e) => {
  say($('results-msg'), String(e.message || e), true);
  say($('start-msg'), t('Site data not loaded: {err}', { err: e.message || e }), true);
};
async function fromUrl(early = null) { // early: {url, p} a request for url already running
  say($('results-msg'), t('Loading…'));
  const url = $('results-url').value.trim();
  try { populate(await (early?.url === url ? early.p : loadResults(url))); } catch (e) { loadFailed(e); }
}

$('results-url').value = resultsUrlFromLocation(location);
$('load-url').onclick = fromUrl;
$('results-url').onkeydown = (e) => { if (e.key === 'Enter') fromUrl(); };
$('open-zip').onclick = () => $('zip-file').click();
$('zip-file').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  $('zip-name').textContent = f.name;
  say($('results-msg'), t('Reading zip…'));
  try { populate(await loadResultsZip(f)); } catch (err) { loadFailed(err); }
};

// Google key: the server's (/api/config, init, in memory only) unless one was typed in the ?dev=1 options (stored).
$('gkey').value = fetchStored('googleKey') || '';
$('gkey').onchange = () => store('googleKey', $('gkey').value.trim() || null);

// AR flavour (WebXR, else camera AR) is decided before Start: the WebXR session must be requested inside the click.
let arChoice = { mode: 'basic', reason: 'camera AR (still checking WebXR support)' };
let forceBasic = false; // set after a WebXR start failed
// iOS Safari (no WebXR): a button to Needle's App Clip, which has it (js/core/ios-xr.js). ?fakeios=1 shows it on a desktop (dev).
function syncClip() {
  const btn = $('clip');
  if (!btn) return;
  btn.hidden = !(clipEligible && modeNow() === 'ar');
  if (btn.hidden) return;
  const site = pick.kind === 'room' ? 'room' : (pick.kind === 'preset' ? siteOverride : null);
  $('clip-btn').href = appClipHref(clipPageUrl(location.href, { site }));
}
let clipDeclined = false; // "Camera AR in Safari" was chosen: Start goes straight on from then on
function askClip() {
  syncClip();
  showClipPrompt({ href: $('clip-btn').href, room: launchPlan().siteId === 'room', onSafari: () => { clipDeclined = true; startApp(); } });
}
async function checkAr() {
  ({ choice: arChoice, clipEligible } = await detectAr(params));
  syncClip();
  showArMode();
}
function showArMode() {
  $('ar-mode').textContent = forceBasic ? arModeText({ mode: 'basic', reason: t('camera AR (WebXR failed to start)') }, devOn) : arModeText(arChoice, devOn);
}

// Permission states, refreshed on load and whenever the page comes back (from the settings app): startApp
// must decide synchronously, an await there would spend the click's user activation.
let perms = null, permsWalked = false;
const refreshPerms = () => permissionStates().then((s) => { perms = s; }, () => {});
refreshPerms();
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshPerms(); });

async function startApp() {
  const mode = modeNow();
  // iOS Safari: full AR (WebXR) runs in Needle's App Clip, so Start asks to open it first; Safari keeps camera AR.
  if (mode === 'ar' && clipEligible && !clipDeclined) { askClip(); return; }
  const ar = mode === 'ar' ? (forceBasic ? 'basic' : arChoice.mode) : null;
  // The indoor test's two marks need WebXR position tracking and hit tests; camera AR has neither.
  if (ar === 'basic' && launchPlan().siteId === 'room') {
    const why = forceBasic ? t('camera AR (WebXR failed to start)') : arChoice.reason;
    say($('start-msg'), `${t('The indoor test needs WebXR AR (Android with ARCore). Camera AR cannot track your position indoors.')} ${t('Here: {why}.', { why })} ${t('Check the site settings for this page (the icon left of the address, Site settings): Motion sensors and Augmented reality must be allowed, then reload.')} ${t('Open this page in Google Chrome (other Chromium browsers often lack WebXR AR) and install or update Google Play Services for AR.')}`, true);
    return;
  }
  // Permissions first, each from its own tap (permissions.js): a prompt raised by this click would end up
  // under the WebXR session. The guide's last button calls startApp again with a fresh gesture.
  if (ar && ar !== 'xrsim' && !permsWalked && params.get('perm') !== 'skip' && !allSettled(perms ?? {})) {
    showPermissionGuide({ states: perms ?? {}, onStart: () => { permsWalked = true; startApp(); } });
    return;
  }
  const plan = launchPlan();
  if (plan.siteId === HERE || plan.siteId === GPS_SITE) {
    if (!gpsFix) { say($('start-msg'), t('No GPS fix yet.'), true); return; }
    (results.manifest.sites ||= {})[plan.siteId] = hereSite(gpsFix.lat, gpsFix.lon, 0);
  }
  const opts = {
    results: plan.res, siteId: plan.siteId, googleKey: $('gkey').value.trim() || null, root: $('start'),
    view: params.get('view'), ionToken: params.get('ion') || fetchStored('ionToken') || null,
    digSession: plan.session, editKey: plan.session ? role.editKey : null,
  };
  $('start-btn').disabled = true;
  say($('start-msg'), t('Starting…'));
  try {
    // bootAr before any await: the WebXR session request needs the click's user activation.
    const { overlayRoot, xrSession } = ar ? await bootAr(ar, opts) : await startSimulator(opts);
    track('mode_start', { session: plan.session?.id, props: { mode, ar, site: opts.siteId, role: role.role || 'none', pick: pick.kind } });
    say($('start-msg'), '');
    addExitButton(overlayRoot || document.querySelector('.app'), xrSession);
  } catch (e) {
    $('start-btn').disabled = false;
    if (e.unavailable) {
      say($('start-msg'), t(mode === 'sim' ? 'Simulator not available ({err}).' : 'AR not available ({err}).', { err: e.message || e }), true);
      console.warn(e);
      return;
    }
    // If the app view is already up, its HUD shows the error; otherwise go back to the start screen.
    if (!document.querySelector('.app')) $('start').hidden = false;
    if (ar === 'webxr' && !document.querySelector('.app')) {
      forceBasic = true; // next Start uses camera AR
      showArMode();
      say($('start-msg'), t('{err}. Press Start for camera AR.', { err: e.message || e }), true);
    } else say($('start-msg'), String(e.message || e), true);
    console.error(e);
  }
}

async function startSimulator(opts) {
  let mod;
  try { mod = await import('./sim/simulator.js'); } catch (e) { throw Object.assign(e, { unavailable: true }); }
  await mod.start(opts);
  return {};
}
$('start-btn').onclick = startApp;

{
  const line = $('app-version');
  const b = loadedBuild();
  line.textContent = b ? t('Version {v}', { v: fmtBuild(b) }) : '';
  watchBuild((d) => {
    line.replaceChildren(
      el('span', { textContent: `${t('New version {v} is available', { v: fmtBuild(d) })} ` }),
      el('button', { type: 'button', className: 'chip-btn chip-primary', textContent: t('Reload'), onclick: () => location.reload() }));
    line.classList.add('has-update');
    setNewerBuild(d);
  });
}

// Choosing AR mode asks for location early (WebXR: before the immersive session hides browser prompts).
for (const r of document.querySelectorAll('input[name=mode]')) {
  r.addEventListener('change', () => { syncSummary(); if (r.checked && r.value === 'ar' && arChoice.mode === 'webxr') primeLocation(); });
}
drawPick(); syncSummary();

/** An uploaded site named without ?results= (a session's QR code, ?site=<id>): load that site's results, also when it
 *  is another device's site (not in this device's /api/sites list), instead of the built-in site's. */
async function loadUploadedSite(id) {
  if (!id || !results || results.manifest.sites?.[id] || id === HERE) return;
  const url = await uploadedResultsUrl(id);
  if (!url) return;
  $('results-url').value = url;
  await fromUrl();
}

/** Fetch the ?session= link's dig session and show its card on the start screen (role as its link gives it). */
async function loadSession(id, early = null) { // early: fetchSession(id) already running
  const card = sessCard;
  card.className = 'sess-card glass';
  document.querySelector('#start .hero')?.after(card);
  card.textContent = t('Loading session…');
  try {
    digSession = await (early ?? fetchSession(id));
    if (!params.get('results')) await loadUploadedSite(digSession.site);
    const n = digSession.hotspots?.length;
    const pits = (digSession.spots || []).filter((p) => p.kind === 'pit' || p.kind === 'source').length;
    const manager = role.role === 'manager';
    const siteNote = sessionSite(digSession.site, results?.manifest, results?.base?.href).note;
    card.classList.toggle('mgr', manager);
    card.replaceChildren(
      el('div', { className: 'sess-card-cap', textContent: t(manager ? 'Session · manager' : 'Session · crew') }),
      el('strong', { textContent: digSession.title || t('Session') }),
      el('div', { className: 'sess-card-sub',
        textContent: `${n ? `${tn(n, '{n} hotspot', '{n} hotspots')}: #${digSession.hotspots.join(', #')}` : t('all hotspots')}${pits ? ` + ${tn(pits, '{n} marked spot', '{n} marked spots')}` : ''}${digSession.site ? ` · ${t('site {site}', { site: digSession.site })}` : ''}` }),
      ...(siteNote ? [el('div', { className: 'sess-card-sub', textContent: siteNote })] : []),
      manager
        ? el('div', { className: 'sess-card-sub' }, el('span', { textContent: `${t('You can mark spots and log measurements in the views.')} ` }),
          el('a', { href: `manage.html?session=${encodeURIComponent(digSession.id)}`, textContent: t('Back to editor') }))
        : el('div', { className: 'sess-card-sub', textContent: t('Follow the dig list; the plan updates live.') }));
  } catch (e) {
    // Unknown, deleted or unreachable: the three choices instead, with the reason; a 404 also leaves the URL (a
    // reload after a network error tries the link again).
    card.remove();
    if (/not found/.test(e.message || '')) history.replaceState(null, '', `${location.pathname}${searchWithoutSession(location.search)}${location.hash}`);
    siteNamed = true;
    drawPick();
    choose({ kind: 'preset' });
    const at = launchPlan().siteId;
    pickMsg = siteTitle(at) || at === presetSite(results.manifest)
      ? t('Session not loaded: {err}. Showing the {site} instead.', { err: e.message || e, site: t(siteTitle(at) || presetTitle(results.manifest)) })
      : t('Session not loaded: {err}. Showing site {site} instead.', { err: e.message || e, site: at });
    drawPick();
    return;
  }
  syncSummary();
}

async function init() {
  const detected = checkAr();
  // ?logtoken= is stored once and dropped from the URL; with a token, upload logs left from earlier runs.
  if (initLogToken()) {
    uploadPendingLogs()
      .then((rs) => { const n = rs.filter((r) => r.ok).length; if (n) startToast(tn(n, '{n} log uploaded', '{n} logs uploaded')); })
      .catch(() => {});
  }
  // /api/config is absent on static hosting. The server's Google key stays in memory (older versions stored it:
  // dropped) and wins over a stored one except under ?dev=1, where a typed key is stored.
  // The config, the results and the session are fetched together (the results only again if the config names another url).
  const config = fetch('/api/config').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const url0 = $('results-url').value.trim();
  const early = { url: url0, p: loadResults(url0) };
  early.p.catch(() => {}); // fromUrl reports it
  const sessEarly = sessionId ? fetchSession(sessionId) : null;
  sessEarly?.catch(() => {}); // loadSession reports it
  const c = await config;
  if (c?.googleMapsApiKey && fetchStored('googleKey') === c.googleMapsApiKey) store('googleKey', null);
  if (c?.googleMapsApiKey && !(devOn && fetchStored('googleKey'))) $('gkey').value = c.googleMapsApiKey;
  // The server's ion token replaces a stored one (an old token kept from an earlier visit fails silently).
  if (c?.cesiumIonToken) store('ionToken', c.cesiumIonToken);
  if (c?.resultsUrl && !params.get('results')) $('results-url').value = c.resultsUrl;
  await fromUrl(early);
  if (!params.get('results') && !sessionId) await loadUploadedSite(params.get('site'));
  const siteOk = !results || applySiteParam(params.get('site'));
  const fixing = results && (pick.kind === 'none' || launchPlan().siteId === HERE) ? fixGps() : null;
  if (sessionId) await loadSession(sessionId, sessEarly);
  await detected;
  // Automation: ?mode=sim&site=<id>&view=tabletop auto-starts; ?xrsim=1 / ?mode=basic imply AR mode.
  let mode = params.get('mode');
  if (mode === 'basic' || (arChoice.mode === 'xrsim' && !mode)) mode = 'ar';
  if (results && (mode === 'sim' || mode === 'ar')) {
    document.querySelector(`input[name=mode][value=${mode}]`).checked = true;
    if (!pick.kind) { siteNamed = true; drawPick(); choose({ kind: 'preset' }); } // no site named: the results' default site
    syncSummary();
    if (!siteOk) { say($('start-msg'), t('unknown site "{site}"', { site: params.get('site') }), true); return; }
    // A WebXR session needs a tap: no auto-start.
    if (mode === 'ar' && arChoice.mode === 'webxr') { say($('start-msg'), t('Press Start to enter WebXR AR.')); return; }
    if (params.has('back')) return; // came back via the home button: stay on the start page
    await Promise.all([fixing, ensureCesium()]); // my-location / sandbox: the fix first (or its failure, then the sandbox opens at the default site)
    startApp();
  }
}
init();
