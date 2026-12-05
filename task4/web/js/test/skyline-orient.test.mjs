// Skyline orientation: portrait, landscape and a sideways held device (screen rotation locked) must give the same
// skyline profile and heading (skyline-core.js uprightFrame / frameUsable / screenAxes / coverFovDeg).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NBINS, BIN_DEG, emptyProfile, perspective, quatMul, headingPitchQuat, synthFrame, segmentSky, frameSamples, frameUsable,
  ProfileAcc, matchProfiles, uprightFrame, uprightTurns, rotateFrameCW, rayDir, yawEl, screenAxes, coverFovDeg, imageUp,
} from '../core/skyline-core.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);
const angDiff = (a, b) => ((a - b + 540) % 360) - 180;
const roll = (q, deg) => { const r = (deg * Math.PI) / 360; return quatMul(q, [0, 0, Math.sin(r), Math.cos(r)]); };

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
function cityModel(seed = 1) {
  const r = rng(seed), P = emptyProfile();
  let i = 0;
  while (i < NBINS) {
    const w = Math.round((3 + 12 * r()) / BIN_DEG), h = 2 + 23 * r();
    for (let k = 0; k < w && i < NBINS; k++, i++) P[i] = h;
  }
  return P;
}

/**
 * The camera of a device held sideways: the same view as an upright w x h camera, rolled by deg about the view
 * axis, with the image w and h swapped (its sensor / screen is turned with it).
 */
function sideways(P, q, deg) {
  const Pr = Array.from(P);
  Pr[0] = P[5]; Pr[5] = P[0];
  return { P: Pr, q: roll(q, deg) };
}

/** Skyline samples of one frame, through uprightFrame (as skyline.js does), keyed by bin. */
function samples(fr) {
  const u = uprightFrame(fr);
  const seg = segmentSky(u.rgba, u.w, u.h);
  assert.ok(seg.ok, seg.reason);
  const acc = new ProfileAcc();
  acc.addAll(frameSamples(seg.rows, u.w, u.h, u.P, u.q));
  return { prof: acc.profile(), turns: u.turns ?? 0 };
}

test('uprightTurns: quarter turns from the gravity direction in the image', () => {
  const q = headingPitchQuat(40, 5);
  assert.equal(uprightTurns(q), 0);
  // Rolled +90° about the view axis: the image's x axis points up (up at the image right) -> three CW turns.
  assert.equal(uprightTurns(roll(q, 90)), 3, 'up at the image right');
  assert.equal(uprightTurns(roll(q, -90)), 1, 'up at the image left -> one CW turn');
  assert.equal(uprightTurns(roll(q, 180)), 2);
  assert.equal(uprightTurns(roll(q, 30)), 0, 'moderate roll stays');
  assert.equal(uprightTurns(roll(q, -70)), 1);
  assert.equal(uprightTurns(headingPitchQuat(0, -89)), 0, 'straight down: no up direction');
  assert.equal(imageUp(headingPitchQuat(0, -89)), null);
});

test('rotateFrameCW keeps every pixel ray (and four turns are the identity)', () => {
  const w = 12, h = 7, P = perspective(50, w / h), q = headingPitchQuat(33, 8);
  P[8] = 0.03; P[9] = -0.05; // off-axis, as XR projections can be
  const rgba = new Uint8ClampedArray(w * h * 4).map((_, i) => (i * 37) % 251);
  const r = rotateFrameCW({ rgba, w, h, P, q });
  assert.equal(r.w, h); assert.equal(r.h, w);
  for (const [x, y] of [[0, 0], [w - 1, 0], [3, 5], [w - 1, h - 1]]) {
    const x2 = h - 1 - y, y2 = x; // where old (x, y) lands
    for (let c = 0; c < 4; c++) assert.equal(r.rgba[4 * (y2 * r.w + x2) + c], rgba[4 * (y * w + x) + c]);
    const ndc = (xx, yy, ww, hh) => [((xx + 0.5) / ww) * 2 - 1, 1 - ((yy + 0.5) / hh) * 2];
    const a = rayDir(P, q, ...ndc(x, y, w, h)), b = rayDir(r.P, r.q, ...ndc(x2, y2, r.w, r.h));
    for (let k = 0; k < 3; k++) near(a[k], b[k], 1e-9, `ray ${x},${y}`);
  }
  let f = { rgba, w, h, P, q };
  for (let i = 0; i < 4; i++) f = rotateFrameCW(f);
  assert.deepEqual(Array.from(f.rgba), Array.from(rgba));
  for (let k = 0; k < 4; k++) near(Math.abs(f.q[k]), Math.abs(q[k]), 1e-12);
});

test('a frame from a device held sideways (90° and 270°) gives the same skyline as the upright one', () => {
  const M = cityModel(3), theta = 17, w = 120, h = 200, P = perspective(60, w / h);
  for (const yaw of [0, 75, 200, 310]) {
    const q = headingPitchQuat(yaw, 6);
    const up = samples({ rgba: synthFrame(M, P, q, w, h, theta), w, h, P, q });
    assert.equal(up.turns, 0);
    for (const deg of [90, -90, 180, 84, -97]) {
      const s = sideways(P, q, deg), sw = deg % 180 ? h : w, sh = deg % 180 ? w : h;
      const P2 = deg % 180 ? s.P : P;
      const side = samples({ rgba: synthFrame(M, P2, s.q, sw, sh, theta), w: sw, h: sh, P: P2, q: s.q });
      assert.ok(side.turns > 0, `turned (${deg}°)`);
      let n = 0, sum = 0, worst = 0;
      for (let i = 0; i < NBINS; i++) {
        if (!Number.isFinite(up.prof[i]) || !Number.isFinite(side.prof[i])) continue;
        const d = Math.abs(up.prof[i] - side.prof[i]);
        n++; sum += d; worst = Math.max(worst, d);
      }
      assert.ok(n * BIN_DEG > 30, `overlap ${n * BIN_DEG}° at yaw ${yaw}, roll ${deg}`);
      assert.ok(sum / n < 0.35, `mean elevation difference ${(sum / n).toFixed(2)}° at yaw ${yaw}, roll ${deg}`);
      assert.ok(worst < 6, `worst ${worst.toFixed(1)}° (block edges) at yaw ${yaw}, roll ${deg}`);
    }
  }
});

test('frameUsable: portrait, landscape and sideways frames pass; diagonal and tilted ones do not', () => {
  const q = headingPitchQuat(120, 5);
  for (const deg of [0, 20, -20, 90, -90, 70, 110, 180]) assert.ok(frameUsable(roll(q, deg)), `roll ${deg}`);
  for (const deg of [45, -45, 135]) assert.ok(!frameUsable(roll(q, deg)), `diagonal ${deg}`);
  assert.ok(!frameUsable(roll(headingPitchQuat(0, -40), 90)), 'looking down, sideways');
  assert.ok(!frameUsable(roll(headingPitchQuat(0, 70), -90)), 'looking up, sideways');
});

/** Turn in a circle with a camera of the given image size and roll; returns the matched theta. */
function lookAround({ w, h, fovyDeg, rollDeg, theta, seed = 5 }) {
  const M = cityModel(seed), acc = new ProfileAcc();
  let used = 0;
  for (let yaw = 0; yaw < 360; yaw += 12) {
    const P = perspective(fovyDeg, w / h);
    const q = roll(headingPitchQuat(yaw, 5 + 8 * Math.abs(Math.sin(yaw / 50))), rollDeg + 6 * Math.sin(yaw / 30));
    if (!frameUsable(q)) continue;
    const fr = uprightFrame({ rgba: synthFrame(M, P, q, w, h, theta), w, h, P, q });
    const seg = segmentSky(fr.rgba, fr.w, fr.h);
    if (!seg.ok) continue;
    used++;
    acc.addAll(frameSamples(seg.rows, fr.w, fr.h, fr.P, fr.q));
  }
  const r = matchProfiles(acc.profile(), M, { theta0Deg: 0 });
  return { r, used, cov: acc.coverageDeg() };
}

test('look-around heading: portrait, landscape (both rotations) and sideways-locked match the same theta', () => {
  const theta = 23.5;
  const cases = [
    { name: 'portrait', w: 120, h: 210, fovyDeg: 60, rollDeg: 0 },
    { name: 'landscape (screen rotated)', w: 210, h: 120, fovyDeg: 36, rollDeg: 0 },
    { name: 'tablet landscape', w: 200, h: 150, fovyDeg: 45, rollDeg: 0 },
    // Screen rotation locked to portrait while the device is held landscape: the image is sideways.
    { name: 'sideways 90°', w: 120, h: 210, fovyDeg: 60, rollDeg: 90 },
    { name: 'sideways 270°', w: 120, h: 210, fovyDeg: 60, rollDeg: -90 },
    { name: 'upside down', w: 120, h: 210, fovyDeg: 60, rollDeg: 180 },
  ];
  for (const c of cases) {
    const { r, used, cov } = lookAround({ ...c, theta });
    assert.ok(used >= 20, `${c.name}: frames used ${used}`);
    assert.ok(cov > 300, `${c.name}: coverage ${cov}`);
    assert.ok(r.ok, `${c.name}: ${r.reason}`);
    near(angDiff(r.thetaDeg, theta), 0, 0.5, `${c.name} theta`);
  }
});

test('screenAxes: a sideways drag in the world is yaw, up is height, in every orientation', () => {
  const q = headingPitchQuat(10, 3);
  const r0 = screenAxes(q);
  near(r0.right[0], 1, 1e-6); near(r0.right[1], 0, 1e-6); near(r0.up[0], 0, 1e-6); near(r0.up[1], -1, 1e-6);
  // Screen locked to portrait, device held landscape: rolled -90°, world up is the screen's left, world right its top.
  const r1 = screenAxes(roll(q, -90));
  near(r1.up[0], -1, 1e-6); near(r1.up[1], 0, 1e-6); near(r1.right[0], 0, 1e-6); near(r1.right[1], -1, 1e-6);
  const r3 = screenAxes(roll(q, 90));
  near(r3.up[0], 1, 1e-6); near(r3.right[1], 1, 1e-6);
  assert.deepEqual(screenAxes(null), { right: [1, 0], up: [0, -1] });
  // The camera's screen x axis rolled: "right" follows the horizon, not the screen edge.
  const r20 = screenAxes(roll(q, 20));
  near(Math.atan2(-r20.right[1], r20.right[0]) * 180 / Math.PI, -20, 1e-6, 'horizon direction on screen');
});

test('coverFovDeg: the long-side FOV is fixed, the vertical FOV follows the orientation and the crop', () => {
  // Phone 390 x 844 (taller than the 9:16 video): the video fills the height, vertical FOV = long-side FOV.
  near(coverFovDeg(60, 1080, 1920, 390, 844), 60, 1e-9, 'phone portrait');
  // Landscape: the video (1920 x 1080) fills the width; horizontal FOV = 60, vertical much less.
  const v = coverFovDeg(60, 1920, 1080, 844, 390);
  const hfov = 2 * Math.atan(Math.tan((v * Math.PI) / 360) * (844 / 390)) * 180 / Math.PI;
  near(hfov, 60, 1e-9, 'phone landscape horizontal');
  assert.ok(v < 31 && v > 28, `phone landscape vertical ${v}`);
  // iPad 1180 x 820 landscape: the 16:9 video fills the height (cropped at the sides).
  const vi = coverFovDeg(60, 1920, 1080, 1180, 820);
  near(vi, 2 * Math.atan(Math.tan(Math.PI / 6) * (1080 / 1920)) * 180 / Math.PI, 1e-9, 'iPad landscape = video short side');
  assert.equal(coverFovDeg(55, 0, 0, 800, 600), 55, 'no video yet');
});

test('yawEl of the image centre does not depend on the turn', () => {
  const P = perspective(50, 0.6), q = roll(headingPitchQuat(250, 4), 90);
  const fr = uprightFrame({ rgba: new Uint8ClampedArray(30 * 50 * 4), w: 30, h: 50, P, q });
  near(yawEl(rayDir(fr.P, fr.q, 0, 0)).yaw, yawEl(rayDir(P, q, 0, 0)).yaw, 1e-9);
});
