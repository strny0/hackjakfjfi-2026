import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOSE_RAMP, DOSE_ALPHA_MAX, rampColor, rampLut, rampCss, doseT, doseAlpha, decodeDoseGrid, makeDoseSampler,
  pitProfile, pitSpec, pitRadius, fmtDose, fmtLen, labelHeight, hotspotName, spectrumUnconfirmed, stakeoutPegs,
} from '../core/overlay-math.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('rampColor hits the stops and interpolates between them', () => {
  assert.deepEqual(rampColor(0).map((v) => Math.round(v * 255)), [0x1d, 0x4e, 0x89]);
  assert.deepEqual(rampColor(1).map((v) => Math.round(v * 255)), [0xff, 0xe4, 0xec]);
  assert.deepEqual(rampColor(-3), rampColor(0));
  assert.deepEqual(rampColor(7), rampColor(1));
  const [t0, c0] = DOSE_RAMP[2], [t1, c1] = DOSE_RAMP[3];
  const mid = rampColor((t0 + t1) / 2), a = rampColor(t0), b = rampColor(t1);
  mid.forEach((v, k) => close(v, (a[k] + b[k]) / 2, 1e-12));
  assert.ok(c0 !== c1);
});

test('doseT is log-normalised and clamped', () => {
  close(doseT(1, 0.1, 10), 0.5);
  assert.equal(doseT(0.01, 0.1, 10), 0);
  assert.equal(doseT(1e3, 0.1, 10), 1);
  assert.equal(doseT(0, 0.1, 10), 0);
  assert.equal(doseT(NaN, 0.1, 10), 0);
  assert.equal(doseT(1, 10, 10), 0); // degenerate legend
});

test('doseAlpha: background invisible, monotone, saturates at DOSE_ALPHA_MAX', () => {
  assert.equal(doseAlpha(0), 0);
  assert.equal(doseAlpha(0.15), 0);
  close(doseAlpha(0.85), DOSE_ALPHA_MAX);
  close(doseAlpha(1), DOSE_ALPHA_MAX);
  let prev = -1;
  for (let t = 0; t <= 1; t += 0.01) { const a = doseAlpha(t); assert.ok(a >= prev); prev = a; }
});

test('rampLut carries colour and alpha; rampCss lists every stop', () => {
  const lut = rampLut(256);
  assert.equal(lut.length, 1024);
  assert.equal(lut[3], 0);                                   // alpha at t = 0
  assert.equal(lut[255 * 4 + 3], Math.round(DOSE_ALPHA_MAX * 255));
  assert.deepEqual([...lut.slice(1020, 1023)], [0xff, 0xe4, 0xec]);
  const css = rampCss();
  assert.match(css, /^linear-gradient\(to right, #1d4e89 0%, /);
  assert.equal(css.split('#').length - 1, DOSE_RAMP.length);
});

test('decodeDoseGrid flips rows to south-first and fills no-data', () => {
  // 3 x 2, row 0 = north
  const g = decodeDoseGrid({ nx: 3, ny: 2, values: [1, 2, null, -0.5, 0, 0.5] });
  assert.deepEqual([...g.value], [-0.5, 0, 0.5, 1, 2, -0.5]);
  assert.deepEqual([...g.mask], [1, 1, 1, 1, 1, 0]);
  assert.equal(g.min, -0.5);
  assert.equal(g.max, 2);
  assert.throws(() => decodeDoseGrid({ nx: 3, ny: 2, values: [1, 2] }));
});

test('pitProfile: 1 at the centre, 0 at the rim, monotone decreasing', () => {
  close(pitProfile(0), 1);
  close(pitProfile(1), 0);
  assert.equal(pitProfile(1.5), 0);
  let prev = 2;
  for (let r = 0; r <= 1; r += 0.02) { const f = pitProfile(r); assert.ok(f < prev && f >= 0); prev = f; }
  // the rim is a real edge: still sloped at rho -> 1 (not a flat dimple)
  assert.ok((pitProfile(0.95) - pitProfile(1)) / 0.05 > 0.2);
});

test('pitSpec: radius from radius_m on the site scale, flat footprint and "depth not estimated" without depth_m', () => {
  const p = { id: 1, nuclide: 'Co-60', peak_uSv_h: 49.59, radius_m: 2.2568 };
  const s = pitSpec(p, { scale: 1, markScale: 1 });
  close(s.radius, 2.2568);
  assert.equal(s.depthKnown, false);
  assert.equal(s.depth, 0); // never a visual depth that reads as an estimate
  assert.deepEqual(s.label, { kicker: 'DIG ZONE 1', title: 'Co-60 · 49.6 µSv/h', detail: 'Ø 4.5 m · depth not estimated' });
  assert.equal(pitSpec({ ...p, depth_m: null }).depth, 0);
  const room = pitSpec(p, { scale: 0.03, markScale: 0.1 });
  close(room.radius, 2.2568 * 0.03);
  close(room.depth, s.depth * 0.1);
  assert.equal(room.ringStep, undefined);
});

test('pitRadius: clamps to 0.5..3 m, defaults to 1 m, applies the site scale, and equals pitSpec.radius', () => {
  close(pitRadius({ radius_m: 0.1 }), 0.5);
  close(pitRadius({ radius_m: 9 }), 3);
  close(pitRadius({}), 1);
  close(pitRadius({ radius_m: 2 }, { scale: 0.5 }), 1);
  for (const r of [0.2, 1.7, 4]) close(pitRadius({ radius_m: r }, { scale: 0.03 }), pitSpec({ radius_m: r }, { scale: 0.03 }).radius);
});

test('pitSpec: clamps huge zones (label says >=) and uses depth_m when present', () => {
  const big = pitSpec({ id: 2, nuclide: 'Cs-137', peak_uSv_h: 9.5, radius_m: 5.29 });
  close(big.radius, 3);
  assert.equal(big.label.detail, 'Ø ≥6.0 m · depth not estimated');
  const deep = pitSpec({ id: 3, nuclide: 'unknown', peak_uSv_h: 0.5, radius_m: 0.1, depth_m: 0.35 });
  assert.equal(deep.depthKnown, true);
  close(deep.depth, 0.35);
  close(deep.radius, 0.5);
  assert.deepEqual(deep.label, { kicker: 'DIG ZONE 3', title: 'Unidentified · 0.50 µSv/h', detail: 'Ø 1.0 m · dig ≈ 35 cm' });
});

test('formatters and label sizing', () => {
  assert.equal(fmtDose(123.4), '123 µSv/h');
  assert.equal(fmtDose(9.502), '9.50 µSv/h');
  assert.equal(fmtDose(0.16), '0.16 µSv/h');
  assert.equal(fmtDose(undefined), '-');
  assert.equal(fmtLen(0.354), '35 cm');
  assert.equal(fmtLen(4.51), '4.5 m');
  assert.equal(labelHeight(0.1), 0.035);
  close(labelHeight(10), 0.5);
  assert.equal(labelHeight(1000), 1.6);
});

test('hotspotName: label first, nuclide fallback for old geojson, spectrum-unconfirmed marked', () => {
  // old geojson: no label / spectrum_consistent
  assert.equal(hotspotName({ nuclide: 'Co-60' }), 'Co-60');
  assert.equal(hotspotName({ nuclide: 'unknown' }), 'unknown nuclide');
  assert.equal(hotspotName({}, 'Unidentified'), 'Unidentified');
  assert.equal(spectrumUnconfirmed({ nuclide: 'Co-60' }), false);
  // new fields
  assert.equal(hotspotName({ nuclide: 'Cs-137', label: 'Cs-137', spectrum_consistent: true }), 'Cs-137');
  assert.equal(hotspotName({ nuclide: 'Co-60', label: 'H*(10) anomaly, not confirmed by spectrum', spectrum_consistent: false }),
    '⚠ H*(10) anomaly, not confirmed by spectrum');
  assert.equal(hotspotName({ nuclide: 'Co-60', spectrum_consistent: false }), '⚠ Co-60 (not confirmed by spectrum)');
  assert.equal(hotspotName({ nuclide: 'Co-60', label: '  ', spectrum_consistent: null }), 'Co-60');
  assert.equal(spectrumUnconfirmed({ spectrum_consistent: false }), true);
  // the pit label uses it too
  assert.equal(pitSpec({ id: 1, nuclide: 'Co-60', label: 'H*(10) anomaly, not confirmed by spectrum', spectrum_consistent: false, peak_uSv_h: 49.59 }).label.title,
    '⚠ H*(10) anomaly, not confirmed by spectrum · 49.6 µSv/h');
});

test('makeDoseSampler maps site ENU to the grid cell (row 0 south), null outside / no-data', () => {
  const g = decodeDoseGrid({ nx: 2, ny: 2, values: [1, null, 0, -1] }); // north row first: NW=1, NE=nodata, SW=0, SE=-1
  const s = makeDoseSampler(g, [[0, 0], [10, 0], [10, 10], [0, 10]]);
  close(s(2, 2), 1);     // SW 10^0
  close(s(7, 2), 0.1);   // SE 10^-1
  close(s(2, 7), 10);    // NW 10^1
  assert.equal(s(7, 7), null);
  assert.equal(s(-1, 2), null);
  assert.equal(s(2, 10), null);
  assert.equal(s(NaN, 2), null);
});

test('stakeoutPegs: spacing, closed-ring wrap, tiny ring, numbering', () => {
  const sq = [{ x: 0, z: 0 }, { x: 12, z: 0 }, { x: 12, z: 12 }, { x: 0, z: 12 }];
  const pegs = stakeoutPegs([sq], 3);
  assert.equal(pegs.length, 16); // 48 m / 3 m
  assert.deepEqual(pegs.map((p) => p.n), Array.from({ length: 16 }, (_, i) => i + 1));
  close(pegs[0].x, 0); close(pegs[0].z, 0);
  close(pegs[1].x, 3); close(pegs[1].z, 0);
  close(pegs[5].x, 12); close(pegs[5].z, 3); // turns the corner
  close(pegs[15].x, 0); close(pegs[15].z, 3); // last peg is one step before the wrap, not on the start
  assert.equal(stakeoutPegs([[...sq, { ...sq[0] }]], 3).length, 16); // repeated closing vertex ignored
});

test('stakeoutPegs: tiny ring gets 3 pegs, numbering continues across rings, junk is skipped', () => {
  const tiny = [{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 1, z: 1 }, { x: 0, z: 1 }];
  const big = [{ x: 10, z: 10 }, { x: 16, z: 10 }, { x: 16, z: 16 }, { x: 10, z: 16 }];
  const pegs = stakeoutPegs([tiny, [{ x: 5, z: 5 }], big], 3);
  assert.equal(pegs.length, 3 + 8);
  assert.deepEqual(pegs.map((p) => p.n), Array.from({ length: 11 }, (_, i) => i + 1));
  assert.deepEqual(stakeoutPegs([], 3), []);
  assert.deepEqual(stakeoutPegs(undefined), []);
});
