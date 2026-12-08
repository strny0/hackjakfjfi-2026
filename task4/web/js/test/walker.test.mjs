import test from 'node:test';
import assert from 'node:assert/strict';
import { stepWalk, makeGpsSimulator, WALK_MPS } from '../core/walker.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);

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



test('makeGpsSimulator: noise off returns the exact pose', () => {
  const p = makeGpsSimulator().fusePose({ lat: 50, lon: 14, headingDeg: 10 }, 0, false);
  assert.equal(p.lat, 50); assert.equal(p.accuracyM, 0);
});
