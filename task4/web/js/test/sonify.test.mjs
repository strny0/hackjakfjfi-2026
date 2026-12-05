import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_CLICKS_PER_S, clickRate, nextIntervals } from '../ar/sonify.js';

function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

test('clickRate: proportional to dose, background about 1/s', () => {
  assert.equal(clickRate(0.16), 1);
  assert.ok(Math.abs(clickRate(0.8) - 5) < 1e-9);
  assert.ok(clickRate(1.6) > clickRate(0.16));
});
test('clickRate: capped, zero for null / NaN / non-positive', () => {
  assert.equal(clickRate(1e6), MAX_CLICKS_PER_S);
  for (const v of [null, undefined, NaN, 0, -1, 'x']) assert.equal(clickRate(v), 0);
});
test('nextIntervals: mean interval about 1/rate, sum within horizon', () => {
  const rng = mulberry32(42);
  for (const rate of [1, 5, 40]) {
    const iv = nextIntervals(rate, 20000 / rate, rng);
    const mean = iv.reduce((a, b) => a + b, 0) / iv.length;
    assert.ok(iv.length > 15000);
    assert.ok(Math.abs(mean * rate - 1) < 0.03, `rate ${rate}: mean ${mean}`);
    assert.ok(iv.reduce((a, b) => a + b, 0) <= 20000 / rate);
  }
});
test('nextIntervals: rate 0 / NaN / empty horizon give nothing', () => {
  assert.deepEqual(nextIntervals(0, 10), []);
  assert.deepEqual(nextIntervals(NaN, 10), []);
  assert.deepEqual(nextIntervals(5, 0), []);
});
