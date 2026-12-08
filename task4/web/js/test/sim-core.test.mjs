import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanHeights, doseRgba, gridPoint, gridUv, heightAt, rampStops } from '../sim/sim-core.js';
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
