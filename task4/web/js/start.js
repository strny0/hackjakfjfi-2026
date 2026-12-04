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
fetch('/api/config').then((r) => (r.ok ? r.json() : null)).then((c) => {
  if (!c) return;
  if (c.googleMapsApiKey && !$('gkey').value) { $('gkey').value = c.googleMapsApiKey; store('googleKey', c.googleMapsApiKey); }
  if (c.resultsUrl && !new URLSearchParams(location.search).get('results')) {
    $('results-url').value = c.resultsUrl;
    if (!results) fromUrl();
  }
}).catch(() => {});

$('start-btn').onclick = async () => {
  const mode = document.querySelector('input[name=mode]:checked').value;
  const opts = { results, siteId: $('site').value, googleKey: $('gkey').value.trim() || null, root: $('start') };
  try {
    const mod = await import(mode === 'sim' ? './simulator.js' : './ar.js');
    await mod.start(opts);
  } catch (e) {
    const missing = e instanceof TypeError || /Failed to fetch dynamically|module/i.test(String(e.message));
    say($('start-msg'), missing ? `${mode === 'sim' ? 'Simulator' : 'AR'} not available yet.` : String(e.message || e), true);
    console.warn(e);
  }
};

fromUrl();
