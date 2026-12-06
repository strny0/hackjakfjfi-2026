// Admin console (console.html, unlisted): AR runs (uploaded logs and live streams), who ran them (device as OS and
// browser), what they did (timeline) and where they walked (GPS path on the survey map), plus the phones live now.
// Open it as console.html#k=<HOTSPOTS_LOG_TOKEN>: the key stays in the fragment (never sent to the server, no
// Referer), is moved to sessionStorage and removed from the address bar, and goes out as X-Log-Token. Without a key
// the server accepts, the page says "Not available" and shows nothing.
// Data: GET /api/admin/runs (list, live now) every POLL_MS, GET /api/admin/runs/<source>/<name> (track, timeline).
// All server text goes in through textContent (el()).
import { el } from '../glass.js';
import { t, lang } from '../i18n/i18n.js';
import { loadResults } from '../data.js';
import { siteToData } from '../share/session.js';
import { createDeskMap, STATE_COLORS } from './desk-map.js';
import { KEY_STORE, keyFromHash, counts, selectRuns, fmtDuration, fmtDistance, age, trackPoints } from './console-core.js';

const POLL_MS = 5000;
const main = document.getElementById('main');
const badge = document.getElementById('live-badge');
const forget = document.getElementById('forget');

function readKey() {
  const fromHash = keyFromHash(location.hash);
  try {
    if (fromHash) {
      sessionStorage.setItem(KEY_STORE, fromHash.key);
      history.replaceState(history.state, '', `${location.pathname}${location.search}${fromHash.rest}`);
    }
    return sessionStorage.getItem(KEY_STORE) || '';
  } catch { return fromHash?.key || ''; }
}
let key = readKey();
const headers = () => ({ 'X-Log-Token': key });

function notAvailable() {
  key = '';
  try { sessionStorage.removeItem(KEY_STORE); } catch { /* storage off */ }
  clearTimeout(timer);
  badge.hidden = true; forget.hidden = true;
  main.replaceChildren(el('p', { className: 'muted', textContent: t('Not available') }));
}

const KIND = () => ({
  start: t('Run started'), end: t('Run ended'), calib: t('Calibration'), point: t('Calibration point'), recal: t('Recalibrated'),
  anchor: t('Anchor'), skyline: t('Skyline'), live: t('Live link'), hold: t('Hold'), release: t('Release'),
  error: t('Error'), flag: t('Flag'), gap: t('Gap'), reached: t('Hotspot reached'),
});
function ago(ts, now) {
  const [n, u] = age(ts, now);
  return u === 's' ? t('{n} s ago', { n }) : u === 'min' ? t('{n} min ago', { n }) : u === 'h' ? t('{n} h ago', { n }) : t('{n} d ago', { n });
}
const fmtWhen = (ts) => (ts ? new Date(ts * 1000).toLocaleString(lang === 'cs' ? 'cs-CZ' : undefined, { dateStyle: 'short', timeStyle: 'short' }) : '-');
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// UI state
let data = null, selected = null, detail = null, timer = 0;
const view = { filter: 'all', query: '', sort: 'when', asc: false };
let map = null, mapReady = null, manifest = null;

// Layout (built once, after the first successful load)
const kpiBox = el('div', { className: 'kpis' });
const liveList = el('ul', { className: 'item-list con-live' });
const search = el('input', { type: 'search', placeholder: t('Search device, site, mode, label'), 'aria-label': t('Search') });
const filterSel = el('select', { 'aria-label': t('Filter') },
  ...[['all', t('All runs')], ['live', t('Live now')], ['uploaded', t('Uploaded logs')], ['errors', t('With errors')], ['reached', t('Reached a hotspot')]]
    .map(([v, txt]) => el('option', { value: v, textContent: txt })));
const tblBody = el('tbody');
const tblHead = el('tr');
const shown = el('span', { className: 'muted con-shown' });
const canvas = el('canvas', { 'aria-label': t('Walked path') });
const mapNote = el('p', { className: 'muted hint' });
const detTitle = el('div', { className: 'con-det-title' });
const detFacts = el('div', { className: 'chips' });
const timeline = el('ol', { className: 'con-timeline' });

function layout() {
  const legend = el('div', { className: 'desk-legend' },
    el('span', {}, el('i', { style: 'background:transparent;box-shadow:inset 0 0 0 2px #30d158' }), t('start')),
    el('span', {}, el('i', { style: 'background:#ff453a' }), t('end')),
    el('span', {}, el('i', { style: 'background:#ffd60a;border-radius:2px;height:4px;vertical-align:2px' }), t('path')),
    el('span', {}, el('i', { style: `background:${STATE_COLORS.arrived}` }), t('reached')),
    el('span', {}, el('i', { style: 'background:#0a84ff' }), t('phone')));
  const cols = [['when', t('When')], ['device', t('Device')], ['site', t('Site')], ['mode', t('AR mode')],
    ['duration', t('Duration'), 1], ['distance', t('Distance'), 1], ['events', t('Key events')]];
  tblHead.replaceChildren(...cols.map(([k, txt, num]) => el('th', { className: num ? 'num' : '' },
    el('button', { type: 'button', className: 'con-sort', textContent: txt, 'data-k': k, onclick: () => {
      view.asc = view.sort === k ? !view.asc : k === 'site' || k === 'device' || k === 'mode';
      view.sort = k; renderTable();
    } }))));
  search.oninput = () => { view.query = search.value; renderTable(); };
  filterSel.onchange = () => { view.filter = filterSel.value; renderTable(); };
  main.replaceChildren(kpiBox, el('div', { className: 'con-grid' },
    el('section', { className: 'card con-live-card' }, el('h2', { textContent: t('Live now') }), liveList),
    el('section', { className: 'card con-detail' }, el('h2', { textContent: t('Run details') }), detTitle, detFacts,
      el('div', { className: 'admin-map con-map' }, canvas, legend), mapNote, timeline),
    el('section', { className: 'card con-runs' }, el('h2', { textContent: t('AR runs') }),
      el('div', { className: 'con-tools' }, search, filterSel, shown),
      el('div', { className: 'tbl-wrap' }, el('table', { className: 'tbl con-tbl' }, el('thead', {}, tblHead), tblBody)))));
  forget.hidden = false;
}

async function ensureMap() {
  mapReady ??= (async () => {
    const results = await loadResults('../results/');
    manifest = results.manifest;
    const features = (await results.json(manifest.hotspots)).features ?? [];
    map = await createDeskMap(canvas, results, features);
  })().catch((e) => { mapNote.textContent = t('Map failed: {err}', { err: e.message || e }); });
  return mapReady;
}

/** (lat, lon) on the run's site -> the survey-data frame the map is drawn in. */
const toData = (site) => (lat, lon) => (manifest?.sites?.[site] ? siteToData(manifest, site, lat, lon) : { lat, lon });

async function load() {
  if (!key) { notAvailable(); return; }
  let r;
  try { r = await fetch('/api/admin/runs', { headers: headers(), cache: 'no-store' }); } catch { r = null; }
  if (!r || r.status === 401 || r.status === 403 || r.status === 404) {
    if (!data || r) { notAvailable(); return; } // network blip after a good load: keep the page, retry
  } else if (r.ok) {
    const first = !data;
    data = await r.json();
    if (first) layout();
    render();
    if (selected?.startsWith('session/')) renderDetail();
    else if (selected && isLive(selected)) await loadDetail(selected, false); // follow the walk as it grows
  }
  clearTimeout(timer);
  timer = setTimeout(tick, POLL_MS);
}
const tick = () => (document.hidden ? (timer = setTimeout(tick, POLL_MS)) : load());
const isLive = (id) => (data?.live || []).some((x) => x.id === id);

function render() {
  const c = counts(data);
  const kpi = (n, label) => el('div', { className: 'kpi glass' }, el('b', { textContent: String(n) }), el('span', { textContent: label }));
  kpiBox.replaceChildren(kpi(c.live, t('Live now')), kpi(c.today, t('Runs today')), kpi(c.devices, t('Devices')), kpi(c.runs, t('AR runs')));
  badge.hidden = !c.live; badge.classList.toggle('on', c.live > 0);
  renderLive();
  renderTable();
  drawMap();
}

function renderLive() {
  const now = data.now;
  const items = (data.live || []).map((x) => {
    const id = x.kind === 'run' ? x.id : `session/${x.session}/${x.device}`;
    const what = x.kind === 'run' ? [x.site, x.mode].filter(Boolean).join(' · ') : `${t('Dig session')} ${x.title || ''}`.trim();
    return el('li', { className: id === selected ? 'sel' : '', onclick: () => select(id), title: t('Follow on the map') },
      el('span', { className: 'con-dot' }),
      el('span', { className: 'it-main' }, el('b', { textContent: x.device || '?' }), el('span', { className: 'muted', textContent: ` ${what}` })),
      el('span', { className: 'age', textContent: ago(x.last, now) }));
  });
  const off = data.live_mode === 'off';
  liveList.replaceChildren(...(items.length ? items : [el('li', { className: 'muted con-empty', textContent:
    off ? t('Nobody live. The live link is off on this server (HOTSPOTS_LIVE).') : t('Nobody live right now.') })]));
}

function renderTable() {
  const rows = selectRuns(data.runs, view);
  shown.textContent = t('{n} of {total}', { n: rows.length, total: data.runs.length });
  for (const b of tblHead.querySelectorAll('.con-sort')) {
    const on = b.dataset.k === view.sort;
    b.classList.toggle('on', on);
    b.setAttribute('aria-sort', on ? (view.asc ? 'ascending' : 'descending') : 'none');
  }
  const td = (text, cls = '') => el('td', { textContent: text ?? '-', className: cls });
  const chip = (txt, cls = '') => el('span', { className: `chip ${cls}`, textContent: txt });
  tblBody.replaceChildren(...(rows.length ? rows.map((r) => el('tr', { className: r.id === selected ? 'sel' : '', onclick: () => select(r.id) },
    el('td', {}, r.live ? el('span', { className: 'con-dot' }) : null, fmtWhen(r.started)),
    el('td', { className: 'con-wrap', title: r.label || '' }, r.device, r.label ? el('small', { className: 'muted', textContent: ` ${r.label}` }) : null),
    td(r.site), td(r.mode), td(fmtDuration(r.duration_s), 'num'), td(fmtDistance(r.distance_m), 'num'),
    el('td', { className: 'con-wrap con-ev' }, el('span', { className: 'chips' },
      r.calib_quality ? chip(`${t('calib')} ${r.calib_quality}`) : null,
      r.n_points ? chip(`${t('points')} ${r.n_points}`) : null,
      r.reached?.length ? chip(`${t('reached')} ${r.reached.map((h) => `#${h}`).join(' ')}`, 'ok') : null,
      r.n_flags ? chip(`${t('flags')} ${r.n_flags}`, 'warn') : null,
      r.n_errors ? chip(`${t('errors')} ${r.n_errors}`, 'bad') : null,
      !r.n_gps ? chip(t('no GPS')) : null))))
    : [el('tr', {}, el('td', { colSpan: 7, className: 'muted', textContent: data.runs.length ? t('No run matches.') : t('No AR runs yet.') }))]));
}

async function select(id) {
  selected = id;
  detail = null;
  renderLive(); renderTable();
  if (id.startsWith('session/')) { renderDetail(); drawMap(); return; }
  await loadDetail(id, true);
}

async function loadDetail(id, fresh) {
  if (id.startsWith('session/')) { renderDetail(); drawMap(); return; }
  if (fresh) { detTitle.textContent = t('Loading…'); timeline.replaceChildren(); }
  let r;
  try { r = await fetch(`/api/admin/runs/${id}`, { headers: headers(), cache: 'no-store' }); } catch { return; }
  if (r.status === 401 || r.status === 403) { notAvailable(); return; }
  if (selected !== id) return;
  detail = r.ok ? await r.json() : null;
  renderDetail();
  drawMap();
}

function liveDevice(id) {
  return (data?.live || []).find((x) => (x.kind === 'run' ? x.id : `session/${x.session}/${x.device}`) === id);
}

function renderDetail() {
  const dev = selected?.startsWith('session/') ? liveDevice(selected) : null;
  if (dev) {
    detTitle.replaceChildren(el('b', { textContent: dev.device }), el('span', { className: 'muted', textContent: ` ${t('Dig session')} ${dev.title || ''}` }));
    detFacts.replaceChildren(...[dev.site, dev.current ? `${t('at')} #${dev.current}` : null, ago(dev.last, data.now)].filter(Boolean)
      .map((x) => el('span', { className: 'chip', textContent: x })));
    timeline.replaceChildren();
    return;
  }
  const d = detail;
  if (!d) {
    detTitle.textContent = selected ? t('This run is gone.') : t('Pick a run or a live phone.');
    detFacts.replaceChildren(); timeline.replaceChildren();
    return;
  }
  detTitle.replaceChildren(el('b', { textContent: d.device }), el('span', { className: 'muted', textContent: ` ${fmtWhen(d.started)}${d.label ? ` · ${d.label}` : ''}` }));
  const facts = [d.live || isLive(d.id) ? t('live') : null, d.site, d.mode, fmtDuration(d.duration_s), fmtDistance(d.distance_m),
    t('{n} GPS fixes', { n: d.n_gps }), d.source === 'live' ? t('live stream') : t('uploaded log')];
  detFacts.replaceChildren(...facts.filter(Boolean).map((x) => el('span', { className: 'chip', textContent: x })));
  const kinds = KIND();
  timeline.replaceChildren(...(d.timeline.length ? d.timeline.map((e) => el('li', { className: `k-${e.kind}` },
    el('span', { className: 'con-t', textContent: mmss(e.t) }), el('b', { textContent: kinds[e.kind] || e.kind }),
    e.text ? el('span', { className: 'muted', textContent: ` ${e.text}` }) : null))
    : [el('li', { className: 'muted', textContent: t('No key events in this run.') })]));
}

async function drawMap() {
  await ensureMap();
  if (!map) return;
  const now = data.now;
  const devices = [];
  for (const x of data.live || []) {
    const id = x.kind === 'run' ? x.id : `session/${x.session}/${x.device}`;
    const p = x.kind === 'run' ? (x.pos && toData(x.site)(x.pos.lat, x.pos.lon)) : x.data_pos;
    if (p) devices.push({ name: x.device, ...p, heading: x.kind === 'run' ? null : x.pos?.heading, acc_m: x.pos?.acc_m, stale: id !== selected && now - x.last > 20 });
  }
  const d = selected && !selected.startsWith('session/') ? detail : null;
  const points = d ? trackPoints(d.track, toData(d.site)) : [];
  const states = Object.fromEntries((d?.reached || []).map((h) => [String(h), 'arrived']));
  map.set({ devices, tracks: points.length ? [{ points }] : [], states, selected: null });
  mapNote.textContent = !d ? '' : !d.n_gps ? t('This run has no GPS fixes.')
    : manifest?.sites?.[d.site] ? '' : t('Site "{site}" is not in the built-in results: the path is shown without its hotspots.', { site: d.site || '?' });
}

forget.onclick = (e) => { e.preventDefault(); notAvailable(); };
load();
