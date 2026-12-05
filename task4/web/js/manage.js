// manage.html: the manager's workspace. Without ?session: the sessions this browser manages (open, duplicate,
// delete) and "New session". With ?session=ID (and an edit key, from this browser or a manager link
// ?session=ID&edit=KEY): the editor. Map tools add / move / edit custom spots and measurements, the form and the
// hotspot picker autosave with PATCH, and buttons open the same session in the simulator, AR, as the operator,
// share it (operator link + QR) or watch it live (ops.html). Server: hotspots/sessions.py.
import { loadResults, resultsUrlFromLocation } from './data.js';
import { el } from './glass.js';
import { fmtValue } from './ui.js';
import { hotspotName } from './overlay-math.js';
import { createDeskMap, aggregateStates, SPOT_COLORS, MEAS_COLOR } from './desk-map.js';
import { fetchSession, watchSession, KIND_TEXT } from './session.js';
import { getName, setName, mySessions, rememberSession, forgetSession, editKeyFor, roleFromSearch } from './identity.js';
import {
  SPOT_KINDS, makeSpot, makeMeasurement, applyLocal, operatorLink, managerLink, fieldLink, summarize, duplicateBody,
  createSession, patchSession, deleteSession, fetchMine,
} from './session-edit.js';
import { track } from './analytics.js';

const side = document.getElementById('side');
const tools = document.getElementById('tools');
const dialog = document.getElementById('dialog');
const live = document.getElementById('live');
const fmtTime = (t) => (t ? new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–');
const card = (h, ...kids) => el('section', { className: 'card' }, h ? el('h2', { textContent: h }) : null, ...kids);
const field = (label, input) => el('label', { className: 'field' }, el('span', { textContent: label }), input);

const results = await loadResults(resultsUrlFromLocation(location));
const m = results.manifest;
document.getElementById('sub').textContent = m.name ?? '';
const features = (await results.json(m.hotspots)).features ?? [];
const map = await createDeskMap(document.getElementById('map'), results, features);
const info = new Map(map.hotspots.map((h) => [h.id, h.p]));
const siteIds = [...Object.keys(m.sites || {}), 'room'];

const { sessionId, editKey: linkKey } = roleFromSearch(location.search);
track('page_view', { session: sessionId });
if (linkKey) history.replaceState(null, '', `manage.html?session=${sessionId}`); // keep the key out of the address bar
if (sessionId) openEditor(sessionId, linkKey || editKeyFor(sessionId));
else showList();

// ---------- sessions list ----------
async function showList() {
  document.getElementById('title').textContent = 'Dig sessions';
  tools.hidden = true;
  map.set({ spots: [], measurements: [], order: [], states: {}, selectedItem: null });
  const name = el('input', { type: 'text', maxLength: 60, placeholder: 'optional, shown as author', value: getName() });
  name.addEventListener('change', () => { name.value = setName(name.value); });
  const title = el('input', { type: 'text', maxLength: 120, value: `Dig ${new Date().toISOString().slice(0, 10)}` });
  const site = siteSelect(m.default_site);
  const msg = el('div', { className: 'muted' });
  const create = el('button', { type: 'button', className: 'btn btn-primary btn-wide', textContent: 'New session' });
  create.addEventListener('click', async () => {
    create.disabled = true; msg.textContent = 'Creating…';
    try {
      const body = { title: title.value.trim(), site: site.value, created_by: setName(name.value), hotspots: [], notes: {}, landmarks: landmarksOf(site.value) };
      const r = await createSession(body);
      track('session_create', { session: r.id });
      location.href = `manage.html?session=${r.id}`;
    } catch (e) { msg.textContent = `Create failed: ${e.message}`; msg.classList.add('err'); create.disabled = false; }
  });
  const list = el('ul', { className: 'sess-rows' }, el('li', { className: 'muted', textContent: 'Loading…' }));
  side.replaceChildren(
    card('New dig session', field('Title', title), field('Site', site), field('Your name', name), create, msg),
    card('My sessions', list));
  const local = mySessions();
  let server = [];
  try { server = await fetchMine(); } catch { /* offline: local list only */ }
  const rows = new Map(server.map((s) => [s.id, { ...s, editKey: local[s.id]?.editKey || null }]));
  await Promise.all(Object.entries(local).filter(([id]) => !rows.has(id)).map(async ([id, v]) => {
    try {
      const s = await fetchSession(id);
      const c = summarize(s);
      rows.set(id, { id, title: s.title, site: s.site, updated: s.updated, n_spots: c.spots, n_measurements: c.measurements, n_hotspots: c.hotspots, editKey: v.editKey });
    } catch (e) { rows.set(id, { id, title: v.title || id, updated: v.updated, missing: /not found/.test(e.message), editKey: v.editKey }); }
  }));
  const items = [...rows.values()].sort((a, b) => (b.updated || 0) - (a.updated || 0));
  if (!items.length) { list.replaceChildren(el('li', { className: 'muted', textContent: 'No sessions yet. Create one above, or open a manager link.' })); return; }
  list.replaceChildren(...items.map((s) => {
    const meta = s.missing ? 'deleted on the server' : `${s.site || 'any site'} · ${fmtTime(s.updated)} · ${s.n_spots ?? 0} spots · ${s.n_measurements ?? 0} meas. · ${s.n_hotspots ?? 0} hotspots`;
    const open = el('button', { type: 'button', className: 'btn btn-primary', textContent: s.editKey ? 'Open' : 'View' });
    open.addEventListener('click', () => { location.href = s.editKey ? `manage.html?session=${s.id}` : fieldLink(s.id, { operator: true }); });
    const dup = el('button', { type: 'button', className: 'btn', textContent: 'Duplicate' });
    dup.addEventListener('click', async () => {
      dup.disabled = true;
      try {
        const r = await createSession(duplicateBody(await fetchSession(s.id)));
        track('session_create', { session: r.id, props: { duplicate: true } });
        showList();
      } catch (e) { alert(`Duplicate failed: ${e.message}`); dup.disabled = false; }
    });
    const del = el('button', { type: 'button', className: 'btn btn-danger', textContent: s.missing || !s.editKey ? 'Forget' : 'Delete' });
    del.addEventListener('click', async () => {
      if (s.missing || !s.editKey) { forgetSession(s.id); showList(); return; }
      if (!confirm(`Delete "${s.title}" for everyone? Operators lose the plan.`)) return;
      try { await deleteSession(s.id, s.editKey); showList(); } catch (e) { alert(`Delete failed: ${e.message}`); }
    });
    if (s.missing) open.disabled = dup.disabled = true;
    return el('li', {},
      el('div', { className: 'sr-title', textContent: s.title || 'Dig session' }),
      el('div', { className: 'sr-meta muted', textContent: s.editKey ? meta : `${meta} · no edit key in this browser` }),
      el('div', { className: 'btn-row' }, open, dup, del));
  }));
}

function siteSelect(value) {
  const sel = el('select');
  for (const id of siteIds) sel.add(new Option(id === 'room' ? 'Room test (indoor)' : id, id));
  sel.value = siteIds.includes(value) ? value : siteIds[0];
  return sel;
}
const landmarksOf = (site) => (m.sites?.[site]?.calibration_points ?? []).map((c) => ({ lat: c.lat, lon: c.lon, label: c.label ?? '' }));

// ---------- editor ----------
async function openEditor(id, key) {
  let s;
  try { s = await fetchSession(id); } catch (e) {
    side.replaceChildren(card('Session', el('div', { className: 'err', textContent: e.message }),
      el('a', { className: 'btn btn-wide', href: 'manage.html', textContent: 'All sessions' })));
    return;
  }
  if (!key) {
    side.replaceChildren(card(s.title || 'Dig session',
      el('p', { className: 'muted', textContent: 'This browser has no edit key for the session. Ask its manager for the manager link, or open it as an operator.' }),
      el('div', { className: 'btn-row' },
        el('a', { className: 'btn btn-primary', href: fieldLink(id, { operator: true, site: s.site }), textContent: 'Open as operator' }),
        el('a', { className: 'btn', href: 'manage.html', textContent: 'All sessions' }))));
    map.set({ spots: s.spots || [], measurements: s.measurements || [], order: s.hotspots || [] });
    return;
  }
  rememberSession(id, { editKey: key, title: s.title, updated: s.updated });
  document.getElementById('title').textContent = s.title || 'Dig session';

  let selected = null, tool = 'select', saving = 0, failed = null;
  let chain = Promise.resolve();
  const status = el('span', { className: 'save-state muted', textContent: 'Saved' });
  const showStatus = () => {
    status.textContent = failed ? `Not saved: ${failed}` : saving ? 'Saving…' : 'All changes saved';
    status.classList.toggle('err', !!failed);
  };
  /** Apply locally now, PATCH in order; the server's answer replaces the local copy. */
  function save(patch, what = 'session_edit') {
    s = applyLocal(s, patch);
    render();
    saving++; showStatus();
    chain = chain.then(() => patchSession(id, key, patch)).then((srv) => {
      failed = null;
      if (saving === 1) { s = srv; render(); }
      if (what) track(what, { session: id });
    }).catch((e) => { failed = e.message; }).finally(() => { saving--; showStatus(); });
  }

  // --- form ---
  const title = el('input', { type: 'text', maxLength: 120, value: s.title || '' });
  const site = siteSelect(s.site);
  const desc = el('textarea', { rows: 3, maxLength: 2000, placeholder: 'Notes for the crew: access, PPE, where to tip spoil…', value: s.description || '' });
  let formTimer = null;
  const formChanged = () => {
    clearTimeout(formTimer);
    formTimer = setTimeout(() => {
      document.getElementById('title').textContent = title.value.trim() || 'Dig session';
      save({ title: title.value.trim(), site: site.value, description: desc.value });
    }, 600);
  };
  for (const i of [title, desc]) i.addEventListener('input', formChanged);
  site.addEventListener('change', () => { formChanged(); });

  // --- actions ---
  const a = (text, href, cls = 'btn') => el('a', { className: cls, href, textContent: text });
  const shareBtn = el('button', { type: 'button', className: 'btn btn-primary', textContent: 'Share' });
  shareBtn.addEventListener('click', () => openShare(id, key, s));
  const actions = el('div', { className: 'btn-row act-row' },
    a('Simulated view', fieldLink(id, { editKey: key, mode: 'sim', site: s.site })),
    a('Open in AR', fieldLink(id, { editKey: key, mode: 'ar', site: s.site })),
    a('Preview as operator', fieldLink(id, { operator: true, site: s.site })),
    shareBtn,
    a('Live ops', `ops.html?session=${id}`));

  // --- items ---
  const itemList = el('ul', { className: 'item-list' });
  const detail = el('div', { className: 'item-detail' });
  // --- hotspots ---
  const pick = el('ol', { className: 'pick' });
  const hsDetails = el('details', { className: 'disclosure inner' }, el('summary', { textContent: 'Pipeline hotspots in dig order' }), el('div', { className: 'group' }, pick));

  side.replaceChildren(
    el('div', { className: 'ed-top' }, el('a', { className: 'btn btn-quiet', href: 'manage.html', textContent: '‹ All sessions' }), status),
    card('Session', field('Title', title), field('Site the crew digs on', site), field('Notes', desc)),
    card('Views', actions),
    card('Spots & measurements', el('p', { className: 'muted hint', textContent: 'Pick a tool on the map, then tap the map. Drag a spot to move it.' }), detail, itemList),
    el('section', { className: 'card' }, hsDetails));

  // --- map tools ---
  const measVal = el('input', { type: 'number', min: '0', step: 'any', inputMode: 'decimal', placeholder: 'µSv/h', className: 'tool-val', 'aria-label': 'Dose rate for new measurements, µSv/h' });
  const seg = el('div', { className: 'seg', role: 'radiogroup', 'aria-label': 'Map tool' }, ...[['select', 'Select'], ['spot', 'Add spot'], ['meas', 'Add measurement']].map(([v, t]) =>
    el('label', {}, el('input', { type: 'radio', name: 'tool', value: v, checked: v === tool, onchange: () => { tool = v; measVal.hidden = v !== 'meas'; if (v === 'meas') measVal.focus(); } }), el('span', { textContent: t }))));
  measVal.hidden = true;
  tools.replaceChildren(seg, measVal);
  tools.hidden = false;

  map.onClick(({ lat, lon, item, hotspot }) => {
    if (tool === 'spot') {
      const p = makeSpot(s, { lat, lon, kind: 'pit', via: 'map' });
      selected = p.id;
      save({ spots: [p] }, 'spot_add');
      return;
    }
    if (tool === 'meas') {
      const mm = makeMeasurement(s, { lat, lon, uSv_h: measVal.value, via: 'map' });
      if (!mm) { measVal.focus(); measVal.classList.add('need'); setTimeout(() => measVal.classList.remove('need'), 900); return; }
      selected = mm.id;
      save({ measurements: [mm] }, 'measurement_add');
      return;
    }
    if (item) { selected = item.id; render(); return; }
    if (hotspot) { toggleHotspot(hotspot); return; }
    selected = null; render();
  });
  map.onMove((it, { lat, lon }) => {
    const key2 = (s.spots || []).some((p) => p.id === it.id) ? 'spots' : 'measurements';
    const cur = (s[key2] || []).find((p) => p.id === it.id);
    if (cur) { selected = it.id; save({ [key2]: [{ ...cur, lat: Math.round(lat * 1e7) / 1e7, lon: Math.round(lon * 1e7) / 1e7 }] }); }
  });

  function toggleHotspot(hid) {
    const order = s.hotspots || [];
    save({ hotspots: order.includes(hid) ? order.filter((x) => x !== hid) : [...order, hid] });
  }

  function renderDetail() {
    const sp = (s.spots || []).find((p) => p.id === selected);
    const mm = !sp && (s.measurements || []).find((p) => p.id === selected);
    if (!sp && !mm) { detail.replaceChildren(); detail.hidden = true; return; }
    detail.hidden = false;
    const del = el('button', { type: 'button', className: 'btn btn-danger', textContent: 'Delete' });
    del.addEventListener('click', () => { const idd = selected; selected = null; save({ delete: [idd] }); });
    const done = el('button', { type: 'button', className: 'btn', textContent: 'Close' });
    done.addEventListener('click', () => { selected = null; render(); });
    let t = null;
    const upd = (fn) => { clearTimeout(t); t = setTimeout(fn, 500); };
    if (sp) {
      const label = el('input', { type: 'text', maxLength: 80, value: sp.label || '', placeholder: KIND_TEXT[sp.kind] });
      const kind = el('select');
      for (const k of SPOT_KINDS) kind.add(new Option(KIND_TEXT[k], k));
      kind.value = sp.kind;
      const val = el('input', { type: 'number', min: '0', step: 'any', inputMode: 'decimal', value: sp.uSv_h ?? '', placeholder: 'optional' });
      const rad = el('input', { type: 'number', min: '0.1', max: '50', step: '0.1', inputMode: 'decimal', value: sp.radius_m ?? '', placeholder: '1' });
      const note = el('textarea', { rows: 2, maxLength: 500, value: sp.note || '', placeholder: 'note for the crew' });
      const push = () => {
        const v = val.value === '' ? undefined : Number(val.value), r = rad.value === '' ? undefined : Number(rad.value);
        const next = { ...sp, label: label.value.trim(), kind: kind.value, note: note.value };
        delete next.uSv_h; delete next.radius_m;
        if (Number.isFinite(v) && v >= 0) next.uSv_h = v;
        if (Number.isFinite(r) && r >= 0.1 && r <= 50) next.radius_m = r;
        save({ spots: [next] });
      };
      for (const i of [label, val, rad, note]) i.addEventListener('input', () => upd(push));
      kind.addEventListener('change', push);
      detail.replaceChildren(el('div', { className: 'det-head' }, diamond(sp.kind), el('strong', { textContent: `Spot ${sp.id}` }),
        el('small', { className: 'muted', textContent: ` · ${sp.added_via}${sp.by ? ` · ${sp.by}` : ''}` })),
      el('div', { className: 'grid2' }, field('Kind', kind), field('Label', label), field('Dose µSv/h', val), field('Radius m', rad)),
      field('Note', note), el('div', { className: 'btn-row' }, done, del));
    } else {
      const val = el('input', { type: 'number', min: '0', step: 'any', inputMode: 'decimal', value: mm.uSv_h });
      const note = el('input', { type: 'text', maxLength: 500, value: mm.note || '', placeholder: 'note' });
      const push = () => { const v = Number(val.value); if (val.value !== '' && v >= 0) save({ measurements: [{ ...mm, uSv_h: v, note: note.value }] }); };
      for (const i of [val, note]) i.addEventListener('input', () => upd(push));
      detail.replaceChildren(el('div', { className: 'det-head' }, dot(), el('strong', { textContent: `Measurement ${mm.id}` }),
        el('small', { className: 'muted', textContent: ` · ${mm.added_via}${mm.by ? ` · ${mm.by}` : ''}` })),
      el('div', { className: 'grid2' }, field('Dose µSv/h', val), field('Note', note)), el('div', { className: 'btn-row' }, done, del));
    }
  }

  function render() {
    const focusIn = detail.contains(document.activeElement);
    map.set({ spots: s.spots || [], measurements: s.measurements || [], order: s.hotspots || [], states: aggregateStates(s), selectedItem: selected });
    const rows = [
      ...(s.spots || []).map((p) => ({ id: p.id, icon: diamond(p.kind), text: p.label || KIND_TEXT[p.kind], sub: `${KIND_TEXT[p.kind]}${Number.isFinite(p.uSv_h) ? ` · ${fmtValue(p.uSv_h)} µSv/h` : ''}` })),
      ...(s.measurements || []).map((mm) => ({ id: mm.id, icon: dot(), text: `${fmtValue(mm.uSv_h)} µSv/h`, sub: mm.note || 'measurement' })),
    ];
    itemList.replaceChildren(...(rows.length ? rows.map((r) => {
      const li = el('li', { className: r.id === selected ? 'sel' : '', tabIndex: 0 }, r.icon, el('span', { className: 'it-main' }, r.text, el('small', { textContent: ` ${r.sub}` })), el('code', { textContent: r.id }));
      li.addEventListener('click', () => { selected = r.id; render(); });
      return li;
    }) : [el('li', { className: 'muted', textContent: 'No custom spots yet.' })]));
    if (!focusIn) renderDetail();
    renderPick();
  }

  function renderPick() {
    const order = (s.hotspots || []).map(String);
    const notes = s.notes || {};
    const all = [...order, ...[...info.keys()].filter((hid) => !order.includes(hid))];
    hsDetails.firstChild.textContent = `Pipeline hotspots in dig order (${order.length} of ${info.size})`;
    if (pick.contains(document.activeElement)) return;
    pick.replaceChildren(...all.map((hid) => {
      const p = info.get(hid) || {}, i = order.indexOf(hid), on = i >= 0;
      const mv = (d) => { const j = i + d; if (j < 0 || j >= order.length) return; const o = [...order]; [o[i], o[j]] = [o[j], o[i]]; save({ hotspots: o }); };
      const li = el('li', { className: on ? 'on' : '' },
        el('span', { className: 'ord', textContent: on ? String(i + 1) : '–' }),
        el('span', { className: 'name' }, `#${hid} ${hotspotName(p, 'unknown')}`, el('small', { textContent: ` · ${fmtValue(p.peak_uSv_h)} µSv/h` })),
        el('span', { className: 'mv' }, ...(on ? [
          el('button', { type: 'button', textContent: '↑', title: 'Earlier', onclick: (e) => { e.stopPropagation(); mv(-1); } }),
          el('button', { type: 'button', textContent: '↓', title: 'Later', onclick: (e) => { e.stopPropagation(); mv(1); } }),
        ] : [])));
      li.addEventListener('click', (e) => { if (!e.target.closest('textarea, button')) toggleHotspot(hid); });
      if (on) {
        const ta = el('textarea', { rows: 1, maxLength: 500, placeholder: 'note for the crew (depth, access, PPE…)', value: notes[hid] ?? '' });
        let t = null;
        ta.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => save({ notes: { ...(s.notes || {}), [hid]: ta.value.trim() } }), 600); });
        li.append(ta);
      }
      return li;
    }));
  }

  render();
  showStatus();
  // Edits from the simulator / AR (or another manager) arrive here live.
  live.hidden = false;
  watchSession(id, (srv) => {
    live.classList.add('on');
    if (saving) return;
    s = srv;
    if (document.activeElement !== title) title.value = s.title || '';
    if (document.activeElement !== desc) desc.value = s.description || '';
    render();
  }, { planOnly: true, since: s.plan_rev ?? 1 });
  live.classList.add('on');
}

function diamond(kind) { return el('i', { className: 'dia', style: `background:${SPOT_COLORS[kind] || SPOT_COLORS.pit}`, 'aria-hidden': 'true' }); }
function dot() { return el('i', { className: 'mdot', style: `background:${MEAS_COLOR}`, 'aria-hidden': 'true' }); }

// ---------- share ----------
function openShare(id, key, s) {
  const originIn = el('input', { type: 'text', value: location.origin, 'aria-label': 'Address the phone uses' });
  const img = el('img', { alt: 'QR code: operator link', width: 260, height: 260 });
  const link = el('code', { className: 'share-link' });
  const copyBtn = el('button', { type: 'button', className: 'btn btn-primary', textContent: 'Copy operator link' });
  const mlink = el('code', { className: 'share-link' });
  const mcopy = el('button', { type: 'button', className: 'btn', textContent: 'Copy manager link' });
  const loc = () => { const o = originIn.value.trim().replace(/\/+$/, ''); return { origin: o, pathname: location.pathname }; };
  const refresh = () => {
    const o = loc();
    img.src = `/api/sessions/${id}/qr.svg?origin=${encodeURIComponent(o.origin)}`;
    link.textContent = operatorLink(id, o);
    mlink.textContent = managerLink(id, key, o);
  };
  const copy = async (btn, text) => {
    try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied'; } catch { btn.textContent = 'Select and copy the text'; }
    setTimeout(() => { btn.textContent = btn === copyBtn ? 'Copy operator link' : 'Copy manager link'; }, 1500);
  };
  copyBtn.addEventListener('click', () => copy(copyBtn, link.textContent));
  mcopy.addEventListener('click', () => copy(mcopy, mlink.textContent));
  originIn.addEventListener('change', refresh);
  refresh();
  const close = el('button', { type: 'button', className: 'btn', textContent: 'Close' });
  const box = el('div', { className: 'dlg glass', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Share session' },
    el('h2', { textContent: `Share “${s.title || 'Dig session'}”` }),
    el('p', { className: 'muted', textContent: 'The crew scans this with the phone camera. Operators see the plan and report progress; they cannot change it.' }),
    el('div', { className: 'qr' }, img, link),
    el('div', { className: 'btn-row' }, copyBtn, close),
    field('Phone opens (change to the LAN or public address)', originIn),
    el('details', { className: 'disclosure inner mgr' }, el('summary', { textContent: 'Manager link (can edit)' }),
      el('div', { className: 'group' },
        el('p', { className: 'warn', textContent: 'Anyone with this link can change or delete the session. Send it only to another manager, never to the crew.' }),
        mlink, mcopy)));
  const hide = () => { dialog.hidden = true; dialog.replaceChildren(); };
  close.addEventListener('click', hide);
  dialog.onclick = (e) => { if (e.target === dialog) hide(); };
  dialog.replaceChildren(box);
  dialog.hidden = false;
  copyBtn.focus();
}
