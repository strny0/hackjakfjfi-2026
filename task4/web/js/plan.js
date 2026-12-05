// plan.html: the survey team picks hotspots, orders them, adds notes and creates a dig session
// (POST /api/sessions); the excavator crew scans the QR code (docs/handover.md).
import { loadResults, resultsUrlFromLocation } from './data.js';
import { initLogToken } from './recorder.js';
import { el } from './glass.js';
import { fmtValue } from './ui.js';
import { hotspotName } from './overlay-math.js';
import { createDeskMap } from './desk-map.js';

const LS_TOKEN = 'hotspots.logToken';
const side = document.getElementById('side');
const say = (node, text, err = false) => { node.textContent = text; node.classList.toggle('err', err); };

initLogToken();
const results = await loadResults(resultsUrlFromLocation(location));
const m = results.manifest;
document.getElementById('sub').textContent = m.name ?? '';
const features = (await results.json(m.hotspots)).features ?? [];
const map = await createDeskMap(document.getElementById('map'), results, features);
const info = new Map(map.hotspots.map((h) => [h.id, h.p]));

// Default: every hotspot, highest dose first.
let order = [...info.keys()].sort((a, b) => (info.get(b).peak_uSv_h ?? 0) - (info.get(a).peak_uSv_h ?? 0));
const notes = {};

const title = el('input', { type: 'text', maxLength: 120, value: `Dig ${new Date().toISOString().slice(0, 10)}` });
const by = el('input', { type: 'text', maxLength: 60, placeholder: 'survey team' });
const site = el('select');
for (const id of Object.keys(m.sites || {})) site.add(new Option(id, id));
site.add(new Option('Room test (indoor)', 'room'));
site.value = m.default_site || site.options[0]?.value;
const pick = el('ol', { className: 'pick' });
const msg = el('div', { className: 'muted' });
const tokenIn = el('input', { type: 'password', placeholder: 'X-Log-Token', autocomplete: 'off' });
const tokenRow = el('label', { className: 'field', hidden: true }, el('span', { textContent: 'Server token (HOTSPOTS_LOG_TOKEN)' }), tokenIn);
const create = el('button', { type: 'button', className: 'btn btn-primary btn-wide', textContent: 'Create session' });
const out = el('section', { className: 'card qr', hidden: true });

side.append(
  el('section', { className: 'card' }, el('h2', { textContent: 'Session' }),
    el('label', { className: 'field' }, el('span', { textContent: 'Title' }), title),
    el('label', { className: 'field' }, el('span', { textContent: 'Site the crew digs on' }), site),
    el('label', { className: 'field' }, el('span', { textContent: 'Created by' }), by)),
  el('section', { className: 'card' }, el('h2', { textContent: 'Hotspots in dig order' }),
    el('div', { className: 'muted', textContent: 'Click a hotspot (list or map) to add or remove it.' }), el('div', { style: 'height:8px' }), pick),
  el('section', { className: 'card' }, tokenRow, create, el('div', { style: 'height:8px' }), msg),
  out);

function render() {
  const all = [...order, ...[...info.keys()].filter((id) => !order.includes(id))];
  pick.replaceChildren(...all.map((id) => {
    const p = info.get(id), i = order.indexOf(id), on = i >= 0;
    const move = (d) => { const j = i + d; if (j < 0 || j >= order.length) return; [order[i], order[j]] = [order[j], order[i]]; render(); };
    const li = el('li', { className: on ? 'on' : '' },
      el('span', { className: 'ord', textContent: on ? String(i + 1) : '–' }),
      el('span', { className: 'name' }, `#${id} ${hotspotName(p, 'unknown')}`,
        el('small', { textContent: ` · ${fmtValue(p.peak_uSv_h)} µSv/h · r ${fmtValue(p.radius_m)} m` })),
      el('span', { className: 'mv' }, ...(on ? [
        el('button', { type: 'button', textContent: '↑', title: 'Earlier', onclick: (e) => { e.stopPropagation(); move(-1); } }),
        el('button', { type: 'button', textContent: '↓', title: 'Later', onclick: (e) => { e.stopPropagation(); move(1); } }),
      ] : [])));
    li.addEventListener('click', (e) => { if (!e.target.closest('textarea, button')) toggle(id); });
    if (on) {
      const ta = el('textarea', { rows: 1, maxLength: 500, placeholder: 'note for the crew (depth, access, PPE…)', value: notes[id] ?? '' });
      ta.addEventListener('input', () => { notes[id] = ta.value; });
      li.append(ta);
    }
    return li;
  }));
  map.set({ order: [...order], states: {} });
  create.disabled = !order.length;
}
function toggle(id) { order = order.includes(id) ? order.filter((x) => x !== id) : [...order, id]; render(); }
map.onPick(toggle);
render();

create.addEventListener('click', async () => {
  if (tokenIn.value.trim()) localStorage.setItem(LS_TOKEN, tokenIn.value.trim());
  create.disabled = true;
  say(msg, 'Creating…');
  const body = {
    site: site.value, title: title.value.trim(), created_by: by.value.trim(), hotspots: order,
    notes: Object.fromEntries(order.filter((id) => notes[id]?.trim()).map((id) => [id, notes[id].trim()])),
    landmarks: (m.sites?.[site.value]?.calibration_points ?? []).map((c) => ({ lat: c.lat, lon: c.lon, label: c.label ?? '' })),
  };
  try {
    const r = await fetch('/api/sessions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Log-Token': localStorage.getItem(LS_TOKEN) || '' }, body: JSON.stringify(body),
    });
    if (r.status === 401) { tokenRow.hidden = false; tokenIn.focus(); say(msg, 'The server needs its token to create sessions.', true); return; }
    if (!r.ok) { say(msg, `Create failed: HTTP ${r.status} ${(await r.json().catch(() => ({}))).detail ?? ''}`, true); return; }
    const { id } = await r.json();
    say(msg, 'Session created. The crew scans the code with the phone camera.');
    showQr(id);
  } catch (e) { say(msg, `Create failed: ${e.message || e}`, true); } finally { create.disabled = !order.length; }
});

function showQr(id) {
  const originIn = el('input', { type: 'text', value: location.origin, 'aria-label': 'Address the phone uses' });
  const img = el('img', { alt: 'QR code for the phone' });
  const url = el('code');
  const refresh = () => {
    const o = originIn.value.trim().replace(/\/+$/, '');
    img.src = `/api/sessions/${id}/qr.svg?origin=${encodeURIComponent(o)}`;
    url.textContent = `${o}/web/?session=${id}`;
  };
  originIn.addEventListener('change', refresh);
  refresh();
  out.replaceChildren(el('h2', { textContent: 'Hand over to the crew' }), img, url,
    el('label', { className: 'field', style: 'width:100%' }, el('span', { textContent: 'Phone opens (change to the LAN or public address)' }), originIn),
    el('a', { className: 'btn btn-wide', href: `ops.html?session=${id}`, target: '_blank', textContent: 'Open live ops view' }));
  out.hidden = false;
  out.scrollIntoView({ behavior: 'smooth' });
}
