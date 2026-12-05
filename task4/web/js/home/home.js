// Home page (home.html): the judge's flow on one screen. The step strip at the top says where you are:
//   1 Import the survey   "+ Import dataset": the file (Dataset.zip), a name, then where to show it (presets or a
//                         spot picked on the map); the server runs the pipeline (POST /api/sites, job polling)
//   2 Find the zone       the zone list and the map (outlines, dose map, isolines, hotspots of the picked zone)
//   3 Open it in AR       open.html, the QR code's landing page: AR on site on a phone, else the 3D tabletop;
//                         "3D preview" is the simulator's tabletop on this screen
//   4 Share it            QR code + link (+ the share key for this device's own uploads)
// A guided tour points at each control in turn (first visit, "?" replays it). Pure logic: home-core.js.
import { el } from '../glass.js';
import { t } from '../i18n/i18n.js';
import { apiHeaders } from '../share/identity.js';
import { loadResults, resultsUrlFromLocation } from '../data.js';
import { shapeSites, makeFrame, sitesBounds, siteFootprint, siteScan, MAX_UPLOAD_BYTES } from '../manage/manage-sites.js';
import { listScenes } from '../sim/splat-source.js';
import { loadMapLibre } from '../manage/manage-map.js';
import { copyLink } from '../share/share-qr.js';
import {
  STEPS, currentStep, zoneRows, zoneLinks, hotspotSummary, summaryText, PLACES, nameFromFiles, checkImport,
  importFields, importStage, TOUR, TOUR_KEY, zoneKind,
} from './home-core.js';

const $ = (id) => document.getElementById(id);
const button = (text, onclick, cls = 'btn', extra = {}) => el('button', { type: 'button', className: cls, textContent: text, onclick, ...extra });
const BUILTIN_URL = resultsUrlFromLocation(location);
const params = new URLSearchParams(location.search);

let sites = [], builtinM = null, picked = params.get('zone'), sharedOnce = false;
let scenes = null; // the splat index (sim/splat-source.js), loaded once
const scanOf = async (s) => {
  scenes ??= listScenes();
  const z = await loadZone(s.resultsUrl);
  return siteScan(s, z ? siteFootprint(z.m, placementOf(s, z.m)) : null, await scenes);
};
const zoneData = new Map(); // results URL -> Promise<{m, hotspots: GeoJSON, summary} | null>

// ---------------------------------------------------------------- data
function loadZone(url) {
  if (!zoneData.has(url)) {
    zoneData.set(url, (async () => {
      const r = await loadResults(url);
      const m = r.manifest;
      const hs = m.hotspots ? await r.json(m.hotspots).catch(() => null) : null;
      const iso = (m.layers || []).find((l) => l.id === 'isolines' && l.present !== false);
      const dose = (m.layers || []).find((l) => l.id === 'dose' && l.present !== false);
      return { m, hotspots: hs, summary: hotspotSummary(hs), isoData: iso ? await r.json(iso.file).catch(() => null) : null,
        doseUrl: dose?.data?.encoding === 'log10-json' && m.grid?.corners_wgs84 ? doseGlow(await r.json(dose.data.file).catch(() => null)) : null };
    })().catch(() => { zoneData.delete(url); return null; }));
  }
  return zoneData.get(url);
}

/**
 * The dose map as a soft glow, not a cover: transparent below about 1 µSv/h, then warm yellow -> orange -> red with
 * the opacity rising with the dose (log scale), so the orthophoto stays readable and only the hot areas stand out.
 * grid: the manifest dose grid (log10-json, row 0 = north) -> a PNG data URL, or null.
 */
function doseGlow(grid) {
  const nx = grid?.nx, ny = grid?.ny, v = grid?.values;
  if (!nx || !ny || !Array.isArray(v) || v.length < nx * ny) return null;
  const c = Object.assign(document.createElement('canvas'), { width: nx, height: ny });
  const g = c.getContext('2d'), img = g.createImageData(nx, ny);
  const lo = Math.log10(0.7), hi = Math.log10(40);
  const stops = [[255, 214, 10], [255, 149, 0], [255, 59, 48]];
  for (let i = 0; i < nx * ny; i++) {
    const x = v[i];
    if (!Number.isFinite(x)) continue;
    const k = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
    if (k <= 0) continue;
    const f = k * (stops.length - 1), j = Math.min(stops.length - 2, Math.floor(f)), u = f - j;
    for (let ch = 0; ch < 3; ch++) img.data[i * 4 + ch] = Math.round(stops[j][ch] + (stops[j + 1][ch] - stops[j][ch]) * u);
    img.data[i * 4 + 3] = Math.round(255 * (0.18 + 0.5 * Math.pow(k, 0.9)) * Math.min(1, k * 4)); // fade in at the edge
  }
  g.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

async function fetchSites() {
  let api = null;
  try {
    const r = await fetch('/api/sites', { cache: 'no-store', headers: apiHeaders() });
    api = r.ok ? await r.json() : null;
  } catch { /* offline: the examples only */ }
  if (!builtinM) builtinM = (await loadZone(BUILTIN_URL))?.m ?? null;
  sites = shapeSites(api, builtinM, BUILTIN_URL);
}
const siteById = (id) => sites.find((s) => s.id === id) || null;
const placementOf = (s, m) => s.placement || (s.builtin ? s.startSite : m?.default_site);

// ---------------------------------------------------------------- step strip
function drawSteps() {
  const cur = currentStep(sites, picked, sharedOnce);
  const idx = STEPS.findIndex((s) => s.id === cur);
  $('steps').replaceChildren(...STEPS.map((s, i) => el('li', { className: i < idx ? 'done' : i === idx ? 'on' : '' },
    el('b', { textContent: i < idx ? '✓' : String(s.n) }),
    el('span', {}, el('strong', { textContent: s.title }), el('small', { textContent: s.sub })))));
}

// ---------------------------------------------------------------- zone list
function drawList() {
  const rows = zoneRows(sites);
  const own = rows.some((r) => r.kind === 'mine' || r.kind === 'shared');
  $('intro').hidden = own;
  const head = (text) => el('li', { className: 'hm-sec', textContent: text });
  const items = [];
  let lastGroup = null;
  for (const r of rows) {
    const g = r.kind === 'example' ? 'example' : 'own';
    if (g !== lastGroup) { items.push(head(g === 'example' ? t('Examples (the hackathon data, already placed)') : t('Your zones'))); lastGroup = g; }
    const li = el('li', { className: `hm-row${r.id === picked ? ' on' : ''}${r.ready ? '' : ' busy'}`, tabIndex: 0, role: 'button',
      onclick: () => pick(r.id), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(r.id); } } },
    el('span', { className: `hm-dot k-${r.kind} s-${r.state}` }),
    el('span', { className: 'hm-row-txt' }, el('strong', { textContent: r.name }), el('small', { className: 'muted', textContent: r.status, 'data-sum': r.id })),
    el('span', { className: 'hm-go', textContent: '›', 'aria-hidden': 'true' }));
    items.push(li);
    if (r.ready) {
      const s = siteById(r.id);
      loadZone(s.resultsUrl).then((z) => {
        const small = li.querySelector('small');
        if (z && small) small.textContent = `${r.status} · ${summaryText(z.summary)}`;
        scanOf(s).then((sc) => { if (sc && small) small.textContent += ` · ${t('3D scan')}`; });
      });
    }
  }
  if (!rows.length) items.push(el('li', { className: 'muted hm-empty', textContent: t('No zones yet.') }));
  $('zones').replaceChildren(...items);
}

// ---------------------------------------------------------------- one zone
async function pick(id, { fly = true } = {}) {
  const s = siteById(id);
  if (!s) return;
  picked = id;
  sharedOnce = false;
  const u = new URL(location.href);
  u.searchParams.set('zone', id);
  history.replaceState(null, '', u);
  drawSteps();
  drawList();
  $('list-view').hidden = true;
  const box = $('zone-view');
  box.hidden = false;
  const kind = zoneKind(s);
  const back = button(t('‹ All zones'), unpick, 'btn btn-quiet hm-back');
  const badge = el('span', { className: `hm-badge k-${kind}`, textContent: kind === 'example' ? t('Example') : kind === 'shared' ? t('Shared with you') : t('Your upload') });
  if (!s.ready) {
    box.replaceChildren(back, el('h2', { textContent: s.name }), badge,
      el('p', { className: 'muted', textContent: s.state === 'failed' ? t('The analysis failed. Import the files again, or check them in Advanced › Site management.') : t('Still being analysed. This takes about 10 seconds…') }),
      ...(kind === 'mine' ? [button(t('Delete this zone'), () => removeZone(s), 'btn btn-quiet btn-danger')] : []));
    if (s.state !== 'failed') setTimeout(async () => { await fetchSites(); if (picked === id) pick(id, { fly: false }); }, 3000);
    return;
  }
  const L = zoneLinks(s, location.href);
  const scanLine = el('p', { className: 'hm-scan', hidden: true });
  const sum = el('p', { className: 'hm-sum', textContent: t('Loading…') });
  const hsList = el('ul', { className: 'hm-hs' });
  box.replaceChildren(back,
    el('h2', { textContent: s.name }), badge, sum,
    el('div', { className: 'hm-legend' },
      el('span', {}, el('i', { className: 'lg-glow' }), t('Dose rate')),
      el('span', {}, el('i', { className: 'lg-iso1' }), '1 µSv/h'),
      el('span', {}, el('i', { className: 'lg-iso10' }), '10 µSv/h'),
      el('span', {}, el('i', { className: 'lg-hs' }), t('Hotspot'))),
    hsList, scanLine,
    el('div', { className: 'hm-acts' },
      el('a', { className: 'btn btn-primary hm-big', href: L.open, 'data-tour': 'open' },
        el('strong', { textContent: t('Open in AR') }), el('small', { textContent: t('Phone: on site. Computer: 3D tabletop.') })),
      el('div', { className: 'hm-two' },
        el('a', { className: 'btn', href: L.view3d, target: '_blank', rel: 'noopener', 'data-tour': 'view3d', textContent: t('3D preview') }),
        button(t('Share'), () => share(s), 'btn', { 'data-tour': 'share' }))),
    ...(kind === 'mine' ? [button(t('Delete this zone'), () => removeZone(s), 'btn btn-quiet btn-danger hm-del')] : []));
  // A phone with WebXR AR goes straight to the launch screen (one tap on Start AR); elsewhere the chooser offers AR or
  // the 3D tabletop.
  navigator.xr?.isSessionSupported?.('immersive-ar').then((ok) => { if (ok) box.querySelector('[data-tour="open"]')?.setAttribute('href', L.ar); }).catch(() => {});
  scanOf(s).then((sc) => {
    if (!sc || picked !== id) return;
    const a = box.querySelector('[data-tour="view3d"]');
    if (a) { a.href = zoneLinks(s, location.href, { scan: true }).view3d; a.textContent = t('3D scan'); }
    scanLine.textContent = t('This zone has a 3D photo scan (Gaussian splat): “3D scan” shows it with the dose painted on.');
    scanLine.hidden = false;
  });
  const z = await loadZone(s.resultsUrl);
  if (picked !== id) return;
  sum.textContent = z ? summaryText(z.summary) : t('The results could not be loaded.');
  if (z?.hotspots?.features?.length) {
    hsList.replaceChildren(...z.hotspots.features.map((f) => {
      const p = f.properties || {};
      return el('li', {}, el('b', { textContent: `#${p.id}` }), ` ${p.nuclide || p.label || t('unknown')} · `,
        el('span', { textContent: `${Number(p.peak_uSv_h).toFixed(Number(p.peak_uSv_h) >= 10 ? 1 : 2)} µSv/h` }));
    }));
  }
  showZoneOnMap(s, z, fly);
}

function unpick() {
  picked = null;
  const u = new URL(location.href);
  u.searchParams.delete('zone');
  history.replaceState(null, '', u);
  $('zone-view').hidden = true;
  $('list-view').hidden = false;
  drawSteps();
  drawList();
  showZoneOnMap(null, null);
  fitAll();
}

async function removeZone(s) {
  if (!confirm(t('Delete “{name}”? Its links stop working.', { name: s.name }))) return;
  const r = await fetch(`/api/sites/${encodeURIComponent(s.id)}`, { method: 'DELETE', headers: apiHeaders() }).catch(() => null);
  if (!r?.ok) { toast(t('Could not delete the zone.')); return; }
  await fetchSites();
  unpick();
  drawOutlines();
}

// ---------------------------------------------------------------- share
async function share(s) {
  sharedOnce = true;
  drawSteps();
  const id = encodeURIComponent(s.id);
  let url = zoneLinks(s, location.href).share, qr = `/api/sites/${id}/qr.svg`;
  try {
    const r = await fetch(`/api/sites/${id}/share?origin=${encodeURIComponent(location.origin)}`, { headers: apiHeaders(), cache: 'no-store' });
    if (r.ok) { const j = await r.json(); url = j.url || url; qr = j.qr || qr; }
  } catch { /* the plain link */ }
  const img = el('img', { className: 'hm-qr', alt: t('QR code of the zone'), width: 220, height: 220,
    src: `${qr}${qr.includes('?') ? '&' : '?'}origin=${encodeURIComponent(location.origin)}` });
  img.addEventListener('error', () => img.replaceWith(el('p', { className: 'muted', textContent: t('No QR code from this server: copy the link.') })), { once: true });
  const copyBtn = button(t('Copy link'), async () => { await copyLink(url); copyBtn.textContent = t('Copied ✓'); }, 'btn btn-primary');
  dialog(t('Share “{name}”', { name: s.name }), [
    el('p', { className: 'muted', textContent: t('Scan it with a phone camera, or send the link. It opens this zone: AR on site, or a 3D tabletop where AR is not available. No login, no install.') }),
    el('div', { className: 'hm-share' }, img, el('code', { className: 'hm-link', textContent: url })),
    el('div', { className: 'btn-row' }, copyBtn, el('a', { className: 'btn', href: url, target: '_blank', rel: 'noopener', textContent: t('Open the link') }),
      el('span', { className: 'spacer' }), button(t('Done'), closeDialog, 'btn btn-quiet')),
  ]);
}

// ---------------------------------------------------------------- import (2 steps)
function openImport() {
  const v = { files: [], name: '', place: 'ntk', lat: NaN, lon: NaN };
  let step = 1, err = '', nameTouched = false;
  const fileIn = el('input', { type: 'file', multiple: true, accept: '.zip,.tif,.tiff,.csv,.txt,.geojson,.json,.kml,.kmz', hidden: true });
  const name = el('input', { type: 'text', maxLength: 60, placeholder: t('e.g. Dejvice survey') });
  name.addEventListener('input', () => { v.name = name.value; nameTouched = true; });
  const setFiles = (fs) => {
    v.files = [...fs];
    if (!nameTouched || !v.name) { v.name = nameFromFiles(v.files); name.value = v.name; }
    err = ''; render();
  };
  fileIn.addEventListener('change', () => setFiles(fileIn.files));
  const drop = el('label', { className: 'hm-drop' });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); setFiles(e.dataTransfer.files); });
  drop.append(fileIn);

  function render() {
    const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
    const stepper = el('ol', { className: 'hm-wz-steps' },
      el('li', { className: step === 1 ? 'on' : 'done', textContent: t('1 · Data') }),
      el('li', { className: step === 2 ? 'on' : '', textContent: t('2 · Where') }));
    if (step === 1) {
      drop.replaceChildren(fileIn, v.files.length
        ? el('span', {}, el('strong', { textContent: v.files.map((f) => f.name).join(', ') }), el('small', { textContent: ` · ${mb(v.files.reduce((a, f) => a + f.size, 0))} · ${t('click to change')}` }))
        : el('span', {}, el('strong', { textContent: t('Drop Dataset.zip here, or click to choose') }),
          el('small', { textContent: t('As handed out. Or its files: the GeoTIFF dose map and / or the spectra CSV. At most {n} MB.', { n: Math.round(MAX_UPLOAD_BYTES / 1048576) }) })));
      dialog(t('Import a dataset'), [stepper, drop,
        el('label', { className: 'field' }, el('span', { textContent: t('Zone name') }), name),
        el('div', { className: 'hm-video' },
          button(t('Upload area video for a 3D scan'), null, 'btn btn-s', { disabled: true }),
          el('small', { className: 'muted', textContent: t('Coming soon. A walk-around video of the area becomes a 3D scan (Gaussian splat). It needs GPS and compass data embedded to be matched to the map.') })),
        err ? el('p', { className: 'err', textContent: err }) : null,
        el('div', { className: 'btn-row' }, button(t('Cancel'), closeDialog, 'btn btn-quiet'), el('span', { className: 'spacer' }),
          button(t('Next ›'), () => { v.name = name.value; const c = checkImport(1, v); if (!c.ok) { err = c.error; render(); return; } err = ''; step = 2; render(); }, 'btn btn-primary'))]);
      return;
    }
    const cards = PLACES.map((p) => el('label', { className: `hm-place${v.place === p.id ? ' on' : ''}` },
      el('input', { type: 'radio', name: 'place', value: p.id, checked: v.place === p.id, onchange: () => choosePlace(p.id) }),
      el('span', {}, el('strong', { textContent: p.name }),
        el('small', { className: 'muted', textContent: p.id === 'map' && Number.isFinite(v.lat) ? `${v.lat.toFixed(5)}, ${v.lon.toFixed(5)}` : p.hint }))));
    dialog(t('Where should the zone be shown?'), [stepper,
      el('p', { className: 'muted', textContent: t('AR draws the survey where you are standing, so put it where you will test it. The survey’s own place (Letná) works too.') }),
      el('div', { className: 'hm-places' }, ...cards),
      err ? el('p', { className: 'err', textContent: err }) : null,
      el('div', { className: 'btn-row' }, button(t('‹ Back'), () => { step = 1; err = ''; render(); }, 'btn btn-quiet'), el('span', { className: 'spacer' }),
        button(t('Create the zone'), run, 'btn btn-primary'))]);
  }
  async function choosePlace(id) {
    v.place = id; err = '';
    if (id === 'map') {
      const p = await pickOnMap();
      if (p) { v.lat = p.lat; v.lon = p.lon; } else if (!Number.isFinite(v.lat)) v.place = 'ntk';
    }
    render();
  }
  async function run() {
    const c = checkImport(2, v);
    if (!c.ok) { err = c.error; render(); return; }
    const fd = new FormData();
    for (const f of v.files) fd.append('files[]', f, f.name);
    for (const [k, x] of importFields(v, builtinM)) fd.append(k, x);
    progress(t('Uploading…'), 'upload');
    let res;
    try {
      const r = await fetch('/api/sites', { method: 'POST', body: fd, headers: apiHeaders() });
      const j = await r.json().catch(() => ({}));
      if (r.status === 429) throw new Error(t('too many uploads from this address. Try again in an hour.'));
      if (!r.ok) throw new Error(j.detail || `HTTP ${r.status}`);
      res = j;
    } catch (e) {
      progress(t('Could not upload: {msg}', { msg: e.message }), 'failed', () => { step = 1; render(); });
      return;
    }
    await fetchSites(); drawList(); drawOutlines(); drawSteps();
    poll(res.id);
  }
  async function poll(id) {
    let job = null;
    try { const r = await fetch(`/api/sites/${encodeURIComponent(id)}/job`, { cache: 'no-store' }); job = r.ok ? await r.json() : null; } catch { /* retry */ }
    const st = job ? importStage(job) : { stage: 'analyse', text: t('Waiting for the server…') };
    if (st.stage === 'done') {
      closeDialog();
      await fetchSites(); drawOutlines();
      await pick(id);
      toast(t('Zone ready. Next: Open in AR, or Share it.'), 7000);
      return;
    }
    if (st.stage === 'failed') { progress(st.text, 'failed', () => { step = 1; render(); }, job?.log_tail); return; }
    progress(st.text, 'analyse');
    setTimeout(() => poll(id), 1500);
  }
  function progress(text, stage, retry = null, log = '') {
    const order = ['upload', 'analyse', 'done'];
    const at = stage === 'failed' ? -1 : order.indexOf(stage);
    dialog(t('Creating the zone'), [
      el('ol', { className: 'hm-prog' }, ...[t('Upload'), t('Find the hotspots'), t('Ready')].map((x, i) => el('li', { className: i < at ? 'done' : i === at ? 'on' : '', textContent: x }))),
      el('p', { className: stage === 'failed' ? 'err' : 'muted', textContent: text }),
      stage === 'failed' || stage === 'done' ? null : el('div', { className: 'hm-bar' }, el('i')),
      log ? el('details', {}, el('summary', { textContent: t('Details') }), el('pre', { className: 'hm-log', textContent: log })) : null,
      retry ? el('div', { className: 'btn-row' }, button(t('Close'), closeDialog, 'btn btn-quiet'), el('span', { className: 'spacer' }), button(t('Try again'), retry, 'btn btn-primary')) : null,
    ]);
  }
  render();
}

// ---------------------------------------------------------------- dialog, toast
function dialog(title, kids) {
  const d = $('dlg');
  d.replaceChildren(el('div', { className: 'hm-box glass', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    el('h2', { textContent: title }), ...kids.filter(Boolean)));
  d.hidden = false;
  d.onclick = (e) => { if (e.target === d && !d.querySelector('.hm-prog')) closeDialog(); };
}
function closeDialog() { $('dlg').hidden = true; $('dlg').replaceChildren(); }
let toastTimer = 0;
function toast(text, ms = 4000) {
  const x = $('toast');
  x.textContent = text; x.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { x.hidden = true; }, ms);
}

// ---------------------------------------------------------------- map
let map = null, ml = null, mapReady = null, labels = [];
const EMPTY = { type: 'FeatureCollection', features: [] };

function style() {
  return {
    version: 8,
    sources: {
      osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19,
        attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>' },
      ortho: { type: 'raster', tiles: ['https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/tile/{z}/{y}/{x}'], tileSize: 256,
        minzoom: 7, maxzoom: 20, bounds: [12.0, 48.5, 18.9, 51.1], attribution: 'Ortofoto © <a href="https://cuzk.gov.cz" target="_blank">ČÚZK</a>' },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#14171c' } },
      { id: 'osm', type: 'raster', source: 'osm' },
      { id: 'ortho', type: 'raster', source: 'ortho', minzoom: 15, paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0, 16.5, 1] } },
    ],
  };
}

async function initMap() {
  ml = await loadMapLibre();
  const M = ml.default || ml;
  map = new M.Map({ container: 'map', style: style(), center: [14.395, 50.1015], zoom: 14, attributionControl: { compact: true } });
  map.addControl(new M.NavigationControl({ showCompass: false }), 'bottom-right');
  mapReady = new Promise((res) => map.on('load', res));
  await mapReady;
  map.addSource('zones', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones', paint: { 'fill-color': '#0a84ff', 'fill-opacity': ['case', ['get', 'on'], 0, 0.16] } });
  map.addLayer({ id: 'zones-line', type: 'line', source: 'zones', filter: ['!', ['get', 'on']], paint: { 'line-color': '#0a84ff', 'line-width': 2 } });
  // the picked zone: a quiet dashed outline of the surveyed area, the data inside speak
  map.addLayer({ id: 'zone-on', type: 'line', source: 'zones', filter: ['get', 'on'], paint: { 'line-color': '#ffffff', 'line-width': 1.5, 'line-opacity': 0.75, 'line-dasharray': [3, 2] } });
  map.addSource('iso', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'iso-case', type: 'line', source: 'iso', layout: { 'line-join': 'round' }, paint: { 'line-color': 'rgba(0,0,0,.45)', 'line-width': 4.5 } });
  map.addLayer({ id: 'iso', type: 'line', source: 'iso', layout: { 'line-join': 'round' }, paint: { 'line-color': ['match', ['to-string', ['get', 'level_uSv_h']], '1', '#ffd60a', '10', '#ff9500', '100', '#ff3b30', '#ffffff'], 'line-width': 2 } });
  map.addSource('hs', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'hs', type: 'circle', source: 'hs', paint: { 'circle-radius': 7, 'circle-color': '#ff3b30', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'zones-hit', type: 'fill', source: 'zones', paint: { 'fill-opacity': 0 } });
  map.on('click', 'zones-hit', (e) => { if (!pickHandler) { const id = e.features?.[0]?.properties?.id; if (id && id !== picked) pick(id); } });
  map.on('mouseenter', 'zones-hit', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'zones-hit', () => { map.getCanvas().style.cursor = ''; });
  map.on('click', (e) => { if (pickHandler) pickHandler({ lat: e.lngLat.lat, lon: e.lngLat.lng }); });
}

const footprints = {}; // zone id -> ring [[lon, lat]…] where it is shown, or null
async function drawOutlines() {
  if (!map) return;
  await mapReady;
  const rows = zoneRows(sites);
  await Promise.all(rows.map(async (r) => {
    const s = siteById(r.id);
    if (!s?.ready || r.id in footprints) return;
    const z = await loadZone(s.resultsUrl);
    footprints[r.id] = z ? siteFootprint(z.m, placementOf(s, z.m)) : null;
  }));
  const M = ml.default || ml;
  labels.forEach((m) => m.remove());
  labels = [];
  const features = [];
  for (const r of rows) {
    const ring = footprints[r.id];
    const s = siteById(r.id);
    const at = ring ? ring.slice(0, -1).reduce((a, p, _, all) => [a[0] + p[0] / all.length, a[1] + p[1] / all.length], [0, 0]) : s?.center ? [s.center.lon, s.center.lat] : null;
    if (ring) features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { id: r.id, on: r.id === picked } });
    if (at) {
      if (r.id === picked) continue; // its panel names it; the label would cover its hotspots
      const lab = el('button', { type: 'button', className: `hm-label k-${r.kind}`, textContent: r.name, onclick: (e) => { e.stopPropagation(); pick(r.id); } });
      labels.push(new M.Marker({ element: lab, anchor: 'bottom', offset: [0, -6] }).setLngLat(at).addTo(map));
    }
  }
  map.getSource('zones').setData({ type: 'FeatureCollection', features });
}

function fitAll() {
  if (!map) return;
  const own = sites.filter((s) => s.mine || s.shared);
  const b = sitesBounds(own.length ? own : zoneRows(sites).map((r) => siteById(r.id)), footprints);
  if (b) map.fitBounds([[b.west, b.south], [b.east, b.north]], { padding: { top: 80, bottom: 80, left: sidePad() + 60, right: 80 }, maxZoom: 18, duration: 800 });
}
const sidePad = () => (innerWidth > 760 ? $('side').getBoundingClientRect().width : 0);

async function showZoneOnMap(s, z, fly = true) {
  if (!map) return;
  await mapReady;
  if (map.getLayer('dose')) map.removeLayer('dose');
  if (map.getSource('dose')) map.removeSource('dose');
  if (!s || !z) { map.getSource('iso').setData(EMPTY); map.getSource('hs').setData(EMPTY); drawOutlines(); return; }
  const f = makeFrame(z.m, placementOf(s, z.m));
  const view = ([lon, lat]) => { const p = f.toView(lat, lon); return [p.lon, p.lat]; };
  const cs = z.m.grid?.corners_wgs84;
  if (z.doseUrl && cs?.length === 4) {
    const [sw, se, ne, nw] = cs.map(view);
    map.addSource('dose', { type: 'image', url: z.doseUrl, coordinates: [nw, ne, se, sw] });
    map.addLayer({ id: 'dose', type: 'raster', source: 'dose', paint: { 'raster-opacity': 0.9, 'raster-fade-duration': 0, 'raster-resampling': 'linear' } }, 'zones-fill');
  }
  const mapGeom = (g) => (g.type === 'LineString' ? { ...g, coordinates: g.coordinates.map(view) }
    : g.type === 'MultiLineString' ? { ...g, coordinates: g.coordinates.map((l) => l.map(view)) }
      : g.type === 'Polygon' ? { ...g, coordinates: g.coordinates.map((l) => l.map(view)) }
        : g.type === 'MultiPolygon' ? { ...g, coordinates: g.coordinates.map((p) => p.map((l) => l.map(view))) } : g);
  map.getSource('iso').setData({ type: 'FeatureCollection', features: (z.isoData?.features || []).filter((x) => x.geometry).map((x) => ({ ...x, geometry: mapGeom(x.geometry) })) });
  map.getSource('hs').setData({ type: 'FeatureCollection', features: (z.hotspots?.features || []).map((x) => ({ ...x, geometry: { type: 'Point', coordinates: view(x.geometry.coordinates) } })) });
  await drawOutlines();
  const ring = footprints[s.id];
  if (fly && ring) {
    const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
    map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: { top: 60, bottom: 60, left: sidePad() + 40, right: 60 }, maxZoom: 19.5, duration: 1200 });
  }
}

let pickHandler = null;
function pickOnMap() {
  return new Promise((resolve) => {
    $('dlg').hidden = true;
    const hint = $('pick-hint');
    const done = (p) => { pickHandler = null; hint.hidden = true; $('dlg').hidden = false; resolve(p); };
    hint.replaceChildren(el('span', { textContent: t('Click the map where the middle of the survey area should be.') }), button(t('Cancel'), () => done(null), 'btn btn-s'));
    hint.hidden = false;
    pickHandler = done;
  });
}

// ---------------------------------------------------------------- guided tour
function tour(i = 0) {
  document.querySelectorAll('.hm-tour, .hm-ring').forEach((x) => x.remove());
  if (i >= TOUR.length) { try { localStorage.setItem(TOUR_KEY, '1'); } catch { /* storage off */ } return; }
  const s = TOUR[i];
  let target = document.querySelector(`[data-tour="${s.target}"]`);
  if (!target && ['open', 'view3d', 'share'].includes(s.target)) {
    const first = zoneRows(sites).find((r) => r.ready);
    if (first && picked !== first.id) { pick(first.id).then(() => tour(i)); return; }
  }
  if (!target || target.offsetParent === null) {
    if (['import', 'zones'].includes(s.target) && picked) { unpick(); setTimeout(() => tour(i), 50); return; }
    tour(i + 1); return;
  }
  target = document.querySelector(`[data-tour="${s.target}"]`);
  target.scrollIntoView({ block: 'center', behavior: 'instant' });
  const r = target.getBoundingClientRect();
  const ring = el('div', { className: 'hm-ring' });
  Object.assign(ring.style, { left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${Math.min(r.height, innerHeight - r.top - 20) + 12}px` });
  const card = el('div', { className: 'hm-tour glass', role: 'dialog', 'aria-label': s.title },
    el('small', { className: 'muted', textContent: `${i + 1} / ${TOUR.length}` }),
    el('h3', { textContent: s.title }), el('p', { textContent: s.text }),
    el('div', { className: 'btn-row' }, button(t('Skip'), () => tour(TOUR.length), 'btn btn-quiet'), el('span', { className: 'spacer' }),
      button(i === TOUR.length - 1 ? t('Done') : t('Next ›'), () => tour(i + 1), 'btn btn-primary')));
  document.body.append(ring, card);
  const cw = Math.min(360, innerWidth - 24);
  const right = r.right + 16 + cw < innerWidth;
  const left = right ? r.right + 16 : Math.max(12, Math.min(r.left, innerWidth - cw - 12));
  card.style.width = `${cw}px`;
  const ch = card.offsetHeight;
  const below = r.bottom + 14 + ch <= innerHeight - 8;
  const top = right ? Math.max(12, Math.min(r.top, innerHeight - ch - 12))
    : below ? r.bottom + 14 : Math.max(8, r.top - ch - 14); // phone: under the control, else above it
  Object.assign(card.style, { left: `${left}px`, top: `${top}px` });
  card.querySelector('.btn-primary').focus();
}

// ---------------------------------------------------------------- start-up
$('import-btn').onclick = openImport;
$('tour-btn').onclick = () => tour(0);
addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (!$('dlg').hidden && !$('dlg').querySelector('.hm-prog')) closeDialog(); document.querySelectorAll('.hm-tour, .hm-ring').forEach((x) => x.remove()); } });
addEventListener('resize', () => document.querySelectorAll('.hm-tour, .hm-ring').forEach((x) => x.remove()));

await fetchSites();
drawSteps();
drawList();
initMap().then(async () => {
  await drawOutlines();
  if (picked && siteById(picked)) pick(picked); else { picked = null; fitAll(); }
}).catch((e) => { $('map').replaceChildren(el('p', { className: 'muted hm-nomap', textContent: t('The map could not load ({msg}).', { msg: e.message }) })); });
if (params.get('import') === '1') openImport();
let toured = false;
try { toured = localStorage.getItem(TOUR_KEY) === '1'; } catch { /* storage off */ }
if (!toured && params.get('tour') !== '0' && params.get('import') !== '1') setTimeout(() => tour(0), 900);
