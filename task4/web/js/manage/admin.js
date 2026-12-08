// Admin overview (admin.html): unique users, sessions, spots and measurements, recent usage events and a map of
// every session's spots. GET /api/admin/stats with the log token (HOTSPOTS_LOG_TOKEN, same key as ops.html).
// All user text goes in through textContent (el()).
import { el } from '../ui/glass.js';
import { loadResults, resultsUrlFromLocation } from '../core/data.js';
import { createDeskMap } from './desk-map.js';
import { operatorLink } from '../share/session-edit.js';
import { track } from '../share/analytics.js';

const LS_TOKEN = 'hotspots.logToken';
const main = document.getElementById('main');
const getToken = () => { try { return localStorage.getItem(LS_TOKEN) || ''; } catch { return ''; } };
const setToken = (t) => { try { t ? localStorage.setItem(LS_TOKEN, t) : localStorage.removeItem(LS_TOKEN); } catch { /* private mode */ } };

const fmtTime = (t) => (t ? new Date(t * 1000).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '-');
function ago(t, now) {
  if (!t) return '-';
  const s = Math.max(0, now - t);
  return s < 90 ? `${Math.round(s)} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
}
const shortUid = (u) => (u ? `${String(u).slice(0, 8)}…` : '-');
const card = (h, ...kids) => el('section', { className: 'card' }, el('h2', { textContent: h }), ...kids);
const table = (heads, rows, empty) => el('div', { className: 'tbl-wrap' }, el('table', { className: 'tbl' },
  el('thead', {}, el('tr', {}, ...heads.map(([t, num]) => el('th', { textContent: t, className: num ? 'num' : '' })))),
  el('tbody', {}, ...(rows.length ? rows : [el('tr', {}, el('td', { colSpan: heads.length, className: 'muted', textContent: empty }))]))));
const td = (text, cls = '') => el('td', { textContent: text ?? '', className: cls });

function tokenForm(msg = '') {
  document.getElementById('logout').hidden = true;
  const input = el('input', { type: 'password', autocomplete: 'off', placeholder: 'log token', 'aria-label': 'Admin token' });
  const err = el('p', { className: msg ? 'err' : 'muted', textContent: msg || 'The admin token is the server log token (HOTSPOTS_LOG_TOKEN). It is kept in this browser only.' });
  const go = (e) => { e.preventDefault(); if (input.value.trim()) { setToken(input.value.trim()); load(); } };
  main.replaceChildren(el('form', { className: 'card token-box', onsubmit: go },
    el('h2', { textContent: 'Admin sign-in' }), err, el('label', { className: 'field' }, el('span', { textContent: 'Token' }), input),
    el('div', { className: 'btn-row' }, el('button', { type: 'submit', className: 'btn btn-primary btn-wide', textContent: 'Open dashboard' }))));
  input.focus();
}

let results = null, features = null;
async function load() {
  const token = getToken();
  if (!token) { tokenForm(); return; }
  main.replaceChildren(el('p', { className: 'muted', textContent: 'Loading…' }));
  let r;
  try { r = await fetch('/api/admin/stats', { headers: { 'X-Log-Token': token }, cache: 'no-store' }); }
  catch (e) { main.replaceChildren(el('p', { className: 'err', textContent: `Server not reachable: ${e.message}` })); return; }
  if (r.status === 401 || r.status === 403) { setToken(null); tokenForm('That token was not accepted.'); return; }
  if (!r.ok) { main.replaceChildren(el('p', { className: 'err', textContent: `Stats failed: HTTP ${r.status}` })); return; }
  render(await r.json());
}

function render(d) {
  const now = d.now || Date.now() / 1000, t = d.totals || {};
  document.getElementById('logout').hidden = false;
  const kpi = (n, label) => el('div', { className: 'kpi glass' }, el('b', { textContent: String(n ?? 0) }), el('span', { textContent: label }));
  const kpis = el('div', { className: 'kpis' }, kpi(t.users, 'users, all time'), kpi(t.users_24h, 'users, last 24 h'),
    kpi(t.sessions, 'sessions'), kpi(t.spots, 'spots'), kpi(t.measurements, 'measurements'), kpi(t.events, 'events logged'));
  const types = Object.entries(d.event_types || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · ');

  const users = table([['User'], ['Name'], ['Last seen'], ['Events', 1], ['Sessions', 1], ['Spots', 1], ['Meas.', 1], ['Pages']],
    (d.users || []).map((u) => el('tr', {}, el('td', {}, el('code', { textContent: shortUid(u.uid), title: u.uid || '' })), td(u.name || '-'),
      td(ago(u.last, now)), td(u.events, 'num'), td(u.sessions, 'num'), td(u.spots, 'num'), td(u.measurements, 'num'),
      td(Object.entries(u.pages || {}).map(([p, n]) => `${p} ${n}`).join(', ')))), 'No users yet.');

  const sessions = table([['Title'], ['Owner'], ['Site'], ['Hotspots', 1], ['Spots', 1], ['Meas.', 1], ['Devices', 1], ['Updated'], ['Open']],
    (d.sessions || []).map((s) => el('tr', {}, td(s.title || 'Session'), td(s.created_by || shortUid(s.owner)), td(s.site || '-'),
      td(s.n_hotspots, 'num'), td(s.n_spots, 'num'), td(s.n_measurements, 'num'), td(s.n_devices, 'num'), td(fmtTime(s.updated)),
      el('td', {}, el('a', { href: `ops.html?session=${encodeURIComponent(s.id)}`, textContent: 'live' }), ' · ',
        el('a', { href: operatorLink(s.id), textContent: 'crew' }), ' · ',
        el('a', { href: `manage.html?session=${encodeURIComponent(s.id)}`, textContent: 'editor' })))), 'No sessions yet.');

  const events = el('ul', { className: 'item-list admin-events' }, ...(d.events || []).slice(0, 100).map((e) => el('li', {},
    el('span', { className: 'muted', textContent: ago(e.t, now) }),
    el('span', { className: 'it-main', textContent: `${e.type} · ${e.page || ''}${e.props ? ` · ${Object.entries(e.props).map(([k, v]) => `${k}=${v}`).join(' ')}` : ''}` }),
    el('code', { textContent: shortUid(e.uid) }))));
  if (!d.events?.length) events.append(el('li', { className: 'muted', textContent: 'No events yet.' }));

  const canvas = el('canvas', { 'aria-label': 'Spots of all sessions' });
  const mapBox = el('div', { className: 'admin-map desk-map' }, canvas, el('div', { className: 'desk-legend' },
    ...[['#ff375f', 'source'], ['#bf5af2', 'pit'], ['#e5e5ea', 'note']].map(([c, k]) => el('span', {}, el('i', { className: 'dia', style: `background:${c}` }), k)),
    el('span', {}, el('i', { style: 'background:#5ac8fa' }), 'measurement')));

  main.replaceChildren(kpis,
    el('div', { className: 'admin-grid' },
      card('All spots and measurements', mapBox, el('p', { className: 'muted hint', textContent: `${(d.spots || []).length} spots and ${(d.measurements || []).length} measurements from every session.` })),
      card('Recent events', el('p', { className: 'muted hint', textContent: types || 'No events yet.' }), events)),
    card('Sessions', sessions), card('Users', users),
    el('div', { className: 'btn-row' }, el('button', { type: 'button', className: 'btn', textContent: 'Refresh', onclick: load })));
  drawMap(canvas, d).catch((e) => mapBox.replaceChildren(el('p', { className: 'err', textContent: `Map failed: ${e.message || e}` })));
}

async function drawMap(canvas, d) {
  results ??= await loadResults(resultsUrlFromLocation(location));
  features ??= (await results.json(results.manifest.hotspots)).features ?? [];
  const map = await createDeskMap(canvas, results, features);
  map.set({ spots: d.spots || [], measurements: d.measurements || [], order: [], states: {} });
}

document.getElementById('logout').onclick = (e) => { e.preventDefault(); setToken(null); tokenForm(); };
track('page_view');
load();
