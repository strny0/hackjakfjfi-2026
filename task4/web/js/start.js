import { loadResults, loadResultsZip, resultsUrlFromLocation } from './data.js';

const $ = (id) => document.getElementById(id);
const say = (el, text, err) => { el.textContent = text; el.classList.toggle('err', !!err); };
let results = null;

function store(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} }
function fetchStored(k) { try { return localStorage.getItem(k); } catch { return null; } }

function populate(r) {
  results = r;
  const sel = $('site');
  sel.replaceChildren();
  for (const id of Object.keys(r.manifest.sites || {})) sel.add(new Option(id, id));
  sel.value = r.manifest.default_site || sel.options[0]?.value || '';
  sel.disabled = false;
  $('start-btn').disabled = false;
  say($('results-msg'), `Loaded "${r.manifest.name ?? 'results'}" (${r.manifest.layers.length} layers).`);
}

async function fromUrl() {
  say($('results-msg'), 'Loading…');
  try { populate(await loadResults($('results-url').value.trim())); }
  catch (e) { say($('results-msg'), String(e.message || e), true); }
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
  catch (err) { say($('results-msg'), String(err.message || err), true); }
};

$('gkey').value = fetchStored('googleKey') || '';
$('gkey').onchange = () => store('googleKey', $('gkey').value.trim() || null);
const params = new URLSearchParams(location.search);

async function startApp() {
  const mode = document.querySelector('input[name=mode]:checked').value;
  if (mode === 'realmap') {
    // Separate page (own three.js version for Spark); needs results the page can fetch, not a local zip.
    if (results.base.protocol === 'zip:') {
      say($('start-msg'), 'REALMAP mode loads results from a URL (Load), not from a zip.', true);
      return;
    }
    location.href = `realmap.html?${new URLSearchParams({ results: results.base.href, site: 'realmap' })}`;
    return;
  }
  // iOS: DeviceOrientationEvent.requestPermission() only works synchronously inside the click handler,
  // i.e. before the first await below. The promise is handed to the AR module.
  let orientationPermission = null;
  if (mode === 'ar' && typeof globalThis.DeviceOrientationEvent?.requestPermission === 'function') {
    try { orientationPermission = DeviceOrientationEvent.requestPermission(); orientationPermission.catch(() => {}); } catch { /* no gesture */ }
  }
  const opts = {
    results, siteId: $('site').value, googleKey: $('gkey').value.trim() || null, root: $('start'),
    view: params.get('view'), ionToken: params.get('ion') || fetchStored('ionToken') || null, orientationPermission,
  };
  let mod;
  try {
    // AR: camera + GPS/compass (ar-basic.js); Task 11 picks WebXR here when supported.
    mod = await import(mode === 'sim' ? './simulator.js' : './ar-basic.js');
  } catch (e) {
    // Only a missing/unloadable module means "not available"; runtime errors are reported as such below.
    say($('start-msg'), `${mode === 'sim' ? 'Simulator' : 'AR'} not available (${e.message || e}).`, true);
    console.warn(e);
    return;
  }
  $('start-btn').disabled = true;
  say($('start-msg'), 'Starting…');
  try {
    await mod.start(opts);
    say($('start-msg'), '');
  } catch (e) {
    // If the app view is already up, its HUD shows the error; otherwise go back to the start screen.
    if (!document.querySelector('.app')) $('start').hidden = false;
    $('start-btn').disabled = false;
    say($('start-msg'), String(e.message || e), true);
    console.error(e);
  }
}
$('start-btn').onclick = startApp;

async function init() {
  // /api/config: {googleMapsApiKey, resultsUrl}; absent when the app is served statically.
  const c = await fetch('/api/config').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (c?.googleMapsApiKey && !$('gkey').value) { $('gkey').value = c.googleMapsApiKey; store('googleKey', c.googleMapsApiKey); }
  if (c?.resultsUrl && !params.get('results')) $('results-url').value = c.resultsUrl;
  await fromUrl();
  // Automation: ?mode=sim&site=<id>&view=tabletop auto-starts.
  const mode = params.get('mode');
  if (results && (mode === 'sim' || mode === 'ar' || mode === 'realmap')) {
    document.querySelector(`input[name=mode][value=${mode}]`).checked = true;
    const site = params.get('site');
    if (site && [...$('site').options].some((o) => o.value === site)) $('site').value = site;
    else if (site) { say($('start-msg'), `unknown site "${site}"`, true); return; }
    startApp();
  }
}
init();
