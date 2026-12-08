// ops.html: live dig-session dashboard. ?session=ID watches one session over SSE (polling as the fallback);
// the session list and the phones' positions need the server token or this browser's edit key.
import { loadResults, resultsUrlFromLocation } from '../core/data.js';
import { initLogToken } from '../share/recorder.js';
import { el } from '../ui/glass.js';
import { fmtValue } from '../ui/hud.js';
import { hotspotName } from '../core/overlay-math.js';
import { createDeskMap, aggregateStates, STATE_COLORS } from './desk-map.js';
import { editKeyFor } from '../share/identity.js';

const LS_TOKEN = 'hotspots.logToken';
const STALE_S = 20;
const side = document.getElementById('side');
const live = document.getElementById('live');
const sub = document.getElementById('sub');

initLogToken();
const results = await loadResults(resultsUrlFromLocation(location));
const features = (await results.json(results.manifest.hotspots)).features ?? [];
const map = await createDeskMap(document.getElementById('map'), results, features);
const info = new Map(map.hotspots.map((h) => [h.id, h.p]));

const listCard = el('section', { className: 'card', hidden: true });
const devBox = el('div', { className: 'dev-list', style: 'display:flex;flex-direction:column;gap:14px' });
const feedCard = el('section', { className: 'card' }, el('h2', { textContent: 'Activity' }));
const feed = el('ol', { className: 'feed' });
feedCard.append(feed);
side.append(listCard, devBox, feedCard);

let session = null, sid = new URLSearchParams(location.search).get('session'), es = null, pollTimer = 0;
let ages = []; // [{el, d, stale}] of the last render: the 1 s tick rewrites only these labels

// "seen" is server epoch seconds; the desk and the server are assumed to share a clock (NTP).
const age = (t) => Math.max(0, Date.now() / 1000 - t);
const fmtAge = (s) => (s < 60 ? `${Math.round(s)} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`);
const hsName = (id) => { const p = info.get(String(id)); return p ? `#${id} ${hotspotName(p, '')}`.trim() : `#${id}`; };
const accClass = (a) => (a == null ? '' : a <= 0.5 ? 'good' : a <= 2 ? 'ok' : 'bad');
const ageText = (d) => `seen ${fmtAge(age(d.seen))}${d.calib?.source ? ` · ${d.calib.source}` : ''}${d.site ? ` · ${d.site}` : ''}`;

function render() {
  if (!session) return;
  sub.textContent = `${session.title}${session.site ? ` · site ${session.site}` : ''} · ${session.hotspots.length} hotspots`;
  const states = aggregateStates(session);
  const devs = Object.values(session.devices || {});
  ages = [];
  devBox.replaceChildren(...(devs.length ? devs.sort((a, b) => b.seen - a.seen).map((d) => {
    const stale = age(d.seen) > STALE_S;
    const ageEl = el('div', { className: `age ${stale ? 'stale' : ''}` }, ageText(d));
    ages.push({ el: ageEl, d, stale });
    const ids = session.hotspots.length ? session.hotspots : Object.keys(d.hotspots || {});
    const done = ids.filter((id) => d.hotspots?.[id] === 'done' || d.hotspots?.[id] === 'skipped').length;
    const acc = d.calib?.acc_m;
    return el('section', { className: 'card dev' },
      el('div', { className: 'dev-top' }, el('strong', { textContent: d.name || d.device }),
        el('span', { className: `pill-acc ${accClass(acc)}`, textContent: acc == null ? 'not calibrated' : `±${acc < 10 ? acc.toFixed(2) : Math.round(acc)} m${d.calib.acc_deg != null ? ` / ${d.calib.acc_deg.toFixed(1)}°` : ''}` })),
      ageEl,
      el('div', { className: 'dev-now', textContent: d.current ? `Now: ${hsName(d.current)} · ${d.hotspots?.[d.current] ?? 'pending'}` : 'No current hotspot' }),
      el('div', { className: 'prog' }, el('span', { style: `width:${ids.length ? (done / ids.length) * 100 : 0}%` })),
      el('div', { className: 'chips' }, ...ids.map((id) => {
        const st = d.hotspots?.[id] ?? 'pending';
        return el('span', { className: 'chip', style: `color:${STATE_COLORS[st]}`, textContent: `#${id} ${st}` });
      })),
      el('div', { className: 'readings' }, ...(d.readings || []).slice(-4).reverse().map((r) =>
        el('span', { textContent: `${fmtValue(r.uSv_h)} µSv/h${r.hotspot ? ` at #${r.hotspot}` : ''}${r.note ? ` · ${r.note}` : ''}` }))));
  }) : [el('section', { className: 'card muted', textContent: 'No phone has joined yet. Open the QR link on a phone.' })]));
  feed.replaceChildren(...(session.events || []).slice(-10).reverse().map((e) => el('li', {},
    el('b', { textContent: session.devices?.[e.device]?.name || e.device }),
    ` ${{ join: 'joined', select: 'heads to', arrive: 'arrived at', dig: 'digging', done: 'finished', skip: 'skipped', reopen: 'reopened', reading: 'logged' }[e.type] ?? e.type}`,
    e.type === 'reading' ? ` ${fmtValue(e.uSv_h)} µSv/h` : e.hotspot ? ` ${hsName(e.hotspot)}` : '',
    ` · ${new Date(e.t * 1000).toLocaleTimeString()}`)));
  map.set({
    order: session.hotspots, states, spots: session.spots || [], measurements: session.measurements || [],
    devices: devs.filter((d) => d.data_pos).map((d) => ({ name: d.name || d.device, ...d.data_pos, heading: d.data_heading, acc_m: d.calib?.acc_m, stale: age(d.seen) > STALE_S })),
    readings: devs.flatMap((d) => (d.readings || []).filter((r) => r.dlat != null).map((r) => ({ lat: r.dlat, lon: r.dlon, uSv_h: fmtValue(r.uSv_h) }))),
  });
}

function setSession(s) {
  session = s;
  render();
}

async function poll() {
  try {
    const key = editKeyFor(sid), tok = localStorage.getItem(LS_TOKEN);
    const headers = { ...(key ? { 'X-Edit-Key': key } : {}), ...(tok ? { 'X-Log-Token': tok } : {}) };
    const r = await fetch(`/api/sessions/${encodeURIComponent(sid)}`, { headers, cache: 'no-store' });
    if (r.ok) setSession(await r.json());
  } catch { /* offline: keep the last view */ }
}

function watch(id) {
  sid = id;
  es?.close(); clearInterval(pollTimer); pollTimer = 0;
  history.replaceState(null, '', `?session=${encodeURIComponent(id)}`);
  live.hidden = false; live.className = 'live'; live.textContent = 'CONNECTING';
  const key = editKeyFor(id), tokenOnly = !key && !!localStorage.getItem(LS_TOKEN);
  if (typeof EventSource !== 'function' || tokenOnly) { poll(); pollTimer = setInterval(poll, 3000); live.className = 'live poll'; live.textContent = 'POLLING'; return; }
  es = new EventSource(`/api/sessions/${encodeURIComponent(id)}/events${key ? `?key=${encodeURIComponent(key)}` : ''}`);
  es.addEventListener('session', (ev) => {
    clearInterval(pollTimer); pollTimer = 0;
    live.className = 'live on'; live.textContent = 'LIVE';
    setSession(JSON.parse(ev.data));
  });
  es.onerror = () => {
    // EventSource reconnects on its own; poll meanwhile so the view does not freeze.
    live.className = 'live poll'; live.textContent = 'RECONNECTING';
    if (!pollTimer) pollTimer = setInterval(poll, 3000);
  };
}

async function listSessions() {
  const tok = localStorage.getItem(LS_TOKEN) || '';
  const r = await fetch('/api/sessions', { headers: { 'X-Log-Token': tok }, cache: 'no-store' }).catch(() => null);
  listCard.hidden = false;
  if (r?.status === 401 && sid) { listCard.hidden = true; return; } // watching one session by its id: no list
  if (r?.status === 401) {
    const inp = el('input', { type: 'password', placeholder: 'X-Log-Token', autocomplete: 'off' });
    const go = el('button', { type: 'button', className: 'btn btn-primary', textContent: 'Show sessions',
      onclick: () => { localStorage.setItem(LS_TOKEN, inp.value.trim()); listSessions(); } });
    listCard.replaceChildren(el('h2', { textContent: 'Sessions' }),
      el('div', { className: 'muted', textContent: 'The session list needs the server token (or open ops.html?session=ID).' }),
      el('div', { className: 'row', style: 'margin-top:8px' }, inp, go));
    return;
  }
  const items = r?.ok ? await r.json() : [];
  const ul = el('ol', { className: 'sess-pick' }, ...items.map((s) => {
    const li = el('li', { className: s.id === sid ? 'sel' : '', textContent: `${s.title} · ${Object.keys(s.devices || {}).length} phone(s) · ${new Date(s.updated * 1000).toLocaleString()}` });
    li.addEventListener('click', () => { watch(s.id); for (const x of ul.children) x.classList.toggle('sel', x === li); });
    return li;
  }));
  listCard.replaceChildren(el('h2', { textContent: 'Sessions' }), items.length ? ul : el('div', { className: 'muted', textContent: 'No sessions yet: create one in manage.html.' }));
  if (!sid && items[0]) { watch(items[0].id); ul.firstChild?.classList.add('sel'); }
}

if (sid) watch(sid);
listSessions();
// Ages tick every second without a server update: relabel only; a phone going stale (or back) changes its card
// and its map marker, so that re-renders.
setInterval(() => {
  if (ages.some((a) => (age(a.d.seen) > STALE_S) !== a.stale)) render();
  else for (const a of ages) a.el.textContent = ageText(a.d);
}, 1000);
