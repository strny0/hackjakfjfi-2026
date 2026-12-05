// Calibrator.addHeadingObservation (skyline heading lock) and how it fuses with compass, walk and landmarks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Calibrator, invApplyT, wrapPi } from '../core/calib.js';

const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const T0 = { theta: 37 * D2R, te: 12.5, tn: -4 };
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} vs ${b}`);
const xrOf = (en) => { const uv = invApplyT(T0, en); return [uv[0], 1.5, -uv[1]]; };
const dTheta = (est, ref = T0.theta) => wrapPi(est.T.theta - ref) * R2D;
/** Compass samples whose theta is T0.theta + offDeg. */
const compass = (c, offDeg, n = 20) => { for (let i = 0; i < n; i++) c.addHeading(i * 100, 0, T0.theta * R2D + offDeg); };
/** Standing at ENU [0, 0] with one GPS fix: enough for an instant start. */
function standing(c) {
  c.addPose(0, xrOf([0, 0]));
  c.addPose(2000, xrOf([0, 0]));
  assert.ok(c.addGps(2500, 0, 0, 5));
}

test('heading observation: input validation, replaced by the next one', () => {
  const c = new Calibrator();
  assert.equal(c.addHeadingObservation({ deg: NaN, sigmaDeg: 1 }), false);
  assert.equal(c.addHeadingObservation({ deg: 10, sigmaDeg: 0 }), false);
  assert.equal(c.headingObs, null);
  assert.equal(c.addHeadingObservation({ deg: 10, sigmaDeg: 1, t: 5 }), true);
  assert.equal(c.addHeadingObservation({ deg: 370, sigmaDeg: 2, t: 6 }), true);
  near(c.headingObs.theta * R2D, 10, 1e-9, 'wrapped');
  assert.equal(c.headingObs.sigmaDeg, 2);
});

test('skyline alone (no compass): instant start from the observation and one fix', () => {
  const c = new Calibrator();
  standing(c);
  assert.equal(c.estimate(2500), null, 'no rotation source yet');
  c.addHeadingObservation({ deg: T0.theta * R2D, sigmaDeg: 1.5, t: 2500 });
  const est = c.estimate(2500);
  near(dTheta(est), 0, 1e-9, 'theta');
  near(est.sigmaThetaDeg, 1.5, 1e-6, 'sigma');
  assert.equal(est.source, 'skyline');
  assert.deepEqual({ ignored: est.skyline.ignored, src: est.skyline.source }, { ignored: false, src: 'skyline' });
});

test('skyline + agreeing compass: product of Gaussians (skyline dominates)', () => {
  const c = new Calibrator();
  standing(c);
  compass(c, 10); // compass sigma = 8 deg floor; 10 deg < 3 * hypot(8, 1): consistent
  c.addHeadingObservation({ deg: T0.theta * R2D, sigmaDeg: 1, t: 2500 });
  const est = c.estimate(2500);
  const wc = 1 / 64, wo = 1;
  near(dTheta(est), (10 * wc) / (wc + wo), 1e-6, 'weighted mean');
  near(est.sigmaThetaDeg, 1 / Math.sqrt(wc + wo), 1e-6, 'combined sigma');
  assert.equal(est.compassIgnored, false);
  assert.equal(est.source, 'skyline');
});

test('skyline vs conflicting compass: the compass is ignored', () => {
  const c = new Calibrator();
  standing(c);
  compass(c, 40);
  c.addHeadingObservation({ deg: T0.theta * R2D - 1, sigmaDeg: 1, t: 2500 });
  const est = c.estimate(2500);
  assert.equal(est.compassIgnored, true);
  near(est.compassConflictDeg, 41, 1e-6, 'conflict');
  near(dTheta(est), -1, 1e-9, 'skyline theta');
});

test('skyline across the +-180 wrap combines with the compass correctly', () => {
  const c = new Calibrator();
  standing(c);
  const ref = 179.5 * D2R;
  for (let i = 0; i < 20; i++) c.addHeading(i * 100, 0, -178.5); // compass theta = -178.5 = ref + 2
  c.addHeadingObservation({ deg: 179.5, sigmaDeg: 1, t: 2500 });
  const est = c.estimate(2500);
  near(dTheta(est, ref), (2 / 64) / (1 / 64 + 1), 1e-6, 'pulled 2 deg * w across the wrap');
});

test('observation sigma grows with age; reset and frame reset clear it', () => {
  const c = new Calibrator();
  standing(c);
  c.addHeadingObservation({ deg: T0.theta * R2D, sigmaDeg: 1, t: 2500 });
  const est = c.estimate(2500 + 10 * 60000);
  near(est.skyline.ageS, 600, 1e-9, 'age');
  near(est.skyline.sigmaDeg, Math.hypot(1, 5), 1e-9, '0.5 deg/min');
  near(est.sigmaThetaDeg, Math.hypot(1, 5), 1e-6, 'used sigma');
  c.reset();
  assert.equal(c.headingObs, null);
  c.addHeadingObservation({ deg: 1, sigmaDeg: 1 });
  c.onFrameReset();
  assert.equal(c.headingObs, null);
});

// Straight walk to the north-east at 1.4 m/s per axis, exact GPS (acc 1 m), XR frame per T0.
function walkNE(c, seconds) {
  const at = (tS) => [tS * 1.4, tS * 1.4];
  for (let s = 1; s <= seconds; s++) {
    for (let tS = s - 1; tS <= s + 1e-9; tS += 0.1) c.addPose(tS * 1000, xrOf(at(tS)));
    c.addGps(s * 1000 + 500, ...at(s), 1);
  }
  return seconds * 1000 + 500;
}

test('skyline agreeing with a walk tightens it; a conflicting one is dropped', () => {
  const ok = new Calibrator();
  const t = walkNE(ok, 20);
  const walkOnly = ok.estimate(t);
  ok.addHeadingObservation({ deg: T0.theta * R2D + 0.5, sigmaDeg: 1, t });
  const both = ok.estimate(t);
  assert.equal(both.skyline.ignored, false);
  assert.ok(both.sigmaThetaDeg < walkOnly.sigmaThetaDeg, `${both.sigmaThetaDeg} < ${walkOnly.sigmaThetaDeg}`);
  assert.equal(both.source, 'skyline');

  const bad = new Calibrator();
  walkNE(bad, 20);
  bad.addHeadingObservation({ deg: T0.theta * R2D + 30, sigmaDeg: 1, t });
  const est = bad.estimate(t);
  assert.equal(est.skyline.ignored, true);
  near(est.skyline.conflictDeg, 30, 2, 'conflict');
  near(dTheta(est), 0, 1, 'walk theta kept');
  assert.equal(est.source, 'walk');
});

test('landmark lock: the skyline still contributes (the compass does not)', () => {
  const c = new Calibrator();
  standing(c);
  compass(c, 5);
  c.setLandmark('a', xrOf([0, 0]), [0, 0], { sigma: 1.5 });
  c.setLandmark('b', xrOf([6, 0]), [6, 0], { sigma: 1.5 });
  const lockOnly = c.estimate(3000);
  assert.ok(lockOnly.locked);
  c.addHeadingObservation({ deg: T0.theta * R2D, sigmaDeg: 1, t: 3000 });
  const est = c.estimate(3000);
  assert.equal(est.source, 'landmarks');
  assert.equal(est.skyline.ignored, false);
  assert.ok(est.sigmaThetaDeg < lockOnly.sigmaThetaDeg, `${est.sigmaThetaDeg} < ${lockOnly.sigmaThetaDeg}`);
  near(dTheta(est), 0, 0.5, 'theta');
});
