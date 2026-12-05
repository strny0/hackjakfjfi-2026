import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BIN_DEG, NBINS, emptyProfile, binOf, binCenterDeg, profileAt, coverageDeg, perspective, rayDir, yawEl, viewAngles,
  ProfileAcc, median, modelColumns, segmentSky, frameSamples, frameUsable, matchProfiles, quatMul, headingPitchQuat, synthFrame,
} from '../core/skyline-core.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);
const angDiff = (a, b) => ((a - b + 540) % 360) - 180;

// Deterministic PRNG.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** A city-like skyline: blocks of 3-15° width with elevations 2-25°, plus a few spires. */
function cityModel(seed = 1) {
  const r = rng(seed), P = emptyProfile();
  let i = 0;
  while (i < NBINS) {
    const w = Math.round((3 + 12 * r()) / BIN_DEG), h = 2 + 23 * r();
    for (let k = 0; k < w && i < NBINS; k++, i++) P[i] = h;
  }
  for (let s = 0; s < 6; s++) {
    const c = Math.floor(r() * NBINS);
    for (let k = -1; k <= 1; k++) P[(c + k + NBINS) % NBINS] += 10;
  }
  return P;
}

/** Observed profile = model seen with offset theta (obs(y) = model(y - theta)) + bias + noise, over [from, from+span). */
function observe(model, thetaDeg, { from = 0, span = 360, noise = 0, bias = 0, seed = 7, outliers = 0 } = {}) {
  const r = rng(seed), O = emptyProfile();
  for (let k = 0; k < Math.round(span / BIN_DEG); k++) {
    const i = (binOf(from) + k) % NBINS;
    let v = profileAt(model, binCenterDeg(i) - thetaDeg);
    if (!Number.isFinite(v)) continue;
    v += bias + noise * (r() + r() + r() - 1.5) * 2; // ~ N(0, noise)
    if (r() < outliers) v += 15 * r();
    O[i] = v;
  }
  return O;
}

test('bins and interpolation wrap at 0/360', () => {
  assert.equal(NBINS, 720);
  assert.equal(binOf(0), 0);
  assert.equal(binOf(359.9), NBINS - 1);
  assert.equal(binOf(-0.1), NBINS - 1);
  assert.equal(binOf(360.2), 0);
  const P = emptyProfile();
  P[0] = 10; P[NBINS - 1] = 20;
  near(profileAt(P, 0), 15, 1e-6, 'midway between last and first bin centres');
  near(profileAt(P, 0.25), 10, 1e-6);
  assert.ok(Number.isNaN(profileAt(P, 1)));
  assert.equal(coverageDeg(P), 2 * BIN_DEG);
});

test('median', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.ok(Number.isNaN(median([])));
});

test('ray maths: centre, yaw convention, elevation, roll', () => {
  const P = perspective(60, 1);
  const id = [0, 0, 0, 1];
  let a = yawEl(rayDir(P, id, 0, 0));
  near(a.yaw, 0, 1e-9); near(a.el, 0, 1e-9);
  a = yawEl(rayDir(P, id, 0, 1));
  near(a.el, 30, 1e-9, 'top edge = half FOV');
  a = yawEl(rayDir(P, id, 1, 0));
  near(a.yaw, 30, 1e-9, 'right edge is clockwise (+yaw)');
  // Turned right by 90° (heading east): yaw 90. quatHeadingDeg convention: rotation about +y by -90°.
  const h = (-90 * Math.PI) / 180, qr = [0, Math.sin(h / 2), 0, Math.cos(h / 2)];
  near(yawEl(rayDir(P, qr, 0, 0)).yaw, 90, 1e-9);
  // Rolled by 20° (counter-clockwise about the view axis): the image's top-centre ray is tilted sideways.
  const rr = (20 * Math.PI) / 180, qroll = [0, 0, Math.sin(rr / 2), Math.cos(rr / 2)];
  const v = viewAngles(qroll);
  near(Math.abs(v.roll), 20, 1e-9); near(v.el, 0, 1e-9);
  const top = yawEl(rayDir(P, qroll, 0, 1));
  assert.ok(top.el < 30 && top.el > 25, `rolled top ray elevation ${top.el}`);
  assert.ok(Math.abs(top.yaw - 360) < 15 || top.yaw < 15, 'rolled top ray stays near yaw 0');
  // Pitched up 10°: forward elevation 10.
  const pp = (10 * Math.PI) / 180;
  near(viewAngles([Math.sin(pp / 2), 0, 0, Math.cos(pp / 2)]).el, 10, 1e-9);
});

test('frameUsable rejects ground, sky and strong roll', () => {
  const q = (ax, deg) => { const r = (deg * Math.PI) / 360; const v = [0, 0, 0, Math.cos(r)]; v[ax] = Math.sin(r); return v; };
  assert.ok(frameUsable([0, 0, 0, 1]));
  assert.ok(!frameUsable(q(0, -40)), 'looking down');
  assert.ok(!frameUsable(q(0, 70)), 'looking up');
  assert.ok(!frameUsable(q(2, 50)), 'rolled');
  assert.ok(frameUsable(q(2, 20)));
});

test('ProfileAcc keeps a per-bin median and a cap', () => {
  const acc = new ProfileAcc(3);
  acc.add(10.1, 5); acc.add(10.2, 6); acc.add(10.3, 100); acc.add(10.4, 7); // cap 3 -> 6, 100, 7
  acc.add(NaN, 1);
  const P = acc.profile();
  assert.equal(P[binOf(10.1)], 7);
  assert.equal(acc.coverageDeg(), BIN_DEG);
  assert.ok(Number.isNaN(acc.profile(4)[binOf(10.1)]), 'minN');
});

/** Synthetic image: sky colour above per-column skyline row, building below. */
function image(w, h, rowOf, { sky = [120, 170, 235], ground = [90, 80, 70], noise = 0, seed = 3 } = {}) {
  const r = rng(seed), a = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = y < rowOf(x) ? sky : ground, i = 4 * (y * w + x), n = noise * (r() - 0.5) * 2;
    a[i] = c[0] + n; a[i + 1] = c[1] + n; a[i + 2] = c[2] + n; a[i + 3] = 255;
  }
  return a;
}

test('segmentSky finds the skyline (blue sky, overcast sky, noise)', () => {
  const w = 160, h = 120, row = (x) => (x < 50 ? 60 : x < 100 ? 30 : 80);
  for (const [name, opts] of [
    ['blue', {}],
    ['overcast', { sky: [205, 208, 212], ground: [120, 118, 115] }],
    ['noisy', { noise: 4 }],
  ]) {
    const s = segmentSky(image(w, h, row, opts), w, h);
    assert.ok(s.ok, `${name}: ${s.reason}`);
    let bad = 0;
    for (let x = 0; x < w; x++) if (!(Math.abs(s.rows[x] - row(x)) <= 1)) bad++;
    assert.ok(bad <= 6, `${name}: ${bad} columns off`);
  }
});

test('segmentSky rejects frames without sky at the top (ground, wall, foliage)', () => {
  const w = 160, h = 120;
  assert.ok(!segmentSky(image(w, h, () => 0), w, h).ok, 'all ground');
  const foliage = image(w, h, () => 0, { ground: [60, 140, 50] });
  assert.ok(!segmentSky(foliage, w, h).ok, 'foliage');
  // Sky over the whole frame: no skyline.
  assert.ok(!segmentSky(image(w, h, () => h + 1), w, h).ok, 'only sky');
});

test('modelColumns + frameSamples give the true elevation of a synthetic skyline', () => {
  const w = 64, h = 64, P = perspective(60, 1), q = [0, 0, 0, 1];
  const key = [255, 0, 255];
  // Building whose top edge is at elevation 10° straight ahead: row = (1 - tan(10)/tan(30)) * h/2.
  const row = Math.round(((1 - Math.tan((10 * Math.PI) / 180) / Math.tan((30 * Math.PI) / 180)) * h) / 2);
  const rgba = image(w, h, (x) => (x < 32 ? row : h + 1), { sky: key, ground: [100, 100, 100] });
  const cols = modelColumns(rgba, w, h, P, q, key);
  assert.equal(cols.length, 32, 'only columns with geometry');
  for (const c of cols) assert.ok(c.el > 8 && c.el < 11, `el ${c.el}`);
  assert.ok(cols.every((c) => c.yaw > 330), 'left half is at negative yaw');
  const rows = new Float32Array(w).fill(NaN);
  rows[40] = row;
  const s = frameSamples(rows, w, h, P, q);
  assert.equal(s.length, 1);
  near(s[0].yaw, yawEl(rayDir(P, q, (40.5 / w) * 2 - 1, 0)).yaw, 0.5);
});

test('matchProfiles recovers the offset, with noise, bias and outliers', () => {
  const M = cityModel(1);
  for (const [theta, o] of [
    [0, {}],
    [12.3, { noise: 0.5 }],
    [-31.7, { noise: 1, bias: 2.5 }],
    [7, { noise: 0.5, outliers: 0.08 }],
  ]) {
    const r = matchProfiles(observe(M, theta, o), M, { theta0Deg: 0 });
    assert.ok(r.ok, `theta ${theta}: ${r.reason}`);
    near(angDiff(r.thetaDeg, theta), 0, 0.5, `theta ${theta}`);
    assert.ok(r.sigmaDeg >= 0.5 && r.sigmaDeg <= 5);
    if (o.bias) near(r.biasDeg, o.bias, 0.5, 'bias');
  }
});

test('matchProfiles: a large vertical bias (model ground height off) needs the line-height prior', () => {
  const M = cityModel(1);
  const obs = observe(M, 9, { noise: 0.5, bias: 7 });
  const r0 = matchProfiles(obs, M, { theta0Deg: 0 }); // default: bias clamped to ±4°, residuals stay large
  assert.equal(r0.ok, false, 'no prior: a 7° offset is not explained');
  near(r0.biasDeg, 4, 1e-9, 'clamped');
  const r = matchProfiles(obs, M, { theta0Deg: 0, biasDeg0: 6, maxBiasDeg: 8 }); // the user raised the line ~6°
  assert.ok(r.ok, r.reason);
  near(angDiff(r.thetaDeg, 9), 0, 0.5, 'theta');
  near(r.biasDeg, 7, 0.5, 'bias');
  const r2 = matchProfiles(obs, M, { theta0Deg: 0, maxBiasDeg: 8 }); // wider range alone also works
  assert.ok(r2.ok, r2.reason);
  near(r2.biasDeg, 7, 0.5, 'bias, wide range');
});

test('matchProfiles around a non-zero prior and across the 0/360 wrap', () => {
  const M = cityModel(2);
  const r = matchProfiles(observe(M, 350, { noise: 0.5 }), M, { theta0Deg: 340 });
  assert.ok(r.ok, r.reason);
  near(angDiff(r.thetaDeg, 350), 0, 0.5);
  assert.ok(r.thetaDeg >= -180 && r.thetaDeg < 180, 'wrapped to (-180, 180]');
  // Observed sector straddling north.
  const r2 = matchProfiles(observe(M, -5, { from: 300, span: 120, noise: 0.5 }), M, { theta0Deg: 0 });
  assert.ok(r2.ok, r2.reason);
  near(angDiff(r2.thetaDeg, -5), 0, 0.5);
});

test('matchProfiles with partial coverage: 120° ok, 60° rejected', () => {
  const M = cityModel(3);
  const r = matchProfiles(observe(M, 4, { from: 100, span: 120, noise: 0.5 }), M);
  assert.ok(r.ok, r.reason);
  near(r.thetaDeg, 4, 0.5);
  near(r.overlapDeg, 120, 1);
  const r2 = matchProfiles(observe(M, 4, { from: 100, span: 60, noise: 0.5 }), M);
  assert.ok(!r2.ok);
  assert.match(r2.reason, /overlap/);
  // Model with a hole (tiles missing): overlap counts only bins with both.
  const Mh = M.slice();
  for (let i = binOf(100); i < binOf(160); i++) Mh[i] = NaN;
  assert.ok(!matchProfiles(observe(M, 0, { from: 100, span: 120 }), Mh).ok, '60° of overlap left');
});

test('matchProfiles: flat horizon is not confident', () => {
  const M = emptyProfile().fill(1.5);
  const r = matchProfiles(observe(M, 10, { noise: 0.3 }), M);
  assert.ok(!r.ok);
  assert.match(r.reason, /flat/);
  // Gentle hills (std < 1.5°) are also too flat.
  const H = emptyProfile().map((_, i) => 2 + Math.sin((i * BIN_DEG * Math.PI) / 90));
  assert.ok(!matchProfiles(observe(H, 10, { noise: 0.3 }), H).ok);
});

test('matchProfiles: repetitive skyline is ambiguous, mismatching one is rejected', () => {
  // Identical blocks every 10°: offsets 10° apart look the same.
  const R = emptyProfile().map((_, i) => ((i * BIN_DEG) % 10 < 5 ? 15 : 5));
  const r = matchProfiles(observe(R, 3, { noise: 0.3 }), R);
  assert.ok(!r.ok);
  assert.match(r.reason, /ambiguous/);
  // A different city.
  const r2 = matchProfiles(observe(cityModel(9), 0, { noise: 0.3 }), cityModel(10));
  assert.ok(!r2.ok, 'different skyline must not match');
});

test('matchProfiles: sigma grows with noise and auto-lock needs a clean match', () => {
  const M = cityModel(4);
  const clean = matchProfiles(observe(M, 5, { noise: 0.2 }), M);
  const noisy = matchProfiles(observe(M, 5, { noise: 1.5, seed: 11 }), M);
  assert.ok(clean.ok && noisy.ok, `${clean.reason} ${noisy.reason}`);
  assert.ok(clean.sigmaDeg <= noisy.sigmaDeg, `${clean.sigmaDeg} <= ${noisy.sigmaDeg}`);
  assert.ok(clean.autoLock, 'clean 360° match auto-locks');
  const partial = matchProfiles(observe(M, 5, { from: 0, span: 100, noise: 0.2 }), M);
  assert.ok(partial.ok && !partial.autoLock, 'under 120° never auto-locks');
});

test('headingPitchQuat: heading clockwise, pitch up', () => {
  const v = yawEl(rayDir(perspective(60, 1), headingPitchQuat(90, 10), 0, 0));
  near(v.yaw, 90, 1e-9); near(v.el, 10, 1e-9);
  const w = yawEl(rayDir(perspective(60, 1), headingPitchQuat(-30, 0), 0, 0));
  near(w.yaw, 330, 1e-9);
});

test('end to end: synthetic frames while turning (with roll) -> segmentation -> profile -> match', () => {
  const M = cityModel(5), theta = 23.5, w = 160, h = 120, P = perspective(45, w / h);
  const acc = new ProfileAcc();
  let used = 0;
  for (let yaw = 0; yaw < 360; yaw += 12) {
    // Hand-held: pitch 5-15 deg, roll +-8 deg.
    const roll = 8 * Math.sin(yaw / 40), rr = (roll * Math.PI) / 360;
    const q = quatMul(headingPitchQuat(yaw, 5 + 10 * Math.abs(Math.sin(yaw / 70))), [0, 0, Math.sin(rr), Math.cos(rr)]);
    if (!frameUsable(q)) continue;
    const seg = segmentSky(synthFrame(M, P, q, w, h, theta), w, h);
    if (!seg.ok) continue;
    used++;
    acc.addAll(frameSamples(seg.rows, w, h, P, q));
  }
  assert.ok(used >= 20, `frames used ${used}`);
  assert.ok(acc.coverageDeg() > 300, `coverage ${acc.coverageDeg()}`);
  const r = matchProfiles(acc.profile(), M, { theta0Deg: 10 });
  assert.ok(r.ok, r.reason);
  near(angDiff(r.thetaDeg, theta), 0, 0.5, 'theta');
});
