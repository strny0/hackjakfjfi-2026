import test from 'node:test';
import assert from 'node:assert/strict';
import { bounceHeight } from '../overlay-math.js';

test('bounceHeight touches the base and peaks at base + amp half a period later', () => {
  const o = { base: 2.5, amp: 1.0, period: 1.2 };
  assert.ok(Math.abs(bounceHeight(0, o) - 2.5) < 1e-9);
  assert.ok(Math.abs(bounceHeight(0.6, o) - 3.5) < 1e-9);
  assert.ok(Math.abs(bounceHeight(1.2, o) - 2.5) < 1e-9);
});

test('bounceHeight never goes below the base (the arrow never sinks into the ground)', () => {
  for (let t = 0; t < 5; t += 0.037) assert.ok(bounceHeight(t) >= bounceHeight(0) - 1e-12);
});
