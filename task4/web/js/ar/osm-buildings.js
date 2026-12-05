// 3D buildings for the AR tabletop (ar-webxr.js, table mode): Cesium OSM Buildings (Cesium ion asset 96188, the
// same buildings the simulator and minimap show with an ion token), read straight from its 3D Tiles. Only the
// tiles over the data grid are fetched (region culling, refine ADD: every level adds its own buildings), their
// b3dm / glTF meshes are moved into the site frame and the buildings are cut to the grid's rectangle. No
// ion token (the no-keys instance): no buildings. Never Google tiles. DOM-free, no three.js (node tests).
import { enuToLl } from '../core/geo.js';

export const OSM_BUILDINGS_ASSET = 96188;
const ION_API = 'https://api.cesium.com';
const A = 6378137.0, E2 = 0.00669437999014, D2R = Math.PI / 180;
const MAX_TILES = 48, MAX_BYTES = 40 * 1024 * 1024;
const COLOR = [0.93, 0.91, 0.87];
const LIGHT = (() => { const v = [-0.45, 0.8, 0.4], L = Math.hypot(...v); return v.map((x) => x / L); })(); // three frame (x e, y up, z -n)

/** Does a 3D Tiles region [w, s, e, n, minH, maxH] (radians) overlap box {w, s, e, n} (radians)? */
export function regionHits(region, box) {
  return !(region[2] < box.w || region[0] > box.e || region[3] < box.s || region[1] > box.n);
}

/** Bounding box {w, s, e, n} (radians) of the data grid: room.js gridFrame() in site units, scale site units per
 *  metre, origin the site centre {lat, lon} (the real place under the grid, as table-map.js draws it). */
export function gridBox(grid, origin, scale) {
  const ca = Math.cos(grid.angle), sa = Math.sin(grid.angle);
  const ll = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => {
    const gx = (x * grid.w) / 2, gy = (y * grid.h) / 2;
    return enuToLl((grid.c[0] + gx * ca - gy * sa) / scale, (grid.c[1] + gx * sa + gy * ca) / scale, origin);
  });
  const lats = ll.map((p) => p.lat * D2R), lons = ll.map((p) => p.lon * D2R);
  return { w: Math.min(...lons), s: Math.min(...lats), e: Math.max(...lons), n: Math.max(...lats) };
}

/** b3dm -> {rtc: [x, y, z] | null (feature table RTC_CENTER), glb: Uint8Array}. */
export function parseB3dm(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (String.fromCharCode(...u8.subarray(0, 4)) !== 'b3dm') throw new Error('not a b3dm tile');
  const ftj = dv.getUint32(12, true), ftb = dv.getUint32(16, true), btj = dv.getUint32(20, true), btb = dv.getUint32(24, true);
  let rtc = null;
  if (ftj) {
    const ft = JSON.parse(new TextDecoder().decode(u8.subarray(28, 28 + ftj)).trim() || '{}');
    const r = ft.RTC_CENTER;
    if (Array.isArray(r)) rtc = r;
    else if (r && Number.isFinite(r.byteOffset)) {
      const o = u8.byteOffset + 28 + ftj + r.byteOffset;
      rtc = [0, 1, 2].map((i) => new DataView(u8.buffer).getFloat32(o + 4 * i, true));
    }
  }
  return { rtc, glb: u8.subarray(28 + ftj + ftb + btj + btb, dv.getUint32(8, true)) };
}

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };

const mul4 = (a, b) => { // column-major 4x4
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return o;
};
const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function nodeMatrix(n) {
  if (n.matrix) return n.matrix;
  const [tx, ty, tz] = n.translation || [0, 0, 0], [x, y, z, w] = n.rotation || [0, 0, 0, 1], [sx, sy, sz] = n.scale || [1, 1, 1];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1];
}

/** GLB 2.0 -> triangle meshes [{pos (xyz), batch (one per vertex) | null, idx | null, matrix (column-major, node
 *  hierarchy applied)}]. Float positions only (what Cesium OSM Buildings has); other primitives are skipped. */
export function glbMeshes(glb) {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67 || dv.getUint32(4, true) !== 2) throw new Error('not a glTF 2.0 binary');
  const jl = dv.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jl)));
  const binAt = 20 + jl + 8, bin = glb.subarray(binAt, binAt + dv.getUint32(20 + jl, true));
  const read = (i) => {
    const a = gltf.accessors[i], v = gltf.bufferViews[a.bufferView], T = ARRAYS[a.componentType], k = COMPONENTS[a.type];
    const size = T.BYTES_PER_ELEMENT, stride = v.byteStride || k * size, at = bin.byteOffset + (v.byteOffset || 0) + (a.byteOffset || 0);
    const out = new (T === Float32Array ? Float32Array : T)(a.count * k);
    const src = new DataView(bin.buffer);
    const get = { 5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[a.componentType];
    for (let j = 0; j < a.count; j++) for (let c = 0; c < k; c++) out[j * k + c] = src[get](at + j * stride + c * size, true);
    return out;
  };
  const out = [];
  const visit = (ni, parent) => {
    const n = gltf.nodes[ni], m = mul4(parent, nodeMatrix(n));
    for (const p of n.mesh != null ? gltf.meshes[n.mesh].primitives : []) {
      if ((p.mode ?? 4) !== 4 || p.attributes?.POSITION == null) continue;
      if (gltf.accessors[p.attributes.POSITION].componentType !== 5126) continue;
      out.push({ pos: read(p.attributes.POSITION), batch: p.attributes._BATCHID != null ? read(p.attributes._BATCHID) : null,
        idx: p.indices != null ? read(p.indices) : null, matrix: m });
    }
    for (const c of n.children || []) visit(c, m);
  };
  for (const ni of gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? gltf.nodes?.map((_, i) => i) ?? []) visit(ni, I4);
  return out;
}

/** ECEF (m) -> local ENU (m) about origin {lat, lon} (height 0): (x, y, z) -> [e, n, u]. */
export function ecefToEnu(origin) {
  const p = origin.lat * D2R, l = origin.lon * D2R, sp = Math.sin(p), cp = Math.cos(p), sl = Math.sin(l), cl = Math.cos(l);
  const N = A / Math.sqrt(1 - E2 * sp * sp), x0 = N * cp * cl, y0 = N * cp * sl, z0 = N * (1 - E2) * sp;
  return (x, y, z) => {
    const dx = x - x0, dy = y - y0, dz = z - z0;
    return [-sl * dx + cl * dy, -sp * cl * dx - sp * sl * dy + cp * dz, cp * cl * dx + cp * sl * dy + sp * dz];
  };
}

/**
 * The buildings of one tile in the site frame: meshes from glbMeshes (glTF y-up, as 3D Tiles 1.0 b3dm), rtc the
 * b3dm RTC_CENTER, toEnu ecefToEnu(origin), grid / scale as gridBox. A building (one _BATCHID; a triangle when
 * there are none) is kept, cut at the grid's edges, when any part of it lies on the grid (a grid of some 100 m
 * crosses most of the buildings it touches); it is set on the ground (its lowest point, uncut, at
 * height 0). Returns {positions: number[] (three frame: x e, y up, z -n, site units, triangle soup), colors:
 * number[] (shaded by the face direction), buildings}.
 */
export function tileBuildings(meshes, { rtc = null, toEnu, grid, scale }) {
  const ca = Math.cos(grid.angle), sa = Math.sin(grid.angle);
  // The grid's four sides as signed distances (>= 0 inside) of a three-frame point [e, u, -n].
  const along = ([x, , z]) => (x - grid.c[0]) * ca + (-z - grid.c[1]) * sa;
  const across = ([x, , z]) => -(x - grid.c[0]) * sa + (-z - grid.c[1]) * ca;
  const edges = [(q) => grid.w / 2 - along(q), (q) => grid.w / 2 + along(q), (q) => grid.h / 2 - across(q), (q) => grid.h / 2 + across(q)];
  const [rx, ry, rz] = rtc || [0, 0, 0];
  const positions = [], colors = [];
  let buildings = 0;
  for (const { pos, batch, idx, matrix: m } of meshes) {
    const nv = pos.length / 3, enu = new Float64Array(nv * 3);
    for (let i = 0; i < nv; i++) {
      const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2];
      // node matrix, then glTF y-up -> 3D Tiles z-up: (x, y, z) -> (x, -z, y)
      const gx = m[0] * x + m[4] * y + m[8] * z + m[12], gy = m[1] * x + m[5] * y + m[9] * z + m[13], gz = m[2] * x + m[6] * y + m[10] * z + m[14];
      const [e, n, u] = toEnu(gx + rx, -gz + ry, gy + rz);
      enu[3 * i] = e * scale; enu[3 * i + 1] = n * scale; enu[3 * i + 2] = u * scale;
    }
    const nt = (idx ? idx.length : nv) / 3, vi = (j) => (idx ? idx[j] : j);
    // Per building: its lowest point.
    const groups = new Map();
    const key = (t) => (batch ? batch[vi(3 * t)] : -1 - t);
    for (let t = 0; t < nt; t++) {
      const k = key(t);
      let g = groups.get(k);
      if (!g) groups.set(k, (g = { low: Infinity, kept: false }));
      for (let j = 0; j < 3; j++) g.low = Math.min(g.low, enu[3 * vi(3 * t + j) + 2]);
    }
    for (let t = 0; t < nt; t++) {
      const g = groups.get(key(t));
      let p = [0, 1, 2].map((j) => { const v = vi(3 * t + j); return [enu[3 * v], enu[3 * v + 2] - g.low, -enu[3 * v + 1]]; });
      const ax = p[1][0] - p[0][0], ay = p[1][1] - p[0][1], az = p[1][2] - p[0][2];
      const bx = p[2][0] - p[0][0], by = p[2][1] - p[0][1], bz = p[2][2] - p[0][2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx, L = Math.hypot(nx, ny, nz) || 1;
      for (const d of edges) p = clipPoly(p, d);
      if (p.length < 3) continue;
      if (!g.kept) { g.kept = true; buildings++; }
      const s = 0.55 + 0.45 * Math.abs((nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]) / L);
      for (let i = 1; i < p.length - 1; i++) {
        for (const q of [p[0], p[i], p[i + 1]]) { positions.push(q[0], q[1], q[2]); colors.push(COLOR[0] * s, COLOR[1] * s, COLOR[2] * s); }
      }
    }
  }
  return { positions, colors, buildings };
}

/** The part of polygon p (three-frame points) where d(point) >= 0 (Sutherland-Hodgman, one edge). */
function clipPoly(p, d) {
  const out = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], da = d(a), db = d(b);
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) { const k = da / (da - db); out.push(a.map((v, j) => v + (b[j] - v) * k)); }
  }
  return out;
}

/**
 * Cesium OSM Buildings over the data grid, in the site frame (tileBuildings). ionToken: the Cesium ion token
 * (/api/config cesiumIonToken); none -> null. grid, origin, scale: as gridBox. Resolves to {positions: Float32Array,
 * colors: Float32Array, buildings, tiles, bytes} or null (no token, no building on the grid); a failed request (also
 * a rejected token) throws unless some buildings already came in (then those are kept). fetchFn: injectable for tests.
 */
export async function loadOsmBuildings({ ionToken, grid, origin, scale, signal = null, fetchFn = globalThis.fetch,
  maxTiles = MAX_TILES, maxBytes = MAX_BYTES, yieldFn = () => new Promise((r) => setTimeout(r, 0)) }) {
  if (!ionToken || !fetchFn) return null;
  const ep = await (await fetchFn(`${ION_API}/v1/assets/${OSM_BUILDINGS_ASSET}/endpoint?access_token=${encodeURIComponent(ionToken)}`, { signal })).json();
  if (!ep?.url) throw new Error(`ion endpoint: ${ep?.message || ep?.code || 'no url'}`); // e.g. a rejected token
  const headers = ep.accessToken ? { Authorization: `Bearer ${ep.accessToken}` } : {};
  const get = async (url, how) => {
    const r = await fetchFn(url, { headers, signal });
    if (!r.ok) throw new Error(`${r.status} ${url.split('?')[0].split('/').pop()}`);
    return how === 'json' ? r.json() : r.arrayBuffer();
  };
  const box = gridBox(grid, origin, scale), toEnu = ecefToEnu(origin);
  const positions = [], colors = [];
  let buildings = 0, tiles = 0, bytes = 0;
  const walk = async (tile, base) => {
    const r = tile.boundingVolume?.region;
    if (r && !regionHits(r, box)) return;
    if (tiles >= maxTiles || bytes >= maxBytes) return;
    const uri = tile.content?.uri ?? tile.content?.url;
    if (uri) {
      const url = new URL(uri, base).href;
      if (/\.json($|\?)/.test(url)) {
        const ts = await get(url, 'json');
        await walk(ts.root, url);
      } else if (/\.b3dm($|\?)/.test(url)) {
        const buf = await get(url, 'buffer');
        tiles++; bytes += buf.byteLength;
        const { rtc, glb } = parseB3dm(buf);
        const got = tileBuildings(glbMeshes(glb), { rtc, toEnu, grid, scale });
        for (const v of got.positions) positions.push(v);
        for (const v of got.colors) colors.push(v);
        buildings += got.buildings;
        await yieldFn();
      }
    }
    for (const c of tile.children || []) await walk(c, base);
  };
  try {
    const ts = await get(ep.url, 'json');
    await walk(ts.root, ep.url);
  } catch (e) {
    if (signal?.aborted || e?.name === 'AbortError') throw e;
    if (!positions.length) throw e;
  }
  if (!buildings) return null;
  return { positions: new Float32Array(positions), colors: new Float32Array(colors), buildings, tiles, bytes };
}
