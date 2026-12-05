import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alaraRoute, bufferSegments, dilateMask, fmtRoute, isoSegments, maskDistance, segmentPolylines } from '../core/alara.js';

// n x n grid, 1 m cells, SW corner at ENU (0, 0); h(i, j) = uSv/h of the cell.
function makeGrid(n, h) {
  const value = new Float32Array(n * n), mask = new Float32Array(n * n).fill(1);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) value[j * n + i] = Math.log10(h(i, j));
  return { grid: { nx: n, ny: n, value, mask }, corners: [[0, 0], [n, 0], [n, n], [0, n]] };
}

test('flat grid: route is ~ the straight line', () => {
  const { grid, corners } = makeGrid(60, () => 0.1);
  const r = alaraRoute(grid, corners, { e: 5, n: 5 }, { e: 50, n: 40 }, { goalRadiusM: 1 });
  const straight = Math.hypot(45, 35) - 1;
  assert.ok(Math.abs(r.lengthM - straight) / straight < 0.05, `${r.lengthM} vs ${straight}`);
  assert.ok(r.points.length <= 6);
  assert.ok(Math.abs(r.doseUSv - r.straightDoseUSv) / r.straightDoseUSv < 0.06);
});

test('hot blob between start and goal: detour with less dose', () => {
  const { grid, corners } = makeGrid(80, (i, j) => (Math.hypot(i - 40, j - 40) < 12 ? 50 : 0.1));
  const r = alaraRoute(grid, corners, { e: 5, n: 40 }, { e: 75, n: 40 }, { goalRadiusM: 1 });
  assert.ok(r.doseUSv < r.straightDoseUSv * 0.5, `${r.doseUSv} vs ${r.straightDoseUSv}`);
  assert.ok(r.lengthM > 70);
});

test('off-limits ring: route stays out of the zone except at the goal', () => {
  const lvl = 10;
  // hot ring (radius 20..24) around the goal pit at the centre, closed except a gap on the west side
  const { grid, corners } = makeGrid(100, (i, j) => {
    const r = Math.hypot(i + 0.5 - 50, j + 0.5 - 50);
    return r >= 20 && r < 24 && !(i < 50 && Math.abs(j - 50) < 4) ? 20 : r < 3 ? 30 : 0.1;
  });
  const goal = { e: 50, n: 50 };
  const r = alaraRoute(grid, corners, { e: 90, n: 50 }, goal, { goalRadiusM: 3, offLimitsUSvH: lvl });
  assert.ok(r, 'route found');
  for (let k = 0; k + 1 < r.points.length; k++) {
    const a = r.points[k], b = r.points[k + 1];
    for (let t = 0; t <= 1; t += 0.01) {
      const e = a.e + (b.e - a.e) * t, n = a.n + (b.n - a.n) * t;
      const near = Math.hypot(e - goal.e, n - goal.n) <= 3 + 2;
      // grazing a cell corner is fine: some cell within 5 cm of the point must be below the zone level
      const hot = [[-0.05, -0.05], [0.05, -0.05], [-0.05, 0.05], [0.05, 0.05]].every(([de, dn]) =>
        10 ** grid.value[Math.min(99, Math.max(0, Math.floor(n + dn))) * 100 + Math.min(99, Math.max(0, Math.floor(e + de)))] >= lvl);
      assert.ok(!hot || near, `point ${e.toFixed(1)},${n.toFixed(1)} in zone`);
    }
  }
  assert.ok(Math.hypot(r.points.at(-1).e - 50, r.points.at(-1).n - 50) <= 3.01);
});

test('start outside the grid works and starts with the straight segment', () => {
  const { grid, corners } = makeGrid(50, () => 0.1);
  const r = alaraRoute(grid, corners, { e: -20, n: 25 }, { e: 40, n: 25 }, { goalRadiusM: 1 });
  assert.deepEqual(r.points[0], { e: -20, n: 25 });
  assert.ok(Math.abs(r.lengthM - 59) < 3);
  assert.ok(Number.isFinite(r.doseUSv) && r.doseUSv > 0);
});

// Typically ~15-25 ms; best of 3 under a loose bound so CPU load from parallel work does not fail it, while an
// accidental complexity blow-up (O(N log N) -> O(N^2) etc.) still does.
test('200x200 grid runs in < 150 ms (best of 3)', () => {
  const { grid, corners } = makeGrid(200, (i, j) => 0.1 + 20 * Math.exp(-((i - 100) ** 2 + (j - 100) ** 2) / 800));
  const run = () => alaraRoute(grid, corners, { e: 5, n: 5 }, { e: 195, n: 190 }, { goalRadiusM: 2, offLimitsUSvH: 5 });
  run(); // warm-up (JIT)
  let best = Infinity, r = null;
  for (let k = 0; k < 3; k++) {
    const t0 = performance.now();
    r = run();
    best = Math.min(best, performance.now() - t0);
  }
  assert.ok(r.points.length > 1);
  assert.ok(best < 150, `best ${best.toFixed(1)} ms`);
});

test('fmtRoute', () => {
  assert.equal(fmtRoute({ lengthM: 48.2, doseUSv: 0.312, straightDoseUSv: 0.92 }), 'Low-dose route 48 m · ≈0.31 µSv (straight 0.92 µSv)');
});

test('flat grid: never worse than the straight line (falls back to it)', () => {
  const { grid, corners } = makeGrid(60, () => 0.1);
  const r = alaraRoute(grid, corners, { e: 5.3, n: 7.9 }, { e: 51.2, n: 33.4 }, { goalRadiusM: 1 });
  assert.ok(r.doseUSv <= r.straightDoseUSv);
  assert.equal(r.zoneM, 0);
});

test('goal enclosed by the zone: route crosses it, zoneM > 0 and the text warns', () => {
  const { grid, corners } = makeGrid(100, (i, j) => (Math.hypot(i + 0.5 - 50, j + 0.5 - 50) < 15 ? 20 : 0.1));
  const r = alaraRoute(grid, corners, { e: 90, n: 50 }, { e: 50, n: 50 }, { goalRadiusM: 2, offLimitsUSvH: 10 });
  assert.ok(r.zoneM > 5 && r.zoneM < 14, `zoneM ${r.zoneM}`); // shortest way in: ~15 m minus the pit surroundings
  assert.match(fmtRoute(r), /crosses the off-limits zone for \d+ m/);
  assert.doesNotMatch(fmtRoute({ ...r, zoneM: 0 }), /crosses/);
});

test('one-cell margin: the route keeps a cell away from the zone where there is room', () => {
  // zone wall x in [40, 44), n in [0, 70); start and goal on either side, so the route goes round its north end
  const { grid, corners } = makeGrid(100, (i, j) => (i >= 40 && i < 44 && j < 70 ? 20 : 0.1));
  const r = alaraRoute(grid, corners, { e: 20, n: 20 }, { e: 70, n: 20 }, { goalRadiusM: 1, offLimitsUSvH: 10 });
  assert.equal(r.zoneM, 0);
  for (let k = 0; k + 1 < r.points.length; k++) {
    const a = r.points[k], b = r.points[k + 1];
    for (let t = 0; t <= 1; t += 0.01) {
      const e = a.e + (b.e - a.e) * t, n = a.n + (b.n - a.n) * t;
      const dx = Math.max(39.05 - e, 0, e - 44.95), dy = Math.max(n - 70.95, 0); // outside the wall grown by 1 m (corner grazing ok)
      assert.ok(dx > 0 || dy > 0, `point ${e.toFixed(1)},${n.toFixed(1)} hugs the zone`);
    }
  }
});

test('maskDistance / dilateMask: exact disc around one cell, anisotropic cells, empty mask', () => {
  const n = 21, mask = new Uint8Array(n * n);
  mask[10 * n + 10] = 1;
  const d = maskDistance(mask, n, n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) assert.ok(Math.abs(d[j * n + i] - Math.hypot(i - 10, j - 10)) < 1e-9);
  const dil = dilateMask(mask, n, n, 5);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) assert.equal(dil[j * n + i], Math.hypot(i - 10, j - 10) <= 5 ? 1 : 0, `${i},${j}`);
  const d2 = maskDistance(mask, n, n, 2, 0.5); // 2 m wide, 0.5 m tall cells
  assert.ok(Math.abs(d2[13 * n + 12] - Math.hypot(4, 1.5)) < 1e-9);
  assert.ok(maskDistance(new Uint8Array(9), 3, 3).every((v) => v === Infinity));
  // brute force on a random mask
  const m = 17, rnd = new Uint8Array(m * m).map((_, c) => ((c * 7919) % 31 === 0 ? 1 : 0));
  const dr = maskDistance(rnd, m, m, 1.5, 1);
  for (let c = 0; c < m * m; c++) {
    let best = Infinity;
    for (let q = 0; q < m * m; q++) if (rnd[q]) best = Math.min(best, Math.hypot(1.5 * ((c % m) - (q % m)), Math.floor(c / m) - Math.floor(q / m)));
    assert.ok(Math.abs(dr[c] - best) < 1e-9, `cell ${c}: ${dr[c]} vs ${best}`);
  }
});

test('isoSegments: circle contour of a radial field', () => {
  const n = 41, f = new Float64Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) f[j * n + i] = Math.hypot(i - 20, j - 20);
  const s = isoSegments(f, n, n, 10);
  let len = 0;
  for (let k = 0; k < s.length; k += 4) {
    len += Math.hypot(s[k + 2] - s[k], s[k + 3] - s[k + 1]);
    for (const o of [0, 2]) assert.ok(Math.abs(Math.hypot(s[k + o] - 20, s[k + o + 1] - 20) - 10) < 0.05);
  }
  assert.ok(Math.abs(len - 2 * Math.PI * 10) < 0.5, `length ${len}`);
  assert.deepEqual(isoSegments(new Float64Array(9), 3, 3, 1), []);
});

test('bufferSegments: offset curve r metres outside a square zone', () => {
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]], r = 3;
  const s = bufferSegments([sq], r);
  const toSq = (x, y) => Math.hypot(Math.max(0 - x, 0, x - 10), Math.max(0 - y, 0, y - 10));
  let len = 0;
  for (let k = 0; k < s.length; k += 4) {
    len += Math.hypot(s[k + 2] - s[k], s[k + 3] - s[k + 1]);
    for (const o of [0, 2]) assert.ok(Math.abs(toSq(s[k + o], s[k + o + 1]) - r) < 0.05, `${s[k + o]},${s[k + o + 1]}`);
  }
  assert.ok(Math.abs(len - (40 + 2 * Math.PI * r)) < 0.5, `length ${len}`);
  for (let k = 4; k < s.length; k += 4) assert.ok(s[k] === s[k - 2] && s[k + 1] === s[k - 1], 'one chained closed curve');
  assert.ok(s[0] === s.at(-2) && s[1] === s.at(-1), 'closed');
  assert.deepEqual(bufferSegments([sq], 0), []);
  assert.deepEqual(bufferSegments([], 3), []);
});

test('bufferM: the route keeps the position uncertainty away from the zone', () => {
  const { grid, corners } = makeGrid(100, (i, j) => (i >= 40 && i < 44 && j < 70 ? 20 : 0.1));
  const r = alaraRoute(grid, corners, { e: 20, n: 20 }, { e: 70, n: 20 }, { goalRadiusM: 1, offLimitsUSvH: 10, bufferM: 5 });
  assert.equal(r.zoneM, 0);
  let closest = Infinity;
  for (let k = 0; k + 1 < r.points.length; k++) {
    const a = r.points[k], b = r.points[k + 1];
    for (let t = 0; t <= 1; t += 0.01) {
      const e = a.e + (b.e - a.e) * t, n = a.n + (b.n - a.n) * t;
      closest = Math.min(closest, Math.hypot(Math.max(40 - e, 0, e - 44), Math.max(n - 70, 0)));
    }
  }
  assert.ok(closest >= 4.9, `closest ${closest.toFixed(2)} m`);
  const r0 = alaraRoute(grid, corners, { e: 20, n: 20 }, { e: 70, n: 20 }, { goalRadiusM: 1, offLimitsUSvH: 10 });
  assert.ok(r.lengthM > r0.lengthM, `${r.lengthM} vs ${r0.lengthM}`);
});

test('segmentPolylines: chained segments -> polylines, split at gaps', () => {
  assert.deepEqual(segmentPolylines([]), []);
  assert.deepEqual(segmentPolylines([0, 0, 1, 0, 1, 0, 1, 1, 5, 5, 6, 5]), [[0, 0, 1, 0, 1, 1], [5, 5, 6, 5]]);
  // Two separate zones -> two closed rings around them (the minimap draws one polyline per ring).
  const sq = (x0, y0) => [[x0, y0], [x0 + 4, y0], [x0 + 4, y0 + 4], [x0, y0 + 4]];
  const lines = segmentPolylines(bufferSegments([sq(0, 0), sq(30, 0)], 2));
  assert.equal(lines.length, 2);
  for (const l of lines) {
    assert.ok(Math.hypot(l[0] - l[l.length - 2], l[1] - l[l.length - 1]) < 1e-6, 'closed');
    let len = 0;
    for (let k = 2; k < l.length; k += 2) len += Math.hypot(l[k] - l[k - 2], l[k + 1] - l[k - 1]);
    assert.ok(Math.abs(len - (16 + 2 * Math.PI * 2)) < 0.6, `ring length ${len}`);
  }
});
