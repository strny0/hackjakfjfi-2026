// site3d.html without Cesium or the DOM (node tests): which site, where its data sit, which 3D scans are near it,
// and the links between the simulator and the 3D site page.
import { llToEnu, siteMapper } from '../core/geo.js';
import { presetSite } from '../site-picker.js';

export const NEAR_SCENE_M = 1000;   // a scan counts for a site when its capture lies within this of the site centre
export const MAX_SCENES = 4;        // splat tilesets loaded at once
export const SAME_PLACE_M = 30;     // captures this close are variants of one scan (e.g. with / without Difix)
export const SAVE_NEAR_M = 300;     // a splat editor save further than this from the site was made elsewhere (ignored)
export const SCAN_NEAR_DATA_M = 60; // the simulator offers a scan whose capture lies this close to the data area

/** Site to show: the wanted one when the manifest has it, else the default site, ntk, the first one. */
export function pickSiteId(manifest, wanted) {
  return wanted && manifest?.sites?.[wanted] ? wanted : presetSite(manifest);
}

/** "lat,lon[,rot]" -> {lat, lon, rot} or null. */
export function parsePlace(s) {
  const [lat, lon, rot = 0] = String(s ?? '').split(',').map(Number);
  return s && Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(rot) ? { lat, lon, rot } : null;
}

/** Did the splat editor save this placement for these results and this site? Saves from before the editor
 *  recorded them (no results/site) were all NTK experiments: they count for the ntk site only. */
export function savedFor(stored, resultsHref, siteId) {
  if (stored?.results == null && stored?.site == null) return siteId === 'ntk';
  return stored.results === resultsHref && stored.site === siteId;
}

/** Data placement {lat, lon, rot, from}: the splat editor's save for the same results and site, else an explicit
 *  place (a site the manifest lacks, e.g. the simulator's GPS site), else the site's placement, else the grid. */
export function placementFor({ manifest, siteId, resultsHref = null, stored = null, place = null }) {
  const own = sitePlacement(manifest, siteId, place);
  if (stored && Number.isFinite(stored.lat) && Number.isFinite(stored.lon) && savedFor(stored, resultsHref, siteId)) {
    const d = llToEnu(stored.lat, stored.lon, own);
    if (Math.hypot(d.e, d.n) <= SAVE_NEAR_M) return { lat: stored.lat, lon: stored.lon, rot: Number(stored.rot) || 0, from: 'splat editor' };
  }
  return own;
}

/** The site's own placement (no editor save): an explicit place, else the manifest site, else the grid centre. */
function sitePlacement(manifest, siteId, place) {
  if (place) return { ...place, from: `site ${siteId}` };
  const s = manifest?.sites?.[siteId];
  if (s && Number.isFinite(s.center_lat) && Number.isFinite(s.center_lon)) {
    return { lat: s.center_lat, lon: s.center_lon, rot: s.rotation_deg || 0, from: `site ${siteId}` };
  }
  const [lon, lat] = manifest.grid.center_wgs84;
  return { lat, lon, rot: 0, from: 'survey grid' };
}

/** Scans near a point: index entries [{id, name, origin: {lat, lon}}] (splat-source.js listScenes; flat lat/lon
 *  and radius_m also work) whose capture comes within maxM of `centre`, with distM (centre to capture origin).
 *  Index order (the publisher lists the preferred variant first), one per place: an entry within sameM of an
 *  already picked one is a variant of the same scan and skipped; entries with tiles: false too (no 3D Tiles to
 *  load). Also takes {scenes: [...]}. */
export function pickScenes(index, centre, { maxM = NEAR_SCENE_M, max = MAX_SCENES, sameM = SAME_PLACE_M } = {}) {
  const list = Array.isArray(index) ? index : Array.isArray(index?.scenes) ? index.scenes : [];
  const picked = [];
  for (const s of list) {
    const lat = Number(s?.origin?.lat ?? s?.lat), lon = Number(s?.origin?.lon ?? s?.lon);
    if (!s || typeof s.id !== 'string' || s.tiles === false || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;   // no 3D Tiles: splat.html only
    const p = llToEnu(lat, lon, centre), distM = Math.hypot(p.e, p.n);
    if (distM - (Number(s.radius_m) || 0) > maxM) continue;
    if (picked.some((q) => { const d = llToEnu(lat, lon, q); return Math.hypot(d.e, d.n) < sameM; })) continue;
    picked.push({ ...s, lat, lon, distM });
    if (picked.length >= max) break;
  }
  return picked;
}

/** The scan for the simulator's "3D photo scan" layer: the first index entry (preferred variant first) with 3D
 *  Tiles whose capture origin lies within maxM of the data area (polygon of {lat, lon} corners; 0 inside;
 *  radius_m, when given, counts toward it). Returns the entry with lat, lon, distM, or null. */
export function scanNearSite(index, corners, maxM = SCAN_NEAR_DATA_M) {
  const list = Array.isArray(index) ? index : Array.isArray(index?.scenes) ? index.scenes : [];
  if (!corners?.length) return null;
  for (const s of list) {
    const lat = Number(s?.origin?.lat ?? s?.lat), lon = Number(s?.origin?.lon ?? s?.lon);
    if (!s || typeof s.id !== 'string' || s.tiles === false || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const poly = corners.map((c) => llToEnu(c.lat, c.lon, { lat, lon }));   // the scan origin at (0, 0)
    const distM = Math.max(0, polyDist(poly) - (Number(s.radius_m) || 0));
    if (distM <= maxM) return { ...s, lat, lon, distM };
  }
  return null;
}

/** The photo scan of a site of these results (the scan near its placed data area, scanNearSite), or null:
 *  what "View Photoscan" opens; off without one. */
export function scanForSite(index, manifest, siteId) {
  const cs = manifest?.grid?.corners_wgs84;
  if (!cs?.length) return null;
  let mapper;
  try { mapper = siteMapper(manifest, pickSiteId(manifest, siteId)); } catch { return null; }
  return scanNearSite(index, cs.map(([lo, la]) => mapper.toSite(la, lo)));
}

/** Distance from (0, 0) to a polygon [{e, n}] (0 inside). */
function polyDist(poly) {
  let inside = false, best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    if ((a.n > 0) !== (b.n > 0) && a.e - a.n * (b.e - a.e) / (b.n - a.n) > 0) inside = !inside;
    const de = b.e - a.e, dn = b.n - a.n, L = de * de + dn * dn;
    const t = L ? Math.max(0, Math.min(1, -(a.e * de + a.n * dn) / L)) : 0;
    best = Math.min(best, Math.hypot(a.e + t * de, a.n + t * dn));
  }
  return inside ? 0 : best;
}

/** CesiumJS version (e.g. "1.148.1") at least min (e.g. "1.135")? */
export function cesiumAtLeast(version, min) {
  const a = String(version ?? '').split('.').map(Number), b = String(min).split('.').map(Number);
  if (!Number.isFinite(a[0])) return false;
  for (let i = 0; i < b.length; i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return true;
}

/** Where "Back" goes: the ?back= URL when it is on this server, else the fallback (both absolute). */
export function backHref(back, here, fallback) {
  if (back) {
    try {
      const u = new URL(back, here);
      if (u.origin === new URL(here).origin) return u.href;
    } catch { /* not a URL */ }
  }
  return new URL(fallback, here).href;
}

/** site3d.html link for the results and site (place: the site's {center_lat, center_lon, rotation_deg}). */
export function site3dHref({ resultsHref, siteId, place = null, back = null, at = null }) {
  const q = new URLSearchParams({ results: resultsHref });
  if (siteId) q.set('site', siteId);
  if (place && Number.isFinite(place.center_lat) && Number.isFinite(place.center_lon)) {
    q.set('place', `${place.center_lat},${place.center_lon},${place.rotation_deg || 0}`);
  }
  const a = atParam(at);
  if (a) q.set('at', a);
  if (back) q.set('back', back);
  return `site3d.html?${q}`;
}

/** The simulator again (start page auto-start) for the same results and site, keeping the other params.
 *  at: the walker's start {lat, lon, headingDeg}; without it any old ?at= is dropped (start at the default spot). */
export function simBackHref(here, { resultsHref, siteId, at = null }) {
  const u = new URL(here);
  u.searchParams.set('results', resultsHref);
  if (siteId) u.searchParams.set('site', siteId);
  u.searchParams.set('mode', 'sim');
  u.searchParams.delete('back');   // ?back= keeps the start page from auto-starting
  const a = atParam(at);
  if (a) u.searchParams.set('at', a); else u.searchParams.delete('at');
  return u.href;
}

/** ?at= value for a walker pose {lat, lon, headingDeg}: "lat,lon,heading" (about 1 cm, 0.1 deg), or null. */
export function atParam(at) {
  if (!at || !Number.isFinite(at.lat) || !Number.isFinite(at.lon)) return null;
  const h = Number.isFinite(at.headingDeg) ? ((at.headingDeg % 360) + 360) % 360 : 0;
  return `${+at.lat.toFixed(7)},${+at.lon.toFixed(7)},${+h.toFixed(1)}`;
}

/** "lat,lon[,heading]" -> {lat, lon, headingDeg} or null (lat/lon out of range too). */
export function parseAt(s) {
  const [lat, lon, h = 0] = String(s ?? '').split(',').map((x) => (x.trim() === '' ? NaN : Number(x)));
  if (!s || !Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(h)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon, headingDeg: ((h % 360) + 360) % 360 };
}

export const WHEEL_NOTCH = 100;   // deltaY of one mouse wheel notch (pixel mode)

/** Wheel deltaY in pixels (line / page modes scaled). */
export function wheelPx(e) {
  return e.deltaY * (e.deltaMode === 1 ? WHEEL_NOTCH / 3 : e.deltaMode === 2 ? 8 * WHEEL_NOTCH : 1);
}

/** Zooming on past a limit (the view switch, not an accident): add `amount` (> 0: further past the limit; wheel
 *  px or pinch px) to acc {sum, t}. Anything else, or a pause over gapMs, starts over. True once the sum reaches
 *  `need` (two wheel notches by default); the sum then starts over. */
export function zoomPast(acc, amount, now, { need = 2 * WHEEL_NOTCH, gapMs = 600 } = {}) {
  if (!(amount > 0)) { acc.sum = 0; acc.t = now; return false; }
  if (!(now - acc.t <= gapMs)) acc.sum = 0;
  acc.sum = (acc.sum || 0) + amount;
  acc.t = now;
  if (acc.sum < need) return false;
  acc.sum = 0;
  return true;
}
