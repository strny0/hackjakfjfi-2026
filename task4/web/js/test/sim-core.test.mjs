import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GROUND_N, cleanHeights, declutter, doseRgba, gridPoint, gridSize, gridUv, heightAt, isClear, latticeN, latticeUv, lineParts,
  makeGround, rampStops, simLegendResults, startCandidates,
} from '../sim/sim-core.js';
import { DOSE_RAMP, DOSE_ALPHA_MAX } from '../core/overlay-math.js';

// A 100 x 50 m grid rotated 30 deg about (10, 20), corners SW SE NE NW.
const rot = (e, n, a = Math.PI / 6) => ({ e: 10 + e * Math.cos(a) - n * Math.sin(a), n: 20 + e * Math.sin(a) + n * Math.cos(a) });
const corners = [rot(0, 0), rot(100, 0), rot(100, 50), rot(0, 50)];

test('gridPoint maps the unit square onto the corners', () => {
  const near = (a, b) => assert.ok(Math.hypot(a.e - b.e, a.n - b.n) < 1e-9, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  near(gridPoint(corners, 0, 0), corners[0]);
  near(gridPoint(corners, 1, 0), corners[1]);
  near(gridPoint(corners, 1, 1), corners[2]);
  near(gridPoint(corners, 0, 1), corners[3]);
  near(gridPoint(corners, 0.5, 0.5), rot(50, 25));
});

test('gridUv inverts gridPoint, also outside the grid', () => {
  for (const [u, v] of [[0.3, 0.7], [-0.25, 1.2], [1, 0]]) {
    const p = gridPoint(corners, u, v), r = gridUv(corners, p.e, p.n);
    assert.ok(Math.abs(r.u - u) < 1e-9 && Math.abs(r.v - v) < 1e-9);
  }
  assert.ok(Number.isNaN(gridUv([{ e: 0, n: 0 }, { e: 0, n: 0 }, { e: 0, n: 0 }, { e: 0, n: 0 }], 1, 1).u));
});

test('cleanHeights drops tree crowns and fills missing samples', () => {
  const n = 9, h = new Array(n * n).fill(200);
  h[4 * n + 4] = 214;          // tree crown
  h[2 * n + 6] = null;         // no hit
  h[6 * n + 2] = 203.5;        // car roof
  const g = cleanHeights(h, n);
  assert.equal(g.length, n * n);
  for (const x of g) assert.ok(Math.abs(x - 200) < 1e-9, `got ${x}`);
});

test('cleanHeights keeps a slope and survives no data', () => {
  const n = 7, h = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) h.push(100 + 0.5 * x);
  const g = cleanHeights(h, n, { r: 0 });
  assert.deepEqual([...g], h);
  assert.deepEqual([...cleanHeights(new Array(9).fill(null), 3)], new Array(9).fill(0));
});

test('heightAt is bilinear and clamped', () => {
  const g = [0, 10, 20, 30]; // 2 x 2: row 0 (v 0) = 0, 10; row 1 = 20, 30
  assert.equal(heightAt(g, 2, 0, 0), 0);
  assert.equal(heightAt(g, 2, 1, 1), 30);
  assert.equal(heightAt(g, 2, 0.5, 0.5), 15);
  assert.equal(heightAt(g, 2, -1, 2), 20);
});

test('doseRgba: north row first, low doses transparent, hot ones at the AR alpha', () => {
  // 2 x 2 grid, rows 0 = south: south row low (log10 0.1 = -1), north row high (log10 100 = 2); NE masked out.
  const g = { nx: 2, ny: 2, value: Float32Array.from([-1, -1, 2, 2]), mask: Uint8Array.from([1, 1, 1, 0]) };
  const img = doseRgba(g, 0.1, 100, 1);
  assert.equal(img.width, 2);
  assert.equal(img.height, 2);
  const px = (x, y) => [...img.data.slice((y * 2 + x) * 4, (y * 2 + x) * 4 + 4)];
  assert.equal(px(0, 0)[3], Math.round(DOSE_ALPHA_MAX * 255)); // NW: hot
  assert.equal(px(1, 0)[3], 0);                                 // NE: no data
  assert.equal(px(0, 1)[3], 0);                                 // SW: background
  assert.equal(px(1, 1)[3], 0);
});

test('rampStops spans the log range', () => {
  const st = rampStops(DOSE_RAMP, 0.1, 100);
  assert.equal(st.length, DOSE_RAMP.length);
  assert.ok(Math.abs(st[0][0] - 0.1) < 1e-12);
  assert.ok(Math.abs(st.at(-1)[0] - 100) < 1e-9);
  assert.equal(st[0][1], DOSE_RAMP[0][1]);
});

test('cleanHeights maxRise turns a cliff into a ramp and keeps a gentle slope', () => {
  const n = 7;
  // West half at 0 m, east half on a 2 m step (a roof edge or a wall left in the lattice).
  const h = Array.from({ length: n * n }, (_, i) => (i % n >= 4 ? 2 : 0));
  const g = cleanHeights(h, n, { r: 0, above: 10, maxRise: 0.5 });
  for (let y = 0; y < n; y++) for (let x = 1; x < n; x++) assert.ok(g[y * n + x] - g[y * n + x - 1] <= 0.5 + 1e-9);
  assert.equal(g[3 * n + 3], 0);       // the low side is kept
  assert.equal(g[3 * n + 6], 1.5);     // the high side is lowered to 3 steps of 0.5 m
  const slope = Array.from({ length: n * n }, (_, i) => 0.3 * (i % n));
  assert.deepEqual([...cleanHeights(slope, n, { r: 0, above: 10, maxRise: 0.5 })], slope);
});

test('the ground lattice spans the grid plus a quarter of it on each side', () => {
  assert.equal(latticeUv(0, GROUND_N), -0.25);
  assert.equal(latticeUv(GROUND_N - 1, GROUND_N), 1.25);
  assert.equal(latticeUv((GROUND_N - 1) / 2, GROUND_N), 0.5);
  assert.ok(Math.abs(gridSize(corners) - 100) < 1e-9);
  assert.equal(latticeN(corners, 2.5, 25, 61), 61); // 150 m / 2.5 m + 1, capped
  assert.equal(latticeN(corners, 10, 25, 61), 25);  // 16, raised to the minimum
});

test('makeGround: heights on the lattice, null off it; bare keeps a slope the clean-up would flatten', () => {
  const n = 9, flat = makeGround(new Array(n * n).fill(300), corners, n);
  assert.ok(Math.abs(flat.at(rot(50, 25).e, rot(50, 25).n) - 300) < 1e-9);
  assert.ok(Math.abs(flat.uv(1.2, -0.2) - 300) < 1e-9);
  assert.equal(flat.at(rot(-60, 25).e, rot(-60, 25).n), null); // beyond the 25 m margin
  // A 20 % slope east: the opening and the 30 degree cap leave it, bare or not; a 6 m box on it goes unless bare.
  const slope = Array.from({ length: n * n }, (_, k) => 300 + 0.2 * (k % n) * 18.75);
  slope[4 * n + 4] += 6;
  const cleaned = makeGround(slope, corners, n), bare = makeGround(slope, corners, n, true);
  assert.ok(cleaned.heights[4 * n + 4] < slope[4 * n + 4] - 5);
  assert.equal(bare.heights[4 * n + 4], slope[4 * n + 4]);
});

test('lineParts flattens GeoJSON lines and polygon rings', () => {
  const a = [[0, 0], [1, 1]], b = [[2, 2], [3, 3]];
  assert.deepEqual(lineParts({ type: 'LineString', coordinates: a }), [a]);
  assert.deepEqual(lineParts({ type: 'MultiLineString', coordinates: [a, b] }), [a, b]);
  assert.deepEqual(lineParts({ type: 'Polygon', coordinates: [a, b] }), [a, b]);
  assert.deepEqual(lineParts({ type: 'MultiPolygon', coordinates: [[a], [b]] }), [a, b]);
  assert.deepEqual(lineParts({ type: 'Point', coordinates: [0, 0] }), []);
  assert.deepEqual(lineParts(null), []);
});

test('simLegendResults gives the dose layer the AR ramp on a log scale, other layers unchanged', () => {
  const dose = { id: 'dose', kind: 'raster', data: { file: 'd.json' }, legend: { min: 0.1, max: 10, stops: [[0, '#000']] } };
  const iso = { id: 'iso', kind: 'lines', legend: { min: 0.1, max: 10 } };
  const r = simLegendResults({ noData: false, manifest: { title: 'x', layers: [dose, iso] } });
  assert.equal(r.manifest.title, 'x');
  assert.equal(r.manifest.layers[0].legend.scale, 'log');
  assert.deepEqual(r.manifest.layers[0].legend.stops, rampStops(DOSE_RAMP, 0.1, 10));
  assert.equal(r.manifest.layers[1], iso);
  assert.equal(dose.legend.stops.length, 1); // input untouched
});

test('declutter: the lowest label keeps its spot, an overlapping one moves above it, a distant one stays', () => {
  const items = [{ ax: 100, ay: 300, w: 80, h: 30 }, { ax: 110, ay: 310, w: 80, h: 30 }, { ax: 400, ay: 300, w: 80, h: 30 }];
  const ys = declutter(items, 64);
  assert.equal(ys[1], 310);
  assert.equal(ys[0], 310 - 30 - 4);
  assert.equal(ys[2], 300);
  assert.deepEqual(declutter([{ ax: 0, ay: 10, w: 50, h: 30 }], 64), [94]); // beam top above the screen
});

test('startCandidates: south first, facing the hotspot, only where the way is on the lattice', () => {
  const all = startCandidates({ e: 0, n: 0 }, () => 0);
  assert.equal(all.length, 24);
  assert.ok(Math.abs(all[0].e) < 1e-9 && Math.abs(all[0].n + 14) < 1e-9 && all[0].headingDeg === 0);
  assert.equal(all[0].pts.length, 5);
  const north = startCandidates({ e: 0, n: 0 }, (e, n) => (n > -1 ? 0 : null)); // lattice only north of the hotspot
  assert.equal(north.length, 14);
  assert.ok(north.every((k) => k.n > -1e-6 && k.headingDeg >= 90 && k.headingDeg <= 270));
});

test('isClear: nothing more than 1 m over the ground on the way; misses count as clear', () => {
  const pts = [{ e: 0, n: 0 }, { e: 1, n: 0 }];
  assert.ok(isClear(pts, [300.5, null], () => 300));
  assert.ok(!isClear(pts, [300.5, 302], () => 300));
});
