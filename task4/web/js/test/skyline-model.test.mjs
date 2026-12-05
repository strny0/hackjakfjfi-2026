// skyline-model.js manager with an injected renderer: first run, recompute only after moving > 3 m, failures,
// sparse models rejected, freeze, dispose; fakeProfile shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSkylineModel, fakeProfile, groundCandidates } from '../skyline-model.js';
import { coverageDeg, emptyProfile } from '../skyline-core.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
const at = (e, n) => ({ lat: 50, lon: 14, e, n });

test('fakeProfile: deterministic, full coverage, city-like heights', () => {
  const a = fakeProfile(3), b = fakeProfile(3), c = fakeProfile(4);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.equal(coverageDeg(a), 360);
  for (const v of a) assert.ok(v >= 2 && v <= 25);
});

test('model manager: renders once, recomputes only after moving > 3 m (and not too often)', async () => {
  const calls = [], progress = [];
  const m = createSkylineModel({
    render: async (pos, { onProgress }) => { calls.push(pos); onProgress(0.5, 'half'); return fakeProfile(1); },
    onChange: (s) => progress.push(s.status),
  });
  assert.equal(m.state.status, 'idle');
  m.update(null);
  m.update({ lat: NaN, lon: 14, e: 0, n: 0 });
  assert.equal(calls.length, 0);
  m.update(at(0, 0));
  m.update(at(0, 0)); // pending: no second run
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(m.state.status, 'ready');
  assert.equal(m.state.coverageDeg, 360);
  assert.ok(progress.includes('loading'));
  m.update(at(2, 2)); // 2.8 m
  await tick();
  assert.equal(calls.length, 1);
  m.update(at(5, 0)); // moved, but within the 15 s minimum interval
  await tick();
  assert.equal(calls.length, 1);
  m.recompute(at(5, 0));
  await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(m.state.at, { e: 5, n: 0 });
});

test('model manager: failure and sparse model -> failed; a previous profile is kept', async () => {
  const bad = createSkylineModel({ render: async () => { throw new Error('no 3D tiles'); } });
  bad.update(at(0, 0));
  await tick();
  assert.equal(bad.state.status, 'failed');
  assert.match(bad.state.error, /no 3D tiles/);

  const sparse = emptyProfile();
  for (let i = 0; i < 100; i++) sparse[i] = 5; // 50 deg
  const sp = createSkylineModel({ render: async () => sparse });
  sp.update(at(0, 0));
  await tick();
  assert.equal(sp.state.status, 'failed');
  assert.match(sp.state.error, /too sparse/);

  let fail = false;
  const keep = createSkylineModel({ render: async () => { if (fail) throw new Error('x'); return fakeProfile(2); } });
  keep.update(at(0, 0));
  await tick();
  fail = true;
  keep.recompute(at(10, 0));
  await tick();
  assert.equal(keep.state.status, 'ready');
  assert.deepEqual(keep.state.profile, fakeProfile(2));
});

test('model manager: frozen ignores updates; dispose drops a pending result', async () => {
  let resolve;
  const m = createSkylineModel({ render: () => new Promise((r) => { resolve = r; }) });
  m.freeze(true);
  m.update(at(0, 0));
  assert.equal(resolve, undefined);
  m.freeze(false);
  m.update(at(0, 0));
  m.dispose();
  resolve(fakeProfile(1));
  await tick();
  assert.equal(m.state.profile, null);
});

test('groundCandidates: median first, then higher distinct samples, at most 3', () => {
  // field site: rough mesh within 3 m; the lowest sample (256.9) put the eye under the surface
  assert.deepEqual(groundCandidates([266.6, 270.5, 256.9, 268.5, 274.1]), [268.5, 270.5, 274.1]);
  assert.deepEqual(groundCandidates([283.6, 283.6, 283.6, 283.6, 283.6]), [283.6]);
  assert.deepEqual(groundCandidates([10, 10.5, 11, 30, NaN]), [10.5, 30]);
  assert.deepEqual(groundCandidates([]), []);
  assert.deepEqual(groundCandidates([5]), [5]);
});
