// Site management (manage.html), DOM-free parts (node tests): the site list from GET /api/sites (built-in site
// first, always there, also when the server has no /api/sites), which site a session belongs to, the New site
// wizard's checks and request fields, the pipeline job view, and the map frame: the manager draws a site's data
// where the site is placed (manifest sites[id]: centre + rotation), while sessions keep their spots and readings in
// the survey-data frame (session.js, geo.js siteMapper), so map input goes back through toData.
import { llToEnu, enuToLl, distanceM } from '../core/geo.js';
import { site3dHref, atParam } from '../sim/site3d-core.js';
import { t } from '../i18n/i18n.js';

export const BUILTIN_ID = 'ntk';
export const BUILTIN_NAME = t('Built-in site (FJFI statue)'); // display only: the id stays ntk
export const MAX_UPLOAD_BYTES = 300 * 1024 * 1024; // server limit (POST /api/sites)
export const ADMIN_TOKEN_KEY = 'hotspots.siteAdminToken'; // sessionStorage only
export const JOB_STATES = ['queued', 'running', 'done', 'failed'];

/** What each import takes (shown in the sidebar and the wizard). */
export const FORMATS = {
  dataset: 'Survey data (the server runs the hotspot pipeline): Dataset.zip as handed out, or its files: the '
    + 'dose-rate map as a GeoTIFF (.tif, Sv/h, EPSG:3045 or any CRS with an EPSG code) and/or the spectra CSV '
    + '(Hackathon_data.csv: X, Y, H10 and the gamma spectrum per row). One of the two alone also works.',
  results: 'Finished results (no pipeline, e.g. another team’s or a GIS export): GeoJSON (isolines, hotspots, '
    + 'per-nuclide maps), KML / KMZ, GeoTIFF rasters (dose or per-nuclide). The server converts them for AR.',
  readings: 'Readings (into a session): CSV or GeoJSON of measured dose rates with positions (lat/lon or '
    + 'EPSG:3045 x/y), KML / KMZ points, or a GeoTIFF (cells become readings). Drop the file on the map or use '
    + '“Import readings…” in a session.',
  session: 'Session file (a whole plan): the JSON that “Export ▾ › Session file” writes.',
};

const num = (v) => (v === '' || v == null ? NaN : Number(v));
const isLat = (v) => Number.isFinite(v) && v >= -90 && v <= 90;
const isLon = (v) => Number.isFinite(v) && v >= -180 && v <= 180;

/** Centre {lat, lon} and rotation of a manifest site (default_site when siteId is not given), or null. */
export function manifestSite(manifest, siteId = manifest?.default_site) {
  const s = manifest?.sites?.[siteId];
  if (!s || !isLat(s.center_lat) || !isLon(s.center_lon)) return null;
  return { id: siteId, center: { lat: s.center_lat, lon: s.center_lon }, rotationDeg: s.rotation_deg || 0 };
}

/** created (ISO text or epoch seconds) -> ms, 0 when unknown. */
const when = (t) => (typeof t === 'number' ? t * 1000 : Date.parse(t ?? '') || 0);

/**
 * Sites for the sidebar: the built-in site first (from the API's builtin entry, else the local results
 * manifest), then the built-in results' named placements (manifest sites with a name: same results shown
 * elsewhere, placement = their manifest site id), then the uploaded ones, newest first. api: GET /api/sites body
 * or null (404 / offline). builtinUrl: the built-in results URL as this page reaches it (resultsUrlFromLocation).
 */
export function shapeSites(api, manifest, builtinUrl = '../results/') {
  const list = Array.isArray(api?.sites) ? api.sites.filter((s) => s && typeof s.id === 'string' && s.id) : [];
  const b = list.find((s) => s.builtin || s.id === BUILTIN_ID);
  const ms = manifestSite(manifest);
  const center = (c) => (c && isLat(Number(c.lat)) && isLon(Number(c.lon)) ? { lat: Number(c.lat), lon: Number(c.lon) } : null);
  const builtin = {
    id: BUILTIN_ID, name: BUILTIN_NAME, builtin: true, resultsUrl: builtinUrl,
    startSite: manifest?.sites?.[manifest?.default_site] ? manifest.default_site : BUILTIN_ID, // ?site= of its links
    center: ms?.center ?? center(b?.center), rotationDeg: ms?.rotationDeg ?? (Number(b?.rotation_deg) || 0),
    created: null, state: 'done', ready: true, mine: false, shared: false,
  };
  const placed = Object.keys(manifest?.sites || {}).filter((id) => id !== BUILTIN_ID && id !== manifest.default_site
    && typeof manifest.sites[id]?.name === 'string' && manifestSite(manifest, id)).map((id) => {
    const ms2 = manifestSite(manifest, id);
    return { id, name: t(manifest.sites[id].name), builtin: true, placement: id, resultsUrl: builtinUrl,
      center: ms2.center, rotationDeg: ms2.rotationDeg, created: null, state: 'done', ready: true, mine: false, shared: false };
  });
  const others = list.filter((s) => s !== b && !placed.some((p) => p.id === s.id)).map((s) => {
    const state = JOB_STATES.includes(s.state) ? s.state : 'unknown';
    return {
      id: s.id, name: String(s.name || s.id), builtin: false, resultsUrl: s.results_url || `/results/sites/${encodeURIComponent(s.id)}/`,
      center: center(s.center), rotationDeg: Number(s.rotation_deg) || 0, created: s.created ?? null, state, ready: state === 'done',
      mine: s.mine === true, shared: s.shared === true, // uploaded by this device / joined with the site's share key
    };
  }).sort((x, y) => when(y.created) - when(x.created));
  return [builtin, ...placed, ...others];
}

/** Site list filter: 'mine' (this device's uploads), 'shared' (joined with a share key), else every site but the
 *  built-in one (not listed: its sessions and results stay, the named placements and uploads are the list). */
export function filterSites(sites, filter = 'all') {
  if (filter === 'mine') return sites.filter((x) => x.mine);
  if (filter === 'shared') return sites.filter((x) => x.shared);
  return sites.filter((x) => !x.builtin || x.placement);
}

/** The notice after an upload that evicted the oldest uploads (POST /api/sites `evicted`): names from the site list
 *  as it was before the upload (the evicted ones are gone after it), else the ids; '' when nothing was evicted. */
export function evictedNotice(ids, sites = [], limitBytes = 0) {
  if (!Array.isArray(ids) || !ids.length) return '';
  const names = ids.map((id) => sites.find((x) => x.id === id)?.name || String(id)).join(', ');
  const gb = limitBytes > 0 ? Math.round((limitBytes / 1024 ** 3) * 10) / 10 : 10;
  return t('Upload limit {gb} GB reached: removed the oldest uploads {names}.', { gb, names });
}

/**
 * The start page's site list (index.html, Sites column): the built-in site and the sites this device uploaded or
 * joined, with their links: AR (the start page on the site), Manage (manage.html on it), Share (its share dialog).
 * kind: 'mine' | 'shared' | '' (built in); current: the site the start page has picked (pickedId: the uploaded site of
 * the results URL, site-picker uploadedSiteId, else its ?site=; null: none). Empty when the device has no site of its own.
 */
export function startSiteRows(sites, pickedId = null) {
  if (!sites.some((x) => x.mine || x.shared)) return [];
  return sites.filter((x) => x.builtin || x.mine || x.shared).map((x) => {
    const id = encodeURIComponent(x.id);
    return {
      id: x.id, name: x.name, ready: x.ready, state: x.state, kind: x.shared ? 'shared' : x.mine ? 'mine' : '',
      ar: siteArLink(x), manage: `manage.html?site=${id}`, share: `manage.html?site=${id}&share=1`,
      current: !!pickedId && (x.builtin && !x.placement ? (x.startSite || x.id) : x.id) === pickedId,
    };
  });
}

/** Id of the site a session belongs to: an uploaded site or a named placement whose id is the session's site,
 *  else the built-in one. */
export function siteOfSession(row, sites) {
  const s = sites.find((x) => (!x.builtin || x.placement) && x.id === row?.site);
  return s ? s.id : BUILTIN_ID;
}

/** Sessions of one site (rows from mergeSessionRows). */
export const sessionsOfSite = (rows, sites, siteId) => rows.filter((r) => siteOfSession(r, sites) === siteId);

/** Short state text of a site for its card. */
export function siteStateText(site) {
  if (site.placement) return 'Built in';
  if (site.builtin) return 'Built in · default';
  return { queued: 'Waiting to process…', running: 'Processing…', done: 'Ready', failed: 'Processing failed' }[site.state] || 'Unknown state';
}

/** Start-page query of a site: ?site=<id> (built in: its results are the default) plus ?results= for an uploaded one.
 *  The start page reads ?site= as a manifest site, so the built-in site names its default placement (startSite,
 *  e.g. fjfi), not its id ntk (= the NTK placement). */
const startQuery = (site) => new URLSearchParams(site.builtin ? { site: site.startSite || site.id } : { results: site.resultsUrl, site: site.id });

/** The field app (start screen) on this site's results, the site picked (one tap from Start AR). base: the web/
 *  folder URL ('./' from manage.html); mode 'ar': AR starts on its own (WebXR still needs the tap on Start AR). */
export function siteArLink(site, base = './', mode = null) {
  const q = startQuery(site);
  if (mode) q.set('mode', mode);
  return `${base}?${q}`;
}

/** Absolute link for another phone: the start page on this site (no login, no install). pageHref: manage.html's
 *  URL (the web/ folder is its directory). Same link as hotspots/sites.py site_start_url (the QR code). */
export function siteShareUrl(site, pageHref) {
  return `${new URL('./', pageHref).href}?${startQuery(site)}`;
}

/** Why a site's View / Walk in 3D are off ('' when the site is ready). */
export function siteViewReason(site) {
  if (site.ready) return '';
  return site.state === 'failed' ? 'Processing failed' : 'Ready once processed';
}

/**
 * "View" (the simulator, auto-started by the start page) and "Walk in 3D" (site3d.html, site3d-core site3dHref) for a
 * ready site, both with ?site=<id>. here: this page's URL (absolute; also where site3d's Back returns). An uploaded
 * site's manifest names its sites placed / original: the start page takes the id for its default site
 * (site-picker uploadedSiteId), site3d gets the site's placement as ?place=.
 */
export function siteViewLinks(site, here, { at = null, splat = false } = {}) {
  const results = new URL(site.resultsUrl, here).href;
  const place = !site.builtin && site.center ? { center_lat: site.center.lat, center_lon: site.center.lon, rotation_deg: site.rotationDeg || 0 } : null;
  const sid = site.startSite || site.id; // the built-in site names its default placement (startQuery)
  const q = new URLSearchParams({ mode: 'sim', results, site: sid });
  const a = atParam(at);
  if (a) q.set('at', a);
  if (splat) q.set('splat', '1');
  return {
    view: new URL(`./?${q}`, here).href,
    walk: new URL(site3dHref({ resultsHref: results, siteId: sid, place, back: here, at }), here).href,
  };
}

/**
 * The two tabletops of a ready site (Level 4), for this device. xr: WebXR AR here (Chrome on Android).
 *   map   the site map with the survey layers: the AR tabletop (start page ?site=room&table=<site>, the map laid
 *         onto a real table between two marked corners) with AR, else the simulator's tabletop (Google 3D / orthophoto
 *         and terrain, no photo scan).
 *   scan  where a Gaussian-splat photo scan lies near the site (sceneNear): the scan with the dose painted on it
 *         (splat.html: orbit and walk; with AR the diorama on a real table), else null.
 */
export function siteTabletopLinks(site, here, scenes, { xr = false } = {}) {
  const results = new URL(site.resultsUrl, here).href;
  const sid = site.startSite || site.id;
  const map = xr ? new URLSearchParams({ results, site: 'room', table: sid, mode: 'ar' })
    : new URLSearchParams({ mode: 'sim', results, site: sid, view: 'tabletop', splat: '0' });
  // the first scan in the index (best capture first, publish_splats.py) within reach of the site
  const scene = site.center ? (Array.isArray(scenes) ? scenes : []).find((x) => sceneNear(site.center, [x])) ?? null : null;
  let scan = null;
  if (scene) {
    const q = new URLSearchParams({ scene: scene.id, results, site: sid });
    if (xr) q.set('ar', '1');
    scan = new URL(`splat.html?${q}`, here).href;
  }
  return { map: new URL(`./?${map}`, here).href, scan, scene: scene?.id ?? null };
}

// placement presets (New site wizard)
const THREE_POINTS = [
  { lat: 50.10289, lon: 14.40281, label: 'Point 1' },
  { lat: 50.10296759071703, lon: 14.40305029104932, label: 'Point 2' },
  { lat: 50.10308281093881, lon: 14.402756662687136, label: 'Point 3' },
];
const NTK_FALLBACK = { lat: 50.1038874, lon: 14.3889236, rotation: -90.9 }; // config.yaml sites.ntk
/** Where a new site can go. ntk: the built-in site's placement (and its landmarks); three: the Letná hotspots fitted
 *  onto the three points (config.yaml sites.mentor), the points kept as landmarks; a preset with points but no
 *  lat/lon is centred on their centroid, not turned; own: the dataset's coordinates; custom: typed in. */
export const PLACEMENT_PRESETS = [
  { id: 'ntk', name: t('NTK forecourt'), hint: t("The forecourt of the National Technical Library, Dejvice, with the NTK site's placement and landmarks.") },
  { id: 'stavarna', name: t('Dejvice: in front of Stavárna'), hint: t('FSv ČVUT, Thákurova 7: 50.10412, 14.38811. Centre of the data there, not turned.'), lat: 50.10412, lon: 14.38811 },
  { id: 'three', name: t('Three points'), hint: t('The three hotspots of the data on the three points (shift and rotation, no scaling; within 3.2 m). The points are kept as landmarks on the map.'),
    lat: 50.1028686, lon: 14.4027801, rotation: -155.7, points: THREE_POINTS }, // config.yaml sites.mentor
  { id: 'own', name: t('The dataset\'s own coordinates'), hint: t('Where the survey was measured (the hackathon data: Letná).') },
  { id: 'custom', name: t('Custom'), hint: t('Type the centre and rotation on the Placement step, or pick it on the map.') },
];

/** Mean {lat, lon} of points. */
export function centroid(points) {
  const n = points.length;
  return { lat: points.reduce((a, p) => a + p.lat, 0) / n, lon: points.reduce((a, p) => a + p.lon, 0) / n };
}

/**
 * Form values of a preset: {lat, lon, rotation (strings for the inputs), landmarks: [{lat, lon, label}]}; own: blank
 * position (the dataset's coordinates); custom: null (keep what is typed). builtin: the built-in results manifest.
 */
export function presetPlacement(id, builtin = null) {
  const r7 = (v) => String(Math.round(v * 1e7) / 1e7);
  if (id === 'ntk') {
    const s = builtin?.sites?.ntk;
    const ok = s && isLat(s.center_lat) && isLon(s.center_lon);
    const lm = (ok && Array.isArray(s.calibration_points) ? s.calibration_points : [])
      .filter((p) => isLat(p?.lat) && isLon(p?.lon)).slice(0, 20).map((p) => ({ lat: p.lat, lon: p.lon, label: String(p.label || '').slice(0, 60) }));
    return { lat: r7(ok ? s.center_lat : NTK_FALLBACK.lat), lon: r7(ok ? s.center_lon : NTK_FALLBACK.lon), rotation: String(ok ? s.rotation_deg || 0 : NTK_FALLBACK.rotation), landmarks: lm };
  }
  const p = PLACEMENT_PRESETS.find((x) => x.id === id);
  if (!p || id === 'custom') return null;
  if (id === 'own') return { lat: '', lon: '', rotation: '0', landmarks: [] };
  if (p.points && p.lat == null) { const c = centroid(p.points); return { lat: r7(c.lat), lon: r7(c.lon), rotation: '0', landmarks: p.points.map((x) => ({ ...x })) }; }
  return { lat: r7(p.lat), lon: r7(p.lon), rotation: String(p.rotation ?? 0), landmarks: (p.points ?? []).map((x) => ({ ...x })) };
}

// overview map
/** Outline of a site's data area where the site shows it: [[lon, lat] x5] (closed), or null. m: its manifest;
 *  placement: the manifest site it is shown at (default: the manifest's default site). */
export function siteFootprint(m, placement = m?.default_site) {
  const cs = m?.grid?.corners_wgs84;
  if (!Array.isArray(cs) || cs.length < 3) return null;
  const f = makeFrame(m, placement);
  const ring = cs.map(([lon, lat]) => { const v = f.toView(lat, lon); return [v.lon, v.lat]; });
  return [...ring, ring[0]];
}

/** Point in a closed ring [[lon, lat]…] (ray casting). */
export function inRing(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The ready site whose data area holds {lat, lon} (else whose centre is within nearM), the selected one first. */
export function siteAt(p, sites, footprints, selectedId = null, nearM = 40) {
  const order = [...sites].sort((a, b) => (b.id === selectedId) - (a.id === selectedId));
  for (const s of order) if (s.ready && footprints[s.id] && inRing(p.lat, p.lon, footprints[s.id])) return s;
  for (const s of order) if (s.ready && s.center && distanceM(p, s.center) <= nearM) return s;
  return null;
}

/** {south, west, north, east} around every site (footprint, else centre), or null. */
export function sitesBounds(sites, footprints = {}) {
  const pts = [];
  for (const s of sites) {
    if (footprints[s.id]) for (const [lon, lat] of footprints[s.id]) pts.push({ lat, lon });
    else if (s.center) pts.push(s.center);
  }
  if (!pts.length) return null;
  return { south: Math.min(...pts.map((p) => p.lat)), north: Math.max(...pts.map((p) => p.lat)),
    west: Math.min(...pts.map((p) => p.lon)), east: Math.max(...pts.map((p) => p.lon)) };
}

/** The splat scan (listScenes entry {id, origin}) nearest to {lat, lon} within maxM, or null. */
export function sceneNear(p, scenes, maxM = 120) {
  let best = null, bd = Infinity;
  for (const s of Array.isArray(scenes) ? scenes : []) {
    const o = s?.origin;
    if (!o || !isLat(o.lat) || !isLon(o.lon)) continue;
    const d = distanceM(p, o);
    if (d <= maxM && d < bd) { bd = d; best = s; }
  }
  return best;
}

/** Zoom from which the map offers the 3D simulator at its centre. */
export const ZOOM_3D_OFFER = 18;

/**
 * What the server recognised in the uploaded files (site_import.plan_site; POST /api/sites returns its {kind, mode,
 * crs, files} at the top level, a GET /api/sites entry has {kind, files}, `plan` is read too): {kind, mode, crs,
 * files: [{name, text}]} for the wizard, or null when the response has none (an older server).
 */
export function planReport(res) {
  const p = res?.plan && typeof res.plan === 'object' ? res.plan : res;
  const files = Array.isArray(p?.files) ? p.files.filter((f) => f && typeof f === 'object' && f.name) : [];
  if (!files.length) return null;
  const kind = p.kind === 'results' ? t('Finished results') : p.kind === 'dataset' ? t('Survey data') : '';
  const mode = p.mode === 'pipeline' ? t('pipeline run') : p.mode === 'convert' ? t('converted, no pipeline run') : '';
  return {
    kind: [kind, mode].filter(Boolean).join(': '), crs: p.crs ? String(p.crs) : '',
    files: files.map((f) => ({ name: String(f.name), text: String(f.recognised || f.format || t('not recognised')) })),
  };
}

// New site wizard
export const WIZARD_STEPS = [
  { id: 'data', title: t('Dataset') },
  { id: 'name', title: t('Name') },
  { id: 'place', title: t('Placement') },
  { id: 'run', title: t('Run') },
];

const ext = (name) => (String(name).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
const RESULT_ONLY = ['geojson', 'json', 'kml', 'kmz'];
const UPLOAD_EXTS = ['zip', 'tif', 'tiff', 'csv', 'txt', ...RESULT_ONLY];

/**
 * files: [{name, size}], kind: 'auto' | 'dataset' | 'results' -> {ok, kind: 'dataset' | 'results' | null,
 * form: 'zip' | 'pair' | 'tif' | 'csv' | 'files' | null, error}. Dataset: a zip alone, or one GeoTIFF and / or one
 * CSV (+ readme). Results: GeoJSON / KML / KMZ / GeoTIFF files in any mix (or a zip of them).
 */
export function checkDatasetFiles(files, kind = 'auto') {
  const fs = [...(files || [])];
  const no = (error, k = null, form = null) => ({ ok: false, kind: k, form, error });
  if (!fs.length) return no(kind === 'results' ? t('Choose the results files (GeoJSON, KML / KMZ, GeoTIFF).') : t('Choose Dataset.zip, or the GeoTIFF and / or the CSV.'));
  const total = fs.reduce((a, f) => a + (f.size || 0), 0);
  if (total > MAX_UPLOAD_BYTES) return no(t('Too large: {n} MB (at most 300 MB).', { n: Math.round(total / 1048576) }));
  const by = (...xs) => fs.filter((f) => xs.includes(ext(f.name)));
  const zips = by('zip'), tifs = by('tif', 'tiff'), csvs = by('csv'), res = by(...RESULT_ONLY);
  const other = fs.find((f) => !UPLOAD_EXTS.includes(ext(f.name)));
  if (other) return no(t('Not a file this takes: {name}. Use .zip, .tif, .csv, .geojson, .kml or .kmz.', { name: other.name }));
  if (zips.length) {
    if (fs.length > 1) return no(t('Upload the zip on its own (it already holds the files).'), null, 'zip');
    return { ok: true, kind: kind === 'results' ? 'results' : 'dataset', form: 'zip', error: null };
  }
  const k = kind !== 'auto' ? kind : res.length || (tifs.length > 1 && !csvs.length) ? 'results' : 'dataset';
  if (k === 'results') {
    if (csvs.length) return no(t('A spectra CSV is survey data, not results: leave the CSV out, or upload it without the results files.'), 'results', 'files');
    if (!res.length && !tifs.length) return no(t('No results file: GeoJSON, KML / KMZ or GeoTIFF.'), 'results', 'files');
    return { ok: true, kind: 'results', form: 'files', error: null };
  }
  if (res.length) return no(t('{name} is a results file: choose “Finished results”.', { name: res[0].name }), 'dataset');
  if (tifs.length > 1) return no(t('Only one GeoTIFF with survey data (several rasters without the CSV count as finished results).'), 'dataset');
  if (csvs.length > 1) return no(t('Only one CSV, please.'), 'dataset');
  if (!tifs.length && !csvs.length) return no(t('The GeoTIFF dose-rate map (.tif) or the spectra CSV (.csv) is missing.'), 'dataset');
  return { ok: true, kind: 'dataset', form: tifs.length && csvs.length ? 'pair' : tifs.length ? 'tif' : 'csv', error: null };
}

/** "EPSG:5514" / "5514" / "" -> "EPSG:5514" / "" (blank: the server default, EPSG:3045), or null when invalid. */
export function parseCrs(text) {
  const t = String(text ?? '').trim();
  if (!t) return '';
  const m = t.match(/^(?:epsg:?\s*)?(\d{4,6})$/i);
  return m ? `EPSG:${m[1]}` : null;
}

/** "Cs-137, co60 ,Am-241" -> ['Cs-137', 'Co-60', 'Am-241'], or null when one does not look like a nuclide. */
export function parseNuclides(text) {
  const parts = String(text || '').split(/[,;\s]+/).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const m = p.match(/^([A-Za-z]{1,2})-?(\d{1,3})(m?)$/);
    if (!m) return null;
    out.push(`${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()}-${m[2]}${m[3]}`);
  }
  return [...new Set(out)];
}

/**
 * Check one wizard step. v: {files, kind ('auto' | 'dataset' | 'results'), name, lat, lon, rotation, crs, nuclides,
 * token} (form strings / file list).
 * Returns {ok, errors: {field: message}}. Blank lat and lon = keep the dataset's own coordinates.
 */
export function validateWizard(step, v) {
  const errors = {};
  if (step === 'data') {
    const d = checkDatasetFiles(v.files, v.kind || 'auto');
    if (!d.ok) errors.files = d.error;
  } else if (step === 'name') {
    const n = String(v.name || '').trim();
    if (!n) errors.name = t('Give the site a name.');
    else if (n.length > 60) errors.name = t('At most 60 characters.');
  } else if (step === 'place') {
    const blank = (x) => x === '' || x == null;
    if (!(blank(v.lat) && blank(v.lon))) {
      if (!isLat(num(v.lat))) errors.lat = t('Latitude: a number from -90 to 90 (or leave both blank).');
      if (!isLon(num(v.lon))) errors.lon = t('Longitude: a number from -180 to 180 (or leave both blank).');
    }
    if (!blank(v.rotation) && !(Number.isFinite(num(v.rotation)) && Math.abs(num(v.rotation)) <= 360)) errors.rotation = t('Rotation: degrees, -360 to 360.');
    if (parseCrs(v.crs) === null) errors.crs = t('Coordinate system: an EPSG code like 3045 or EPSG:5514 (or blank).');
    if (parseNuclides(v.nuclides) === null) errors.nuclides = t('Nuclides like Cs-137, Co-60, Am-241, separated by commas.');
  }
  return { ok: !Object.keys(errors).length, errors };
}

/** First wizard step that does not pass (index), or -1 when all do. */
export function firstInvalidStep(v) {
  return WIZARD_STEPS.findIndex((s) => !validateWizard(s.id, v).ok);
}

/** Form fields for POST /api/sites (the files go as files[]). kind: the detected one (dataset / results). */
export function wizardFields(v) {
  const f = [['name', String(v.name).trim()]];
  const c = checkDatasetFiles(v.files || [], v.kind || 'auto'), kind = c.kind;
  if (kind && !(c.form === 'zip' && (v.kind || 'auto') === 'auto')) f.push(['kind', kind]); // a zip: the server looks inside
  if (String(v.lat ?? '') !== '' && String(v.lon ?? '') !== '') f.push(['lat', String(num(v.lat))], ['lon', String(num(v.lon))]);
  f.push(['rotation_deg', String(Number.isFinite(num(v.rotation)) ? num(v.rotation) : 0)]);
  if (Array.isArray(v.landmarks) && v.landmarks.length && String(v.lat ?? '') !== '' && String(v.lon ?? '') !== '') {
    f.push(['landmarks', JSON.stringify(v.landmarks.map((p) => ({ lat: p.lat, lon: p.lon, label: p.label })))]);
  }
  const crs = parseCrs(v.crs);
  if (crs) f.push(['crs', crs]);
  const nucl = kind === 'results' ? [] : parseNuclides(v.nuclides) || [];
  if (nucl.length) f.push(['nuclides', nucl.join(',')]);
  return f;
}

/** GET /api/sites/{id}/job body -> {state, label, finished, failed, log}. */
export function jobView(job) {
  const state = JOB_STATES.includes(job?.state) ? job.state : 'unknown';
  const label = {
    queued: t('Queued: waiting for its turn (one site at a time)…'), running: t('Processing: the hotspot pipeline or the conversion runs…'),
    done: t('Done: the site is ready.'), failed: job?.error ? t('Failed: {err}', { err: job.error }) : t('Failed.'),
  }[state] || t('Unknown state');
  return { state, label, finished: state === 'done' || state === 'failed', failed: state === 'failed', log: String(job?.log_tail || '') };
}

// map frame
const D2R = Math.PI / 180;
const IDENTITY = { id: null, identity: true, toView: (lat, lon) => ({ lat, lon }), toData: (lat, lon) => ({ lat, lon }) };

/**
 * Survey-data frame <-> where site siteId shows it (geo.js siteMapper: rotate about the grid centre, scale,
 * move). Identity when the manifest has no such site (room test, no results).
 */
export function makeFrame(manifest, siteId) {
  const site = manifest?.sites?.[siteId], c0 = manifest?.grid?.center_wgs84;
  if (!site || !Array.isArray(c0) || !isLat(site.center_lat) || !isLon(site.center_lon)) return { ...IDENTITY, id: siteId ?? null };
  const src = { lat: c0[1], lon: c0[0] }, origin = { lat: site.center_lat, lon: site.center_lon };
  const th = (site.rotation_deg || 0) * D2R, k = site.scale > 0 ? site.scale : 1;
  const cs = Math.cos(th), sn = Math.sin(th);
  return {
    id: siteId, identity: false,
    toView(lat, lon) {
      const { e, n } = llToEnu(lat, lon, src);
      return enuToLl(k * (e * cs + n * sn), k * (-e * sn + n * cs), origin);
    },
    toData(lat, lon) {
      const { e: E, n: N } = llToEnu(lat, lon, origin);
      return enuToLl((E * cs - N * sn) / k, (E * sn + N * cs) / k, src);
    },
  };
}

/**
 * Wrap the flat map (manage-map.js) so it draws in getFrame()'s view frame: points, previews, bounds, the
 * analysis (corners, hotspots, isoData GeoJSON) and the camera go through toView; getView() answers in the data frame. Landmarks are real-world
 * positions already and pass through. Mapped arrays are cached per array and frame.
 */
export function framedMap(raw, getFrame) {
  const cache = new WeakMap();
  const pt = (f, o) => { const v = f.toView(o.lat, o.lon); return { ...o, lat: v.lat, lon: v.lon }; };
  const pts = (arr) => {
    const f = getFrame();
    if (!Array.isArray(arr) || f.identity) return arr;
    const hit = cache.get(arr);
    if (hit && hit.f === f) return hit.out;
    const out = arr.map((o) => pt(f, o));
    cache.set(arr, { f, out });
    return out;
  };
  const coords = (f, c) => (typeof c[0] === 'number' ? (({ lat, lon }) => [lon, lat, ...c.slice(2)])(f.toView(c[1], c[0])) : c.map((x) => coords(f, x)));
  const geo = (fc) => { // GeoJSON FeatureCollection (isolines), cached like the point arrays
    const f = getFrame();
    if (f.identity) return fc;
    const hit = cache.get(fc);
    if (hit && hit.f === f) return hit.out;
    const out = { ...fc, features: (fc.features || []).map((ft) => (ft.geometry ? { ...ft, geometry: { ...ft.geometry, coordinates: coords(f, ft.geometry.coordinates) } } : ft)) };
    cache.set(fc, { f, out });
    return out;
  };
  const bounds = (b) => {
    const f = getFrame();
    if (!b || f.identity) return b;
    const cs = [[b.south, b.west], [b.south, b.east], [b.north, b.east], [b.north, b.west]].map(([la, lo]) => f.toView(la, lo));
    return { west: Math.min(...cs.map((p) => p.lon)), east: Math.max(...cs.map((p) => p.lon)), south: Math.min(...cs.map((p) => p.lat)), north: Math.max(...cs.map((p) => p.lat)) };
  };
  const over = {
    setAnalysis(a) {
      const f = getFrame();
      if (!a || f.identity) return raw.setAnalysis(a);
      const corners = a.corners?.map(([lo, la]) => { const v = f.toView(la, lo); return [v.lon, v.lat]; });
      return raw.setAnalysis({ ...a, corners, hotspots: pts(a.hotspots), isoData: a.isoData && geo(a.isoData) });
    },
    setSession(s = {}) { return raw.setSession({ ...s, spots: pts(s.spots || []), measurements: pts(s.measurements || []) }); },
    setPreview(readings, b) { return raw.setPreview(pts(readings), bounds(b)); },
    fitBounds(b, o) { return raw.fitBounds(bounds(b), o); },
    flyTo(lat, lon, o) { const v = getFrame().toView(lat, lon); return raw.flyTo(v.lat, v.lon, o); },
    getView() {
      const v = raw.getView();
      if (!v) return v;
      const d = getFrame().toData(v.lat, v.lon);
      return { ...v, lat: d.lat, lon: d.lon };
    },
    setView(v) { const p = getFrame().toView(v.lat, v.lon); return raw.setView({ ...v, lat: p.lat, lon: p.lon }); },
  };
  return new Proxy(raw, { get: (t, k) => (k in over ? over[k] : t[k]) });
}

// export deliverables
/** The site's assignment deliverables as one zip (hotspots/deliverables.py): results/..., results/maps/..., README.txt. */
export const deliverablesZipUrl = (site) => `/api/sites/${encodeURIComponent(site.id)}/deliverables.zip`;

const fmtBytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} kB` : `${n} B`);

/** GET /api/sites/{id}/deliverables body -> {files: [{path, level, text}], missing: [{path, level, text}], crs}. */
export function deliverablesView(j) {
  const rows = (a, text) => (Array.isArray(a) ? a.filter((x) => x && typeof x.path === 'string') : [])
    .map((x) => ({ path: x.path, level: String(x.level || ''), text: text(x) }));
  return {
    files: rows(j?.files, (f) => `${f.what || ''}${Number.isFinite(f.bytes) ? ` (${fmtBytes(f.bytes)})` : ''}`),
    missing: rows(j?.missing, (m) => String(m.reason || '')),
    crs: String(j?.crs || ''),
  };
}

/** POST here runs the pipeline for the site's deliverables (a fresh export); GET reads that run's job. */
export const deliverablesRunUrl = (site) => `/api/sites/${encodeURIComponent(site.id)}/deliverables/run`;

/** GET /api/sites/{id}/deliverables/run body -> {state, label, active, finished, failed, log}; state null: never run. */
export function exportRunView(job) {
  const state = JOB_STATES.includes(job?.state) ? job.state : null;
  const label = {
    queued: job?.queue_position > 1
      ? t('Queued for the pipeline: {n} runs ahead…', { n: job.queue_position - 1 })
      : t('Queued for the pipeline: waiting for its turn…'),
    running: t('Running the pipeline for this site…'),
    done: t('The pipeline run finished: the files below are fresh.'),
    failed: job?.error ? t('The pipeline run failed: {err}', { err: job.error }) : t('The pipeline run failed.'),
  }[state] || '';
  return { state, label, active: state === 'queued' || state === 'running', finished: state === 'done' || state === 'failed',
    failed: state === 'failed', log: String(job?.log_tail || '') };
}
