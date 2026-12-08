import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GroundEstimator, HitSmoother, cameraHeadingFromOrientation, chooseArMode, floorHit, isFloorHit, makeAr1, median, quatUp,
  simXrPose, snapToPin, userPoseFromT,
} from '../core/xr-math.js';
import { Calibrator, applyT, xrToUv } from '../core/calib.js';
import { poseQuaternion, quatHeadingDeg, quatPitchDeg } from '../core/fusion.js';
import { llToEnu } from '../core/geo.js';

const D2R = Math.PI / 180;
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} vs ${b}`);
const angErr = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
function rng(seed) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
}

test('chooseArMode: overrides, insecure, iOS, no XR, supported', () => {
  const env = (q, o = {}) => ({ params: new URLSearchParams(q), hasXr: true, xrSupported: true, secure: true, ios: false, ...o });
  assert.equal(chooseArMode(env('mode=basic')).mode, 'basic');
  assert.equal(chooseArMode(env('mode=basic&xrsim=1')).mode, 'basic');
  assert.equal(chooseArMode(env('xrsim=1', { hasXr: false, secure: false })).mode, 'xrsim');
  assert.equal(chooseArMode(env('xrsim=0')).mode, 'webxr');
  assert.match(chooseArMode(env('', { secure: false })).reason, /https/);
  assert.match(chooseArMode(env('', { ios: true, hasXr: false })).reason, /iOS/);
  assert.equal(chooseArMode(env('', { hasXr: false })).mode, 'basic');
  assert.equal(chooseArMode(env('', { xrSupported: false })).mode, 'basic');
  assert.equal(chooseArMode(env('')).mode, 'webxr');
  // App Clip / ?xr=1: try WebXR when navigator.xr exists, even if the check said no or timed out (null)
  assert.equal(chooseArMode(env('', { xrSupported: false, ios: true, tryXr: true })).mode, 'webxr');
  assert.match(chooseArMode(env('', { xrSupported: null, tryXr: true })).reason, /did not answer/);
  assert.equal(chooseArMode(env('xr=1', { xrSupported: false })).mode, 'webxr');
  assert.equal(chooseArMode(env('', { hasXr: false, ios: true, tryXr: true })).mode, 'basic');
  assert.equal(chooseArMode(env('mode=basic', { xrSupported: false, tryXr: true })).mode, 'basic');
});

test('median and GroundEstimator (recent hits, fallback to all)', () => {
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  const g = new GroundEstimator({ maxN: 5, maxAgeMs: 1000 });
  assert.equal(g.value(0), null);
  for (const [t, y] of [[0, -1.5], [100, -1.6], [200, 5], [300, -1.55], [400, NaN]]) g.add(t, y);
  near(g.value(500), -1.525, 1e-9, 'median of 4 finite hits');
  g.add(3000, -1.4);
  near(g.value(3100), -1.4, 1e-9, 'only the recent hit');
  near(g.value(4000), -1.4, 1e-9, 'cached until the recent hit ages out');
  near(g.value(4001), -1.5, 1e-9, 'aged out -> all kept');
  near(g.value(10000), -1.5, 1e-9, 'no recent hits -> all kept');
  for (let i = 0; i < 10; i++) g.add(4000 + i, 0);
  assert.equal(g.hits.length, 5);
});

test('floorHit: camera ray to the ground plane', () => {
  // Looking north, 45° down from 1.6 m: hits 1.6 m ahead (-z).
  const h = floorHit([0, 1.6, 0], poseQuaternion(0, -45), 0);
  near(h[0], 0, 1e-9, 'x'); near(h[1], 0, 1e-9, 'y'); near(h[2], -1.6, 1e-9, 'z');
  // Looking east (yaw 90) and to the side.
  const e = floorHit([1, 1.6, 2], poseQuaternion(90, -45), 0);
  near(e[0], 2.6, 1e-9, 'east x'); near(e[2], 2, 1e-9, 'east z');
  assert.equal(floorHit([0, 1.6, 0], poseQuaternion(0, 10), 0), null, 'looking up');
  assert.equal(floorHit([0, 1.6, 0], poseQuaternion(0, -1), 0, 40), null, 'beyond maxM');
});

test('isFloorHit: upward normal and clearly below the viewer', () => {
  assert.deepEqual(quatUp([0, 0, 0, 1]), [0, 1, 0]);
  assert.ok(isFloorHit({ p: [0, 0, -2], q: [0, 0, 0, 1] }, 1.5));
  assert.ok(!isFloorHit({ p: [0, 1.3, -2], q: [0, 0, 0, 1] }, 1.5), 'table height');
  const s = Math.SQRT1_2; // wall: normal rotated 90° about x
  assert.ok(!isFloorHit({ p: [0, 0, -2], q: [s, 0, 0, s] }, 1.5), 'wall');
  assert.ok(!isFloorHit(null, 1.5));
});

test('simXrPose follows calib.js conventions: yaw_xr - theta = ENU heading, uv -> ENU by truth', () => {
  const T = { theta: 35 * D2R, te: 10, tn: -20 };
  for (const [e, n, h] of [[10, -20, 0], [3, 7, 120], [-15, 2, 300]]) {
    const ps = simXrPose({ e, n, headingDeg: h, pitchDeg: -25 }, T);
    const en = applyT(T, xrToUv(ps.p));
    near(en[0], e, 1e-9, 'e'); near(en[1], n, 1e-9, 'n');
    near(ps.p[1], 1.6, 1e-12, 'eye');
    assert.ok(angErr(quatHeadingDeg(ps.q) - 35, h) < 1e-6, `heading ${h}`);
    near(quatPitchDeg(ps.q), -25, 1e-6, 'pitch');
    const up = userPoseFromT(T, ps.p, quatHeadingDeg(ps.q), { lat: 50, lon: 14 });
    near(up.e, e, 1e-9, 'user e'); near(up.n, n, 1e-9, 'user n');
    assert.ok(angErr(up.headingDeg, h) < 1e-6, 'user heading');
    const back = llToEnu(up.lat, up.lon, { lat: 50, lon: 14 });
    near(back.e, e, 1e-3, 'lat/lon round trip');
  }
});

test('simulated walk + landmarks: the Calibrator recovers the hidden transform', () => {
  const truth = { theta: 35 * D2R, te: 4, tn: -30 };
  const g = rng(11);
  const cal = new Calibrator();
  const s = { e: 4, n: -30, headingDeg: 20, pitchDeg: -25 };
  const gpsE = makeAr1(3, 20, g), gpsN = makeAr1(3, 20, g);
  for (let t = 0; t <= 60000; t += 50) {
    s.e += 1.4 * 0.05 * Math.sin(s.headingDeg * D2R);
    s.n += 1.4 * 0.05 * Math.cos(s.headingDeg * D2R);
    if (t % 20000 === 0 && t) s.headingDeg += 90;
    const ps = simXrPose(s, truth);
    cal.addPose(t, ps.p, quatHeadingDeg(ps.q));
    if (t % 200 === 0) cal.addHeading(t, s.headingDeg + 4 * g(), quatHeadingDeg(ps.q));
    if (t % 1000 === 0) cal.addGps(t, s.e + gpsE(1), s.n + gpsN(1), 4);
  }
  let est = cal.estimate(60000);
  const user = xrToUv(simXrPose(s, truth).p);
  const errAt = (T) => { const a = applyT(T, user), b = applyT(truth, user); return Math.hypot(a[0] - b[0], a[1] - b[1]); };
  assert.ok(errAt(est.T) < 6, `walk error ${errAt(est.T)}`);
  // Two landmarks 12 m apart: hit points are the true points seen through the hidden transform.
  for (const [id, en] of [['a', [6, -25]], ['b', [16, -18]]]) {
    const ps = simXrPose({ e: en[0], n: en[1], headingDeg: 0 }, truth);
    cal.setLandmark(id, [ps.p[0], 0, ps.p[2]], en, { sigma: 0.3 });
  }
  est = cal.estimate(60001);
  assert.equal(est.locked, true);
  assert.ok(errAt(est.T) < 0.3, `landmark error ${errAt(est.T)}`);
  assert.ok(angErr(est.T.theta / D2R, 35) < 1, 'theta');
});

test('makeAr1: stationary sigma and correlation', () => {
  const g = rng(3);
  const step = makeAr1(2, 20, g);
  const xs = [];
  for (let i = 0; i < 20000; i++) xs.push(step(1));
  const sd = Math.sqrt(xs.reduce((a, x) => a + x * x, 0) / xs.length);
  near(sd, 2, 0.35, 'sigma');
  let c = 0;
  for (let i = 1; i < xs.length; i++) c += xs[i] * xs[i - 1];
  near(c / (xs.length - 1) / sd ** 2, Math.exp(-1 / 20), 0.05, 'lag-1 correlation');
});

test('cameraHeadingFromOrientation: absolute only, pitch-limited', () => {
  assert.equal(cameraHeadingFromOrientation({ alpha: 0, beta: 90, gamma: 0, absolute: false }), null);
  // Phone upright (beta 90), alpha 0 -> camera looks north; alpha 90 (rotated left) -> looks west.
  near(cameraHeadingFromOrientation({ alpha: 0, beta: 90, gamma: 0, screenAngle: 0, absolute: true }), 0, 1e-6, 'north');
  near(cameraHeadingFromOrientation({ alpha: 90, beta: 90, gamma: 0, screenAngle: 0, absolute: true }), 270, 1e-6, 'west');
  assert.equal(cameraHeadingFromOrientation({ alpha: 0, beta: 0, gamma: 0, absolute: true }), null, 'flat: looking down');
});

test('snapToPin: nearest within range', () => {
  const pins = [{ id: 'a', en: [0, 0] }, { id: 'b', en: [3, 0] }];
  assert.equal(snapToPin([1, 0], pins).id, 'a');
  assert.equal(snapToPin([2.2, 0], pins).id, 'b');
  assert.equal(snapToPin([10, 10], pins), null);
  assert.equal(snapToPin([0, 2.6], pins, 2.5), null);
});

test('HitSmoother: damps jitter while held and while moving slowly, follows fast moves, restarts on jumps', () => {
  const g = rng(7);
  const spread = (a) => { const m = a.reduce((s, v) => s + v, 0) / a.length; return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length); };
  // held still with 2 cm noise: output noise well below input
  let sm = new HitSmoother();
  const raw = [], out = [];
  for (let i = 0; i < 120; i++) {
    const x = 1 + 0.02 * g();
    raw.push(x); out.push(sm.add(i * 16, { p: [x, -1.5, 2], q: [0, 0, 0, 1] }).p[0]);
  }
  assert.ok(spread(out.slice(30)) < spread(raw.slice(30)) / 3, `held: ${spread(out.slice(30))} vs ${spread(raw.slice(30))}`);
  // slow drift 5 cm/s with noise: residual jitter around the true path small, lag small
  sm = new HitSmoother();
  const res = [];
  for (let i = 0; i < 180; i++) {
    const t = i * 16, truth = 1 + 0.05 * t / 1000;
    const o = sm.add(t, { p: [truth + 0.02 * g(), -1.5, 2], q: [0, 0, 0, 1] }).p[0];
    if (i > 60) res.push(o - truth);
  }
  const d = res.slice(1).map((v, i) => v - res[i]);
  assert.ok(spread(d) < 0.004, `slow frame-to-frame jitter ${spread(d)}`);
  assert.ok(Math.abs(res.reduce((s, v) => s + v, 0) / res.length) < 0.05, 'slow lag');
  // fast sweep 1 m/s: lag stays under 10 cm
  sm = new HitSmoother({ jumpM: 1 });
  let o;
  for (let i = 0; i < 60; i++) o = sm.add(i * 16, { p: [1 + i * 0.016, -1.5, 2], q: [0, 0, 0, 1] });
  assert.ok(1 + 59 * 0.016 - o.p[0] < 0.1, `fast lag ${1 + 59 * 0.016 - o.p[0]}`);
  assert.deepEqual(o.q, [0, 0, 0, 1]);
  // jump to another surface, gap, and no hit restart at the raw hit
  o = sm.add(1000, { p: [5, -1.5, 2], q: [0, 0, 0, 1] }); assert.deepEqual(o.p, [5, -1.5, 2]); assert.equal(o.n, 1);
  o = sm.add(2000, { p: [5.1, -1.5, 2], q: [0, 0, 0, 1] }); assert.equal(o.n, 1, 'gap restarts');
  assert.equal(sm.add(2016, null), null);
  assert.equal(sm.add(2032, { p: [5.2, -1.5, 2], q: [0, 0, 0, 1] }).n, 1);
});
