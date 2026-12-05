import { loadResults, loadResultsZip, resultsUrlFromLocation } from './data.js';
import { chooseArMode, requestArSession } from './xr-math.js';
import { initLogToken, uploadPendingLogs } from './recorder.js';
import { hereSite, hereYaml, bestFix } from './here.js';
import { roomSite } from './room.js';
import { storageKey } from './calib-ui.js';
import { fetchSession, sessionIdFromSearch } from './session.js';
import { fmtBuild, loadedBuild, watchBuild } from './app-version.js';
import { el, haptic, icon } from './glass.js';
import { allSettled, permissionStates, showPermissionGuide } from './permissions.js';
import { roleFromSearch } from './identity.js';
import { track } from './analytics.js';

/** Ask for location now (from a tap), so the permission prompt cannot appear inside the AR session. */
function primeLocation() {
  try { navigator.geolocation?.getCurrentPosition(() => {}, () => {}, { maximumAge: 60000, timeout: 30000 }); } catch { /* no gesture */ }
}

function startToast(text, ms = 4000) {
  const t = Object.assign(document.createElement('div'), { className: 'start-toast', textContent: text });
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

const $ = (id) => document.getElementById(id);
// Dig session (?session=ID from the planner's QR code, docs/handover.md): its site and hotspot order.
const sessionId = sessionIdFromSearch(location.search);
let digSession = null;
// Role (identity.js): ?session=ID[&role=operator] is the crew (read-only plan); ?session=ID&edit=KEY is the
// manager (toolbar in the views). The key is remembered in this browser and replaced by edit=1 in the URL.
const role = roleFromSearch(location.search);
if (role.role === 'manager' && new URLSearchParams(location.search).get('edit') !== '1') {
  const u = new URL(location.href); u.searchParams.set('edit', '1'); history.replaceState(null, '', u);
}
track('page_view', { session: sessionId, props: { role: role.role || 'none' } });
if (sessionId && role.role === 'operator') track('share_open', { session: sessionId });
const say = (el, text, err) => { el.textContent = text; el.classList.toggle('err', !!err); };
let results = null;

function store(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} }
function fetchStored(k) { try { return localStorage.getItem(k); } catch { return null; } }

// "Here (my location)": the data centred on one GPS fix; the fix and the choice survive a reload.
const HERE = 'my-location';
let here = null; // {lat, lon, accuracyM, rotation_deg}
try { here = JSON.parse(fetchStored('hereSite')); } catch {}
if (here) {
  $('here-rot').value = here.rotation_deg;
  say($('here-msg'), `Saved GPS fix ±${Math.round(here.accuracyM)} m.`);
}

const modeNow = () => document.querySelector('input[name=mode]:checked')?.value ?? 'sim';
const START_TEXT = { ar: 'Start AR', sim: 'Start simulator', realmap: 'Open REALMAP' };
/** Start button label and the one-line summary on the collapsed "Site & mode" disclosure. */
function syncSummary() {
  const m = modeNow();
  $('start-btn').textContent = START_TEXT[m] ?? 'Start';
  const sel = $('site');
  const site = sel.selectedOptions?.[0]?.textContent || '—';
  $('opts-sum').textContent = `${site} · ${{ ar: 'AR', sim: 'Simulator', realmap: 'REALMAP' }[m] ?? m}`;
  $('ar-mode').hidden = m !== 'ar';
}

function showHere() {
  syncSummary();
  const on = $('site').value === HERE;
  $('here').hidden = !on;
  store('hereChosen', on ? '1' : null);
  $('start-btn').disabled = !results || (on && !here);
  if (here) $('here-yaml').value = hereYaml(hereSite(here.lat, here.lon, here.rotation_deg));
}

async function fixHere() {
  $('here-fix').disabled = $('start-btn').disabled = true;
  say($('here-msg'), 'Waiting for GPS…');
  try {
    if (!navigator.geolocation) throw new Error('no geolocation in this browser');
    const f = await bestFix(navigator.geolocation, {
      onFix: (b) => say($('here-msg'), `GPS ±${Math.round(b.accuracyM)} m, waiting for ≤ 15 m…`),
    });
    here = { ...f, rotation_deg: Number($('here-rot').value) || 0 };
    store('hereSite', JSON.stringify(here));
    store(storageKey(HERE), null); // saved landmarks belong to the previous placement
    say($('here-msg'), `GPS fix ±${Math.round(f.accuracyM)} m.`);
  } catch (e) { say($('here-msg'), `No GPS fix: ${e.message || e}`, true); }
  $('here-fix').disabled = false;
  showHere();
}

$('site').onchange = () => { showHere(); if ($('site').value === HERE) fixHere(); };
$('here-fix').onclick = fixHere;
$('here-rot').oninput = () => {
  if (!here) return;
  here.rotation_deg = Number($('here-rot').value) || 0;
  store(storageKey(HERE), null); // landmarks were saved under the old rotation
  store('hereSite', JSON.stringify(here));
  showHere();
};
$('here-copy').onclick = () => navigator.clipboard?.writeText($('here-yaml').value)
  .then(() => say($('here-msg'), 'Copied. Paste it under sites: in config.yaml.'))
  .catch(() => { $('here-yaml').select(); say($('here-msg'), 'Copy failed: select the text and copy it.', true); });

function populate(r) {
  results = r;
  const sel = $('site');
  sel.replaceChildren();
  for (const id of Object.keys(r.manifest.sites || {})) sel.add(new Option(id, id));
  sel.add(new Option('Here (my location)', HERE));
  const sites = (r.manifest.sites ||= {});
  if (r.manifest.grid?.corners_wgs84 && !sites.room) sites.room = roomSite(r.manifest, params); // indoor test: data shrunk between two tape marks
  sel.add(new Option('Room test (indoor)', 'room'));
  sel.value = here && fetchStored('hereChosen') ? HERE : r.manifest.default_site || sel.options[0]?.value || '';
  sel.disabled = false;
  showHere();
  say($('results-msg'), `Loaded "${r.manifest.name ?? 'results'}" (${r.manifest.layers.length} layers).`);
}

async function fromUrl() {
  say($('results-msg'), 'Loading…');
  try { populate(await loadResults($('results-url').value.trim())); }
  catch (e) { say($('results-msg'), String(e.message || e), true); $('opts').open = $('adv').open = true; }
}

$('results-url').value = resultsUrlFromLocation(location);
$('load-url').onclick = fromUrl;
$('results-url').onkeydown = (e) => { if (e.key === 'Enter') fromUrl(); };
$('open-zip').onclick = () => $('zip-file').click();
$('zip-file').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  $('zip-name').textContent = f.name;
  say($('results-msg'), 'Reading zip…');
  try { populate(await loadResultsZip(f)); }
  catch (err) { say($('results-msg'), String(err.message || err), true); $('opts').open = $('adv').open = true; }
};

// REALMAP needs a splat scene (docs/REALMAP.md): offered only if the scene.json realmap.js loads is there.
const realmapOk = fetch(new URL('../realmap/scene.json', location.href), { method: 'HEAD' }).then((r) => r.ok, () => false);
realmapOk.then((ok) => {
  $('realmap-opt').hidden = !ok;
  if (!ok && document.querySelector('input[name=mode][value=realmap]').checked) {
    document.querySelector('input[name=mode][value=sim]').checked = true;
  }
  syncSummary();
});

$('gkey').value = fetchStored('googleKey') || '';
$('gkey').onchange = () => store('googleKey', $('gkey').value.trim() || null);
const params = new URLSearchParams(location.search);

// AR flavour: WebXR (ARCore) when available, else camera AR (ar-basic.js). Decided before Start is
// pressed, because the WebXR session must be requested synchronously inside the click.
let arChoice = { mode: 'basic', reason: 'camera AR (still checking WebXR support)' };
let forceBasic = false; // set after a WebXR start failed
const isIosUa = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
async function detectAr() {
  let xrSupported = false;
  if (navigator.xr?.isSessionSupported) {
    xrSupported = await Promise.race([
      navigator.xr.isSessionSupported('immersive-ar').catch(() => false),
      new Promise((r) => setTimeout(() => r(false), 2000)),
    ]);
  }
  arChoice = chooseArMode({ params, hasXr: !!navigator.xr, xrSupported, secure: globalThis.isSecureContext !== false, ios: isIosUa() });
  showArMode();
}
function showArMode() {
  $('ar-mode').textContent = `AR mode: ${forceBasic ? 'camera AR (WebXR failed to start)' : arChoice.reason}`;
}

// Permission states, refreshed on load and whenever the page comes back (from the settings app): startApp
// must decide synchronously, an await there would spend the click's user activation.
let perms = null, permsWalked = false;
const refreshPerms = () => permissionStates().then((s) => { perms = s; }, () => {});
refreshPerms();
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshPerms(); });

async function startApp() {
  const mode = modeNow();
  if (mode === 'site3d') {
    // Separate page (CesiumJS 1.148 for Gaussian-splat tiles): map that turns into the captured splat on zoom-in.
    if (results.base.protocol === 'zip:') {
      say($('start-msg'), '3D site mode loads results from a URL (Load), not from a zip.', true);
      return;
    }
    location.href = `site3d.html?${new URLSearchParams({ results: results.base.href })}`;
    return;
  }
  if (mode === 'realmap') {
    // Separate page (own three.js version for Spark); needs results the page can fetch, not a local zip.
    if (results.base.protocol === 'zip:') {
      say($('start-msg'), 'REALMAP mode loads results from a URL (Load), not from a zip.', true);
      return;
    }
    location.href = `realmap.html?${new URLSearchParams({ results: results.base.href, site: 'realmap' })}`;
    return;
  }
  // Permissions first, each from its own tap (permissions.js): a prompt raised by this click would end up
  // under the WebXR session. The guide's last button calls startApp again with a fresh gesture.
  if (mode === 'ar' && !permsWalked && (forceBasic || arChoice.mode !== 'xrsim') && params.get('perm') !== 'skip'
      && !allSettled(perms ?? {})) {
    showPermissionGuide({ states: perms ?? {}, onStart: () => { permsWalked = true; startApp(); } });
    return;
  }
  // iOS: DeviceOrientationEvent.requestPermission() only works synchronously inside the click handler,
  // i.e. before the first await below. The promise is handed to the AR module.
  let orientationPermission = null;
  if (mode === 'ar' && typeof globalThis.DeviceOrientationEvent?.requestPermission === 'function') {
    try { orientationPermission = DeviceOrientationEvent.requestPermission(); orientationPermission.catch(() => {}); } catch { /* no gesture */ }
  }
  const ar = mode === 'ar' ? (forceBasic ? 'basic' : arChoice.mode) : null;
  if ($('site').value === HERE) {
    if (!here) { say($('start-msg'), 'No GPS fix for "Here" yet.', true); return; }
    (results.manifest.sites ||= {})[HERE] = hereSite(here.lat, here.lon, here.rotation_deg);
  }
  const opts = {
    results, siteId: $('site').value, googleKey: $('gkey').value.trim() || null, root: $('start'),
    view: params.get('view'), ionToken: params.get('ion') || fetchStored('ionToken') || null, orientationPermission,
    digSession, editKey: digSession ? role.editKey : null,
  };
  // WebXR: the session request needs the click's user activation, so it happens here, before any await.
  // Its DOM-overlay root becomes the AR app container (HUD, minimap, calibration UI).
  let overlayRoot = null;
  if (ar === 'webxr') {
    overlayRoot = document.createElement('div');
    overlayRoot.className = 'app ar xr';
    document.body.append(overlayRoot);
    try { opts.xrSession = requestArSession(overlayRoot); } catch (e) { opts.xrSession = Promise.reject(e); }
    opts.xrSession.catch(() => {});
    primeLocation(); // after the session request, which needs the click's activation first
    opts.overlayRoot = overlayRoot;
  } else if (ar === 'xrsim') opts.sim = true;
  let mod;
  try {
    // AR: WebXR (ar-webxr.js, also ?xrsim=1) or camera + GPS/compass (ar-basic.js).
    mod = await import(mode === 'sim' ? './simulator.js' : ar === 'basic' ? './ar-basic.js' : './ar-webxr.js');
  } catch (e) {
    // Only a missing/unloadable module means "not available"; runtime errors are reported as such below.
    overlayRoot?.remove();
    opts.xrSession?.then((s) => s.end()).catch(() => {});
    say($('start-msg'), `${mode === 'sim' ? 'Simulator' : 'AR'} not available (${e.message || e}).`, true);
    console.warn(e);
    return;
  }
  $('start-btn').disabled = true;
  say($('start-msg'), 'Starting…');
  try {
    await mod.start(opts);
    track('mode_start', { session: digSession?.id, props: { mode, ar, site: opts.siteId, role: role.role || 'none' } });
    say($('start-msg'), '');
    addExitButton(overlayRoot || document.querySelector('.app'), opts.xrSession);
  } catch (e) {
    // If the app view is already up, its HUD shows the error; otherwise go back to the start screen.
    if (overlayRoot && !overlayRoot.childElementCount) overlayRoot.remove();
    if (!document.querySelector('.app')) $('start').hidden = false;
    $('start-btn').disabled = false;
    if (ar === 'webxr' && !document.querySelector('.app')) {
      forceBasic = true; // next Start uses camera AR
      showArMode();
      say($('start-msg'), `${e.message || e}. Press Start for camera AR.`, true);
    } else say($('start-msg'), String(e.message || e), true);
    console.error(e);
  }
}
$('start-btn').onclick = startApp;

// --- Back to the start page + "new version deployed" --------------------------------------------------
// Leaving reloads the page: the start screen comes back with the same ?site= and the newest build.
let newerBuild = null;
const exitButtons = new Set();
function leaveToStart(xrSession) {
  const go = () => { const u = new URL(location.href); u.searchParams.set('back', '1'); location.replace(u); };
  // Ending the session saves the run (recorder autosave covers a cut-off upload); give the upload a moment.
  if (xrSession) xrSession.then((s) => s.end()).catch(() => {}).finally(() => setTimeout(go, 800));
  else go();
}
function addExitButton(app, xrSession) {
  if (!app) return;
  const b = el('button', { type: 'button', className: 'round-btn glass exit-btn', 'aria-label': 'Back to the start page' }, icon('home'));
  const tip = el('div', { className: 'exit-tip glass', hidden: true });
  let armed = 0;
  b.addEventListener('click', () => {
    if (Date.now() - armed < 3000) { haptic(15); tip.textContent = 'Leaving…'; leaveToStart(xrSession); return; }
    armed = Date.now();
    haptic(8);
    b.classList.add('armed');
    tip.textContent = newerBuild ? 'Tap again: leave and load the new version' : 'Tap again to leave AR';
    tip.hidden = false;
    setTimeout(() => { if (Date.now() - armed >= 2900) { b.classList.remove('armed'); tip.hidden = true; } }, 3000);
  });
  const slot = app.querySelector('.xr-top-right');
  const box = el('div', { className: slot ? 'exit-box' : 'exit-box exit-float' }, tip, b);
  (slot || app).append(box);
  exitButtons.add({ b, tip });
  if (newerBuild) markNewer();
}
function markNewer() {
  for (const { b, tip } of exitButtons) {
    b.classList.add('has-update');
    b.setAttribute('aria-label', 'Back to the start page — a new version is available');
    tip.textContent = 'New version available · tap ⌂ twice to load it';
    tip.hidden = false;
    setTimeout(() => { if (!b.classList.contains('armed')) tip.hidden = true; }, 8000);
  }
}
{
  const line = $('app-version');
  const b = loadedBuild();
  line.textContent = b ? `Version ${fmtBuild(b)}` : '';
  watchBuild((d) => {
    newerBuild = d;
    line.replaceChildren(
      el('span', { textContent: `New version ${fmtBuild(d)} is available ` }),
      el('button', { type: 'button', className: 'chip-btn chip-primary', textContent: 'Reload', onclick: () => location.reload() }));
    line.classList.add('has-update');
    markNewer();
  });
}

// Choosing AR mode asks for location early (WebXR: before the immersive session hides browser prompts).
for (const r of document.querySelectorAll('input[name=mode]')) {
  r.addEventListener('change', () => { syncSummary(); if (r.checked && r.value === 'ar' && arChoice.mode === 'webxr') primeLocation(); });
}
// Phones and tablets default to AR; desktops to the simulator.
if (globalThis.matchMedia?.('(pointer: coarse)').matches) document.querySelector('input[name=mode][value=ar]').checked = true;
syncSummary();

/** Fetch the dig session, show it on the start screen and preselect its site (an explicit ?site= wins). */
async function loadSession() {
  const card = Object.assign(document.createElement('section'), { className: 'sess-card glass' });
  document.querySelector('#start .hero')?.after(card);
  card.textContent = 'Loading dig session…';
  try {
    digSession = await fetchSession(sessionId);
    const n = digSession.hotspots?.length;
    const pits = (digSession.spots || []).filter((p) => p.kind === 'pit' || p.kind === 'source').length;
    const manager = role.role === 'manager';
    card.classList.toggle('mgr', manager);
    card.replaceChildren(
      el('div', { className: 'sess-card-cap', textContent: manager ? 'Dig session · manager' : 'Dig session · crew' }),
      el('strong', { textContent: digSession.title || 'Dig session' }),
      el('div', { className: 'sess-card-sub',
        textContent: `${n ? `${n} hotspot${n > 1 ? 's' : ''}: #${digSession.hotspots.join(', #')}` : 'all hotspots'}${pits ? ` + ${pits} marked spot${pits > 1 ? 's' : ''}` : ''}${digSession.site ? ` · site ${digSession.site}` : ''}` }),
      manager
        ? el('div', { className: 'sess-card-sub' }, el('span', { textContent: 'You can mark spots and log measurements in the views. ' }),
          el('a', { href: `manage.html?session=${encodeURIComponent(digSession.id)}`, textContent: 'Back to editor' }))
        : el('div', { className: 'sess-card-sub', textContent: 'Follow the dig list; the plan updates live.' }));
    const site = digSession.site;
    if (site && !params.get('site') && [...$('site').options].some((o) => o.value === site)) { $('site').value = site; showHere(); }
  } catch (e) {
    card.classList.add('err');
    card.textContent = `Dig session not loaded: ${e.message || e}`;
  }
}

// Two perspectives (no ?session / ?mode / ?back): plan dig sessions (manage.html) or go to the site (the start
// controls below). A session link opens the crew card directly.
function showChooser() {
  const start = $('start');
  start.classList.add('choose');
  const card = (tag, props, ic, title, text) => el(tag, { className: 'persp-card glass', ...props },
    el('span', { className: 'persp-ic', 'aria-hidden': 'true', textContent: ic }),
    el('span', { className: 'persp-txt' }, el('strong', { textContent: title }), el('span', { textContent: text })),
    el('span', { className: 'persp-go', 'aria-hidden': 'true', textContent: '›' }));
  const box = el('nav', { className: 'persp', 'aria-label': 'Choose what to do' },
    card('a', { href: 'manage.html' }, '◆', 'Manage dig sessions', 'Plan where to dig, mark spots and measurements, share the plan with the crew.'),
    card('button', { type: 'button', onclick: () => { haptic(8); start.classList.remove('choose'); box.remove(); } }, '◎', 'Go to site',
      'Walk the site in AR or the simulator and see where to dig.'));
  document.querySelector('#start .hero')?.after(box);
}
if (!sessionId && !params.has('mode') && !params.has('back') && !params.has('xrsim')) showChooser();

async function init() {
  const detected = detectAr();
  // ?logtoken= is stored once and dropped from the URL; with a token, upload logs left from earlier runs.
  if (initLogToken()) {
    uploadPendingLogs()
      .then((rs) => { const n = rs.filter((r) => r.ok).length; if (n) startToast(`${n} log${n > 1 ? 's' : ''} uploaded`); })
      .catch(() => {});
  }
  // /api/config: {googleMapsApiKey, cesiumIonToken, resultsUrl}; absent when the app is served statically.
  const c = await fetch('/api/config').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (c?.googleMapsApiKey && !$('gkey').value) { $('gkey').value = c.googleMapsApiKey; store('googleKey', c.googleMapsApiKey); }
  if (c?.cesiumIonToken && !fetchStored('ionToken')) store('ionToken', c.cesiumIonToken);
  if (c?.resultsUrl && !params.get('results')) $('results-url').value = c.resultsUrl;
  await fromUrl();
  if (sessionId) await loadSession();
  await detected;
  // Automation: ?mode=sim&site=<id>&view=tabletop auto-starts; ?xrsim=1 / ?mode=basic imply AR mode.
  let mode = params.get('mode');
  if (mode === 'basic' || (arChoice.mode === 'xrsim' && !mode)) mode = 'ar';
  if (mode === 'realmap' && !(await realmapOk)) { say($('start-msg'), 'No REALMAP scene on this server.', true); mode = null; }
  if (results && (mode === 'sim' || mode === 'ar' || mode === 'realmap')) {
    document.querySelector(`input[name=mode][value=${mode}]`).checked = true;
    syncSummary();
    const site = params.get('site');
    if (site && [...$('site').options].some((o) => o.value === site)) { $('site').value = site; syncSummary(); }
    else if (site) { say($('start-msg'), `unknown site "${site}"`, true); return; }
    // A WebXR session needs a tap: no auto-start.
    if (mode === 'ar' && arChoice.mode === 'webxr') { say($('start-msg'), 'Press Start to enter WebXR AR.'); return; }
    if (params.has('back')) return; // came back via the home button: stay on the start page
    startApp();
  }
}
init();
