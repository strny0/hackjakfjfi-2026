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

import { arrowParts, ARROW } from '../overlay-math.js';

test('arrowParts stacks cone (tip at tipHeight) under the shaft', () => {
  const p = arrowParts(1.0);
  assert.ok(Math.abs(p.coneCenter - (1.0 + ARROW.coneLength / 2)) < 1e-9);
  assert.ok(Math.abs(p.shaftCenter - (1.0 + ARROW.coneLength + ARROW.shaftLength / 2)) < 1e-9);
  assert.ok(Math.abs(p.top - (1.0 + ARROW.coneLength + ARROW.shaftLength)) < 1e-9);
  assert.ok(ARROW.coneRadius > ARROW.shaftRadius);
});

import { crossSegments } from '../overlay-math.js';
import { distanceM } from '../geo.js';

test('crossSegments: two ground segments through the centre, each arm halfLen metres, N-S and E-W', () => {
  const c = { lat: 50.1038882, lon: 14.3889575 };
  const [ns, ew] = crossSegments(c.lat, c.lon, 1.25);
  for (const seg of [ns, ew]) {
    for (const [lon, lat] of seg) assert.ok(Math.abs(distanceM(c, { lat, lon }) - 1.25) < 0.01);
  }
  assert.ok(Math.abs(ns[0][0] - c.lon) < 1e-12 && Math.abs(ew[0][1] - c.lat) < 1e-12);
});

test('ARROW is a compact marker (3-4.5 m tall)', () => {
  const h = ARROW.coneLength + ARROW.shaftLength;
  assert.ok(h >= 3 && h <= 4.5, String(h));
});
