// manage.html session tabs: the spots and readings lists (virtual scroll), the selected item's form, the dig plan.
import { el } from '../ui/glass.js';
import { fmtValue } from '../ui/hud.js';
import { hotspotName } from '../core/overlay-math.js';
import { KIND_TEXT } from '../share/session.js';
import { SPOT_KINDS } from '../share/session-edit.js';
import { t, tn } from '../i18n/i18n.js';
import { doseColor, listItems, findItem, editSpot, movePlan, togglePlan } from './manage-core.js';
import { app, prefs, savePrefs, button, field, diamond, fmtTime } from './manage-app.js';
import { save, later, pick, flyTo, deleteItem } from './manage-session.js';
import { applyOverlays } from './manage-layers.js';

// tabs: spots / readings / plan
const ROW_H = 38; // readings list row height, px (virtual scroll)

export function renderTabs(c) {
  const s = c.s;
  const tabs = [['spots', t('Spots {n}', { n: (s.spots || []).length })], ['readings', t('Readings {n}', { n: (s.measurements || []).length })], ['plan', t('Plan {n}', { n: (s.hotspots || []).length })]];
  c.ui.tabs.replaceChildren(...tabs.map(([v, t]) => el('label', {},
    el('input', { type: 'radio', name: 'tab', value: v, checked: c.tab === v, onchange: () => { c.tab = v; renderTab(c, true); } }),
    el('span', { textContent: t }))));
}

export function renderTab(c, fresh = false) {
  const body = c.ui.tabBody;
  if (fresh || body.dataset.tab !== c.tab) {
    body.dataset.tab = c.tab;
    body.replaceChildren();
    c.ui.list = null;
  }
  if (c.tab === 'plan') renderPlan(c);
  else renderItems(c);
}

function renderItems(c) {
  const isSpots = c.tab === 'spots', body = c.ui.tabBody, s = c.s;
  if (!c.ui.list) {
    const q = el('input', { type: 'search', placeholder: isSpots ? t('Filter spots…') : t('Filter readings…'), value: c.q, 'aria-label': t('Filter') });
    q.addEventListener('input', () => { c.q = q.value; renderItems(c); });
    const extra = [];
    if (!isSpots) {
      const min = el('input', { type: 'number', min: '0', step: 'any', placeholder: '≥ µSv/h', value: c.minDose || '', className: 'min-in', title: t('Show readings at or above this dose rate (map and list)') });
      min.addEventListener('input', () => { c.minDose = Number(min.value) > 0 ? Number(min.value) : 0; app.flat.setMinDose(c.minDose); renderItems(c); });
      const sort = el('select', { title: t('Order') });
      sort.add(new Option(t('Added'), 'added')); sort.add(new Option(t('Dose ↓'), 'dose')); sort.add(new Option(t('Dose ↑'), 'dose-asc'));
      sort.value = c.sort;
      sort.addEventListener('change', () => { c.sort = sort.value; renderItems(c); });
      extra.push(min, sort);
    }
    const count = el('div', { className: 'list-count muted' });
    const detail = el('div', { className: 'detail', hidden: true });
    const scroller = el('div', { className: 'vlist', tabIndex: -1 });
    const inner = el('div', { className: 'vl-inner' });
    scroller.append(inner);
    scroller.addEventListener('scroll', () => requestAnimationFrame(() => paintList(c)), { passive: true });
    body.replaceChildren(el('div', { className: 'filter-row' }, q, ...extra), count, detail, scroller);
    c.ui.list = { q, count, detail, scroller, inner, items: [], from: -1, to: -1, sig: '' };
  }
  const L = c.ui.list;
  const all = isSpots ? (s.spots || []) : (s.measurements || []);
  const items = isSpots ? listItems(all, { q: c.q }) : listItems(all, c);
  L.items = items;
  L.count.textContent = !all.length ? (isSpots ? t('No spots yet.') : t('No readings yet.')) + (c.editable ? (isSpots ? ` ${t('Use “Add spot” on the map.')}` : ` ${t('Use “Add reading” on the map or import a file.')}`) : '')
    : items.length === all.length ? (isSpots ? tn(all.length, '{n} spots', '{n} spots') : tn(all.length, '{n} readings', '{n} readings')) : t('{n} of {total} shown', { n: items.length, total: all.length });
  L.inner.style.height = `${items.length * ROW_H}px`;
  L.from = -1; // repaint
  paintList(c);
  renderDetail(c);
}

export function paintList(c) {
  const L = c.ui.list;
  if (!L || !L.scroller.isConnected) return;
  const top = L.scroller.scrollTop, h = L.scroller.clientHeight || 400;
  const from = Math.max(0, Math.floor(top / ROW_H) - 6), to = Math.min(L.items.length, Math.ceil((top + h) / ROW_H) + 6);
  if (from === L.from && to === L.to) return;
  L.from = from; L.to = to;
  const rows = [];
  for (let i = from; i < to; i++) {
    const r = itemRow(c, L.items[i]);
    r.style.top = `${i * ROW_H}px`;
    rows.push(r);
  }
  L.inner.replaceChildren(...rows);
}

function itemRow(c, it) {
  const isSpot = c.tab === 'spots', id = String(it.id);
  const icon = isSpot ? diamond(it.kind) : el('i', { className: 'mdot', style: `background:${doseColorCss(it.uSv_h)}`, 'aria-hidden': 'true' });
  const main = isSpot
    ? el('span', { className: 'it-main' }, it.label || t(KIND_TEXT[it.kind] || 'Spot'),
      el('small', { textContent: ` ${KIND_TEXT[it.kind] ? t(KIND_TEXT[it.kind]) : ''}${Number.isFinite(it.uSv_h) ? ` · ${fmtValue(it.uSv_h)} µSv/h` : ''}${it.radius_m ? ` · r ${it.radius_m} m` : ''}` }))
    : el('span', { className: 'it-main' }, el('b', { textContent: `${fmtValue(it.uSv_h)}` }), ' µSv/h', el('small', { textContent: it.note ? ` · ${it.note}` : '' }));
  const row = el('div', { className: `vrow${id === c.selected ? ' sel' : ''}`, 'data-id': id, role: 'button', tabIndex: 0 },
    icon, main, el('code', { textContent: id }));
  if (c.editable) {
    row.append(el('button', { type: 'button', className: 'x', title: t('Delete'), 'aria-label': t('Delete {id}', { id }),
      onclick: (e) => { e.stopPropagation(); deleteItem(id); } }, '×'));
  }
  row.addEventListener('click', () => pick({ type: isSpot ? 'spot' : 'reading', id }, { fly: true }));
  row.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick({ type: isSpot ? 'spot' : 'reading', id }, { fly: true }); });
  row.addEventListener('mouseenter', () => app.flat.setHover(id));
  row.addEventListener('mouseleave', () => app.flat.setHover(null));
  return row;
}

const doseColorCss = (v) => doseColor(v, ...app.domain);

export function scrollToSelected(c) {
  const L = c.ui.list;
  if (!L || !c.selected) return;
  const i = L.items.findIndex((it) => String(it.id) === c.selected);
  if (i < 0) return;
  const top = i * ROW_H, h = L.scroller.clientHeight;
  if (top < L.scroller.scrollTop || top + ROW_H > L.scroller.scrollTop + h) L.scroller.scrollTop = Math.max(0, top - h / 2 + ROW_H / 2);
  L.from = -1;
  paintList(c);
}

export function renderDetail(c) {
  const L = c.ui.list, d = L?.detail;
  if (!d) return;
  const f = findItem(c.s, c.selected);
  if (!f || (f.type === 'spot') !== (c.tab === 'spots')) { d.hidden = true; d.replaceChildren(); d.dataset.id = ''; return; }
  if (d.dataset.id === c.selected && d.contains(document.activeElement)) return; // typing in it
  d.dataset.id = c.selected;
  d.hidden = false;
  const it = f.it, ro = !c.editable, key = `item:${it.id}`;
  const head = el('div', { className: 'det-head' },
    f.type === 'spot' ? diamond(it.kind) : el('i', { className: 'mdot', style: `background:${doseColorCss(it.uSv_h)}` }),
    el('strong', { textContent: f.type === 'spot' ? t('Spot {id}', { id: it.id }) : t('Reading {id}', { id: it.id }) }),
    el('small', { className: 'muted', textContent: ` · ${it.added_via || ''}${it.t ? ` · ${fmtTime(it.t)}` : ''}` }),
    el('span', { className: 'spacer' }),
    button('×', () => pick(null), 'btn btn-quiet close', { title: t('Close (Esc)') }));
  const pos = el('div', { className: 'pos muted', textContent: `${it.lat.toFixed(6)}, ${it.lon.toFixed(6)}${ro ? '' : ` · ${t('drag on the map to move')}`}` });
  const del = ro ? null : button(t('Delete'), () => deleteItem(String(it.id)), 'btn btn-s btn-danger', { title: t('Delete (Del)') });
  if (f.type === 'spot') {
    const label = el('input', { type: 'text', maxLength: 80, value: it.label || '', placeholder: t(KIND_TEXT[it.kind]), disabled: ro });
    const kind = el('select', { disabled: ro });
    for (const k of SPOT_KINDS) kind.add(new Option(t(KIND_TEXT[k]), k));
    kind.value = it.kind;
    const val = el('input', { type: 'number', min: '0', step: 'any', value: it.uSv_h ?? '', placeholder: t('optional'), disabled: ro });
    const rad = el('input', { type: 'number', min: '0.1', max: '50', step: '0.1', value: it.radius_m ?? '', placeholder: '–', disabled: ro });
    const note = el('textarea', { rows: 2, maxLength: 500, value: it.note || '', placeholder: t('note for the crew'), disabled: ro });
    const push = () => {
      const cur0 = findItem(c.s, String(it.id))?.it;
      if (!cur0) return; // deleted meanwhile
      save(c, { spots: [editSpot(cur0, { label: label.value, kind: kind.value, note: note.value, value: val.value, radius: rad.value })] });
    };
    for (const i of [label, val, rad, note]) i.addEventListener('input', () => later(c, key, push, 500));
    kind.addEventListener('change', () => later(c, key, push, 0));
    d.replaceChildren(head, el('div', { className: 'grid2' }, field(t('Kind'), kind), field(t('Label'), label), field(t('Dose µSv/h'), val), field(t('Radius m'), rad)),
      field(t('Note'), note), el('div', { className: 'det-foot' }, pos, del));
  } else {
    const val = el('input', { type: 'number', min: '0', step: 'any', value: it.uSv_h, disabled: ro });
    const note = el('input', { type: 'text', maxLength: 500, value: it.note || '', placeholder: t('note'), disabled: ro });
    const push = () => {
      const cur0 = findItem(c.s, String(it.id))?.it;
      const v = Number(val.value);
      if (cur0 && val.value !== '' && v >= 0) save(c, { measurements: [{ ...cur0, uSv_h: v, note: note.value }] });
    };
    for (const i of [val, note]) i.addEventListener('input', () => later(c, key, push, 500));
    d.replaceChildren(head, el('div', { className: 'grid2' }, field(t('Dose µSv/h'), val), field(t('Note'), note)), el('div', { className: 'det-foot' }, pos, del));
  }
}

function renderPlan(c) {
  const body = c.ui.tabBody;
  if (!app.analysis?.info.size) {
    body.replaceChildren(el('p', { className: 'muted pad', textContent: t('No analysis hotspots on this server (results/ is not published). Spots of kind “source” or “pit” are dug as well.') }));
    return;
  }
  const focus = document.activeElement;
  if (focus?.tagName === 'TEXTAREA' && body.contains(focus)) return; // typing a note
  const refocus = body.contains(focus) ? focus.dataset.mv : null; // keep the focus on a moved row's ↑ / ↓
  const s = c.s, info = app.analysis.info;
  const order = (s.hotspots || []).map(String), notes = s.notes || {};
  const all = [...order, ...[...info.keys()].filter((hid) => !order.includes(hid))];
  const pickEl = el('ol', { className: 'pick' });
  pickEl.replaceChildren(...all.map((hid) => {
    const p = info.get(hid) || {}, i = order.indexOf(hid), on = i >= 0;
    const mv = (d) => { // the order as it is now, not as it was drawn
      const o = movePlan(c.s.hotspots || [], hid, d);
      if (o) save(c, { hotspots: o });
    };
    const li = el('li', { className: on ? 'on' : '' },
      el('span', { className: 'ord', textContent: on ? String(i + 1) : '–' }),
      el('span', { className: 'name' }, `#${hid} ${hotspotName(p, t('unknown'))}`, el('small', { textContent: ` · ${fmtValue(p.peak_uSv_h)} µSv/h` })),
      el('span', { className: 'mv' }, ...(on && c.editable ? [
        el('button', { type: 'button', textContent: '↑', title: t('Earlier'), 'data-mv': `${hid}:-1`, onclick: (e) => { e.stopPropagation(); mv(-1); } }),
        el('button', { type: 'button', textContent: '↓', title: t('Later'), 'data-mv': `${hid}:1`, onclick: (e) => { e.stopPropagation(); mv(1); } }),
      ] : [])));
    li.addEventListener('click', (e) => {
      if (e.target.closest('textarea, button')) return;
      const h = app.analysis.hotspots.find((x) => x.id === hid);
      if (h) flyTo(h.lat, h.lon);
      if (c.editable) toggleHotspot(c, hid);
    });
    if (on) {
      const ta = el('textarea', { rows: 1, maxLength: 500, placeholder: t('note for the crew (depth, access, PPE…)'), value: c.drafts.get(hid) ?? notes[hid] ?? '', disabled: !c.editable });
      const key = `note:${hid}`;
      ta.addEventListener('input', () => {
        const v = ta.value;
        c.drafts.set(hid, v); // shown if the list is redrawn before the save
        later(c, key, () => { c.drafts.delete(hid); save(c, { notes: { ...(c.s.notes || {}), [hid]: v.trim() } }); }, 600);
      });
      li.append(ta);
    }
    return li;
  }));
  body.replaceChildren(el('p', { className: 'muted small', textContent: c.editable ? t('Click a hotspot (here or on the map) to add it to the dig order or take it out.') : t('Dig order of the pipeline hotspots.') }),
    el('div', { className: 'plan-scroll' }, pickEl));
  if (refocus) pickEl.querySelector(`[data-mv="${CSS.escape(refocus)}"]`)?.focus();
  if (!prefs.overlays.hotspots) { prefs.overlays.hotspots = true; savePrefs(); applyOverlays(); }
}

export function toggleHotspot(c, hid) {
  save(c, { hotspots: togglePlan(c.s.hotspots || [], hid) });
}
