import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alaraRoute, fmtRoute } from '../alara.js';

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

test('200x200 grid runs in < 50 ms', () => {
  const { grid, corners } = makeGrid(200, (i, j) => 0.1 + 20 * Math.exp(-((i - 100) ** 2 + (j - 100) ** 2) / 800));
  const run = () => alaraRoute(grid, corners, { e: 5, n: 5 }, { e: 195, n: 190 }, { goalRadiusM: 2, offLimitsUSvH: 5 });
  run();
  const t0 = performance.now();
  const r = run();
  const ms = performance.now() - t0;
  assert.ok(r.points.length > 1);
  assert.ok(ms < 50, `${ms.toFixed(1)} ms`);
});

test('fmtRoute', () => {
  assert.equal(fmtRoute({ lengthM: 48.2, doseUSv: 0.312, straightDoseUSv: 0.92 }), 'Low-dose route 48 m · ≈0.31 µSv (straight 0.92 µSv)');
});
