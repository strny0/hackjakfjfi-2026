import test from 'node:test';
import assert from 'node:assert/strict';
import { Calibrator, DEFAULTS } from '../core/calib.js';
import { synthWalk } from '../core/synth-walk.js';
import { replayLog } from '../core/replay.js';
import { gunzipSync } from 'node:zlib';
import { Recorder, encodeBody, initLogToken, listPendingLogs, uploadPendingLogs } from '../share/recorder.js';

const truthT = { theta: 0.9, te: 12, tn: -7 };
const L_PATH = [[10, 5], [40, 5], [40, 35]]; // 60 m L
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const run = (o) => replayLog(synthWalk({ truthT, ...o }), Calibrator);
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const walkOpts = (seed, extra = {}) => ({
  seed, path: L_PATH, gps: { sigmaM: 3, tauS: 20 }, compass: { biasDeg: 15, sigmaDeg: 5 }, ...extra,
});
const report = (name, o) => console.log(`[metrics] ${name}: ${JSON.stringify(o)}`);

test('compass only (standing still, GPS fixes only): heading error ~ compass bias, quality rough', () => {
  const rs = SEEDS.map((s) => run({ seed: s, path: [[10, 5]], durationS: 30, gps: { sigmaM: 3, tauS: 20 }, compass: { biasDeg: 15, sigmaDeg: 3 } }));
  report('compass-only', { head: rs.map((r) => +r.headingErrDeg.toFixed(1)), q: rs.map((r) => r.final.quality), src: rs[0].final.source });
  assert.ok(Math.abs(median(rs.map((r) => r.headingErrDeg)) - 15) < 3, 'heading error ~ bias');
  assert.ok(rs.every((r) => r.final.quality === 'rough'));
});

test('no GPS at all: calibrator has no estimate (needs one fix for translation)', () => {
  const r = run({ seed: 1, path: [[10, 5]], durationS: 30, gps: null, compass: { biasDeg: 15, sigmaDeg: 3 } });
  assert.equal(r.final, null);
});

// Spec target (< 2 m) is below the information limit: over these 10 seeds the plain mean GPS error of
// the 60 m walk (sigma 3 m, tau 20 s, ~55 fixes) is 4.6 m median (0.7-6.5 m), and the calibrator's
// final error at the user is 4.7 m median (1.7-6.1 m), heading 4.0 deg (measured 2026-12-05).
// Kept as todo so it stays visible.
test('60 m L walk, GPS 3 m tau 20 s, bias 15 deg: median < 2 m and < 5 deg [spec target]', { todo: 'below the information limit with tau=20 s; use landmarks' }, () => {
  const rs = SEEDS.map((s) => run(walkOpts(s)));
  const pos = median(rs.map((r) => r.errUserM)), head = median(rs.map((r) => r.headingErrDeg));
  report('L-walk', { pos, head, allPos: rs.map((r) => +r.errUserM.toFixed(2)), allHead: rs.map((r) => +r.headingErrDeg.toFixed(1)),
    good: median(rs.map((r) => r.timeToGoodS ?? 999)) });
  assert.ok(pos < 2, `median position error ${pos}`);
  assert.ok(head < 5, `median heading error ${head}`);
});

test('60 m L walk regression guard: median < 5 m and < 5 deg', () => {
  const rs = SEEDS.map((s) => run(walkOpts(s)));
  assert.ok(median(rs.map((r) => r.errUserM)) < 5);
  assert.ok(median(rs.map((r) => r.headingErrDeg)) < 5);
});

test('60 m L walk: reported sigmaPosM is not far below the actual error (calibrated uncertainty)', () => {
  const rs = SEEDS.map((s) => run(walkOpts(s)));
  const rep = median(rs.map((r) => r.final.sigmaPosM)), act = median(rs.map((r) => r.errUserM));
  report('sigmaPos', { reported: rep, actual: act });
  assert.ok(rep > 0.6 * act, `reported ${rep} vs actual ${act}`);
});

test('180 m loop walk, GPS 3 m tau 20 s: < 4 m and < 3 deg (median)', () => {
  const path = [[10, 5], [70, 5], [70, 65], [10, 65]];
  const rs = SEEDS.map((s) => run(walkOpts(s, { path })));
  const pos = median(rs.map((r) => r.errUserM)), head = median(rs.map((r) => r.headingErrDeg));
  report('loop180', { pos, head });
  assert.ok(pos < 4, `pos ${pos}`);
  assert.ok(head < 3, `head ${head}`);
});

test('+ 2 landmarks >= 5 m apart: < 0.5 m and < 1.5 deg, locked', () => {
  const lms = [{ e: 25, n: 5, atS: 20 }, { e: 40, n: 20, atS: 40 }];
  const rs = SEEDS.map((s) => run(walkOpts(s, { landmarks: lms })));
  const pos = median(rs.map((r) => r.errUserM)), head = median(rs.map((r) => r.headingErrDeg));
  report('landmarks', { pos, head, allPos: rs.map((r) => +r.errUserM.toFixed(2)), allHead: rs.map((r) => +r.headingErrDeg.toFixed(2)) });
  assert.ok(rs.every((r) => r.final.locked), 'locked');
  assert.ok(pos < 0.5, `median position error ${pos}`);
  assert.ok(head < 1.5, `median heading error ${head}`);
});

test('compass bias 40 deg, 60 m walk: compassIgnored [spec target]', () => {
  const rs = SEEDS.map((s) => run(walkOpts(s, { compass: { biasDeg: 40, sigmaDeg: 5 }, gps: { sigmaM: 2, tauS: 20 } })));
  const ign = rs.filter((r) => r.final.compassIgnored).length;
  const head = median(rs.map((r) => r.headingErrDeg));
  report('bias40', { ignoredOf10: ign, head, allHead: rs.map((r) => +r.headingErrDeg.toFixed(1)) });
  assert.ok(ign >= 8, `compassIgnored in ${ign}/10`);
  assert.ok(head < 15, `median heading error ${head}`);
});

test('compass bias 40 deg, 180 m loop: compassIgnored becomes true and the walk dominates', () => {
  const path = [[10, 5], [70, 5], [70, 65], [10, 65]];
  const rs = SEEDS.map((s) => run(walkOpts(s, { path, compass: { biasDeg: 40, sigmaDeg: 5 } })));
  const ign = rs.filter((r) => r.final.compassIgnored).length;
  const head = median(rs.map((r) => r.headingErrDeg));
  report('bias40-loop', { ignoredOf10: ign, head });
  assert.ok(ign >= 8, `compassIgnored in ${ign}/10`);
  assert.ok(head < 5, `median heading error ${head}`);
});

test('compass bias 40 deg, 60 m walk: walk still dominates the heading (< 12 deg median)', () => {
  const rs = SEEDS.map((s) => run(walkOpts(s, { compass: { biasDeg: 40, sigmaDeg: 5 }, gps: { sigmaM: 2, tauS: 20 } })));
  assert.ok(median(rs.map((r) => r.headingErrDeg)) < 12);
});

test('jitter: shown transform moves at most rateM per second at the user (snaps excluded)', () => {
  const lms = [{ e: 25, n: 5, atS: 20 }, { e: 40, n: 20, atS: 40 }];
  for (const seed of [1, 2, 3]) {
    const r = run(walkOpts(seed, { landmarks: lms }));
    report(`jitter seed${seed}`, r.jitter);
    assert.ok(r.jitter.n > 50);
    assert.ok(r.jitter.maxMPerS <= DEFAULTS.rateM + 1e-6, `max ${r.jitter.maxMPerS} m/s`);
  }
});

test('replay: a tracking reset event clears the calibrator until new data arrives', () => {
  const log = synthWalk({ truthT, seed: 1, path: [[10, 5]], durationS: 20, gps: { sigmaM: 3, tauS: 20 }, compass: { biasDeg: 0, sigmaDeg: 3 } });
  log.events.push({ t: 10250, k: 'tracking', state: 'reset', reset: true });
  const r = replayLog(log, Calibrator);
  const at = (tS) => r.series.find((x) => Math.abs(x.tS - tS) < 1e-9);
  assert.ok(at(10).quality, 'estimate before the reset');
  assert.equal(at(10.5).quality, null, 'no GPS fix since the reset');
  assert.ok(at(11).quality, 'back after the next fix');
  assert.ok(r.final);
});

function memStorage() {
  const m = new Map();
  return {
    get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

test('recorder: heading throttle to 5 Hz', () => {
  let now = 0;
  const rec = new Recorder({ site: 's', mode: 'ar', ua: 'x', startedAt: 5 }, { clock: () => now });
  let kept = 0;
  for (let i = 0; i < 100; i++) { now = i * 10; if (rec.push({ k: 'heading', deg: 1, yaw: 2, src: 'abs' })) kept++; }
  assert.equal(kept, 5);
});

test('initLogToken strips ?logtoken= from the address bar', () => {
  const storage = memStorage();
  const calls = [];
  const history = { state: { a: 1 }, replaceState: (...a) => calls.push(a) };
  assert.equal(initLogToken('?site=x&logtoken=abc', storage, history), 'abc');
  assert.deepEqual(calls, [[{ a: 1 }, '', '?site=x']]);
  initLogToken('?site=x', storage, history);
  assert.equal(calls.length, 1, 'no token, URL untouched');
});

test('recorder autosave: pending logs listed oldest first, evicted to fit, uploaded and removed', async () => {
  const storage = memStorage();
  const recs = [1, 2, 3].map((i) => new Recorder({ site: 's', mode: 'ar', startedAt: i * 1000 }, { clock: () => 0 }));
  recs.forEach((r) => { r.push({ k: 'event', name: 'x', pad: 'y'.repeat(1_200_000) }); });
  assert.ok(recs[0].autosave(storage));
  assert.ok(recs[1].autosave(storage));
  assert.ok(recs[2].autosave(storage)); // 3 x 1.2 M > 3 M chars: the oldest is evicted
  assert.deepEqual(listPendingLogs(storage).map((p) => p.key), [recs[1].key, recs[2].key]);
  const big = new Recorder({ site: 's', mode: 'ar', startedAt: 9 }, { clock: () => 0 });
  big.push({ k: 'event', name: 'x', pad: 'y'.repeat(3_100_000) });
  assert.equal(big.autosave(storage), false, 'a single log over the cap is not stored');
  assert.equal(listPendingLogs(storage).length, 2);

  // Page lifecycle hooks.
  const listeners = {};
  const target = () => ({ addEventListener: (n, f) => { listeners[n] = f; }, removeEventListener: (n) => { delete listeners[n]; } });
  const doc = { ...target(), visibilityState: 'visible' };
  const live = new Recorder({ site: 's', mode: 'ar', startedAt: 10_000 }, { clock: () => 0 });
  const off = live.enableAutosave({ win: target(), doc, storage });
  listeners.visibilitychange();
  assert.equal(storage.getItem(live.key), null, 'visible: no save');
  doc.visibilityState = 'hidden';
  listeners.visibilitychange();
  assert.ok(storage.getItem(live.key));
  off();
  assert.deepEqual(Object.keys(listeners), []);

  const posted = [];
  const fetch = async (url, init) => { posted.push(bodyJson(init).meta.startedAt); return { ok: posted.length !== 2, status: 500, json: async () => ({}) }; };
  const res = await uploadPendingLogs({ fetch, storage, exclude: live.key });
  assert.deepEqual(posted, [2000, 3000]);
  assert.deepEqual(res.map((r) => r.ok), [true, false]);
  assert.deepEqual(listPendingLogs(storage).map((p) => p.key), [recs[2].key, live.key]);
  // A successful save() removes the recorder's own autosaved copy.
  await live.save({ fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }), storage, download: () => {} });
  assert.equal(storage.getItem(live.key), null);
});

test('recorder: pose throttle to 2 Hz, other events kept, toJSON round-trip', () => {
  let now = 1000;
  const rec = new Recorder({ site: 's', mode: 'ar', ua: 'x', startedAt: 5 }, { clock: () => now });
  let kept = 0;
  for (let i = 0; i < 100; i++) { now = 1000 + i * 10; if (rec.push({ k: 'pose', p: [0, 0, 0], q: [0, 0, 0, 1], yaw: 0 })) kept++; }
  assert.equal(kept, 2); // 1 s at 100 Hz -> 2
  rec.push({ k: 'gps', lat: 1, lon: 2, acc: 3, e: 4, n: 5 });
  rec.push({ k: 'event', name: 'recalibrate' });
  const j = JSON.parse(JSON.stringify(rec));
  assert.equal(j.v, 1);
  assert.deepEqual(j.meta, { site: 's', mode: 'ar', ua: 'x', startedAt: 5 });
  assert.equal(j.events.length, 4);
  assert.equal(j.events[0].t, 0);
  assert.ok(j.events.every((e, i, a) => i === 0 || e.t >= a[i - 1].t));
  assert.deepEqual(j.events.at(-1), { k: 'event', name: 'recalibrate', t: 990 });
});

test('recorder.save: POSTs with token; falls back to download on failure', async () => {
  const store = {};
  const storage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  assert.equal(initLogToken('?logtoken=abc', storage), 'abc');
  assert.equal(initLogToken('', storage), 'abc'); // persisted
  const rec = new Recorder({ site: 's', mode: 'ar' }, { clock: () => 0 });
  rec.push({ k: 'event', name: 'x' });
  const calls = [];
  const ok = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ saved: 'f.json' }) }; };
  let downloaded = null;
  const download = (name, text) => { downloaded = { name, text }; };
  let res = await rec.save({ label: 'run 1', fetch: ok, storage, download });
  assert.equal(res.via, 'server');
  assert.equal(calls[0].url, '/api/logs');
  assert.equal(calls[0].init.headers['X-Log-Token'], 'abc');
  assert.equal(calls[0].init.headers['Content-Encoding'], 'gzip');
  assert.equal(bodyJson(calls[0].init).meta.label, 'run 1');
  assert.equal(downloaded, null);
  for (const bad of [async () => ({ ok: false, status: 401 }), async () => { throw new Error('offline'); }, null]) {
    res = await rec.save({ fetch: bad, storage, download });
    assert.equal(res.via, 'download');
    assert.equal(JSON.parse(downloaded.text).events.length, 1);
    assert.match(downloaded.name, /\.json$/);
  }
});

test('deadband: once settled (after 30 s), the drawn transform turns far less than without it and moves no more', async () => {
  const { R2D } = await import('../core/calib.js');
  const off = { holdMinM: 0, holdMaxM: 0, holdMinDeg: 0, holdMaxDeg: 0 };
  class NoDeadband extends Calibrator { constructor(o = {}) { super({ ...o, ...off }); } }
  const swim = (r) => {
    let m = 0, deg = 0, prev = null;
    for (const s of r.series) {
      if (s.shown && prev && !s.snap && s.tS > 30) { m += s.moveM ?? 0; deg += Math.abs(((s.shown.theta - prev.theta) * R2D + 540) % 360 - 180); }
      prev = s.shown;
    }
    return { m, deg };
  };
  for (const [name, o] of [
    ['still', { path: [[10, 5]], durationS: 120, gps: { sigmaM: 4, tauS: 10 }, compass: { biasDeg: 5, sigmaDeg: 6 } }],
    ['walk', { path: L_PATH, gps: { sigmaM: 3, tauS: 20 }, compass: { biasDeg: 15, sigmaDeg: 5 } }],
  ]) {
    const a = [], b = [];
    for (const seed of [1, 2, 3, 4, 5]) {
      const log = synthWalk({ truthT, seed, ...o });
      a.push(replayLog(log, Calibrator)); b.push(replayLog(log, NoDeadband));
    }
    const sa = a.map(swim), sb = b.map(swim);
    const tot = (xs, k) => xs.reduce((s, x) => s + x[k], 0);
    const errA = median(a.map((r) => Math.hypot(r.series.at(-1).shown.te - truthT.te, r.series.at(-1).shown.tn - truthT.tn)));
    const errB = median(b.map((r) => Math.hypot(r.series.at(-1).shown.te - truthT.te, r.series.at(-1).shown.tn - truthT.tn)));
    report(`deadband ${name}`, { withM: +tot(sa, 'm').toFixed(1), withoutM: +tot(sb, 'm').toFixed(1),
      withDeg: +tot(sa, 'deg').toFixed(1), withoutDeg: +tot(sb, 'deg').toFixed(1), errA: +errA.toFixed(2), errB: +errB.toFixed(2) });
    // Position swim standing still is mostly the GPS mean itself wandering (information-limited).
    assert.ok(tot(sa, 'm') <= 1.05 * tot(sb, 'm'), `${name}: position swim ${tot(sa, 'm')} vs ${tot(sb, 'm')}`);
    assert.ok(errA < errB + 2, `${name}: final error ${errA} vs ${errB}`);
    assert.ok(tot(sa, 'deg') < (name === 'still' ? 0.2 : 0.8) * tot(sb, 'deg'), `${name}: rotation swim ${tot(sa, 'deg')} vs ${tot(sb, 'deg')}`);
  }
});

test('hold: the drawn transform stays put while held, snaps still apply, release glides back', () => {
  const log = synthWalk({ truthT, seed: 2, path: L_PATH, gps: { sigmaM: 3, tauS: 20 }, compass: { biasDeg: 15, sigmaDeg: 5 } });
  class HeldAt20 extends Calibrator {
    step(dtS, o) {
      const t = this.poses.at(-1)?.t ?? 0;
      if (t > 20000 && !this.done) { this.done = true; this.setHold(true); this.heldAt = { ...this.shown }; }
      return super.step(dtS, o);
    }
  }
  const r = replayLog(log, HeldAt20);
  const after = r.series.filter((s) => s.tS > 21 && s.shown);
  assert.ok(after.length > 10);
  for (const s of after) assert.deepEqual(s.shown, after[0].shown);
  const c = new Calibrator();
  c.addPose(0, [0, 0, 0]); c.addHeading(0, 90, 0); c.addGps(600, 5, 5, 3);
  c.estimate(600); c.step(0.5);
  c.setHold(true);
  const before = { ...c.shown };
  c.addHeadingObservation({ deg: 120, sigmaDeg: 1, t: 700 }); c.estimate(700);
  assert.deepEqual(c.step(0.5), before, 'held');
  assert.ok(c.drift().dDeg > 10, 'drift reports the gap');
  assert.notDeepEqual(c.step(0.5, { snap: true }), before, 'snap applies while held');
});

/** A request body as JSON: gunzipped when sent with Content-Encoding: gzip (recorder.js encodeBody). */
const bodyJson = (init) => JSON.parse(init.headers?.['Content-Encoding'] === 'gzip' ? gunzipSync(Buffer.from(init.body)).toString() : init.body);

test('encodeBody: gzip where CompressionStream exists (a third of a log or less), plain text otherwise', async () => {
  const text = JSON.stringify({ events: Array.from({ length: 200 }, (_, i) => ({ k: 'pose', t: i * 500, p: [i / 7, 1.5, -i / 3], q: [0, 0.1, 0, 0.99], yaw: i })) });
  const gz = await encodeBody(text);
  assert.equal(gz.headers['Content-Encoding'], 'gzip');
  assert.equal(gunzipSync(Buffer.from(gz.body)).toString(), text);
  assert.ok(gz.body.byteLength < text.length / 3, `${gz.body.byteLength} of ${text.length}`);
  assert.deepEqual(await encodeBody(text, null), { body: text, headers: {} });
  class Broken { constructor() { throw new Error('no gzip'); } }
  assert.deepEqual(await encodeBody(text, Broken), { body: text, headers: {} });
});
