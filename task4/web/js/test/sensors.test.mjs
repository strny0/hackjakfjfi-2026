import { test } from 'node:test';
import assert from 'node:assert/strict';

// Minimal Chrome-Android-like environment: separate absolute and relative orientation events, no iOS permission API.
let now = 0;
Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true, writable: true });
globalThis.window = Object.assign(new EventTarget(), { ondeviceorientationabsolute: null });
globalThis.DeviceOrientationEvent = function DeviceOrientationEvent() {};

const { startSensors } = await import('../sensors.js');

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

test('Android with onRelativeOrientation: a fresh relative sample becomes the gyro reference', () => {
  now = 2000;
  const { got, stop } = start(true);
  fire('deviceorientation', { alpha: 200, absolute: false });
  now += 16;
  fire('deviceorientationabsolute', { alpha: 90, absolute: true });
  stop();
  assert.equal(got.rel.length, 1);
  assert.equal(got.rel[0].absolute, false);
  assert.equal(got.rel[0].alpha, 200);
  // onOrientation still gets the absolute event (WebXR's compass heading comes from it).
  assert.deepEqual(got.orient.map((o) => o.absolute), [true]);
  assert.equal(got.headings.length, 1);
  assert.equal(got.headings[0].deg, 270);
  assert.equal(got.headings[0].ref, 160);
  // compass - gyro offset = rel alpha - abs alpha, independent of where the relative frame's zero is.
  assert.equal(got.headings[0].deg - got.headings[0].ref, 200 - 90);
});

test('a stale relative sample is not used; a relative event flagged absolute is ignored', () => {
  now = 5000;
  const { got, stop } = start(true);
  fire('deviceorientation', { alpha: 200, absolute: false });
  now += 400;
  fire('deviceorientationabsolute', { alpha: 90, absolute: true });
  fire('deviceorientation', { alpha: 10, absolute: true }); // Firefox-style absolute deviceorientation
  fire('deviceorientationabsolute', { alpha: 95, absolute: true });
  stop();
  assert.equal(got.rel.length, 1);
  assert.deepEqual(got.headings.map((h) => h.ref), [undefined, undefined]);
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
