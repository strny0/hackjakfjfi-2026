// manage.html session editor: open / leave a session, its form, saving edits in order, map picks and placing items.
import { el } from '../ui/glass.js';
import { fmtValue } from '../ui/hud.js';
import { t } from '../i18n/i18n.js';
import { fetchSession, watchSession, KIND_TEXT } from '../share/session.js';
import { rememberSession } from '../share/identity.js';
import { SPOT_KINDS, makeSpot, makeMeasurement, applyLocal, fieldLink, patchSession } from '../share/session-edit.js';
import { track } from '../share/analytics.js';
import { chooserUrl } from '../share/open-core.js';
import { FORMATS, PLACEMENT_TEXT, siteOfSession } from './manage-sites.js';
import { doseDomain, chunkItems, boundsOf, sameItems, findItem, r7, MAX_READINGS } from './manage-core.js';
import {
  app, toast, button, field, sideBody, titleEl, live, modebar, stage, legend, curSite, uploadedSite, loadSite, siteIds, landmarksOf,
} from './manage-app.js';
import { go } from './manage-list.js';
import { showSite, fitSite, viewSession, renderLegend } from './manage-layers.js';
import { renderTabs, renderTab, renderDetail, paintList, scrollToSelected, toggleHotspot } from './manage-tabs.js';
import { closeMenu, closePanel, openExportMenu, importReadingsFile } from './manage-io.js';
import { openShare } from './manage-share.js';

let stopWatch = null; // ends the open session's live updates
export function leaveSession() {
  if (app.cur) flushPending(app.cur); // typed edits still go to the session they were made in
  stopWatch?.(); stopWatch = null;
  app.cur = null;
  live.hidden = true; live.classList.remove('on');
  closePlaceForm(); closePanel(); closeMenu();
  app.flat.setPreview(null, null);
  app.flat.setSelected(null);
  app.flat.setEditable(false);
  app.flat.setMode('select');
  app.flat.setSession({ spots: [], measurements: [] });
  app.flat.setPlan([]);
  app.flat.setLandmarks(landmarksOf(app.analysis?.m.default_site));
  renderModebar();
  setDomain([]);
  app.g3d?.update(null, null, app.domain);
}

// session editor
export async function openSession(id, key) {
  leaveSession();
  const token = ++app.viewToken;
  titleEl.textContent = t('Session');
  sideBody.replaceChildren(el('p', { className: 'muted pad', textContent: t('Loading…') }));
  let s;
  try { s = await fetchSession(id); } catch (e) {
    if (token !== app.viewToken) return;
    sideBody.replaceChildren(backRow(), el('p', { className: 'err pad', textContent: t('Could not open the session: {msg}', { msg: e.message }) }));
    return;
  }
  if (token !== app.viewToken) return;
  const st = app.sites.find((x) => x.id === siteOfSession(s, app.sites)) || app.sites[0];
  app.siteSel = st.id;
  const a = st.ready ? await loadSite(st.resultsUrl) : null;
  if (token !== app.viewToken) return;
  showSite(a, s.site);
  app.fittedSite = st.id;
  if (key) rememberSession(id, { editKey: key, title: s.title, updated: s.updated });
  const c = app.cur = {
    id, key, s, editable: !!key, selected: null, tab: (s.measurements || []).length || !(s.spots || []).length ? 'readings' : 'spots',
    q: '', minDose: 0, sort: 'added', mode: 'select', saving: 0, failed: null, chain: Promise.resolve(), pending: new Map(), drafts: new Map(),
  };
  document.title = `Hotspots · ${s.title || t('Session')}`;
  titleEl.textContent = s.title || t('Session');
  buildEditor(c);
  app.flat.setEditable(c.editable);
  renderModebar();
  renderAll();
  const b = boundsOf([...(s.spots || []), ...(s.measurements || [])]);
  if (b) app.flat.fitBounds(b, { duration: 0 }); else fitSite(st, a);
  if (app.focusTitleOnOpen && c.editable) { c.ui.title.focus(); c.ui.title.select(); }
  app.focusTitleOnOpen = false;
  live.hidden = false;
  stopWatch = watchSession(id, (srv) => {
    live.classList.add('on');
    if (app.cur !== c || c.saving) return;
    if (Number.isFinite(srv.plan_rev) && Number.isFinite(c.s.plan_rev) && srv.plan_rev <= c.s.plan_rev) return; // not newer
    adopt(c, srv);
  }, { planOnly: true, since: s.plan_rev ?? 1 });
  live.classList.add('on');
}

const backRow = (...kids) => el('div', { className: 'ed-top' }, button(`‹ ${curSite().name}`, () => go(null), 'btn btn-quiet back', { title: t('The sites and their sessions') }), ...kids);

/** Field-app link for session c: an uploaded site's sessions open its results, at its placement. */
function arLink(c, o) {
  const up = uploadedSite(c.s);
  const u = fieldLink(c.id, { ...o, site: up ? app.analysis?.m.default_site : c.s.site });
  return up ? `${u}&results=${encodeURIComponent(up.resultsUrl)}` : u;
}

function buildEditor(c) {
  const s = c.s, ro = !c.editable;
  const status = el('span', { className: 'save-state muted', textContent: ro ? t('View only') : t('All changes saved') });
  const title = el('input', { type: 'text', maxLength: 120, value: s.title || '', className: 'title-in', disabled: ro, 'aria-label': t('Session title'), placeholder: t('Session title') });
  const up = uploadedSite(s);
  const site = el('select', { disabled: ro || !!up, title: up ? t('A session stays on its site') : t('Where the phones show the survey data') });
  if (up) site.add(new Option(up.name, up.id));
  else for (const sid of new Set([...siteIds(), ...(s.site ? [s.site] : [])])) site.add(new Option(PLACEMENT_TEXT[sid] ? t(PLACEMENT_TEXT[sid]) : sid, sid));
  site.value = s.site || siteIds()[0];
  const desc = el('textarea', { rows: 2, maxLength: 2000, disabled: ro, value: s.description || '', placeholder: t('Notes for the crew: access, PPE, where to tip spoil…') });
  const formChanged = () => later(c, 'form', () => {
    if (app.cur === c) titleEl.textContent = title.value.trim() || t('Session');
    save(c, { title: title.value.trim(), site: site.value, description: desc.value });
  }, 600);
  title.addEventListener('input', formChanged);
  desc.addEventListener('input', formChanged);
  site.addEventListener('change', formChanged);

  const link = (text, href, props = {}) => el('a', { className: 'btn btn-s', href, textContent: text, ...props });
  const links = el('div', { className: 'link-row' },
    ...(ro ? [link(t('Open as operator'), arLink(c, { operator: true }))] : [
      button(t('Share…'), () => openShare(c), 'btn btn-s btn-primary', { 'data-tut': 'share' }),
      link(t('Open in AR'), chooserUrl(arLink(c, { editKey: c.key })), { target: '_blank', rel: 'noopener', title: t('On this device in AR, or on a table') }),
      link(t('Simulator'), arLink(c, { editKey: c.key, mode: 'sim' }), { target: '_blank', rel: 'noopener' }),
    ]),
    link(t('Live ops'), `ops.html?session=${encodeURIComponent(c.id)}`, { target: '_blank', rel: 'noopener' }));

  const fileIn = el('input', { type: 'file', accept: '.csv,.txt,.json,.geojson,.kml,.kmz,.tif,.tiff,text/csv,application/json,application/geo+json', hidden: true });
  fileIn.addEventListener('change', () => { if (fileIn.files[0]) importReadingsFile(fileIn.files[0]); fileIn.value = ''; });
  const exportBtn = button(t('Export ▾'), (e) => { e.stopPropagation(); openExportMenu(c, e.currentTarget); }, 'btn btn-s');
  const dataRow = el('div', { className: 'link-row' },
    ro ? null : button(t('Import readings…'), () => fileIn.click(), 'btn btn-s', { title: t(FORMATS.readings), 'data-tut': 'import' }),
    exportBtn, fileIn);

  const tabs = el('div', { className: 'seg tabs', role: 'tablist' });
  const tabBody = el('div', { className: 'tab-body' });
  c.ui = { status, title, site, desc, tabs, tabBody, exportBtn };
  sideBody.replaceChildren(...[
    backRow(status),
    ro ? el('p', { className: 'ro-note', textContent: t('View only: this browser has no edit key for the session. Ask its manager for the manager link.') }) : null,
    el('div', { className: 'form' }, title, field(up ? t('Site') : t('Placement'), site), desc),
    links, dataRow, tabs, tabBody].filter(Boolean));
}

function showStatus(c) {
  if (!c.editable) return;
  c.ui.status.textContent = c.failed ? t('Not saved: {msg}', { msg: c.failed }) : c.saving ? t('Saving…') : t('All changes saved');
  c.ui.status.classList.toggle('err', !!c.failed);
}

/** Queue fn after the session's earlier writes; returns its promise (the queue itself never rejects). */
function enqueue(c, fn) {
  const p = c.chain.then(fn);
  c.chain = p.catch(() => {});
  return p;
}

/** Run fn after ms unless called again with the same key first; flushPending(c) runs what is still waiting. */
export function later(c, key, fn, ms) {
  clearTimeout(c.pending.get(key)?.timer);
  c.pending.set(key, { fn, timer: setTimeout(() => { c.pending.delete(key); fn(); }, ms) });
}
export function flushPending(c) {
  const waiting = [...c.pending.values()];
  c.pending.clear();
  for (const p of waiting) { clearTimeout(p.timer); p.fn(); }
}

/** Apply to session c locally now, PATCH in order; the server's answer replaces the local copy; on failure re-read it. */
export function save(c, patch, what = 'session_edit') {
  if (!c?.editable) return Promise.resolve();
  const prev = c.s;
  c.s = applyLocal(c.s, patch);
  if (!('measurements' in patch) && !patch.delete?.length) c.s.measurements = prev.measurements; // same array: no map re-upload
  c.saving++; c.failed = null;
  if (app.cur === c) { showStatus(c); renderAll(); }
  return enqueue(c, () => patchSession(c.id, c.key, patch)).then((srv) => {
    if (c.saving === 1 && app.cur === c) adopt(c, srv);
    if (what) track(what, { session: c.id });
  }).catch(async (e) => {
    c.failed = e.message;
    toast(app.cur === c ? t('Not saved: {msg}', { msg: e.message }) : t('Not saved in “{title}”: {msg}', { title: c.s.title || c.id, msg: e.message }), { err: true, ms: 7000 });
    try { const srv = await fetchSession(c.id); if (app.cur === c && c.saving === 1) adopt(c, srv); } catch { /* keep the local copy */ }
  }).finally(() => { c.saving--; if (app.cur === c) showStatus(c); });
}

/**
 * Take a server copy of the session (keeps the old measurements array when nothing in it changed). A slim
 * reply ({id, plan_rev, updated}, no item lists) only updates those fields of the local copy.
 */
function adopt(c, srv) {
  if (!Array.isArray(srv.measurements) || !Array.isArray(srv.spots)) srv = { ...c.s, ...srv };
  if (sameItems(c.s.measurements || [], srv.measurements || [])) srv.measurements = c.s.measurements;
  c.s = srv;
  const ui = c.ui;
  if (document.activeElement !== ui.title) ui.title.value = srv.title || '';
  if (document.activeElement !== ui.desc) ui.desc.value = srv.description || '';
  if (document.activeElement !== ui.site && srv.site) ui.site.value = srv.site;
  titleEl.textContent = srv.title || t('Session');
  rememberSession(c.id, { title: srv.title, updated: srv.updated });
  renderAll();
}

function setDomain(values) {
  const d = doseDomain(values);
  if (d[0] === app.domain[0] && d[1] === app.domain[1] && legend.childElementCount) return;
  app.domain = d;
  app.flat.setDomain(...d);
  renderLegend();
}

let lastMeasForDomain = null;
function renderAll() {
  const c = app.cur;
  if (!c) return;
  const s = c.s, ms = s.measurements || [];
  showSite(app.analysis, s.site); // the placement select moves the data (no-op when unchanged)
  if (ms !== lastMeasForDomain) { lastMeasForDomain = ms; setDomain([...ms.map((m) => m.uSv_h), ...(s.spots || []).map((p) => p.uSv_h)]); }
  app.flat.setSession({ spots: s.spots || [], measurements: ms });
  app.flat.setSelected(c.selected);
  app.flat.setPlan(s.hotspots || []);
  app.flat.setLandmarks(s.landmarks?.length ? s.landmarks : landmarksOf(s.site));
  if (app.is3d) app.g3d?.update(viewSession(s), c.selected, app.domain);
  renderTabs(c);
  renderTab(c);
}

// selection / map callbacks
export function pick(ref, { fly = false } = {}) {
  const c = app.cur;
  if (!c) return;
  c.selected = ref ? String(ref.id) : null;
  app.flat.setSelected(c.selected);
  if (app.is3d) app.g3d?.update(viewSession(c.s), c.selected, app.domain);
  if (ref) {
    const tab = ref.type === 'spot' ? 'spots' : 'readings';
    if (c.tab !== tab) { c.tab = tab; renderTabs(c); renderTab(c, true); }
  }
  renderDetail(c);
  if (c.ui.list) { c.ui.list.from = -1; paintList(c); scrollToSelected(c); }
  if (ref && fly) {
    const f = findItem(c.s, c.selected);
    if (f) flyTo(f.it.lat, f.it.lon);
  }
}

export function flyTo(lat, lon) {
  if (app.is3d && app.g3d) { const v = app.frame.toView(lat, lon); app.g3d.flyTo(v.lat, v.lon); } // 3D is real world, like the map
  else app.flat.flyTo(lat, lon);
}

export function onHover(id) {
  const L = app.cur?.ui.list;
  if (!L) return;
  L.inner.querySelector('.vrow.hover')?.classList.remove('hover');
  if (id) L.inner.querySelector(`.vrow[data-id="${CSS.escape(String(id))}"]`)?.classList.add('hover');
}

export function onHotspot(hid) {
  const c = app.cur;
  const h = app.analysis?.hotspots.find((x) => x.id === hid);
  if (!c) { if (h) toast(h.title); return; }
  if (!c.editable) { if (h) toast(h.title); return; }
  if (c.tab !== 'plan') { c.tab = 'plan'; renderTabs(c); renderTab(c, true); }
  toggleHotspot(c, hid);
}

export function onMove(ref, { lat, lon }) {
  const c = app.cur;
  if (!c?.editable) { renderAll(); return; }
  const f = findItem(c.s, String(ref.id));
  if (!f) return;
  c.selected = String(ref.id);
  const next = { ...f.it, lat: r7(lat), lon: r7(lon) };
  save(c, f.type === 'spot' ? { spots: [next] } : { measurements: [next] });
}

/** Delete a spot or reading; the toast offers Undo (puts the same item back). */
export function deleteItem(id) {
  const c = app.cur;
  if (!c?.editable) return;
  const f = findItem(c.s, id);
  if (!f) return;
  clearTimeout(c.pending.get(`item:${id}`)?.timer); // an edit still waiting would add it back
  c.pending.delete(`item:${id}`);
  if (c.selected === id) c.selected = null;
  save(c, { delete: [id] });
  const what = f.type === 'spot' ? t('Spot “{name}” deleted.', { name: f.it.label || (KIND_TEXT[f.it.kind] ? t(KIND_TEXT[f.it.kind]) : id) }) : t('Reading {v} µSv/h deleted.', { v: fmtValue(f.it.uSv_h) });
  toast(what, { ms: 8000, actions: [[t('Undo'), () => {
    save(c, f.type === 'spot' ? { spots: [f.it] } : { measurements: [f.it] }, f.type === 'spot' ? 'spot_add' : 'measurement_add');
    if (app.cur === c) pick({ type: f.type, id });
  }]] });
}

// map modes: select / add spot / add reading
const lastPlace = { kind: 'pit', value: '' };
export function setMode(m) {
  const c = app.cur;
  if (!c) return;
  c.mode = c.editable && !app.is3d ? m : 'select';
  app.flat.setMode(c.mode);
  closePlaceForm();
  renderModebar();
}

export function renderModebar() {
  const c = app.cur;
  if (!c?.editable) { modebar.hidden = true; return; }
  modebar.hidden = false;
  if (app.is3d) { modebar.replaceChildren(el('span', { className: 'muted mb-note', textContent: t('Switch to Map to add or move spots and readings') })); return; }
  const opt = (v, text, key) => el('label', { title: `${text} (${key})` }, el('input', { type: 'radio', name: 'mode', value: v, checked: c.mode === v, onchange: () => setMode(v) }), el('span', { textContent: text }));
  modebar.replaceChildren(el('div', { className: 'seg' }, opt('select', t('Select'), 'V'), opt('spot', t('Add spot'), 'S'), opt('reading', t('Add reading'), 'R')),
    ...(c.mode !== 'select' ? [el('span', { className: 'muted mb-note', textContent: t('Click the map to place · Esc to stop') })] : []));
}

let placeForm = null, placeMove = null;
/** Close the place form; false when none was open. */
export function closePlaceForm() {
  if (placeMove) { app.flat.map?.off('move', placeMove); placeMove = null; }
  if (!placeForm) return false;
  placeForm.remove(); placeForm = null;
  return true;
}

/** {lat, lon}: data coordinates (stored); view: where the click was on the map (the form sits there). */
export function onPlace({ lat, lon }, view = { lat, lon }) {
  const c = app.cur;
  if (!c?.editable || c.mode === 'select') return;
  closePlaceForm();
  const isSpot = c.mode === 'spot';
  const form = el('form', { className: 'place-form glass' });
  const cancel = button(t('Cancel'), () => closePlaceForm(), 'btn btn-s btn-quiet');
  const add = el('button', { type: 'submit', className: 'btn btn-s btn-primary', textContent: isSpot ? t('Add spot') : t('Add reading') });
  let first;
  if (isSpot) {
    const kind = el('select');
    for (const k of SPOT_KINDS) kind.add(new Option(t(KIND_TEXT[k]), k));
    kind.value = lastPlace.kind;
    const label = el('input', { type: 'text', maxLength: 80, placeholder: t('label (optional)') });
    const val = el('input', { type: 'number', min: '0', step: 'any', placeholder: t('µSv/h (optional)') });
    form.append(el('div', { className: 'pf-row' }, kind, label), el('div', { className: 'pf-row' }, val, cancel, add));
    first = label;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      lastPlace.kind = kind.value;
      const p = makeSpot(c.s, { lat, lon, kind: kind.value, label: label.value.trim(), uSv_h: val.value, via: 'map' });
      closePlaceForm();
      c.selected = p.id;
      save(c, { spots: [p] }, 'spot_add');
      setMode('select');
      pick({ type: 'spot', id: p.id });
    });
  } else {
    const val = el('input', { type: 'number', min: '0', step: 'any', placeholder: 'µSv/h', value: lastPlace.value, required: true, 'aria-label': t('Dose rate µSv/h') });
    const note = el('input', { type: 'text', maxLength: 500, placeholder: t('note (optional)') });
    form.append(el('div', { className: 'pf-row' }, val, note), el('div', { className: 'pf-row end' }, cancel, add));
    first = val;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const m = makeMeasurement(c.s, { lat, lon, uSv_h: val.value, note: note.value.trim(), via: 'map' });
      if (!m) { val.focus(); val.classList.add('need'); return; }
      if ((c.s.measurements || []).length >= MAX_READINGS) { toast(t('A session holds at most {n} readings.', { n: MAX_READINGS }), { err: true }); return; }
      lastPlace.value = val.value;
      closePlaceForm();
      c.selected = m.id;
      save(c, { measurements: [m] }, 'measurement_add');
      pick({ type: 'reading', id: m.id }); // stays in "Add reading" for the next one
    });
  }
  form.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePlaceForm(); } });
  const place = () => {
    const p = app.flat.map.project([view.lon, view.lat]);
    form.style.left = `${p.x}px`;
    form.style.top = `${p.y}px`;
  };
  place();
  placeMove = place;
  app.flat.map.on('move', placeMove);
  stage.append(form);
  placeForm = form;
  first.focus();
}

const CHUNK = { maxCount: 2500, maxBytes: 1.5 * 1024 * 1024 }; // per PATCH (server: 6 MB)
/** PATCH the readings in chunks (after any earlier edits); progress(done, total). Adopts the final server copy. */
export async function addReadings(c, ms, progress) {
  const chunks = chunkItems(ms, CHUNK);
  let done = 0, last = null;
  c.saving++; c.failed = null; showStatus(c);
  try {
    await enqueue(c, async () => {
      for (const [i, ch] of chunks.entries()) {
        // slim replies for all but the last chunk: the whole session (up to 20000 readings) comes back once
        last = await patchSession(c.id, c.key, { measurements: ch }, { slim: i < chunks.length - 1 });
        c.s = applyLocal(c.s, { measurements: ch }); // landed: a retry skips these even if the re-read below fails
        done += ch.length;
        progress(done, ms.length);
      }
    });
  } catch (e) {
    c.failed = e.message;
    try { last = await fetchSession(c.id); } catch { /* keep */ }
    throw new Error(done ? t('{msg} ({done} of {total} were added)', { msg: e.message, done, total: ms.length }) : e.message);
  } finally {
    c.saving--;
    if (last && app.cur === c && !c.saving) adopt(c, last);
    if (app.cur === c) showStatus(c);
  }
}
