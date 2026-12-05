import { test } from 'node:test';
import assert from 'node:assert/strict';

// Minimal Chrome-Android-like environment: separate absolute and relative orientation events, no iOS permission API.
let now = 0;
Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true, writable: true });
globalThis.window = Object.assign(new EventTarget(), { ondeviceorientationabsolute: null });
globalThis.DeviceOrientationEvent = function DeviceOrientationEvent() {};

const { startSensors } = await import('../ar/sensors.js');

function fire(type, fields) {
  const ev = new Event(type);
  Object.assign(ev, { beta: 80, gamma: 0, ...fields });
  window.dispatchEvent(ev);
}

function start(withRel) {
  const got = { headings: [], orient: [], rel: [] };
  const stop = startSensors({
    onHeading: (deg, t, ref) => got.headings.push({ deg, t, ref }),
    onOrientation: (o) => got.orient.push(o),
    ...(withRel ? { onRelativeOrientation: (o) => got.rel.push(o) } : {}),
  });
  return { got, stop };
}

test('Android without onRelativeOrientation: absolute heading only, no gyro reference', () => {
  now = 1000;
  const { got, stop } = start(false);
  fire('deviceorientation', { alpha: 200, absolute: false });
  fire('deviceorientationabsolute', { alpha: 90, absolute: true });
  stop();
  assert.equal(got.headings.length, 1);
  assert.equal(got.headings[0].deg, 270);
  assert.equal(got.headings[0].ref, undefined);
  assert.equal(got.orient.length, 1);
  assert.equal(got.orient[0].absolute, true);
});

test('Android with onRelativeOrientation: the relative sample becomes the gyro reference once it has moved', () => {
  now = 2000;
  const { got, stop } = start(true);
  fire('deviceorientation', { alpha: 199, absolute: false });
  fire('deviceorientationabsolute', { alpha: 89, absolute: true }); // relative alpha has not moved yet: no reference
  fire('deviceorientation', { alpha: 200, absolute: false });
  now += 16;
  fire('deviceorientationabsolute', { alpha: 90, absolute: true });
  stop();
  assert.equal(got.rel.length, 2);
  assert.equal(got.rel[1].absolute, false);
  assert.equal(got.rel[1].alpha, 200);
  // onOrientation still gets the absolute event (WebXR's compass heading comes from it).
  assert.deepEqual(got.orient.map((o) => o.absolute), [true, true]);
  assert.deepEqual(got.headings.map((h) => h.ref), [undefined, 160]);
  assert.equal(got.headings[1].deg, 270);
  // compass - gyro offset = rel alpha - abs alpha, independent of where the relative frame's zero is.
  assert.equal(got.headings[1].deg - got.headings[1].ref, 200 - 90);
});

test('a quiet relative stream (phone still) keeps the reference for 30 s; an absolute-flagged one is ignored', () => {
  now = 5000;
  const { got, stop } = start(true);
  fire('deviceorientation', { alpha: 199, absolute: false });
  fire('deviceorientation', { alpha: 200, absolute: false });
  now += 10000; // Chromium sends no relative events while the phone does not turn
  fire('deviceorientationabsolute', { alpha: 90, absolute: true });
  fire('deviceorientation', { alpha: 10, absolute: true }); // Firefox-style absolute deviceorientation
  fire('deviceorientationabsolute', { alpha: 95, absolute: true });
  now += 25000; // 35 s without a relative sample: the stream counts as dead
  fire('deviceorientationabsolute', { alpha: 95, absolute: true });
  stop();
  assert.equal(got.rel.length, 2);
  assert.deepEqual(got.headings.map((h) => h.ref), [160, 160, undefined]);
});

test('a relative stream that never moves (no gyro) is never used as reference', () => {
  now = 50000;
  const { got, stop } = start(true);
  for (let i = 0; i < 5; i++) {
    fire('deviceorientation', { alpha: 0, absolute: false });
    fire('deviceorientationabsolute', { alpha: 90 + 30 * i, absolute: true });
    now += 16;
  }
  stop();
  assert.ok(got.headings.every((h) => h.ref === undefined));
});

test('stop() removes the relative listener', () => {
  now = 9000;
  const { got, stop } = start(true);
  stop();
  fire('deviceorientation', { alpha: 200, absolute: false });
  fire('deviceorientationabsolute', { alpha: 90, absolute: true });
  assert.equal(got.rel.length, 0);
  assert.equal(got.headings.length, 0);
});
