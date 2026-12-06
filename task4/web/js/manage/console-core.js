// Pure helpers of the admin console (console.html, js/manage/console.js): the key from the URL fragment, header
// counts, run filtering / searching / sorting and formatting, and the walked trail for the run map (GeoJSON, bounds).
// No DOM.

export const KEY_STORE = 'hotspots.consoleKey';

/** The admin key from a URL fragment '#k=<token>' (other fragment parameters are kept): {key, rest} where rest is
 *  the fragment without k ('' or '#...'), or null when the fragment has no key. */
export function keyFromHash(hash) {
  const p = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  const key = p.get('k');
  if (!key) return null;
  p.delete('k');
  const rest = p.toString();
  return { key, rest: rest ? `#${rest}` : '' };
}

/** Local midnight (epoch s) of the day that contains `now` (epoch s). */
export function dayStart(now) {
  const d = new Date(now * 1000);
  d.setHours(0, 0, 0, 0);
  return d.getTime() / 1000;
}

/** Header counts: live now, runs started today (local time), distinct devices, all AR runs. */
export function counts(data, now = data?.now ?? Date.now() / 1000) {
  const runs = data?.runs || [];
  const today = dayStart(now);
  return {
    live: (data?.live || []).length,
    today: runs.filter((r) => (r.started || 0) >= today).length,
    devices: new Set(runs.map((r) => r.device || '?')).size,
    runs: data?.total ?? runs.length,
  };
}

const SORT_KEYS = {
  when: (r) => r.last || 0, device: (r) => r.device || '', site: (r) => r.site || '', mode: (r) => r.mode || '',
  duration: (r) => r.duration_s || 0, distance: (r) => r.distance_m || 0,
  events: (r) => (r.n_errors || 0) * 1e6 + (r.reached?.length || 0) * 1e3 + (r.n_points || 0) + (r.n_flags || 0),
};
export const SORTS = Object.keys(SORT_KEYS);

/**
 * Rows to show: filter 'all' | 'live' | 'uploaded' | 'errors' | 'reached', a case-insensitive search over device,
 * label, site, mode and name (every word must match), sorted by key (SORTS), descending unless asc.
 */
export function selectRuns(runs, { filter = 'all', query = '', sort = 'when', asc = false } = {}) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const keep = {
    all: () => true, live: (r) => r.live, uploaded: (r) => r.source === 'log',
    errors: (r) => r.n_errors > 0, reached: (r) => r.reached?.length > 0,
  }[filter] || (() => true);
  const key = SORT_KEYS[sort] || SORT_KEYS.when;
  const out = (runs || []).filter((r) => {
    if (!keep(r)) return false;
    const hay = [r.device, r.label, r.site, r.mode, r.name].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  out.sort((a, b) => {
    const x = key(a), y = key(b);
    const c = typeof x === 'string' ? x.localeCompare(y) : x - y;
    return (asc ? c : -c) || (b.last || 0) - (a.last || 0);
  });
  return out;
}

/** '45 s', '12 min', '1 h 05 min' for a duration in seconds; '-' when unknown. */
export function fmtDuration(s) {
  if (!Number.isFinite(s) || s < 0) return '-';
  if (s < 60) return `${Math.round(s)} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

/** '850 m', '1.24 km'; '-' when unknown. */
export function fmtDistance(m) {
  if (!Number.isFinite(m) || m < 0) return '-';
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;
}

/** Age of an epoch-s time at now: [n, unit] with unit 's' | 'min' | 'h' | 'd' (the page words it). */
export function age(t, now) {
  const s = Math.max(0, now - (t || 0));
  return s < 90 ? [Math.round(s), 's'] : s < 5400 ? [Math.round(s / 60), 'min'] : s < 129600 ? [Math.round(s / 3600), 'h'] : [Math.round(s / 86400), 'd'];
}

/** Track points [[lat, lon, t, acc], ...] (WGS84, as walked) -> [{lat, lon}], broken points left out. */
export function trackPoints(track) {
  return (track || []).filter((p) => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1])).map((p) => ({ lat: p[0], lon: p[1] }));
}

/** The walked path as GeoJSON for the map: a LineString (kind 'path', from 2 points) and Points kind 'start' and
 *  'end' (the end only when it is not the start). points: [{lat, lon}]. */
export function trailGeoJSON(points) {
  const pts = points || [];
  const at = (p, kind) => ({ type: 'Feature', properties: { kind }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } });
  const features = [];
  if (pts.length > 1) features.push({ type: 'Feature', properties: { kind: 'path' }, geometry: { type: 'LineString', coordinates: pts.map((p) => [p.lon, p.lat]) } });
  if (pts.length) features.push(at(pts[0], 'start'));
  if (pts.length > 1) features.push(at(pts[pts.length - 1], 'end'));
  return { type: 'FeatureCollection', features };
}

/** {west, south, east, north} around [{lat, lon}] (non-finite ones skipped), or null when there is none. */
export function boundsOf(points) {
  let b = null;
  for (const p of points || []) {
    if (!Number.isFinite(p?.lat) || !Number.isFinite(p?.lon)) continue;
    b = b ? { west: Math.min(b.west, p.lon), south: Math.min(b.south, p.lat), east: Math.max(b.east, p.lon), north: Math.max(b.north, p.lat) }
      : { west: p.lon, south: p.lat, east: p.lon, north: p.lat };
  }
  return b;
}
