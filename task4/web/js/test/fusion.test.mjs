import test from 'node:test';
import assert from 'node:assert/strict';
import { GpsCompassFusion, orientationQuaternion, quatHeadingDeg, yawQuaternion, quatMul, poseQuaternion } from '../core/fusion.js';

// Seeded PRNG (mulberry32) + Box-Muller.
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
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

test('stationary: 200 fixes, sigma 4 m -> final |pose| < 1.5 m', () => {
  const g = rng(1);
  const f = new GpsCompassFusion();
  for (let i = 0; i < 200; i++) f.addGps({ e: 4 * g(), n: 4 * g(), accuracyM: 4, t: i * 1000 });
  const p = f.pose();
  assert.ok(Math.hypot(p.e, p.n) < 1.5, `|pose| = ${Math.hypot(p.e, p.n)}`);
  assert.ok(p.accuracyM > 0 && p.accuracyM < 4, `accuracy ${p.accuracyM}`);
});

test('over 50 seeds the median error is < 1.5 m stationary, < 2 m walking (not one lucky seed)', () => {
  const med = (xs) => xs.sort((x, y) => x - y)[xs.length >> 1];
  const stat = [], walk = [];
  for (let seed = 100; seed < 150; seed++) {
    const g = rng(seed);
    const f = new GpsCompassFusion();
    for (let i = 0; i < 200; i++) f.addGps({ e: 4 * g(), n: 4 * g(), accuracyM: 4, t: i * 1000 });
    stat.push(Math.hypot(f.pose().e, f.pose().n));
    const w = new GpsCompassFusion();
    for (let i = 0; i <= 60; i++) w.addGps({ e: i + 3 * g(), n: 3 * g(), accuracyM: 3, t: i * 1000 });
    walk.push(Math.hypot(w.pose().e - 60, w.pose().n));
  }
  assert.ok(med(stat) < 1.5, `stationary median ${med(stat)}`);
  assert.ok(med(walk) < 2, `walking median ${med(walk)}`);
});

test('start walking after standing: filter catches up (adaptive process noise)', () => {
  const g = rng(21);
  const f = new GpsCompassFusion();
  let e = 0;
  for (let i = 0; i < 120; i++) { e = Math.max(0, i - 60); f.addGps({ e: e + 3 * g(), n: 3 * g(), accuracyM: 3, t: i * 1000 }); }
  const p = f.pose();
  assert.ok(Math.hypot(p.e - e, p.n) < 3, `error ${Math.hypot(p.e - e, p.n)}`);
});

test('heading alternating 358/2 -> within 3 deg of 0 (wrap handled)', () => {
  const f = new GpsCompassFusion();
  for (let i = 0; i < 100; i++) f.addHeading(i % 2 ? 2 : 358, i * 16);
  assert.ok(angDiff(f.pose().headingDeg, 0) < 3, `heading ${f.pose().headingDeg}`);
});

test('heading low-pass alpha 0.15: one step from 0 towards 20 -> 3', () => {
  const f = new GpsCompassFusion();
  f.addHeading(0, 0);
  f.addHeading(20, 16);
  assert.ok(Math.abs(f.pose().headingDeg - 3) < 1e-9);
});

test('heading with gyro reference: no lag while turning, compass offset filtered', () => {
  const g = rng(7);
  const f = new GpsCompassFusion();
  // Device turns 0 -> 180 deg; gyro yaw has an arbitrary 40 deg frame offset; compass is noisy.
  for (let i = 0; i <= 180; i++) {
    const truth = i;
    f.addHeading((truth + 3 * g() + 360) % 360, i * 16, (truth - 40 + 360) % 360);
  }
  assert.ok(angDiff(f.pose().headingDeg, 180) < 2, `heading ${f.pose().headingDeg}`);
  assert.ok(Math.abs(f.headingOffsetDeg() - 40) < 2, `offset ${f.headingOffsetDeg()}`);
});

test('walking 1 m/s east for 60 s, sigma 3 m -> final error < 2 m', () => {
  const g = rng(1);
  const f = new GpsCompassFusion();
  for (let i = 0; i <= 60; i++) f.addGps({ e: i + 3 * g(), n: 3 * g(), accuracyM: 3, t: i * 1000 });
  const p = f.pose();
  assert.ok(Math.hypot(p.e - 60, p.n) < 2, `error ${Math.hypot(p.e - 60, p.n)}`);
});

test('pose(t) extrapolates with the estimated velocity (bounded)', () => {
  const f = new GpsCompassFusion();
  for (let i = 0; i <= 30; i++) f.addGps({ e: i, n: 0, accuracyM: 1, t: i * 1000 });
  const p = f.pose(30500);
  assert.ok(Math.abs(p.e - 30.5) < 0.3, `e ${p.e}`);
  const far = f.pose(30000 + 60000); // long gap: extrapolation capped
  assert.ok(far.e < 34, `capped e ${far.e}`);
});

test('manual offset shifts the pose by exactly (de, dn) and heading by dyawDeg', () => {
  const f = new GpsCompassFusion();
  f.addGps({ e: 5, n: -2, accuracyM: 3, t: 0 });
  f.addHeading(350, 0);
  const a = f.pose();
  f.setManualOffset({ de: 1.25, dn: -3.5, dyawDeg: 20 });
  const b = f.pose();
  assert.equal(b.e - a.e, 1.25);
  assert.equal(b.n - a.n, -3.5);
  assert.ok(Math.abs(b.headingDeg - 10) < 1e-9, `heading ${b.headingDeg}`);
  assert.deepEqual(f.manualOffset(), { de: 1.25, dn: -3.5, dyawDeg: 20 });
});

test('no data yet -> pose has null position, no throw', () => {
  const p = new GpsCompassFusion().pose();
  assert.equal(p.e, null);
  assert.equal(p.accuracyM, null);
});

test('orientation quaternion: upright portrait facing north/west, landscape keeps view heading', () => {
  // beta 90 = device upright, back camera looks along the horizon; alpha 0 = north.
  assert.ok(angDiff(quatHeadingDeg(orientationQuaternion(0, 90, 0, 0)), 0) < 1e-6);
  // alpha grows counter-clockwise -> alpha 90 looks west.
  assert.ok(angDiff(quatHeadingDeg(orientationQuaternion(90, 90, 0, 0)), 270) < 1e-6);
  // Tilted towards the ground (beta 60) still heads north; screen rotation does not change view heading.
  assert.ok(angDiff(quatHeadingDeg(orientationQuaternion(0, 60, 0, 90)), 0) < 1e-6);
  // Yaw correction (world up) adds clockwise heading.
  const q = quatMul(yawQuaternion(30), orientationQuaternion(0, 80, 0, 0));
  assert.ok(angDiff(quatHeadingDeg(q), 30) < 1e-6);
  assert.ok(angDiff(quatHeadingDeg(poseQuaternion(135, -20)), 135) < 1e-6);
});

// Synthetic 20 Hz stream: true heading 30 deg, gyro yaw = truth + 0.5 deg/min drift, compass = truth + N(0, 5 deg)
// (+ optional step). Returns per-sample records.
function compassRun({ seconds, step = null, seed = 5 }) {
  const g = rng(seed);
  const f = new GpsCompassFusion();
  const rows = [];
  for (let i = 0; i <= seconds * 20; i++) {
    const s = i / 20;
    const inStep = step && s >= step.from && s < step.to;
    f.addHeading(30 + 5 * g() + (inStep ? step.deg : 0), s * 1000, 30 + (0.5 / 60) * s);
    rows.push({ s, err: angDiff(f.pose().headingDeg, 30), disturbed: f.compassDisturbed(), offset: f.headingOffsetDeg() });
  }
  return rows;
}

test('compass disturbance: +35 deg step for 15 s is gated (error < 8 deg, flagged within 2 s, recovers)', () => {
  const rows = compassRun({ seconds: 120, step: { from: 60, to: 75, deg: 35 } });
  const worst = Math.max(...rows.filter((r) => r.s > 10).map((r) => r.err));
  assert.ok(worst < 8, `worst heading error ${worst}`);
  const flagged = rows.find((r) => r.s >= 60 && r.disturbed);
  assert.ok(flagged && flagged.s - 60 <= 2, `flagged at ${flagged?.s}`);
  const truthOffset = (s) => -(0.5 / 60) * s;
  const at85 = rows.find((r) => r.s === 85);
  assert.ok(rows.filter((r) => r.s >= 85).every((r) => !r.disturbed), 'still disturbed 10 s after the step');
  assert.ok(Math.abs(at85.offset - truthOffset(85)) < 5, `offset ${at85.offset} not re-converged 10 s after the step`);
});

test('compass disturbance: without gating the same step would deflect the heading by > 25 deg', () => {
  // Reference ungated complementary filter (alpha 0.15) on the same stream.
  const g = rng(5);
  let off = null, worst = 0;
  for (let i = 0; i <= 120 * 20; i++) {
    const s = i / 20, step = s >= 60 && s < 75 ? 35 : 0;
    const o = 30 + 5 * g() + step - (30 + (0.5 / 60) * s);
    off = off == null ? o : off + 0.15 * (o - off);
    if (s > 10) worst = Math.max(worst, Math.abs(30 + (0.5 / 60) * s + off - 30));
  }
  assert.ok(worst > 25, `ungated worst ${worst}`);
});

test('compass disturbance: a clean noisy stream never flags disturbed', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const rows = compassRun({ seconds: 180, seed });
    assert.ok(rows.every((r) => !r.disturbed), `seed ${seed} flagged`);
  }
});

test('compass disturbance: a permanent bias change is re-seeded eventually', () => {
  const rows = compassRun({ seconds: 150, step: { from: 60, to: 1e9, deg: 35 } });
  const last = rows[rows.length - 1];
  assert.ok(Math.abs(last.offset - (35 - 0.5 * 2.5)) < 6, `offset ${last.offset}`);
  assert.ok(!last.disturbed);
});

test('Android relative + offset: yaw(rel - abs) * q(rel) equals q(abs) at any tilt and screen angle', () => {
  const oq = orientationQuaternion, yq = yawQuaternion, qm = quatMul;
  for (const [rel, abs, b, g, sa] of [[200, 90, 80, 0, 0], [10, 300, 45, 20, 90], [123, 7, 85, -10, 270], [350, 20, 30, 5, 180]]) {
    const a = qm(yq(rel - abs), oq(rel, b, g, sa)), c = oq(abs, b, g, sa);
    const dot = Math.abs(a.reduce((s, v, i) => s + v * c[i], 0));
    assert.ok(1 - dot < 1e-9, `rel ${rel} abs ${abs}: 1-|dot| = ${1 - dot}`);
  }
});
