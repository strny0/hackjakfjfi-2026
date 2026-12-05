// 3D buildings without any key: OpenStreetMap buildings, extruded in Cesium. Used by cesium-scene.js in open-data
// mode (no Google key, no Cesium ion token). Source: the OpenFreeMap vector tiles (OpenMapTiles schema, building
// layer with render_height, z14), else the Overpass API. Loaded per z14 tile (~1.6 x 2.4 km at Prague) around
// where the camera looks, one at a time, at most MAX_CELLS per page, and kept in the Cache API for CACHE_DAYS
// (OSM usage policies: low volume, cached). Data © OpenStreetMap contributors, ODbL 1.0; tiles by OpenFreeMap.

export const OFM_TILEJSON = 'https://tiles.openfreemap.org/planet';
export const OVERPASS_URLS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
export const CELL_Z = 14;
export const CREDIT = '3D buildings: OpenFreeMap © OpenMapTiles, data © OpenStreetMap contributors';
export const MAX_CELLS = 12;
const AROUND_M = 450; // also load the neighbour tiles within this distance of the view centre
const CACHE_NAME = 'hotspots-osm-buildings-v1';
const CACHE_DAYS = 30;
const LEVEL_M = 3.2;
const DEFAULT_H = { house: 7, detached: 7, garage: 3, garages: 3, shed: 3, roof: 4, hut: 3, kiosk: 3, church: 20, cathedral: 30 };
const DEFAULT_HEIGHT_M = 10;

const tileLon = (x, n) => (x / n) * 360 - 180;
const tileLat = (y, n) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;

/** z14 web-mercator tile containing lat/lon -> {key, z, x, y, south, west, north, east}. */
export function cellOf(lat, lon, z = CELL_Z) {
  const n = 2 ** z, r = (lat * Math.PI) / 180;
  const x = Math.floor(((lon + 180) / 360) * n), y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  const k = (v) => Math.round(v * 1e6) / 1e6;
  return { key: `${z}_${x}_${y}`, z, x, y, south: k(tileLat(y + 1, n)), west: k(tileLon(x, n)), north: k(tileLat(y, n)), east: k(tileLon(x + 1, n)) };
}

// --- Minimal Mapbox Vector Tile (protobuf) reader: only what the building layer needs. ---
function pbf(buf) {
  let pos = 0;
  const varint = () => { let v = 0, mul = 1, b; do { b = buf[pos++]; v += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80); return v; };
  return {
    end: () => pos >= buf.length,
    tag: () => { const v = varint(); return [Math.floor(v / 8), v & 7]; },
    varint,
    bytes: () => { const len = varint(); const b = buf.subarray(pos, pos + len); pos += len; return b; },
    skip(wire) { if (wire === 0) varint(); else if (wire === 1) pos += 8; else if (wire === 2) pos += varint(); else if (wire === 5) pos += 4; else throw new Error('bad pbf'); },
    f32: () => { const v = new DataView(buf.buffer, buf.byteOffset + pos, 4).getFloat32(0, true); pos += 4; return v; },
    f64: () => { const v = new DataView(buf.buffer, buf.byteOffset + pos, 8).getFloat64(0, true); pos += 8; return v; },
  };
}
const packed = (b) => { const r = pbf(b), out = []; while (!r.end()) out.push(r.varint()); return out; };
const zz = (v) => (v % 2 ? -(v + 1) / 2 : v / 2);
const utf8 = new TextDecoder();

function mvtValue(b) {
  const r = pbf(b);
  let v = null;
  while (!r.end()) {
    const [f, w] = r.tag();
    if (f === 1) v = utf8.decode(r.bytes()); else if (f === 2) v = r.f32(); else if (f === 3) v = r.f64();
    else if (f === 4 || f === 5) v = r.varint(); else if (f === 6) v = zz(r.varint()); else if (f === 7) v = !!r.varint(); else r.skip(w);
  }
  return v;
}

/** Rings of an MVT polygon geometry (tile units); each with its surveyor's-formula area sign. */
function mvtRings(cmds) {
  const rings = [];
  let x = 0, y = 0, ring = null;
  for (let i = 0; i < cmds.length;) {
    const id = cmds[i] & 7, count = cmds[i] >> 3;
    i++;
    if (id === 7) { if (ring) rings.push(ring); ring = null; continue; }
    for (let k = 0; k < count; k++) {
      x += zz(cmds[i++]); y += zz(cmds[i++]);
      if (id === 1) { if (ring) rings.push(ring); ring = [[x, y]]; } else ring?.push([x, y]);
    }
  }
  if (ring) rings.push(ring);
  return rings;
}

/** Building layer of a z/x/y vector tile (OpenMapTiles schema) -> [{ring: [[lon, lat], ...] closed, height,
 *  minHeight}]. Outer rings only (positive area in tile coordinates); hide_3d parts are skipped. */
export function parseMvtBuildings(buf, { z, x, y }) {
  const out = [], n = 2 ** z, top = pbf(buf instanceof Uint8Array ? buf : new Uint8Array(buf));
  while (!top.end()) {
    const [f, w] = top.tag();
    if (f !== 3) { top.skip(w); continue; }
    const L = pbf(top.bytes());
    let name = '', extent = 4096;
    const keys = [], values = [], feats = [];
    while (!L.end()) {
      const [lf, lw] = L.tag();
      if (lf === 1) name = utf8.decode(L.bytes()); else if (lf === 2) feats.push(L.bytes()); else if (lf === 3) keys.push(utf8.decode(L.bytes()));
      else if (lf === 4) values.push(mvtValue(L.bytes())); else if (lf === 5) extent = L.varint(); else L.skip(lw);
    }
    if (name !== 'building') continue;
    for (const fb of feats) {
      const F = pbf(fb);
      let tags = [], type = 0, geom = [];
      while (!F.end()) {
        const [ff, fw] = F.tag();
        if (ff === 2) tags = packed(F.bytes()); else if (ff === 3) type = F.varint(); else if (ff === 4) geom = packed(F.bytes()); else F.skip(fw);
      }
      if (type !== 3) continue;
      const p = {};
      for (let i = 0; i + 1 < tags.length; i += 2) p[keys[tags[i]]] = values[tags[i + 1]];
      if (p.hide_3d === true || p.hide_3d === 'true') continue;
      const height = Number(p.render_height) > 0 ? Number(p.render_height) : DEFAULT_HEIGHT_M;
      const minHeight = Number(p.render_min_height) > 0 && Number(p.render_min_height) < height ? Number(p.render_min_height) : 0;
      for (const r of mvtRings(geom)) {
        let a = 0;
        for (let i = 0; i < r.length; i++) { const [x1, y1] = r[i], [x2, y2] = r[(i + 1) % r.length]; a += x1 * y2 - x2 * y1; }
        if (a <= 0 || r.length < 3) continue;
        const ring = r.map(([px, py]) => [tileLon(x + px / extent, n), tileLat(y + py / extent, n)]);
        ring.push(ring[0]);
        out.push({ ring, height, minHeight });
      }
    }
  }
  return out;
}

/** The tiles within AROUND_M of lat/lon (1 to 4), the one containing it first. */
export function cellsAround(lat, lon, m = AROUND_M) {
  const dLat = m / 110574, dLon = m / (111320 * Math.cos((lat * Math.PI) / 180));
  const out = new Map([[cellOf(lat, lon).key, cellOf(lat, lon)]]);
  for (const a of [-dLat, dLat]) for (const b of [-dLon, dLon]) { const c = cellOf(lat + a, lon + b); out.set(c.key, c); }
  for (const [a, b] of [[-dLat, 0], [dLat, 0], [0, -dLon], [0, dLon]]) { const c = cellOf(lat + a, lon + b); out.set(c.key, c); }
  return [...out.values()];
}

/** Overpass QL for the buildings (ways and multipolygon relations) in a cell, with geometry. */
export function overpassQuery({ south, west, north, east }) {
  const bb = `(${south},${west},${north},${east})`;
  return `[out:json][timeout:25];(way["building"]${bb};relation["building"]["type"="multipolygon"]${bb};);out geom qt;`;
}

const num = (v) => {
  const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*(m|ft|')?\s*$/i.exec(String(v ?? ''));
  if (!m) return NaN;
  const n = Number(m[1].replace(',', '.'));
  return m[2] && m[2].toLowerCase() !== 'm' ? n * 0.3048 : n;
};

/** {height, minHeight} in metres from OSM tags: height / building:levels (+ roof:levels), min_height /
 *  building:min_level; else a default by building type. */
export function buildingHeight(tags = {}) {
  let h = num(tags.height);
  if (!(h > 0)) {
    const lv = num(tags['building:levels']), roof = num(tags['roof:levels']);
    if (lv > 0) h = (lv + (roof > 0 ? roof : 0)) * LEVEL_M;
  }
  if (!(h > 0)) h = DEFAULT_H[tags.building] ?? DEFAULT_HEIGHT_M;
  let min = num(tags.min_height);
  if (!(min >= 0)) { const ml = num(tags['building:min_level']); min = ml > 0 ? ml * LEVEL_M : 0; }
  if (min >= h) min = 0;
  return { height: Math.round(h * 10) / 10, minHeight: Math.round(min * 10) / 10 };
}

const ringOf = (geom) => (geom || []).filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon)).map((p) => [p.lon, p.lat]);
const closed = (r) => r.length >= 4 && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1];

/** Overpass JSON (out geom) -> [{ring: [[lon, lat], ...] (closed), height, minHeight}]. Relations: each closed
 *  outer member becomes one footprint (inner courtyards are dropped: the extrusion covers them). */
export function parseOverpass(json) {
  const out = [];
  for (const el of json?.elements || []) {
    if (!el?.tags?.building || el.tags.building === 'no') continue;
    const hgt = buildingHeight(el.tags);
    const rings = el.type === 'way' ? [ringOf(el.geometry)]
      : el.type === 'relation' ? (el.members || []).filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => ringOf(m.geometry)) : [];
    for (const ring of rings) if (closed(ring)) out.push({ ring, ...hgt });
  }
  return out;
}

async function cached(key) {
  try {
    const c = await globalThis.caches?.open(CACHE_NAME);
    const r = await c?.match(`/osm-buildings/${key}`);
    if (!r) return null;
    const v = await r.json();
    return Date.now() - v.at < CACHE_DAYS * 864e5 ? v.list : null;
  } catch { return null; }
}

async function store(key, list) {
  try {
    const c = await globalThis.caches?.open(CACHE_NAME);
    await c?.put(`/osm-buildings/${key}`, new Response(JSON.stringify({ at: Date.now(), list }), { headers: { 'content-type': 'application/json' } }));
  } catch { /* no Cache API (http, private mode): fetch again next time */ }
}

async function withTimeout(ms, fn) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
  try { return await fn(ctl.signal); } finally { clearTimeout(timer); }
}

let ofmTiles = null; // the current tile URL template from the TileJSON (its path carries the planet build)
async function fromOpenFreeMap(cell, fetchFn) {
  ofmTiles ??= withTimeout(10000, async (signal) => {
    const r = await fetchFn(OFM_TILEJSON, { signal });
    if (!r.ok) throw new Error(`OpenFreeMap HTTP ${r.status}`);
    return (await r.json()).tiles[0];
  }).catch((e) => { ofmTiles = null; throw e; });
  const url = (await ofmTiles).replace('{z}', cell.z).replace('{x}', cell.x).replace('{y}', cell.y);
  return withTimeout(15000, async (signal) => {
    const r = await fetchFn(url, { signal });
    if (!r.ok) throw new Error(`OpenFreeMap tile HTTP ${r.status}`);
    return parseMvtBuildings(new Uint8Array(await r.arrayBuffer()), cell);
  });
}

async function fromOverpass(cell, fetchFn, urls) {
  let lastErr = null;
  for (const url of urls) {
    try {
      return await withTimeout(30000, async (signal) => {
        const r = await fetchFn(url, { method: 'POST', body: new URLSearchParams({ data: overpassQuery(cell) }), signal });
        if (!r.ok) throw new Error(`Overpass HTTP ${r.status}`);
        return parseOverpass(await r.json());
      });
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Overpass unreachable');
}

/** Footprints of one cell: Cache API, else the OpenFreeMap vector tile, else Overpass (mirrors in turn). */
export async function fetchCell(cell, { fetchFn = globalThis.fetch, urls = OVERPASS_URLS, useCache = true } = {}) {
  if (useCache) { const hit = await cached(cell.key); if (hit) return hit; }
  let list;
  try { list = await fromOpenFreeMap(cell, fetchFn); } catch { list = await fromOverpass(cell, fetchFn, urls); }
  if (useCache) await store(cell.key, list);
  return list;
}

// One in-flight/finished load per cell per page, shared by every viewer (simulator + minimap).
const cells = new Map();
const cellList = (cell) => {
  if (!cells.has(cell.key)) cells.set(cell.key, fetchCell(cell).catch((e) => { cells.delete(cell.key); throw e; }));
  return cells.get(cell.key);
};

function buildPrimitive(Cs, list) {
  const instances = [];
  for (const b of list) {
    try {
      const shade = 0.78 + ((b.height * 7) % 10) / 100; // light grey, slightly varied so neighbours separate
      instances.push(new Cs.GeometryInstance({
        geometry: new Cs.PolygonGeometry({
          polygonHierarchy: new Cs.PolygonHierarchy(Cs.Cartesian3.fromDegreesArray(b.ring.slice(0, -1).flat())),
          height: b.minHeight, extrudedHeight: b.height, vertexFormat: Cs.PerInstanceColorAppearance.VERTEX_FORMAT,
        }),
        attributes: { color: Cs.ColorGeometryInstanceAttribute.fromColor(new Cs.Color(shade, shade, shade * 0.97, 1)) },
      }));
    } catch { /* degenerate footprint */ }
  }
  if (!instances.length) return null;
  return new Cs.Primitive({ geometryInstances: instances, appearance: new Cs.PerInstanceColorAppearance({ translucent: false }), shadows: Cs.ShadowMode.DISABLED });
}

/**
 * Extruded OSM buildings that follow the camera: on every camera stop below maxAltM, the cell under the view
 * centre is loaded (if not yet) and added as one Primitive. -> {stop(), loaded: Set<key>, ready: Promise}
 * onNote(text) reports the first success / failure once.
 */
export function watchOpenBuildings(viewer, { Cs = globalThis.Cesium, maxAltM = 5000, onNote = () => {} } = {}) {
  const loaded = new Set(), prims = [];
  let queue = Promise.resolve(), noted = false, stopped = false;
  const note = (s) => { if (!noted) { noted = true; onNote(s); } };
  const target = () => {
    const sc = viewer.scene, cv = sc.canvas;
    const mid = new Cs.Cartesian2(cv.clientWidth / 2, cv.clientHeight / 2);
    const p = viewer.camera.pickEllipsoid(mid, sc.globe.ellipsoid) || viewer.camera.positionWC;
    const c = Cs.Cartographic.fromCartesian(p);
    return c && { lat: Cs.Math.toDegrees(c.latitude), lon: Cs.Math.toDegrees(c.longitude) };
  };
  const load = (cell) => {
    loaded.add(cell.key);
    queue = queue.then(async () => {
      try {
        const list = await cellList(cell);
        if (stopped || viewer.isDestroyed?.()) return;
        const prim = buildPrimitive(Cs, list);
        if (prim) {
          if (!prims.length) viewer.creditDisplay?.addStaticCredit?.(new Cs.Credit(CREDIT, true));
          prims.push(viewer.scene.primitives.add(prim));
          viewer.scene.requestRender();
        }
        note('ok');
      } catch (e) {
        loaded.delete(cell.key);
        note(`failed: ${e.message || e}`);
      }
    });
    return queue;
  };
  const check = () => {
    if (stopped || viewer.isDestroyed?.() || loaded.size >= MAX_CELLS) return;
    const alt = viewer.camera.positionCartographic?.height;
    if (!(alt < maxAltM)) return;
    const t = target();
    if (!t) return;
    for (const cell of cellsAround(t.lat, t.lon)) if (!loaded.has(cell.key) && loaded.size < MAX_CELLS) load(cell);
  };
  viewer.camera.moveEnd.addEventListener(check);
  check();
  return {
    loaded,
    get ready() { return queue; },
    stop() {
      stopped = true;
      viewer.camera.moveEnd.removeEventListener(check);
      if (!viewer.isDestroyed?.()) for (const p of prims) viewer.scene.primitives.remove(p);
      prims.length = 0;
    },
  };
}
