import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alaraRoute, bufferSegments } from '../core/alara.js';

// ar/alara-worker.js run in-process: a fake worker global catches its replies. The answers must equal the direct calls
// (overlay.js draws whichever it gets, worker or inline fallback).
const sent = [];
globalThis.self = { postMessage: (m) => sent.push(m) };
await import('../ar/alara-worker.js');
const ask = (data) => { sent.length = 0; globalThis.self.onmessage({ data }); return sent[0]; };

const n = 80, value = new Float32Array(n * n), mask = new Float32Array(n * n).fill(1);
for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) value[j * n + i] = Math.log10(Math.hypot(i - 40, j - 40) < 12 ? 50 : 0.1);
const grid = { nx: n, ny: n, value, mask }, corners = [[0, 0], [n, 0], [n, n], [0, n]];
const rings = [[[30, 30], [50, 30], [50, 50], [30, 50]]];
ask({ op: 'init', grid, corners, rings });

test('alara-worker: route reply equals alaraRoute', () => {
  const start = { e: 5, n: 40 }, goal = { e: 75, n: 40 }, opts = { goalRadiusM: 1, offLimitsUSvH: 10, speedMps: 1, bufferM: 2 };
  const m = ask({ id: 7, op: 'route', start, goal, opts });
  assert.equal(m.id, 7);
  assert.deepEqual(m.r, alaraRoute(grid, corners, start, goal, opts));
});

test('alara-worker: buffer reply equals bufferSegments (as a Float64Array)', () => {
  const m = ask({ id: 8, op: 'buffer', rM: 3 });
  assert.equal(m.id, 8);
  assert.ok(m.r instanceof Float64Array && m.r.length > 0);
  assert.deepEqual([...m.r], bufferSegments(rings, 3));
});

test('alara-worker: a throwing call replies {id, error}', () => {
  const m = ask({ id: 9, op: 'route', start: { e: 1, n: 1 }, goal: { e: 2, n: 2 }, opts: null });
  assert.equal(m.id, 9);
  assert.equal(typeof m.error, 'string');
});
