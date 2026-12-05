import test from 'node:test';
import assert from 'node:assert/strict';
import { createFramePerf } from '../core/perf.js';

test('perf: sections, percentiles, dropped frames and the periodic summary', () => {
  let clock = 0;
  const out = [];
  const p = createFramePerf({ windowMs: 1000, now: () => clock, onSummary: (s) => out.push(s) });
  let t = 0;
  for (let i = 0; i < 60; i++) {
    t += i === 30 ? 50 : 16; // one long gap
    clock = t;
    p.begin(t);
    clock += 2; p.lap('a');
    clock += i % 10 === 0 ? 20 : 1; p.lap('b');
    p.end();
  }
  assert.equal(out.length, 0, 'no summary before the window ends');
  const s = p.summary(clock);
  assert.equal(s.n, 60);
  assert.equal(s.intMs.p50, 16);
  assert.equal(s.droppedPct, 2); // 1 of 59 intervals
  assert.equal(s.cpuMs.p50, 3);
  assert.equal(s.cpuMs.max, 22);
  assert.equal(s.longPct, 10); // 6 of 60 over 16.7 ms
  assert.equal(s.sec.a.mean, 2);
  assert.equal(s.sec.b.p95, 20);
  // Crossing the window emits a summary and starts a new one.
  t += 16; clock = t + 1000; p.begin(t); p.end();
  assert.equal(out.length, 1);
  assert.equal(out[0].n, 61);
  assert.equal(p.summary(clock).n, 0);
});

test('perf: disabled does nothing', () => {
  const p = createFramePerf({ now: () => 5 });
  p.enabled = false;
  p.begin(1); p.lap('x'); p.end();
  assert.equal(p.summary().n, 0);
});
