import test from 'node:test';
import assert from 'node:assert/strict';
import { gpsConflict, landmarkFit, simError } from '../ar/xr-fit.js';

const T = { theta: 0, te: 10, tn: 20 }; // uv + (10, 20)

test('landmarkFit: per-landmark residual (cm) and GPS mean residual with median accuracy', () => {
  const landmarks = new Map([['a', { p: [0, 0], q: [10, 20] }], ['b', { p: [1, 1], q: [14, 21] }]]);
  const gps = [{ p: [0, 0], q: [10, 26], acc: 8 }, { p: [0, 0], q: [10, 12], acc: 4 }, { p: [0, 0], q: [10, 20] }];
  const fit = landmarkFit(T, landmarks, gps);
  assert.deepEqual(fit.lmRes, [{ id: 'a', r: 0 }, { id: 'b', r: 3 }]);
  assert.ok(Math.abs(fit.gps.m - (6 + 8 + 0) / 3) < 1e-9);
  assert.equal(fit.gps.n, 3);
  assert.equal(fit.gps.accM, 8); // sorted [4, 8]: index 1
});

test('landmarkFit: no GPS fixes -> gps null; fixes without accuracy -> 5 m', () => {
  assert.equal(landmarkFit(T, new Map(), []).gps, null);
  assert.equal(landmarkFit(T, new Map(), [{ p: [0, 0], q: [10, 20] }]).gps.accM, 5);
});

test('gpsConflict: needs 3 fixes and beyond max(12 m, 3x accuracy)', () => {
  assert.equal(gpsConflict(null), false);
  assert.equal(gpsConflict({ m: 50, accM: 3, n: 2 }), false);
  assert.equal(gpsConflict({ m: 11, accM: 1, n: 5 }), false);
  assert.equal(gpsConflict({ m: 13, accM: 3, n: 5 }), true);
  assert.equal(gpsConflict({ m: 13, accM: 5, n: 5 }), false);
});

test('simError: offset and heading of the shown transform at the user', () => {
  const truth = { theta: 0, te: 0, tn: 0 };
  assert.deepEqual(simError({ theta: 0, te: 3, tn: 4 }, truth, [7, 1.5, -2]), { m: 5, deg: 0 });
  const e = simError({ theta: Math.PI / 2, te: 0, tn: 0 }, truth, [10, 0, 0]); // 90 deg about the origin, user 10 m east
  assert.ok(Math.abs(e.m - Math.SQRT2 * 10) < 1e-9);
  assert.ok(Math.abs(e.deg - 90) < 1e-9);
});
