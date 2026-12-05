import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyT, invApplyT, solveRigid2D, solveRobust, compassPrior, stepToward, enuToXrMatrix, enuHeadingDeg,
  Calibrator, DEFAULTS, wrapPi, xrToUv, wrap180, wrap360,
} from '../core/calib.js';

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
const D2R = Math.PI / 180;
const T0 = { theta: 37 * D2R, te: 12.5, tn: -4 };
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} vs ${b}`);

test('applyT / invApplyT round-trip', () => {
  const uv = [3.2, -7.1];
  const back = invApplyT(T0, applyT(T0, uv));
  near(back[0], uv[0], 1e-9, 'u'); near(back[1], uv[1], 1e-9, 'v');
});

test('two exact pairs recover T exactly', () => {
  const ps = [[0, 0], [6, 2]];
  const sol = solveRigid2D(ps.map((p) => ({ p, q: applyT(T0, p) })));
  near(sol.theta, T0.theta, 1e-9, 'theta'); near(sol.te, T0.te, 1e-9, 'te'); near(sol.tn, T0.tn, 1e-9, 'tn');
  near(sol.rms, 0, 1e-9, 'rms');
});

test('noisy pairs: error within ~3 sigma of the reported sigmaTheta', () => {
  const g = rng(7);
  const pairs = [];
  for (let i = 0; i < 40; i++) {
    const p = [i * 1.2, Math.sin(i / 5) * 8];
    const q = applyT(T0, p);
    pairs.push({ p, q: [q[0] + 3 * g(), q[1] + 3 * g()], w: 1 / 9 });
  }
  const sol = solveRigid2D(pairs);
  assert.ok(Math.abs(wrapPi(sol.theta - T0.theta)) < 3 * sol.sigmaTheta, `dtheta ${(sol.theta - T0.theta) / D2R} deg, sigma ${sol.sigmaTheta / D2R}`);
});

test('prior alone fixes theta when pairs are a single point; strong pairs override a weak prior', () => {
  const p = [2, 3];
  const one = solveRigid2D([{ p, q: applyT(T0, p), w: 1 }], { theta: 10 * D2R, w: 1 / (8 * D2R) ** 2 });
  near(one.theta, 10 * D2R, 1e-9, 'prior theta');
  const q1 = applyT({ ...one }, p);
  const q0 = applyT(T0, p);
  near(q1[0], q0[0], 1e-9, 'point pinned e'); near(q1[1], q0[1], 1e-9, 'point pinned n');
  const ps = [[0, 0], [20, 0], [20, 15]];
  const strong = solveRigid2D(ps.map((pp) => ({ p: pp, q: applyT(T0, pp), w: 10 })), { theta: T0.theta + 30 * D2R, w: 1 / (10 * D2R) ** 2 });
  assert.ok(Math.abs(wrapPi(strong.theta - T0.theta)) < 0.5 * D2R, `theta off by ${(strong.theta - T0.theta) / D2R} deg`);
});

test('prior across the +-pi wrap is handled', () => {
  const T = { theta: 179 * D2R, te: 0, tn: 0 };
  const p = [1, 1];
  const sol = solveRigid2D([{ p, q: applyT(T, p) }], { theta: -179 * D2R, w: 100 });
  near(Math.abs(wrapPi(sol.theta - (-179 * D2R))), 0, 1e-6, 'prior centre');
});

test('robust fit rejects a 40 m GPS outlier', () => {
  const pairs = [];
  for (let i = 0; i < 20; i++) { const p = [i * 2, i % 3]; pairs.push({ p, q: applyT(T0, p), w: 1 / 9 }); }
  pairs[10] = { ...pairs[10], q: [pairs[10].q[0] + 40, pairs[10].q[1]] };
  const sol = solveRobust(pairs);
  assert.ok(sol.rejected >= 1, 'outlier rejected');
  near(sol.te, T0.te, 0.05, 'te'); near(sol.tn, T0.tn, 0.05, 'tn');
});

test('compass prior: theta = yaw_xr - heading, wraps, sigma floor', () => {
  const s = [350, 352, 354, 356, 358].map((h, i) => ({ t: i * 500, headingDeg: h, yawXrDeg: h + 20 }));
  const c = compassPrior(s);
  near(c.theta / D2R, 20, 1e-6, 'theta');
  assert.ok(c.sigmaDeg >= 8, 'floor');
});

test('heading convention: a camera facing XR yaw psi faces ENU heading psi - theta', () => {
  // Walk 10 m along XR yaw 50 deg (clockwise from uv north): uv = 10*(sin, cos).
  const psi = 50 * D2R;
  const a = applyT(T0, [0, 0]), b = applyT(T0, [10 * Math.sin(psi), 10 * Math.cos(psi)]);
  const bearing = (Math.atan2(b[0] - a[0], b[1] - a[1]) / D2R + 360) % 360;
  near(bearing, enuHeadingDeg(T0, 50), 1e-9, 'bearing');
});

test('enuToXrMatrix maps three-ENU points to their XR position', () => {
  const m = enuToXrMatrix(T0, -1.4);
  const [e, n, up] = [5, -3, 0.2];
  const X = e, Y = up, Z = -n;
  const x = m[0] * X + m[4] * Y + m[8] * Z + m[12];
  const y = m[1] * X + m[5] * Y + m[9] * Z + m[13];
  const z = m[2] * X + m[6] * Y + m[10] * Z + m[14];
  const uv = invApplyT(T0, [e, n]);
  near(x, uv[0], 1e-9, 'x'); near(z, -uv[1], 1e-9, 'z'); near(y, up - 1.4, 1e-9, 'y');
});

test('stepToward limits movement at the pivot and converges', () => {
  const target = { theta: T0.theta + 10 * D2R, te: T0.te + 5, tn: T0.tn };
  const pivot = [30, 40];
  let cur = { ...T0 };
  for (let i = 0; i < 200; i++) {
    const nxt = stepToward(cur, target, pivot, 0.25, 0.5 * D2R);
    const a = applyT(cur, pivot), b = applyT(nxt, pivot);
    assert.ok(Math.hypot(b[0] - a[0], b[1] - a[1]) <= 0.25 + 1e-9, 'bounded');
    cur = nxt;
  }
  near(wrapPi(cur.theta - target.theta), 0, 1e-9, 'theta converged');
  const a = applyT(cur, pivot), b = applyT(target, pivot);
  near(Math.hypot(b[0] - a[0], b[1] - a[1]), 0, 1e-6, 'pivot converged');
});

test('Calibrator: instant start from compass + one fix, then two landmarks lock exactly', () => {
  const c = new Calibrator();
  const truth = T0;
  const xrAt = (en) => { const uv = invApplyT(truth, en); return [uv[0], 0, -uv[1]]; };
  c.addPose(0, xrAt([0, 0]), 0);
  for (let i = 0; i < 10; i++) c.addHeading(i * 200, 90 - truth.theta / D2R + 5, 90); // compass off by 5 deg
  c.addPose(2000, xrAt([0, 0]), 0);
  c.addGps(2600, 1, -1, 5);
  let est = c.estimate(2600);
  assert.equal(est.source, 'compass');
  assert.equal(est.quality, 'rough');
  near(Math.abs(wrapPi(est.T.theta - truth.theta)) / D2R, 5, 1e-6, 'compass-only theta');
  c.setLandmark('a', xrAt([0, 0]), [0, 0]);
  c.setLandmark('b', xrAt([8, 3]), [8, 3]);
  est = c.estimate(3000);
  assert.ok(est.locked, 'locked');
  near(wrapPi(est.T.theta - truth.theta) / D2R, 0, 0.1, 'theta');
  const pe = applyT(est.T, xrToUv(xrAt([4, 4])));
  near(Math.hypot(pe[0] - 4, pe[1] - 4), 0, 0.05, 'position');
  assert.equal(est.source, 'landmarks');
});

test('wrap helpers: wrapPi [-pi, pi), wrap180 [-180, 180), wrap360 [0, 360)', () => {
  near(wrapPi(Math.PI), -Math.PI, 1e-12, 'wrapPi(pi)');
  near(wrapPi(-Math.PI), -Math.PI, 1e-12, 'wrapPi(-pi)');
  assert.equal(wrap180(180), -180); assert.equal(wrap180(-725), -5); assert.equal(wrap180(190), -170);
  assert.equal(wrap360(-1), 359); assert.equal(wrap360(720), 0); assert.equal(wrap360(-725), 355);
});

test('solveRigid2D with a strong prior far from the pairs: global minimum (grid check)', () => {
  const cost = (pairs, prior, th) => {
    const c = Math.cos(th), s = Math.sin(th);
    let sw = 0, pe = 0, pn = 0, qe = 0, qn = 0;
    for (const { p, q, w } of pairs) { sw += w; pe += w * p[0]; pn += w * p[1]; qe += w * q[0]; qn += w * q[1]; }
    const te = (qe - (c * pe - s * pn)) / sw, tn = (qn - (s * pe + c * pn)) / sw;
    let r = prior.w * wrapPi(th - prior.theta) ** 2;
    for (const { p, q, w } of pairs) r += w * ((c * p[0] - s * p[1] + te - q[0]) ** 2 + (s * p[0] + c * p[1] + tn - q[1]) ** 2);
    return r;
  };
  const g = rng(3);
  const ps = [[0, 0], [3, 1], [1, 4], [-2, 2]];
  for (const offDeg of [30, 100, 150, 170, 179, -120, -178]) {
    for (const wScale of [0.1, 1, 3, 10]) {
      const pairs = ps.map((p) => { const q = applyT(T0, p); return { p, q: [q[0] + 0.5 * g(), q[1] + 0.5 * g()], w: 1 }; });
      const prior = { theta: T0.theta + offDeg * D2R, w: 20 * wScale };
      const sol = solveRigid2D(pairs, prior);
      let best = Infinity;
      for (let i = 0; i < 36000; i++) best = Math.min(best, cost(pairs, prior, (i / 100 - 180) * D2R));
      const c = cost(pairs, prior, sol.theta);
      assert.ok(c <= best + 1e-6 * (1 + best), `off ${offDeg} w x${wScale}: cost ${c} vs grid ${best}`);
    }
  }
});

// Straight walk along ENU north-east at 2 m/s with exact GPS (acc 1 m), XR frame per T0.
const xrOf = (en) => { const uv = invApplyT(T0, en); return [uv[0], 1.5, -uv[1]]; };
function walk(c, t0S, t1S, at) {
  for (let tS = t0S; tS <= t1S + 1e-9; tS += 0.1) c.addPose(tS * 1000, xrOf(at(tS)));
}

test('Calibrator: compassIgnored clears once the conflict gate cannot be evaluated', () => {
  const c = new Calibrator({ gpsMaxAgeS: 30 });
  const at = (tS) => [Math.min(tS, 20) * 1.4, Math.min(tS, 20) * 1.4];
  // Compass 40 deg off: theta_c = yaw - heading = theta + 40 deg.
  for (let i = 0; i < 50; i++) c.addHeading(i * 400, 0, T0.theta / D2R + 40);
  for (let s = 1; s <= 20; s++) { walk(c, s - 1, s, at); c.addGps(s * 1000 + 500, ...at(s), 1); }
  const est1 = c.estimate(20500);
  assert.ok(est1.compassIgnored, 'conflict detected');
  near(est1.T.theta, T0.theta, 1 * D2R, 'walk theta');
  // Stand still past gpsMaxAgeS: a single fresh pair left, the gate cannot be evaluated.
  walk(c, 20, 60, at);
  c.addGps(60500, ...at(60), 1);
  assert.equal(c.gps.length, 1);
  const est2 = c.estimate(60500);
  assert.equal(est2.compassIgnored, false);
  assert.equal(est2.compassConflictDeg, null);
  near(wrapPi(est2.T.theta - (T0.theta + 40 * D2R)), 0, 1e-6, 'compass theta used again');
});

test('Calibrator: pose history is a short window; stale or future GPS fixes are rejected', () => {
  const c = new Calibrator();
  walk(c, 0, 10, (tS) => [tS, 0]);
  assert.ok(c.poses.length <= (DEFAULTS.gpsLatencyS + DEFAULTS.poseKeepS) * 10 + 2, `kept ${c.poses.length}`);
  assert.equal(c.addGps(3000, 3, 0, 3), false, 'stale (pose time 2.5 s, history starts ~7.5 s)');
  assert.equal(c.addGps(12000, 10, 0, 3), false, 'future (pose time 11.5 s > last + 1 s)');
  assert.equal(c.addGps(10000, 9.5, 0, 3), true);
  assert.equal(c.latestGps.t, 10000);
});

test('Calibrator: declinationDeg turns magnetic headings into true headings', () => {
  const c = new Calibrator({ declinationDeg: 4 });
  c.addHeading(0, 100, 130); // true heading 104 -> theta = 130 - 104
  near(c.compass().theta / D2R, 26, 1e-9, 'theta');
});

test('Calibrator: onFrameReset drops all XR-frame state and returns the landmarks to re-mark', () => {
  const c = new Calibrator();
  walk(c, 0, 5, (tS) => [tS, 0]);
  for (let i = 0; i < 5; i++) c.addHeading(i * 1000, 10, 50);
  c.addGps(5000, 4.5, 0, 3);
  c.setLandmark('a', xrOf([0, 0]), [0, 0], { label: 'gate' });
  c.setLandmark('b', xrOf([8, 3]), [8, 3]);
  assert.ok(c.estimate(5000));
  const dropped = c.onFrameReset();
  assert.deepEqual(dropped, [{ id: 'a', label: 'gate', q: [0, 0] }, { id: 'b', label: '', q: [8, 3] }]);
  assert.equal(c.poses.length, 0); assert.equal(c.gps.length, 0); assert.equal(c.latestGps, null);
  assert.equal(c.headings.length, 0); assert.equal(c.landmarks.size, 0);
  assert.equal(c.estimate(5100), null);
  assert.equal(c.addGps(5200, 4.5, 0, 3), false, 'no poses in the new frame yet');
  c.addPose(5300, xrOf([0, 0]));
  c.addGps(5800, 0, 0, 3);
  assert.ok(c.latestGps);
  c.reset();
  assert.equal(c.latestGps, null);
});

test('Calibrator.monitor: requires t; flags a consistent GPS offset in lock mode', () => {
  for (const [offE, suspicious] of [[10, true], [1, false]]) {
    const c = new Calibrator();
    const at = (tS) => [tS * 2, 0];
    c.setLandmark('a', xrOf([0, 0]), [0, 0]);
    c.setLandmark('b', xrOf([20, 5]), [20, 5]);
    for (let s = 1; s <= 30; s++) { walk(c, s - 1, s, at); c.addGps(s * 1000 + 500, at(s)[0] + offE, 0, 3); }
    const est = c.estimate(30500);
    assert.ok(est.locked);
    near(est.monitor.offsetM, offE, 1e-6, 'offset');
    assert.equal(est.monitor.suspicious, suspicious, `offset ${offE} m`);
    assert.throws(() => c.monitor(est.T), TypeError);
  }
});
