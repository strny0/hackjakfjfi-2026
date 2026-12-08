import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASIC_HEADING_SIGMA_DEG, DOSE_BUDGET_MSV, STOP_RULE_FACTOR, basicSigmaAt, digCue, digSigmaEff, digSpotControlled, fmtStay,
  offLimitsNote, safetyLines, stayTimeH,
} from '../core/guidance.js';
import { Calibrator, estimateSigmaAt, invApplyT, positionSigmaAt } from '../core/calib.js';
import { SIGMA_RING_MAX_M, fmtLen, quantRingM } from '../core/overlay-math.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} !~ ${b}`);

test('estimateSigmaAt: rotation sigma times the lever arm from the fit centroid, plus the centroid term', () => {
  const D2R = Math.PI / 180;
  const T = { theta: 20 * D2R, te: 3, tn: -2 };
  const xrAt = (en) => { const uv = invApplyT(T, en); return [uv[0], 0, -uv[1]]; };
  const c = new Calibrator();
  c.addPose(0, xrAt([0, 0]), 0);
  // two landmarks 5 m apart, 0.3 m sigma each
  c.setLandmark('a', xrAt([0, 0]), [0, 0], { sigma: 0.3 });
  c.setLandmark('b', xrAt([5, 0]), [5, 0], { sigma: 0.3 });
  const est = c.estimate(1000);
  assert.ok(est.fit, 'estimate exposes the fit terms');
  near(est.fit.sumW, 2 / 0.09, 1e-6, 'sumW');
  // sigma_theta = sigma * sqrt(2) / span for two points; centroid term (radial, two axes) = sqrt(2 / sumW) = sigma
  const sTheta = (0.3 * Math.SQRT2) / 5;
  near(est.fit.sigmaTheta, sTheta, 1e-6, 'sigmaTheta');
  const atCentroid = estimateSigmaAt(est, [2.5, 0]);
  near(atCentroid, 0.3, 1e-6, 'centroid');
  const far = estimateSigmaAt(est, [2.5, 50]); // 50 m lever arm
  near(far, Math.hypot(0.3, 50 * sTheta), 1e-6, 'lever arm');
  near(far, 4.25, 0.01, '~4.2 m at 50 m');
  // same as positionSigmaAt on the solution in uv
  near(far, positionSigmaAt(est.fit, invApplyT(est.T, [2.5, 50])), 1e-12);
  assert.equal(estimateSigmaAt(null, [0, 0]), Infinity);
  assert.equal(estimateSigmaAt({ T: est.T }, [0, 0]), Infinity, 'no fit terms -> unknown');
});

test('basicSigmaAt: GPS accuracy plus heading lever arm; unknown without GPS', () => {
  near(basicSigmaAt(3, 0), 3, 1e-12);
  near(basicSigmaAt(0, 100, 8), 100 * 8 * Math.PI / 180, 1e-9);
  near(basicSigmaAt(3, 20), Math.hypot(3, 20 * BASIC_HEADING_SIGMA_DEG * Math.PI / 180), 1e-9);
  assert.equal(basicSigmaAt(undefined, 5), Infinity);
  assert.equal(basicSigmaAt(NaN, 5), Infinity);
});

test('digCue: null outside the pit; controlled > unknown zone > uncertain > dig; "Dig here" only when 2 sigma < pit radius', () => {
  assert.equal(digCue({ distanceM: 3, pitRadiusM: 2, sigmaM: 0.1 }), null);
  assert.equal(digCue({ distanceM: NaN, pitRadiusM: 2, sigmaM: 0.1 }), null);
  assert.deepEqual(digCue({ distanceM: 1, pitRadiusM: 2, sigmaM: 0.5 }), { kind: 'dig', title: 'Dig here', sub: '' });
  const unc = digCue({ distanceM: 1, pitRadiusM: 2, sigmaM: 4.24 });
  assert.equal(unc.kind, 'uncertain');
  assert.equal(unc.title, 'Position ±8.5 m', '2-sigma radius');
  assert.equal(unc.sub, 'add a landmark before digging');
  assert.equal(digCue({ distanceM: 1, pitRadiusM: 2, sigmaM: 1 }).kind, 'uncertain', '2 sigma == radius is not enough');
  assert.equal(digCue({ distanceM: 1, pitRadiusM: 2, sigmaM: 0.99 }).kind, 'dig');
  assert.equal(digCue({ distanceM: 1, pitRadiusM: 2, sigmaM: Infinity }).title, 'Position unknown');
  assert.equal(digCue({ distanceM: 1, pitRadiusM: 2 }).kind, 'uncertain', 'missing sigma is never "Dig here"');
  const ctl = digCue({ distanceM: 1, pitRadiusM: 2, sigmaM: 0.5, controlled: true });
  assert.deepEqual(ctl, { kind: 'controlled', title: 'Controlled area', sub: 'Dig only with RP supervision + dosimeter' });
  const both = digCue({ distanceM: 1, pitRadiusM: 2, sigmaM: 4.24, controlled: true });
  assert.equal(both.kind, 'controlled', 'controlled wins over uncertain');
  assert.match(both.sub, /Position ±8\.5 m/);
  // room scale: 0.068 m pit needs 2 sigma < 6.8 cm
  assert.equal(digCue({ distanceM: 0.02, pitRadiusM: 0.068, sigmaM: 0.03 }).kind, 'dig');
  assert.equal(digCue({ distanceM: 0.02, pitRadiusM: 0.068, sigmaM: 0.044 }).kind, 'uncertain');
});

test('digSigmaEff / digCue: 2 sigma or the fit RMS, whichever is larger', () => {
  assert.equal(digSigmaEff(0.5), 1);
  assert.equal(digSigmaEff(0.5, 0.3), 1);
  assert.equal(digSigmaEff(0.5, 1.7), 1.7);
  assert.equal(digSigmaEff(0.5, NaN), 1);
  assert.equal(digSigmaEff(Infinity, 0.1), Infinity);
  assert.ok(Number.isNaN(digSigmaEff(undefined)));
  const bad = digCue({ distanceM: 0.5, pitRadiusM: 2, sigmaM: 0.3, rmsM: 2.5 });
  assert.equal(bad.kind, 'uncertain', 'small formal sigma, poor fit');
  assert.equal(bad.title, 'Position ±2.5 m');
  assert.equal(digCue({ distanceM: 0.5, pitRadiusM: 2, sigmaM: 0.3, rmsM: 0.2 }).kind, 'dig');
});

test('digCue: user inside the off-limits zone never gets "Dig here"', () => {
  const cue = digCue({ distanceM: 0.5, pitRadiusM: 2, sigmaM: 0.1, controlled: false, inOffLimits: true });
  assert.equal(cue.kind, 'controlled');
  assert.equal(cue.title, 'Controlled area');
  assert.equal(digCue({ distanceM: 0.5, pitRadiusM: 2, sigmaM: 0.1, inOffLimits: false }).kind, 'dig');
});

test('digCue: unknown off-limits zone (controlled null) is never "Dig here"', () => {
  const cue = digCue({ distanceM: 0.5, pitRadiusM: 2, sigmaM: 0.1, controlled: null });
  assert.deepEqual(cue, { kind: 'uncertain', title: 'Off-limits zone unknown', sub: 'check with RP before digging' });
  assert.equal(digCue({ distanceM: 0.5, pitRadiusM: 2, sigmaM: 0.1, controlled: null, inOffLimits: true }).kind, 'controlled');
  assert.equal(digCue({ distanceM: 0.5, pitRadiusM: 2, sigmaM: 0.1, controlled: undefined }).kind, 'dig', 'undefined (legacy) = not controlled');
});

test('digCue: arrived outside the pit radius gets only the controlled / unknown cues', () => {
  assert.equal(digCue({ distanceM: 1.5, pitRadiusM: 0.5, sigmaM: 0.1, arrived: true }), null);
  assert.equal(digCue({ distanceM: 1.5, pitRadiusM: 0.5, sigmaM: 0.1, arrived: true, controlled: true }).sub,
    'Dig only with RP supervision + dosimeter', 'no position note outside the pit');
  assert.equal(digCue({ distanceM: 1.5, pitRadiusM: undefined, arrived: true, controlled: true }).kind, 'controlled', 'legacy caller');
  assert.equal(digCue({ distanceM: 1.5, pitRadiusM: undefined, arrived: true, controlled: null }).kind, 'uncertain');
  assert.equal(digCue({ distanceM: 1.5, pitRadiusM: undefined, arrived: true, inOffLimits: true }).kind, 'controlled');
});

test('digSpotControlled: inside the contour or peak at/above the level; unknown (null) fails closed', () => {
  const ring = [[14, 50], [14.001, 50], [14.001, 50.001], [14, 50.001], [14, 50]];
  const feats = [{ type: 'Feature', properties: { level_uSv_h: 10 }, geometry: { type: 'LineString', coordinates: ring } }];
  assert.equal(digSpotControlled({ lat: 50.0005, lon: 14.0005, peak_uSv_h: 9.5 }, feats, 10), true, 'inside the contour');
  assert.equal(digSpotControlled({ lat: 50.01, lon: 14.01, peak_uSv_h: 9.5 }, feats, 10), false);
  assert.equal(digSpotControlled({ lat: 50.01, lon: 14.01, peak_uSv_h: 49.6 }, feats, 10), true, 'peak above level, contour missed');
  assert.equal(digSpotControlled({ lat: 50.01, lon: 14.01, peak_uSv_h: 9.5 }, [], 10), false, 'loaded, no contour at the level');
  assert.equal(digSpotControlled({ lat: 50.0005, lon: 14.0005, peak_uSv_h: 49.6 }, feats, NaN), null, 'no level -> unknown');
  assert.equal(digSpotControlled({ lat: 50.01, lon: 14.01, peak_uSv_h: 9.5 }, null, 10), null, 'isolines failed -> unknown');
  assert.equal(digSpotControlled({ lat: 50.01, lon: 14.01, peak_uSv_h: 49.6 }, null, 10), true, 'peak decides without isolines');
  assert.equal(digSpotControlled({ peak_uSv_h: 9.5 }, feats, 10), null, 'no position -> unknown');
  assert.equal(digSpotControlled(null, feats, 10), false);
});

test('quantRingM: label value steps (1 cm / 0.1 m / 0.5 m)', () => {
  assert.equal(fmtLen(quantRingM(0.0712)), '7 cm');
  assert.equal(fmtLen(quantRingM(0.734)), '70 cm');
  assert.equal(quantRingM(1.26), 1.3);
  assert.equal(quantRingM(4.3), 4.5);
  assert.equal(SIGMA_RING_MAX_M, 10);
});

test('stay time to the dose budget and its formatting', () => {
  assert.equal(DOSE_BUDGET_MSV, 1);
  near(stayTimeH(49.59), 20.17, 0.01);
  near(stayTimeH(10, 2), 200, 1e-9);
  assert.equal(stayTimeH(0), Infinity);
  assert.equal(fmtStay(stayTimeH(49.59)), '20 h');
  assert.equal(fmtStay(2.46), '2.5 h');
  assert.equal(fmtStay(0.5), '30 min');
  assert.equal(fmtStay(0.001), '1 min');
  assert.equal(fmtStay(10000 / 0.1), '4167 d');
  assert.equal(fmtStay(Infinity), '-');
});

test('safetyLines and offLimitsNote', () => {
  assert.equal(STOP_RULE_FACTOR, 2);
  assert.deepEqual(safetyLines({ peak_uSv_h: 49.59 }), [
    '1 mSv in ~20 h at 49.6 µSv/h (mapped peak)',
    'If your dosimeter reads > 2× the mapped value (> 99.2 µSv/h), stop and call the RPO.',
  ]);
  assert.match(safetyLines({ peak_uSv_h: 9.5 }, { budgetMSv: 0.5 })[0], /^0\.5 mSv in ~53 h at 9\.50 µSv\/h/);
  assert.deepEqual(safetyLines({}), ['If your dosimeter reads > 2× the mapped value, stop and call the RPO.']);
  assert.equal(offLimitsNote(10), 'Off-limits ≥ 10.0 µSv/h is a site-plan parameter, not a legal limit.');
  assert.match(offLimitsNote(NaN), /not set/);
});
