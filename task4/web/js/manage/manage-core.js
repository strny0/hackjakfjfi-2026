// Pure logic of the site manager (manage.html) and the desk pages: DOM-free, node-tested.
import { DOSE_RAMP, rampColor, doseT } from '../core/overlay-math.js';
import { t } from '../i18n/i18n.js';

export const DEFAULT_DOMAIN = [0.1, 100];
const hex2 = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');

/** Log colour domain [lo, hi] (whole decades) covering the positive values; DEFAULT_DOMAIN without any. */
export function doseDomain(values) {
  let mn = Infinity, mx = -Infinity;
  for (const v of values) if (v > 0 && Number.isFinite(v)) { if (v < mn) mn = v; if (v > mx) mx = v; }
  if (!(mx >= mn)) return [...DEFAULT_DOMAIN];
  const lo = 10 ** Math.floor(Math.log10(mn) + 1e-9);
  let hi = 10 ** Math.ceil(Math.log10(mx) - 1e-9);
  if (!(hi > lo)) hi = lo * 10;
  return [lo, hi];
}

/** '#rrggbb' for a dose rate on the log domain [lo, hi] (same ramp as the AR overlay). */
export function doseColor(uSv_h, lo, hi) {
  return `#${rampColor(doseT(uSv_h, lo, hi)).map(hex2).join('')}`;
}

/** MapLibre expression colouring features by property `prop` (µSv/h) on the log domain [lo, hi]. */
export function doseColorExpr(lo, hi, prop = 'v') {
  const a = Math.log10(lo), b = Math.log10(hi);
  return ['interpolate', ['linear'], ['log10', ['max', ['to-number', ['get', prop]], lo / 10]],
    ...DOSE_RAMP.flatMap(([t, c]) => [a + t * (b - a), c])];
}

/** Legend ticks: every decade from lo to hi. */
export function decadeTicks(lo, hi) {
  const out = [];
  for (let e = Math.round(Math.log10(lo)); e <= Math.round(Math.log10(hi)); e++) out.push(10 ** e);
  return out;
}

/** Id prefix for one import run: "imp-<ms since epoch, base36>". */
export const importBase = (nowMs = Date.now()) => `imp-${Math.floor(nowMs).toString(36)}`;

/**
 * Parsed readings ({lat, lon, uSv_h, t?, note?}) -> session measurements with ids `${base}-${n}` (n base36),
 * added_via "import". Readings without numeric lat/lon or a non-negative dose are dropped.
 */
export function importMeasurements(readings, { base = importBase(), nowS = Date.now() / 1000 } = {}) {
  const out = [];
  for (const r of readings) {
    const lat = Number(r?.lat), lon = Number(r?.lon), v = Number(r?.uSv_h);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(v) || v < 0) continue;
    let t = Number(r.t);
    if (!(t > 0)) t = nowS;
    else if (t > 1e11) t /= 1000; // milliseconds
    out.push({ id: `${base}-${out.length.toString(36)}`, lat: Math.round(lat * 1e7) / 1e7, lon: Math.round(lon * 1e7) / 1e7,
      uSv_h: v, note: String(r.note ?? '').slice(0, 500), added_via: 'import', t });
  }
  return out;
}

/** Items whose id is not in `have` (ids, compared as strings): what a retried import still has to send. */
export function withoutIds(items, have) {
  const ids = new Set([...have].map(String));
  return items.filter((it) => !ids.has(String(it.id)));
}

/** Every n-th item (n >= 1), starting with the first. */
export function thinEvery(items, n) {
  const k = Math.max(1, Math.floor(Number(n) || 1));
  return k === 1 ? items.slice() : items.filter((_, i) => i % k === 0);
}

/** Split items into chunks of at most maxCount items whose JSON stays under maxBytes (UTF-8 approximated). */
export function chunkItems(items, { maxCount = 2000, maxBytes = 200 * 1024 } = {}) {
  const out = [];
  let cur = [], bytes = 0;
  for (const it of items) {
    const b = JSON.stringify(it).length * 1.1 + 1;
    if (cur.length && (cur.length >= maxCount || bytes + b > maxBytes)) { out.push(cur); cur = []; bytes = 0; }
    cur.push(it); bytes += b;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** True when a and b hold the same items (id, position, dose, note) in the same order. */
export function sameItems(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x.id !== y.id || x.lat !== y.lat || x.lon !== y.lon || x.uSv_h !== y.uSv_h || (x.note || '') !== (y.note || '')) return false;
  }
  return true;
}

/** {south, west, north, east} of items with lat/lon, or null. */
export function boundsOf(items) {
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
  for (const it of items || []) {
    const la = Number(it?.lat ?? NaN), lo = Number(it?.lon ?? NaN);
    if (!Number.isFinite(la) || !Number.isFinite(lo)) continue;
    if (la < s) s = la; if (la > n) n = la; if (lo < w) w = lo; if (lo > e) e = lo;
  }
  return n >= s ? { south: s, west: w, north: n, east: e } : null;
}

/** [min, max] of uSv_h, or null. */
export function doseRange(items) {
  let mn = Infinity, mx = -Infinity;
  for (const it of items) { const v = Number(it?.uSv_h); if (Number.isFinite(v)) { if (v < mn) mn = v; if (v > mx) mx = v; } }
  return mx >= mn ? [mn, mx] : null;
}

/**
 * Rows for the sessions list: server summaries (all sessions, or this uid's) merged with the sessions this
 * browser holds keys for (local: identity.mySessions()). Newest first; editKey set where this browser has one.
 */
export function mergeSessionRows(server, local) {
  const rows = new Map((server || []).map((s) => [s.id, { ...s, editKey: local?.[s.id]?.editKey || null }]));
  for (const [id, v] of Object.entries(local || {})) {
    if (!rows.has(id)) rows.set(id, { id, title: v.title || '', updated: v.updated ?? null, editKey: v.editKey || null, localOnly: true });
  }
  return [...rows.values()].sort((a, b) => (b.updated || 0) - (a.updated || 0));
}

/** Sessions matching every word of q (title, site, id), optionally only those with an edit key. */
export function filterSessions(rows, q = '', { mine = false } = {}) {
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (mine && !r.editKey) return false;
    const hay = `${r.title || ''} ${r.site || ''} ${r.id}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Items (spots or readings) matching every word of q in label / note / kind / id / value. */
export function filterItems(items, q = '') {
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  return items.filter((it) => {
    const hay = `${it.label || ''} ${it.note || ''} ${it.kind || ''} ${it.id} ${it.uSv_h ?? ''} ${it.added_via || ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** One CSV cell: quoted when needed; text starting with = + - @, tab or CR gets a leading ' (formula injection). */
export const csvCell = (v) => {
  let s = v == null ? '' : String(v);
  if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV of measurements with the server's columns (hotspots/readings.py READINGS_CSV_COLS); t in unix seconds. */
const READINGS_CSV_COLS = ['id', 'lat', 'lon', 'uSv_h', 't', 'note', 'by'];
export function readingsCsv(measurements) {
  const rows = measurements.map((m) => READINGS_CSV_COLS.map((k) => csvCell(m[k])).join(','));
  return `${[READINGS_CSV_COLS.join(','), ...rows].join('\n')}\n`;
}

/** GeoJSON FeatureCollection of measurements: Point features with the server's properties (id, uSv_h, t, note, by). */
export function readingsGeoJSON(measurements) {
  return {
    type: 'FeatureCollection',
    features: measurements.map((m) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [m.lon, m.lat] },
      properties: { id: m.id, uSv_h: m.uSv_h, t: m.t ?? null, note: m.note ?? null, by: m.by ?? null } })),
  };
}

/** The importable part of a session (what POST /api/sessions accepts), as written by "Export session". */
export function sessionFile(s) {
  return {
    title: s.title || '', site: s.site || '', description: s.description || '', created_by: s.created_by || '',
    hotspots: s.hotspots || [], notes: s.notes || {}, landmarks: s.landmarks || [], spots: s.spots || [], measurements: s.measurements || [],
  };
}

export const MAX_READINGS = 20000; // per session: hotspots/sessions.py MAX_MEASUREMENTS

/** Stored map preferences over the defaults. A stored basemap / iso / hotspots counts only when the user picked it
 *  (chosen): older stores saved every value on any change. */
export function readPrefs(read, basemaps) {
  const d = { basemap: 'ortho', overlays: { dose: false, iso: true, hotspots: true, landmarks: false }, side: true, site: null };
  try {
    const p = JSON.parse(read() || '{}');
    const chosen = p.chosen && typeof p.chosen === 'object' ? p.chosen : {};
    const r = { ...d, ...p, overlays: { ...d.overlays, ...p.overlays }, chosen };
    if (!chosen.basemap || !basemaps[r.basemap]) r.basemap = d.basemap;
    for (const k of ['iso', 'hotspots']) if (!chosen[k]) r.overlays[k] = d.overlays[k];
    return r;
  } catch { return { ...d, overlays: { ...d.overlays }, chosen: {} }; }
}

export const r7 = (v) => Math.round(v * 1e7) / 1e7;
export const slug = (s) => String(s || 'session').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'session';
/** Download name of a session export: "<title slug>-<id prefix><suffix>.<ext>". */
export const exportName = (title, id, suffix, ext) => `${slug(title)}-${String(id).slice(0, 8)}${suffix}.${ext}`;

/** 1st, 2nd, 3rd, 4th, 11th… in the UI language. */
export function nth(n) {
  const h = n % 100, u = n % 10;
  return h >= 11 && h <= 13 ? t('{n}th', { n }) : u === 1 ? t('{n}st', { n }) : u === 2 ? t('{n}nd', { n }) : u === 3 ? t('{n}rd', { n }) : t('{n}th', { n });
}

/** Readings as the list shows them: filtered by text and minimum dose, sorted 'added' | 'dose' | 'dose-asc'. */
export function listItems(items, { q = '', minDose = 0, sort = 'added' } = {}) {
  let out = filterItems(items, q);
  if (minDose > 0) out = out.filter((m) => m.uSv_h >= minDose);
  if (sort !== 'added') out = [...out].sort((a, b) => (sort === 'dose' ? b.uSv_h - a.uSv_h : a.uSv_h - b.uSv_h));
  return out;
}

/** {type: 'spot' | 'reading', it} with id (a string) in session s, or null. */
export function findItem(s, id) {
  if (id == null) return null;
  const sp = (s.spots || []).find((p) => String(p.id) === id);
  if (sp) return { type: 'spot', it: sp };
  const m = (s.measurements || []).find((p) => String(p.id) === id);
  return m ? { type: 'reading', it: m } : null;
}

/** Dig order with hotspot hid moved by d places, or null when it cannot move. */
export function movePlan(order, hid, d) {
  const o = order.map(String), a = o.indexOf(hid), b = a + d;
  if (a < 0 || b < 0 || b >= o.length) return null;
  [o[a], o[b]] = [o[b], o[a]];
  return o;
}
/** Dig order with hotspot hid added at the end or taken out. */
export function togglePlan(order, hid) {
  const o = order.map(String);
  return o.includes(hid) ? o.filter((x) => x !== hid) : [...o, hid];
}

/** Spot edited from the detail form (input strings): an empty, negative or out-of-range dose / radius is dropped. */
export function editSpot(spot, { label, kind, note, value, radius }) {
  const v = value === '' ? NaN : Number(value), r = radius === '' ? NaN : Number(radius);
  const next = { ...spot, label: label.trim(), kind, note };
  delete next.uSv_h; delete next.radius_m;
  if (Number.isFinite(v) && v >= 0) next.uSv_h = v;
  if (Number.isFinite(r) && r >= 0.1 && r <= 50) next.radius_m = r;
  return next;
}

/** Mean point {lat, lon} of a closed [[lon, lat]…] ring. */
export function ringMid(r) {
  const n = r.length - 1;
  return { lat: r.slice(0, n).reduce((a, p) => a + p[1], 0) / n, lon: r.slice(0, n).reduce((a, p) => a + p[0], 0) / n };
}

/** Pixel offset [x, 0] from the map centre to the middle of the widest map strip a dialog rect d leaves free in the
 *  map rect m; [0, 0] without a dialog or when it covers most of the map (a phone). */
export function clearOffset(d, m) {
  if (!d || !m || d.width >= m.width * 0.8) return [0, 0];
  const left = Math.max(0, d.left - m.left), right = Math.max(0, m.right - d.right);
  const mid = left > right ? m.left + left / 2 : d.right + right / 2;
  return [Math.round(mid - (m.left + m.width / 2)), 0];
}

// camera: MapLibre (center, zoom, bearing, pitch) <-> Cesium (target, range, heading, pitch)
const EARTH_C = 40075016.686; // equatorial circumference, m
const TILE = 512; // MapLibre world size at zoom 0, px

/** Ground metres per CSS pixel at zoom / latitude (MapLibre web mercator). */
export const metersPerPixel = (zoom, lat) => (EARTH_C * Math.cos((lat * Math.PI) / 180)) / (TILE * 2 ** zoom);

/** Camera distance that shows the same ground height as the flat map (heightPx tall, vertical fov fovy rad). */
export function rangeForZoom(zoom, lat, heightPx, fovy = Math.PI / 3) {
  return (metersPerPixel(zoom, lat) * heightPx) / 2 / Math.tan(fovy / 2);
}

/** Inverse of rangeForZoom. */
export function zoomForRange(range, lat, heightPx, fovy = Math.PI / 3) {
  const mpp = (range * 2 * Math.tan(fovy / 2)) / heightPx;
  return Math.log2((EARTH_C * Math.cos((lat * Math.PI) / 180)) / (TILE * mpp));
}

/** MapLibre pitch (0 = straight down) -> Cesium pitch in degrees (-90 = straight down), and back. */
export const toCesiumPitch = (pitch) => -(90 - Math.min(85, Math.max(0, pitch)));
export const fromCesiumPitch = (deg) => Math.min(85, Math.max(0, 90 + deg));
