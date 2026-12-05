import test from 'node:test';
import assert from 'node:assert/strict';
import { stepWalk, routeProject, clampToCorridor, makeGpsSimulator, WALK_MPS } from '../ar/walker.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);
// L-shaped route: 10 m north (ground 0 -> 1 m), then 10 m east (ground 1 -> 1 m).
const route = [[0, 0, 0], [0, 10, 1], [10, 10, 1]];

test('stepWalk: W walks along the heading, D strafes right', () => {
  const s = { e: 0, n: 0, headingDeg: 90, pitchDeg: 0 };
  stepWalk(s, new Set(['KeyW']), 1);
  near(s.e, WALK_MPS, 1e-9, 'e'); near(s.n, 0, 1e-9, 'n');
  stepWalk(s, new Set(['KeyD']), 1); // heading east: right = south
  near(s.n, -WALK_MPS, 1e-9, 'n');
});

test('stepWalk: touch stick walks analogue, runs at the rim, keys win', () => {
  const s = { e: 0, n: 0, headingDeg: 0, pitchDeg: 0 };
  stepWalk(s, new Set(), 1, { x: 0, y: 0.05 });            // dead zone
  near(s.n, 0, 1e-9, 'dead zone');
  stepWalk(s, new Set(), 1, { x: 0, y: 1 });               // rim: run
  near(s.n, WALK_MPS * 3, 1e-9, 'run');
  stepWalk(s, new Set(), 1, { x: 0.5, y: 0 });             // half right: slower strafe east
  assert.ok(s.e > 0 && s.e < WALK_MPS, `strafe ${s.e}`);
  const e0 = s.e;
  stepWalk(s, new Set(['KeyS']), 1, { x: 0, y: 1 });       // a key overrides the stick
  near(s.n, WALK_MPS * 2, 1e-9, 'key wins'); near(s.e, e0, 1e-9);
});

test('stepWalk: arrows turn and pitch within limits', () => {
  const s = { e: 0, n: 0, headingDeg: 350, pitchDeg: 59 };
  stepWalk(s, new Set(['ArrowRight', 'ArrowUp']), 0.5);
  near(s.headingDeg, 25, 1e-9, 'heading wraps');
  assert.equal(s.pitchDeg, 60);
});

test('routeProject interpolates the ground along the polyline', () => {
  const p = routeProject(route, 2, 5);
  near(p.x, 0, 1e-9); near(p.y, 5, 1e-9); near(p.z, 0.5, 1e-9); near(p.dist, 2, 1e-9);
  const q = routeProject(route, 5, 13);
  near(q.x, 5, 1e-9); near(q.y, 10, 1e-9); near(q.z, 1, 1e-9); near(q.dist, 3, 1e-9);
});

test('clampToCorridor keeps points inside and pulls outside points back', () => {
  assert.deepEqual(clampToCorridor(route, 2, 5, 3), { x: 2, y: 5, z: 0.5 });
  const c = clampToCorridor(route, -8, 5, 3);
  near(c.x, -3, 1e-9); near(c.y, 5, 1e-9);
  const end = clampToCorridor(route, 0, -10, 3); // beyond the start: round cap
  near(end.x, 0, 1e-9); near(end.y, -3, 1e-9); near(end.z, 0, 1e-9);
  assert.deepEqual(clampToCorridor(route, -30, 5, Infinity), { x: -30, y: 5, z: 0.5 }); // free walk
});

test('makeGpsSimulator: noise off returns the exact pose', () => {
  const p = makeGpsSimulator().fusePose({ lat: 50, lon: 14, headingDeg: 10 }, 0, false);
  assert.equal(p.lat, 50); assert.equal(p.accuracyM, 0);
});
