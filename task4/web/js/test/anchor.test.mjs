import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GpsCompassFusion, aimAtOffset, enBearingDeg, orientationQuaternion, quatHeadingDeg, quatMul, standAtOffset, yawQuaternion,
} from '../fusion.js';
import { bearingDeg, distanceM, llToEnu } from '../geo.js';

const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
// The FJFI demo anchors: the statue and the organizer's alternative.
const STATUE = { lat: 50.1028700, lon: 14.4029233 }, ALT = { lat: 50.1028922, lon: 14.4028053 };

test('enBearingDeg: N, E, S, W and the geodesic bearing between the FJFI anchors', () => {
  const o = { e: 0, n: 0 };
  assert.equal(enBearingDeg(o, { e: 0, n: 5 }), 0);
  assert.equal(enBearingDeg(o, { e: 5, n: 0 }), 90);
  assert.equal(enBearingDeg(o, { e: 0, n: -5 }), 180);
  assert.equal(enBearingDeg(o, { e: -5, n: 0 }), 270);
  const a = llToEnu(STATUE.lat, STATUE.lon, STATUE), b = llToEnu(ALT.lat, ALT.lon, STATUE);
  assert.ok(angDiff(enBearingDeg(a, b), bearingDeg(STATUE, ALT)) < 1e-6);
  assert.ok(Math.abs(Math.hypot(b.e - a.e, b.n - a.n) - distanceM(STATUE, ALT)) < 1e-6);
  assert.ok(distanceM(STATUE, ALT) > 8 && distanceM(STATUE, ALT) < 9.5);
});

test('standAtOffset: the fused pose lands on the point, the yaw correction is kept', () => {
  const f = new GpsCompassFusion();
  f.addGps({ e: 12.3, n: -4.5, accuracyM: 4, t: 1000 });
  f.setManualOffset({ de: 1, dn: 2, dyawDeg: 7 });
  const pt = { e: -3, n: 8 };
  f.setManualOffset(standAtOffset(f.manualOffset(), f.pose(), pt));
  const p = f.pose();
  assert.ok(Math.hypot(p.e - pt.e, p.n - pt.n) < 1e-9);
  assert.equal(f.manualOffset().dyawDeg, 7);
  // Tapping again at the same spot changes nothing.
  const again = standAtOffset(f.manualOffset(), f.pose(), pt);
  assert.ok(Math.abs(again.de - f.manualOffset().de) < 1e-9 && Math.abs(again.dn - f.manualOffset().dn) < 1e-9);
});

test('aimAtOffset: the rendered view heading becomes the A-to-B bearing (camera AR yaw chain)', () => {
  const a = { e: 0, n: 0 }, b = llToEnu(ALT.lat, ALT.lon, STATUE);
  const want = enBearingDeg(a, b);
  // ar-basic cameraQuaternion: yaw(compass offset + manual yaw) * q(device orientation), at several tilts.
  for (const [alpha, beta, gamma, compassOff, dyaw] of [[0, 80, 0, 0, 0], [123, 70, 5, -12, 30], [300, 85, -8, 170, -175], [45, 60, 0, 3, 179]]) {
    const view = (yaw) => quatHeadingDeg(quatMul(yawQuaternion(compassOff + yaw), orientationQuaternion(alpha, beta, gamma, 0)));
    const off = { de: 2, dn: -1, dyawDeg: dyaw };
    const next = aimAtOffset(off, view(dyaw), a, b);
    assert.ok(angDiff(view(next.dyawDeg), want) < 1e-6, `alpha ${alpha}: ${view(next.dyawDeg)} vs ${want}`);
    assert.ok(next.dyawDeg > -180 && next.dyawDeg <= 180, `wrapped ${next.dyawDeg}`);
    assert.equal(next.de, 2); assert.equal(next.dn, -1);
  }
});

test('aimAtOffset: already aimed right -> no change; 10 deg off -> 10 deg correction', () => {
  const a = { e: 0, n: 0 }, b = { e: 5, n: 5 }; // bearing 45
  assert.ok(Math.abs(aimAtOffset({ de: 0, dn: 0, dyawDeg: 0 }, 45, a, b).dyawDeg) < 1e-9);
  assert.ok(Math.abs(aimAtOffset({ de: 0, dn: 0, dyawDeg: 0 }, 35, a, b).dyawDeg - 10) < 1e-9);
  assert.ok(Math.abs(aimAtOffset({ de: 0, dn: 0, dyawDeg: 5 }, 55, a, b).dyawDeg + 5) < 1e-9);
  assert.ok(Math.abs(aimAtOffset({}, 350, a, { e: 0, n: 5 }).dyawDeg - 10) < 1e-9); // across north
});
