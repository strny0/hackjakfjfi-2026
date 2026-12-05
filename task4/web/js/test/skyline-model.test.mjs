// skyline-model.js manager with an injected renderer: first run, recompute only after moving > 3 m, failures,
// sparse models rejected, freeze, dispose; fakeProfile shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheGet, cachePut, createSkylineModel, fakeProfile, groundCandidates } from '../ar/skyline-model.js';
import { coverageDeg, emptyProfile } from '../core/skyline-core.js';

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

test('model manager: a partial profile is shown until the full one; a later full profile is not replaced by a partial', async () => {
  const half = fakeProfile(1).map((v, i) => (i < 360 ? v : NaN)); // 180°
  const tiny = fakeProfile(1).map((v, i) => (i < 100 ? v : NaN)); // 50°: too little to show
  let finish;
  const seen = [];
  const m = createSkylineModel({
    render: (pos, { onPartial }) => { onPartial(tiny); onPartial(half); return new Promise((r) => { finish = r; }); },
    onChange: (s) => seen.push([s.status, s.partial]),
  });
  m.update(at(0, 0));
  assert.equal(m.state.status, 'ready');
  assert.equal(m.state.partial, true);
  assert.equal(m.state.coverageDeg, 180);
  assert.equal(m.state.pending, true);
  finish(fakeProfile(1));
  await tick();
  assert.equal(m.state.partial, false);
  assert.equal(m.state.coverageDeg, 360);
  assert.ok(!seen.some(([, p], i) => i > 0 && p && seen[i - 1][1] === false && seen[i - 1][0] === 'ready'));
});

test('profile cache: hit within 3 m with the same eye height, miss further away, expired or other eye height', () => {
  const store = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  try {
    const p = fakeProfile(5);
    p[7] = NaN;
    const here = { lat: 50.1, lon: 14.39 };
    cachePut(here, 1.6, p, 1000);
    const near = cacheGet({ lat: 50.1 + 2 / 111320, lon: 14.39 }, 1.6, 2000);
    assert.ok(near);
    assert.ok(Number.isNaN(near[7]));
    assert.ok(Math.abs(near[0] - p[0]) <= 0.05);
    assert.equal(near.stats.cached, true);
    assert.equal(cacheGet({ lat: 50.1 + 5 / 111320, lon: 14.39 }, 1.6, 2000), null);
    assert.equal(cacheGet(here, 1.7, 2000), null);
    assert.equal(cacheGet(here, 1.6, 1000 + 25 * 3600e3), null);
    // the manager uses it (cache on) and fills it after a render
    cachePut(here, 1.6, p);
    const calls = [];
    const m = createSkylineModel({ render: async (pos) => { calls.push(pos); return fakeProfile(1); }, cache: true, eyeHeightM: 1.6 });
    m.update({ ...here, e: 0, n: 0 });
    assert.equal(calls.length, 0);
    assert.equal(m.state.status, 'ready');
    assert.equal(m.state.cached, true);
  } finally {
    globalThis.localStorage = prev;
  }
});

test('profile cache: off with a Google key (Map Tiles terms), stale entries dropped; on for other sources', async () => {
  const store = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  try {
    const here = { lat: 50.1, lon: 14.39 };
    cachePut(here, 1.6, fakeProfile(5));
    // the injected renderer stands in for Cesium; cache left to its default
    const g = createSkylineModel({ googleKey: 'k', render: async () => fakeProfile(1), cache: undefined, eyeHeightM: 1.6 });
    assert.equal(cacheGet(here, 1.6), null);   // an older build's (possibly Google) profiles are gone
    g.update({ ...here, e: 0, n: 0 });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(g.state.status, 'ready');
    assert.equal(g.state.cached, false);
    assert.equal(cacheGet(here, 1.6), null);   // and the new one is not stored
    const ion = createSkylineModel({ ionToken: 't', render: async () => fakeProfile(1), cache: true, eyeHeightM: 1.6 });
    ion.update({ ...here, e: 0, n: 0 });
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(cacheGet(here, 1.6));            // other sources keep the cache
  } finally {
    globalThis.localStorage = prev;
  }
});
