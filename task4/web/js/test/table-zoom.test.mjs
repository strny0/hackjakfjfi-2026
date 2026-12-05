import test from 'node:test';
import assert from 'node:assert/strict';
import { clampZoom, tableLayout, tableZoom, zoomStep } from '../ar/room.js';
import { ecefToEnu, glbMeshes, gridBox, loadOsmBuildings, parseB3dm, regionHits, tileBuildings } from '../ar/osm-buildings.js';
import { invApplyT } from '../core/calib.js';
import { enuToLl } from '../core/geo.js';

const near = (a, b, eps = 1e-9, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b}`);
const nearV = (a, b, eps = 1e-9) => a.forEach((x, i) => near(x, b[i], eps, `[${i}]`));
const toUv = (fit, en) => invApplyT(fit.T, [fit.f * en[0], fit.f * en[1]]);
const D2R = Math.PI / 180;

// --- zoom ---

test('clampZoom: 0.25..8, bad values -> 1', () => {
  assert.equal(clampZoom(1), 1);
  assert.equal(clampZoom(100), 8);
  assert.equal(clampZoom(0.1), 0.25);
  assert.equal(clampZoom(0), 1);
  assert.equal(clampZoom(-2), 1);
  assert.equal(clampZoom('x'), 1);
});

test('zoomStep: sqrt 2 steps on a grid of half powers of two, stopping at the limits', () => {
  near(zoomStep(1, 1), Math.SQRT2);
  near(zoomStep(1, -1), Math.SQRT1_2);
  near(zoomStep(zoomStep(1, 1), 1), 2);
  near(zoomStep(1.4, 1), 2);          // snaps onto the grid (1.4 ~ sqrt 2)
  assert.equal(zoomStep(8, 1), 8);
  assert.equal(zoomStep(0.25, -1), 0.25);
});

test('tableZoom: the grid centre stays on the table centre, the map scales about it', () => {
  const g = { c: [3, -2], w: 2, h: 1, angle: 0.3 };
  const face = [Math.cos(1.1), Math.sin(1.1)], right = [face[1], -face[0]];
  const c = [5, 5], W = 0.8, D = 1.6;
  const a = [c[0] - (W / 2) * right[0] - (D / 2) * face[0], c[1] - (W / 2) * right[1] - (D / 2) * face[1]];
  const b = [c[0] + (W / 2) * right[0] + (D / 2) * face[0], c[1] + (W / 2) * right[1] + (D / 2) * face[1]];
  const fit = tableLayout(a, b, face, g);
  for (const k of [0.25, 0.5, 2, 8]) {
    const z = tableZoom(fit, g, k);
    near(z.f, fit.f * k); near(z.zoom, k);
    nearV(z.size, fit.size.map((s) => s * k));
    near(z.phi, fit.phi); near(z.T.theta, fit.T.theta);
    nearV(toUv(z, g.c), c);
    const p = [g.c[0] + 0.7, g.c[1] - 0.4], u0 = toUv(fit, p), u1 = toUv(z, p);
    nearV([u1[0] - c[0], u1[1] - c[1]], [(u0[0] - c[0]) * k, (u0[1] - c[1]) * k]);
  }
  assert.equal(tableZoom(fit, g, 1).f, fit.f);
  near(tableZoom(fit, g, 99).zoom, 8);
});

// --- synthetic 3D Tiles ---

const pad = (u8, n, fill) => { const out = new Uint8Array(Math.ceil(u8.length / n) * n).fill(fill); out.set(u8); return out; };
const enc = (s) => new TextEncoder().encode(s);
function makeGlb(gltf, bin) {
  const j = pad(enc(JSON.stringify(gltf)), 4, 0x20), b = pad(bin, 4, 0);
  const out = new Uint8Array(12 + 8 + j.length + 8 + b.length), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
  dv.setUint32(12, j.length, true); dv.setUint32(16, 0x4e4f534a, true); out.set(j, 20);
  dv.setUint32(20 + j.length, b.length, true); dv.setUint32(24 + j.length, 0x004e4942, true); out.set(b, 28 + j.length);
  return out;
}
// One triangle mesh: positions (glTF y-up), _BATCHID per vertex, node translation.
function meshGlb(pos, batch, translation) {
  const p = new Float32Array(pos), bt = new Float32Array(batch);
  const bin = new Uint8Array(p.byteLength + bt.byteLength);
  bin.set(new Uint8Array(p.buffer), 0); bin.set(new Uint8Array(bt.buffer), p.byteLength);
  return makeGlb({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, ...(translation ? { translation } : {}) }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, _BATCHID: 1 } }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: p.byteLength }, { buffer: 0, byteOffset: p.byteLength, byteLength: bt.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: pos.length / 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: batch.length, type: 'SCALAR' }],
  }, bin);
}
function makeB3dm(glb, featureTable, ftBin = new Uint8Array(0)) {
  const ft = pad(enc(JSON.stringify(featureTable)), 8, 0x20), fb = pad(ftBin, 8, 0);
  const out = new Uint8Array(28 + ft.length + fb.length + glb.length), dv = new DataView(out.buffer);
  out.set(enc('b3dm'), 0); dv.setUint32(4, 1, true); dv.setUint32(8, out.length, true);
  dv.setUint32(12, ft.length, true); dv.setUint32(16, fb.length, true);
  out.set(ft, 28); out.set(fb, 28 + ft.length); out.set(glb, 28 + ft.length + fb.length);
  return out;
}

test('regionHits / gridBox: overlap test and the grid bounding box in radians', () => {
  const box = { w: 0, s: 0, e: 1, n: 1 };
  assert.ok(regionHits([0.5, 0.5, 2, 2, 0, 10], box));
  assert.ok(!regionHits([1.1, 0, 2, 1, 0, 10], box));
  assert.ok(!regionHits([0, -1, 1, -0.1, 0, 10], box));
  const origin = { lat: 50, lon: 14.4 };
  const gb = gridBox({ c: [0, 0], w: 2, h: 2, angle: 0 }, origin, 0.01);   // 200 m square
  near(gb.w, enuToLl(-100, 0, origin).lon * D2R, 1e-12); near(gb.e, enuToLl(100, 0, origin).lon * D2R, 1e-12);
  near(gb.s, enuToLl(0, -100, origin).lat * D2R, 1e-12); near(gb.n, enuToLl(0, 100, origin).lat * D2R, 1e-12);
  const rb = gridBox({ c: [0, 0], w: 2, h: 2, angle: Math.PI / 4 }, origin, 0.01);
  near(rb.n, enuToLl(0, 100 * Math.SQRT2, origin).lat * D2R, 1e-12);
});

test('parseB3dm: RTC_CENTER as JSON or in the feature table binary, and the GLB', () => {
  const glb = meshGlb([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 0, 0]);
  const a = parseB3dm(makeB3dm(glb, { BATCH_LENGTH: 1, RTC_CENTER: [1, 2, 3] }));
  assert.deepEqual(a.rtc, [1, 2, 3]);
  assert.deepEqual([...a.glb], [...glb]);
  const b = parseB3dm(makeB3dm(glb, { BATCH_LENGTH: 1, RTC_CENTER: { byteOffset: 0 } }, new Uint8Array(new Float32Array([4, 5, 6]).buffer)).buffer);
  assert.deepEqual(b.rtc, [4, 5, 6]);
  assert.equal(parseB3dm(makeB3dm(glb, { BATCH_LENGTH: 1 })).rtc, null);
  assert.throws(() => parseB3dm(enc('i3dm0000000000000000000000000000')), /b3dm/);
});

test('glbMeshes: positions, batch ids and the node transform', () => {
  const [m] = glbMeshes(meshGlb([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 0, 7], [10, 20, 30]));
  assert.deepEqual([...m.pos], [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual([...m.batch], [0, 0, 7]);
  assert.equal(m.idx, null);
  assert.deepEqual(m.matrix.slice(12, 15), [10, 20, 30]);
});

test('ecefToEnu: origin -> 0, straight up -> u, a nearby point -> its local offset', () => {
  const origin = { lat: 50.1, lon: 14.4 }, A = 6378137, E2 = 0.00669437999014;
  const ecef = (lat, lon, h) => {
    const p = lat * D2R, l = lon * D2R, N = A / Math.sqrt(1 - E2 * Math.sin(p) ** 2);
    return [(N + h) * Math.cos(p) * Math.cos(l), (N + h) * Math.cos(p) * Math.sin(l), (N * (1 - E2) + h) * Math.sin(p)];
  };
  const f = ecefToEnu(origin);
  nearV(f(...ecef(50.1, 14.4, 0)), [0, 0, 0], 1e-6);
  nearV(f(...ecef(50.1, 14.4, 100)), [0, 0, 100], 1e-6);
  const ll = enuToLl(30, 40, origin);
  nearV(f(...ecef(ll.lat, ll.lon, 0)), [30, 40, 0], 0.01);
});

test('tileBuildings: keeps the building on the grid, drops the one off it, grounds it, three frame (x e, y up, z -n)', () => {
  // Identity ENU: glTF (x, y, z) = (e, u, -n). Building 0 on the grid (5..15 m high), building 1 100 m east.
  const tri = (e, n, u) => [e, u, -n];
  const pos = [...tri(0, 0, 5), ...tri(2, 0, 5), ...tri(0, 2, 15), ...tri(100, 0, 0), ...tri(102, 0, 0), ...tri(100, 2, 3)];
  const meshes = glbMeshes(meshGlb(pos, [0, 0, 0, 1, 1, 1]));
  const out = tileBuildings(meshes, { toEnu: (x, y, z) => [x, y, z], grid: { c: [0, 0], w: 10, h: 10, angle: 0 }, scale: 0.1 });
  assert.equal(out.buildings, 1);
  assert.equal(out.positions.length, 9);
  nearV(out.positions, [0, 0, 0, 0.2, 0, 0, 0, 1, -0.2], 1e-6);
  assert.equal(out.colors.length, 9);
  assert.ok(out.colors.every((c) => c > 0 && c <= 1));
  // RTC centre and node translation move it: 100 m back west puts building 1 on the grid instead.
  const moved = tileBuildings(glbMeshes(meshGlb(pos, [0, 0, 0, 1, 1, 1], [-50, 0, 0])), { rtc: [-50, 0, 0], toEnu: (x, y, z) => [x, y, z], grid: { c: [0, 0], w: 10, h: 10, angle: 0 }, scale: 0.1 });
  assert.equal(moved.buildings, 1);
  near(moved.positions[0], 0);
});

test('tileBuildings: a building across the grid edge is kept, cut at the edge (its centre is off the grid)', () => {
  // A wall from e = 2 to e = 20 m (grid: 1 x 1 site units = e, n within +-5 m), 0..10 m high: centre at e = 11, off the grid.
  const tri = (e, n, u) => [e, u, -n];
  const pos = [...tri(2, 0, 0), ...tri(20, 0, 0), ...tri(20, 0, 10), ...tri(2, 0, 0), ...tri(20, 0, 10), ...tri(2, 0, 10)];
  const out = tileBuildings(glbMeshes(meshGlb(pos, [0, 0, 0, 0, 0, 0])), { toEnu: (x, y, z) => [x, y, z], grid: { c: [0, 0], w: 1, h: 1, angle: 0 }, scale: 0.1 });
  assert.equal(out.buildings, 1);
  assert.ok(out.positions.length >= 18);
  const xs = out.positions.filter((_, i) => i % 3 === 0), ys = out.positions.filter((_, i) => i % 3 === 1);
  near(Math.min(...xs), 0.2, 1e-9); near(Math.max(...xs), 0.5, 1e-9);   // e 2..5 m, site units
  near(Math.min(...ys), 0, 1e-9); near(Math.max(...ys), 1, 1e-9);      // full height
  // Cut area = the part on the grid: 3 m x 10 m (0.3 x 1 site units).
  let area = 0;
  for (let i = 0; i < out.positions.length; i += 9) {
    const [ax, ay, , bx, by, , cx, cy] = out.positions.slice(i, i + 9);
    area += Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
  }
  near(area, 0.3, 1e-9);
  // Rotated grid (45 deg): still cut to the rotated rectangle, every point inside it.
  const rot = tileBuildings(glbMeshes(meshGlb(pos, [0, 0, 0, 0, 0, 0])), { toEnu: (x, y, z) => [x, y, z], grid: { c: [0, 0], w: 1, h: 1, angle: Math.PI / 4 }, scale: 0.1 });
  assert.equal(rot.buildings, 1);
  for (let i = 0; i < rot.positions.length; i += 3) {
    const e = rot.positions[i], n = -rot.positions[i + 2], c = Math.SQRT1_2;
    assert.ok(Math.abs(e * c + n * c) <= 0.5 + 1e-9 && Math.abs(-e * c + n * c) <= 0.5 + 1e-9);
  }
});

// Equator / prime meridian: ECEF (A + u, e, n), so glTF (u, n, -e) about RTC (A, 0, 0).
const A = 6378137;
const buildingTile = () => makeB3dm(meshGlb([0, 0, 0, 0, 0, -2, 10, 2, 0], [0, 0, 0]), { BATCH_LENGTH: 1, RTC_CENTER: [A, 0, 0] });
const res = (body) => ({ ok: true, status: 200, json: async () => body, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) });
const HIT = [-0.001, -0.001, 0.001, 0.001, 0, 100], FAR = [1, 1, 1.1, 1.1, 0, 100];
const args = { ionToken: 'tok', grid: { c: [0, 0], w: 10, h: 10, angle: 0 }, origin: { lat: 0, lon: 0 }, scale: 0.1, yieldFn: async () => {} };

test('loadOsmBuildings: no token -> null without a request', async () => {
  let calls = 0;
  assert.equal(await loadOsmBuildings({ ...args, ionToken: '', fetchFn: async () => { calls++; } }), null);
  assert.equal(calls, 0);
});

test('loadOsmBuildings: ion endpoint, bearer token, external tileset, region culling', async () => {
  const seen = [];
  const files = {
    'https://assets.example/ts/tileset.json': { root: { boundingVolume: { region: HIT }, children: [
      { boundingVolume: { region: FAR }, content: { uri: 'far.b3dm' } },
      { boundingVolume: { region: HIT }, content: { uri: 'sub/ext.json' } }] } },
    'https://assets.example/ts/sub/ext.json': { root: { boundingVolume: { region: HIT }, content: { uri: 'a.b3dm' } } },
    'https://assets.example/ts/sub/a.b3dm': buildingTile(),
  };
  const fetchFn = async (url, init) => {
    seen.push(url);
    if (url.startsWith('https://api.cesium.com/v1/assets/96188/endpoint?access_token=tok')) return res({ url: 'https://assets.example/ts/tileset.json', accessToken: 'AT' });
    assert.equal(init.headers.Authorization, 'Bearer AT');
    if (!(url in files)) return { ok: false, status: 404 };
    return res(files[url]);
  };
  const out = await loadOsmBuildings({ ...args, fetchFn });
  assert.ok(!seen.some((u) => u.includes('far.b3dm')));
  assert.equal(out.buildings, 1); assert.equal(out.tiles, 1);
  assert.ok(out.positions instanceof Float32Array && out.positions.length === 9);
  nearV(out.positions, [0, 0, 0, 0.2, 0, 0, 0, 1, -0.2], 1e-3);
});

test('loadOsmBuildings: a failed tileset throws; nothing on the grid -> null', async () => {
  const ep = res({ url: 'https://assets.example/tileset.json', accessToken: 'AT' });
  await assert.rejects(loadOsmBuildings({ ...args, fetchFn: async (u) => (u.includes('endpoint') ? ep : { ok: false, status: 500 }) }), /500/);
  // A rejected (e.g. old, stored) token: ion answers {code, message} without a url -> throws, not a silent null.
  await assert.rejects(loadOsmBuildings({ ...args, fetchFn: async () => res({ code: 'InvalidCredentials', message: 'Invalid access token' }) }), /Invalid access token/);
  const empty = { root: { boundingVolume: { region: FAR }, content: { uri: 'x.b3dm' } } };
  assert.equal(await loadOsmBuildings({ ...args, fetchFn: async (u) => (u.includes('endpoint') ? ep : res(empty)) }), null);
});
