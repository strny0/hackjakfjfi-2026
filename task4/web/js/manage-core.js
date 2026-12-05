// Pure helpers for the dig session manager (manage.html): dose colour scale, imported-reading ids, request
// chunking, session-list merging / filtering, client-side export files and the flat-map <-> 3D camera maths.
// DOM-free (node tests).
import { DOSE_RAMP, rampColor, doseT } from './overlay-math.js';
import { t } from './i18n.js';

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
export function importMeasurements(readings, { base = importBase(), by = '', nowS = Date.now() / 1000 } = {}) {
  const out = [];
  for (const r of readings) {
    const lat = Number(r?.lat), lon = Number(r?.lon), v = Number(r?.uSv_h);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(v) || v < 0) continue;
    let t = Number(r.t);
    if (!(t > 0)) t = nowS;
    else if (t > 1e11) t /= 1000; // milliseconds
    out.push({ id: `${base}-${out.length.toString(36)}`, lat: Math.round(lat * 1e7) / 1e7, lon: Math.round(lon * 1e7) / 1e7,
      uSv_h: v, note: String(r.note ?? '').slice(0, 500), added_via: 'import', by, t });
  }
  return out;
}

/** Items whose id is not in `have` (ids, compared as strings): what a retried import still has to send. */
export function withoutIds(items, have) {
  const ids = new Set([...have].map(String));
  return items.filter((it) => !ids.has(String(it.id)));
}

const ITEM_ID_RE = /^[A-Za-z0-9_.-]{1,32}$/;
const inRange = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
/**
 * Spots or measurements the server accepts (hotspots/sessions.py _item_base / clean_measurement): an id of
 * [A-Za-z0-9_.-]{1,32} (or an integer), numeric lat / lon in range and, for measurements, 0 <= uSv_h <= 1e7.
 * -> {items, dropped}.
 */
export function validItems(list, { measurement = true } = {}) {
  const items = [];
  for (const it of Array.isArray(list) ? list : []) {
    if (!it || typeof it !== 'object' || it.id == null || typeof it.id === 'boolean' || !ITEM_ID_RE.test(String(it.id))) continue;
    if (!inRange(it.lat, -90, 90) || !inRange(it.lon, -180, 180)) continue;
    if (measurement && !inRange(it.uSv_h, 0, 1e7)) continue;
    items.push(it);
  }
  return { items, dropped: (Array.isArray(list) ? list.length : 0) - items.length };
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
  for (const it of items) {
    const la = Number(it?.lat), lo = Number(it?.lon);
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

/** Sessions matching every word of q (title, site, author, id), optionally only those with an edit key. */
export function filterSessions(rows, q = '', { mine = false } = {}) {
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (mine && !r.editKey) return false;
    const hay = `${r.title || ''} ${r.site || ''} ${r.created_by || ''} ${r.id}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Items (spots or readings) matching every word of q in label / note / kind / id / value. */
export function filterItems(items, q = '') {
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  return items.filter((it) => {
    const hay = `${it.label || ''} ${it.note || ''} ${it.kind || ''} ${it.id} ${it.uSv_h ?? ''} ${it.added_via || ''} ${it.by || ''}`.toLowerCase();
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
export const READINGS_CSV_COLS = ['id', 'lat', 'lon', 'uSv_h', 't', 'note', 'by'];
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

/**
 * Parse an exported session file -> {body, measurements}: body for POST /api/sessions (without measurements, so
 * it stays small) and the measurements to add afterwards in chunks. Accepts {session: {...}} wrappers.
 */
export function parseSessionFile(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { throw new Error(t('not a JSON file')); }
  if (raw && typeof raw === 'object' && raw.session && typeof raw.session === 'object' && !Array.isArray(raw.session)) raw = raw.session;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(t('not a session file (expected a JSON object)'));
  if (!('spots' in raw || 'measurements' in raw || 'hotspots' in raw || 'title' in raw)) throw new Error(t('not a session file (no title, spots or measurements)'));
  const arr = (v) => (Array.isArray(v) ? v : []);
  const body = {
    title: String(raw.title || 'Imported session').slice(0, 120), site: typeof raw.site === 'string' ? raw.site : '',
    description: String(raw.description || '').slice(0, 2000), created_by: String(raw.created_by || '').slice(0, 60),
    hotspots: arr(raw.hotspots), notes: raw.notes && typeof raw.notes === 'object' && !Array.isArray(raw.notes) ? raw.notes : {},
    landmarks: arr(raw.landmarks), spots: arr(raw.spots),
  };
  return { body, measurements: arr(raw.measurements) };
}

// ---- camera: MapLibre (center, zoom, bearing, pitch) <-> Cesium (target, range, heading, pitch) ----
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
