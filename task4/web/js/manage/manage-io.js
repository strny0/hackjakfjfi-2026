// manage.html files: the session's export menu (server export, else made here) and the readings import panel.
import { el } from '../ui/glass.js';
import { fmtValue } from '../ui/hud.js';
import { t, tn } from '../i18n/i18n.js';
import { apiHeaders } from '../share/identity.js';
import { track } from '../share/analytics.js';
import {
  importBase, importMeasurements, thinEvery, boundsOf, doseRange, withoutIds, readingsCsv, readingsGeoJSON, sessionFile, listItems,
  exportName, nth, MAX_READINGS,
} from './manage-core.js';
import { app, toast, button, panel, dropEl } from './manage-app.js';
import { set3d } from './manage-layers.js';
import { setMode, flushPending, addReadings } from './manage-session.js';
import { renderTabs, renderTab } from './manage-tabs.js';

// export
let menuEl = null;
/** Close the export menu; false when it was not open. */
export function closeMenu() { if (!menuEl) return false; menuEl.remove(); menuEl = null; return true; }
document.addEventListener('click', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });

export function openExportMenu(c, anchor) {
  if (menuEl) { closeMenu(); return; }
  const filtered = c.q || c.minDose > 0;
  const item = (text, sub, fn) => el('button', { type: 'button', className: 'mi', onclick: () => { closeMenu(); fn(); } }, el('span', { textContent: text }), el('small', { textContent: sub }));
  const n = (c.s.measurements || []).length;
  menuEl = el('div', { className: 'menu glass', role: 'menu' },
    item(t('Session file (JSON)'), t('everything; import it again later'), () => exportFile(c, 'session')),
    item(t('Readings (CSV)'), tn(n, '{n} readings', '{n} readings'), () => exportFile(c, 'csv')),
    item(t('Readings (GeoJSON)'), tn(n, '{n} readings', '{n} readings'), () => exportFile(c, 'geojson')),
    filtered ? item(t('Filtered readings (CSV)'), t('{n} shown in the list', { n: filteredReadings(c).length }), () => exportFiltered(c, 'csv')) : null,
    filtered ? item(t('Filtered readings (GeoJSON)'), t('{n} shown in the list', { n: filteredReadings(c).length }), () => exportFiltered(c, 'geojson')) : null);
  const r = anchor.getBoundingClientRect();
  menuEl.style.left = `${r.left}px`;
  menuEl.style.top = `${r.bottom + 6}px`;
  document.body.append(menuEl);
  setTimeout(() => menuEl?.querySelector('button')?.focus(), 0);
}

const filteredReadings = (c) => listItems(c.s.measurements || [], { q: c.q, minDose: c.minDose });

function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function exportFile(c, kind) {
  const spec = {
    session: { q: 'what=session&format=json', ext: 'json', type: 'application/json', local: () => JSON.stringify({ format: 'hotspots-session', version: 1, ...sessionFile(c.s) }) },
    csv: { q: 'what=readings&format=csv', ext: 'csv', type: 'text/csv', local: () => readingsCsv(c.s.measurements || []), suffix: '-readings' },
    geojson: { q: 'what=readings&format=geojson', ext: 'geojson', type: 'application/geo+json', local: () => JSON.stringify(readingsGeoJSON(c.s.measurements || [])), suffix: '-readings' },
  }[kind];
  const fallbackName = exportName(c.s.title, c.id, spec.suffix || '', spec.ext);
  flushPending(c); // edits still being typed, then every queued save
  await c.chain;
  let r = null;
  try { r = await fetch(`/api/sessions/${encodeURIComponent(c.id)}/export?${spec.q}`, { headers: apiHeaders(c.key) }); } catch { /* network: below */ }
  if (r?.ok) {
    const name = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
    download(await r.blob(), name);
    return;
  }
  if (r && r.status !== 404 && r.status !== 405) { // the server has the export but refused: say why
    let msg = `HTTP ${r.status}`;
    try { msg = (await r.json()).detail || msg; } catch { /* not JSON */ }
    toast(t('Export failed: {msg}', { msg }), { err: true, ms: 8000 });
    return;
  }
  download(new Blob([spec.local()], { type: spec.type }), fallbackName);
  toast(r ? t('Exported from this browser (the server has no export).') : t('Exported from this browser (the server could not be reached).'));
}

function exportFiltered(c, kind) {
  const ms = filteredReadings(c);
  const name = exportName(c.s.title, c.id, '-readings-filtered', kind === 'csv' ? 'csv' : 'geojson');
  download(kind === 'csv' ? new Blob([readingsCsv(ms)], { type: 'text/csv' }) : new Blob([JSON.stringify(readingsGeoJSON(ms))], { type: 'application/geo+json' }), name);
}

// import: readings
export function closePanel() {
  panel.hidden = true;
  panel.replaceChildren();
  app.flat.setPreview(null, null);
}

async function parseReadings(file, every = 1) {
  const fd = new FormData();
  fd.append('file', file, file.name);
  if (every > 1) fd.append('every', String(every));
  const r = await fetch('/api/readings/parse', { method: 'POST', body: fd, headers: apiHeaders() });
  if (r.status === 404 || r.status === 405) throw new Error(t('Importing readings is not available on this server.'));
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try { msg = (await r.json()).detail || msg; } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return r.json();
}

export async function importReadingsFile(file) {
  const c = app.cur;
  if (!c?.editable) { toast(t('Open a session you can edit to import readings.'), { err: true }); return; }
  if (app.is3d) await set3d(false);
  setMode('select');
  closePanel();
  panel.hidden = false;
  const close = button('×', () => closePanel(), 'btn btn-quiet close', { title: t('Cancel') });
  const head = el('div', { className: 'det-head' }, el('strong', { textContent: t('Import readings') }), el('span', { className: 'spacer' }), close);
  const fileLine = el('div', { className: 'muted small', textContent: `${file.name} · ${(file.size / 1024).toFixed(0)} kB` });
  panel.replaceChildren(head, fileLine, el('p', { className: 'muted', textContent: t('Reading the file…') }));
  let res1;
  try { res1 = await parseReadings(file); } catch (e) {
    if (app.cur !== c) return;
    panel.replaceChildren(head, fileLine, el('p', { className: 'err', textContent: e.message }),
      el('p', { className: 'muted small', textContent: t('Readable: the survey CSV (X, Y in EPSG:3045, H10 in Sv/h), CSV with lat / lon or X / Y and a dose column (uSv_h, nSv_h, Sv_h, H10), GeoJSON or KML / KMZ points with a dose property, or a GeoTIFF dose map (its cells become readings).') }));
    return;
  }
  if (app.cur !== c) return;
  // n counts rows of the file. Thinned here when the server sent every row and skipped none (reading i is row
  // i then); otherwise the server reads the file again with ?every=n, only on an explicit click. A GeoTIFF comes
  // back already thinned on a 2-D cell step (cell_step) to fit the limit: its readings, not a cut, unless the
  // every-n step had to grow as well.
  const tif = res1.format === 'geotiff';
  const cut = (res) => (tif && res.every_requested != null ? res.every !== res.every_requested : !!res.truncated);
  const local = !cut(res1) && (tif || !res1.skipped);
  const parsed = new Map([[1, res1]]);
  const base = importBase(); // one id prefix per panel: a retry sends the same ids again, never new ones
  const room = () => MAX_READINGS - (c.s.measurements || []).length;
  const have = () => new Set((c.s.measurements || []).map((m) => String(m.id)));
  const autoN = () => Math.max(1, Math.ceil((local ? res1.count : res1.total_rows) / Math.max(1, room())));
  const every = el('input', { type: 'number', min: '1', max: '100000', step: '1', value: String(autoN()), className: 'every-in' });
  const stats = el('div', { className: 'imp-stats' });
  const warn = el('p', { className: 'warn', hidden: true });
  const bar = el('div', { className: 'prog', hidden: true }, el('span', { style: 'width:0%' }));
  const reparse = el('button', { type: 'button', className: 'btn btn-s', hidden: true });
  const go2 = el('button', { type: 'button', className: 'btn btn-s btn-primary', textContent: t('Add readings') });
  const cancel = button(t('Cancel'), () => closePanel(), 'btn btn-s btn-quiet');
  const alive = () => app.cur === c && panel.contains(go2);
  const nOf = () => Math.max(1, Math.floor(Number(every.value) || 1));
  let shown = null, prepared = null, landed = false, timer = null;

  const show = (n, res) => {
    const readings = local ? thinEvery(res1.readings, n) : res.readings || [];
    shown = { n, res, readings };
    const rng = doseRange(readings), b = boundsOf(readings);
    const w = b ? Math.round((b.east - b.west) * 111320 * Math.cos(((b.north + b.south) / 2) * Math.PI / 180)) : 0;
    const h = b ? Math.round((b.north - b.south) * 110574) : 0;
    stats.replaceChildren(
      el('div', {}, el('b', { textContent: String(readings.length) }), ` ${t('readings to add ({what})', { what: `${n > 1 ? t('every {nth} of ', { nth: nth(n) }) : ''}${tif
        ? `${t('{n} cells', { n: res1.count })}${res1.cell_step > 1 ? t(': every {nth} cell each way of {total}', { nth: nth(res1.cell_step), total: res1.total_rows }) : ''}`
        : `${t('{n} rows', { n: res1.total_rows })}${res.skipped ? t(', {n} skipped', { n: res.skipped }) : ''}`}` })}`),
      el('div', { className: 'muted small', textContent: t('Format: {f} · area {w} × {h} m · dose {dose}', { f: res.format || '?', w, h, dose: rng ? `${fmtValue(rng[0])} – ${fmtValue(rng[1])} µSv/h` : '-' }) }),
      ...(Array.isArray(res1.notes) ? res1.notes.map((t) => el('div', { className: 'muted small', textContent: String(t) })) : []));
    app.flat.setPreview(readings, b);
    const need = landed ? withoutIds(prepared.ms, have()).length : readings.length;
    const over = cut(res) || need > room();
    warn.hidden = !over && readings.length > 0;
    warn.textContent = !readings.length ? t('No readings in this file.') : t('The session can take {n} more readings (at most {max}). Keep fewer: raise n to {auto} or more.', { n: Math.max(0, room()), max: MAX_READINGS, auto: autoN() });
    go2.disabled = over || !readings.length;
  };
  const update = () => {
    const n = nOf();
    if (local || parsed.has(n)) { reparse.hidden = true; show(n, parsed.get(local ? 1 : n)); return; }
    go2.disabled = true;
    reparse.hidden = false; reparse.disabled = false;
    reparse.textContent = t('Read the file again keeping every {nth} row', { nth: nth(n) });
    warn.hidden = false;
    warn.textContent = t('The preview shows {what}{cut}. Read the file again to keep every {nth} row.', { what: shown.n > 1 ? t('every {nth} row', { nth: nth(shown.n) }) : t('every row'), cut: cut(shown.res) ? t(', cut at the parse limit') : '', nth: nth(n) });
  };
  every.addEventListener('input', () => { go2.disabled = true; clearTimeout(timer); timer = setTimeout(update, 250); });
  reparse.addEventListener('click', async () => {
    const n = nOf();
    reparse.disabled = true; reparse.textContent = t('Reading the file…');
    try { parsed.set(n, await parseReadings(file, n)); } catch (e) {
      if (!alive()) return;
      reparse.disabled = false; reparse.textContent = t('Try again');
      warn.hidden = false; warn.textContent = e.message;
      return;
    }
    if (alive()) update();
  });
  go2.addEventListener('click', async () => {
    const { n, readings } = shown;
    if (prepared?.n !== n) prepared = { n, ms: importMeasurements(readings, { base }) };
    const send = withoutIds(prepared.ms, have()); // a retry: only what has not landed yet
    if (send.length > room()) { show(n, shown.res); return; }
    go2.disabled = every.disabled = true;
    reparse.hidden = true;
    bar.hidden = false;
    try {
      await addReadings(c, send, (done, total) => { landed ||= done > 0; bar.firstChild.style.width = `${Math.round((done / total) * 100)}%`; go2.textContent = t('Adding… {done} / {total}', { done, total }); });
      if (app.cur !== c) return;
      closePanel();
      toast(t('Added {n} readings from {file}.', { n: prepared.ms.length, file: file.name }));
      track('measurement_add', { session: c.id, props: { import: true, n: prepared.ms.length } });
      c.tab = 'readings'; renderTabs(c); renderTab(c, true);
    } catch (e) {
      if (!alive()) return;
      const ids = have();
      landed ||= prepared.ms.some((m) => ids.has(m.id)); // landed, though the answer was lost
      every.disabled = landed; // the readings that landed belong to this n
      show(n, shown.res);
      go2.textContent = landed ? t('Add the rest') : t('Add readings');
      warn.hidden = false;
      warn.textContent = `${t('Import stopped: {msg}.', { msg: e.message })}${landed ? ` ${t('“Add the rest” sends only the readings that are missing.')}` : ''}`;
    }
  });
  panel.replaceChildren(head, fileLine, stats,
    el('label', { className: 'field inline' }, el('span', { textContent: t('Keep every n-th row of the file') }), every),
    warn, reparse, bar, el('div', { className: 'pf-row end' }, cancel, go2));
  show(1, res1);
  update();
  const fb = boundsOf(shown.readings) || res1.bounds;
  if (fb) app.flat.fitBounds(fb, { maxZoom: 19 });
}

// drag and drop
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dropEl.textContent = app.cur?.editable ? t('Drop to import readings (CSV, GeoJSON, KML / KMZ, GeoTIFF)') : t('Open a session you can edit to import readings into it.');
  dropEl.hidden = false;
});
dropEl.addEventListener('dragleave', () => { dropEl.hidden = true; });
document.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dropEl.hidden = true;
  const f = e.dataTransfer.files[0];
  if (!f) return;
  if (app.cur?.editable) importReadingsFile(f);
  else toast(t('Open a session you can edit to import readings into it.'), { err: true });
});
