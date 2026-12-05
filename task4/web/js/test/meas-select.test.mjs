import test from 'node:test';
import assert from 'node:assert/strict';
import { measKeys, nearestWithin } from '../core/meas-select.js';

const meas = (n, v = 1) => Array.from({ length: n }, (_, i) => ({ id: `imp-${i}`, lat: 50.1 + i * 1e-5, lon: 14.4, uSv_h: v * (1 + i) }));

test('meas-select: change keys', () => {
  const a = measKeys(meas(500)), b = measKeys(meas(500).map((m) => ({ ...m })));
  assert.deepEqual(a, b, 'same content, new objects (a live plan update) -> same keys');
  const vals = measKeys(meas(500, 2));
  assert.equal(vals.geo, a.geo, 'only values changed: same geometry key');
  assert.notEqual(vals.val, a.val);
  const moved = meas(500); moved[17].lat += 2e-7;
  assert.notEqual(measKeys(moved).geo, a.geo, '2 cm move');
  const renamed = meas(500); renamed[3].id = 'imp-x';
  assert.notEqual(measKeys(renamed).geo, a.geo);
  assert.notEqual(measKeys(meas(499)).geo, a.geo);
  assert.equal(measKeys([]).geo, '0:2166136261');
});

test('meas-select: nearest k within a radius, nearest first', () => {
  // brute force on a random cloud
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 40 - 20;
  const n = 5000, xy = new Float32Array(2 * n);
  for (let i = 0; i < 2 * n; i++) xy[i] = rnd();
  for (const [x, y, r, k] of [[0, 0, 8, 30], [3, -2, 1.5, 30], [0, 0, 100, 5], [50, 50, 8, 30], [1, 1, 8, 0]]) {
    const brute = [...Array(n).keys()].map((i) => [i, Math.hypot(xy[2 * i] - x, xy[2 * i + 1] - y)])
      .filter(([, d]) => d <= r).sort((p, q) => p[1] - q[1]).slice(0, Math.max(0, k)).map(([i]) => i);
    assert.deepEqual(nearestWithin(xy, n, x, y, r, k), brute, `${x},${y} r ${r} k ${k}`);
  }
  assert.deepEqual(nearestWithin(xy, 0, 0, 0, 8, 30), []);
});
