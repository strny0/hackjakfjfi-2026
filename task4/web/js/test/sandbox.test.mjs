import test from 'node:test';
import assert from 'node:assert/strict';
import { createSandbox, dropWait, fmtDist, fmtDose, labelHeightM, markerEvent, testDrop } from '../ar/sandbox.js';

const seq = (...v) => { let i = 0; return () => v[i++ % v.length]; };

test('testDrop: 2-4 m straight ahead along the heading, no sideways offset at rnd 0.5', () => {
  for (const [h, de, dn] of [[0, 0, 1], [90, 1, 0], [180, 0, -1], [270, -1, 0]]) {
    const d = testDrop({ e: 10, n: -5, headingDeg: h }, seq(0, 0.5, 0)); // ahead 2 m
    assert.ok(Math.abs(d.e - (10 + 2 * de)) < 1e-9 && Math.abs(d.n - (-5 + 2 * dn)) < 1e-9, `${h}: ${d.e},${d.n}`);
    const far = testDrop({ e: 0, n: 0, headingDeg: h }, seq(0.999999, 0.5, 0));
    assert.ok(Math.abs(Math.hypot(far.e, far.n) - 4) < 1e-4);
  }
});

test('testDrop: sideways offset to the right of the heading, at most 0.6 m', () => {
  const d = testDrop({ e: 0, n: 0, headingDeg: 0 }, seq(0, 1, 0)); // facing north, full right offset
  assert.ok(Math.abs(d.e - 0.6) < 1e-9 && Math.abs(d.n - 2) < 1e-9);
  const w = testDrop({ e: 0, n: 0, headingDeg: 90 }, seq(0, 0, 0)); // facing east, full left offset = north
  assert.ok(Math.abs(w.e - 2) < 1e-9 && Math.abs(w.n - 0.6) < 1e-9);
});

test('testDrop: dose log-uniform in 0.1-5 µSv/h, rounded to 0.01', () => {
  assert.equal(testDrop({ e: 0, n: 0, headingDeg: 0 }, seq(0.5, 0.5, 0)).uSv_h, 0.1);
  assert.equal(testDrop({ e: 0, n: 0, headingDeg: 0 }, seq(0.5, 0.5, 0.9999999)).uSv_h, 5);
  for (let i = 0; i < 200; i++) {
    const v = testDrop({ e: 0, n: 0, headingDeg: 0 }).uSv_h;
    assert.ok(v >= 0.1 && v <= 5 && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, String(v));
  }
});

test('fmtDose / fmtDist', () => {
  assert.equal(fmtDose(0.134), '0.13');
  assert.equal(fmtDose(2.66), '2.7');
  assert.equal(fmtDist(2.345), '2.3 m');
  assert.equal(fmtDist(12.6), '13 m');
});

test('labelHeightM: 48 px on screen when close, at most 0.25 m when far, 0.25 m without a projection', () => {
  const p5 = 1 / Math.tan((60 / 2) * Math.PI / 180), px = 900; // 60° vertical fov, 900 px tall view
  const onScreenPx = (d) => (labelHeightM(d, p5, px) * p5 * px) / (2 * d);
  assert.ok(Math.abs(onScreenPx(1.4) - 48) < 1e-9);
  assert.ok(Math.abs(onScreenPx(0.5) - 48) < 1e-9);
  assert.equal(labelHeightM(20, p5, px), 0.25);
  assert.ok(onScreenPx(20) < 48);
  assert.equal(labelHeightM(1, 0, px), 0.25);
  assert.equal(labelHeightM(1, p5, undefined), 0.25);
});

test('dropWait: no drop without a finite position, or before the overlay is shown (no heading yet)', () => {
  assert.match(dropWait(null, true), /position/);
  assert.match(dropWait({ e: NaN, n: 0 }, true), /position/);
  assert.match(dropWait({ e: 0, n: Infinity }, true), /position/);
  assert.match(dropWait({ e: 1, n: 2 }, false), /heading/);
  assert.equal(dropWait({ e: 1, n: 2 }, true), '');
});

test('markerEvent: the recorder event shape', () => {
  const ev = markerEvent({ id: 3, e: 1, n: 2, uSv_h: 0.5, obj: {} }, { e: 0, n: 0, headingDeg: 90 }, { p: [1, 2, 3], q: [0, 0, 0, 1], yaw: 0.1, t: 9 });
  assert.deepEqual(ev, { k: 'event', name: 'test-marker', id: 3, e: 1, n: 2, uSv_h: 0.5,
    user: { e: 0, n: 0, headingDeg: 90, accuracyM: null }, xr: { p: [1, 2, 3], q: [0, 0, 0, 1], yaw: 0.1 } });
  assert.equal(markerEvent({ id: 1, e: 0, n: 0, uSv_h: 1 }, { e: 0, n: 0, headingDeg: 0, accuracyM: 3 }, null).xr, null);
});

// Minimal DOM and THREE stand-ins: just what createSandbox touches.
class Node0 {
  constructor() { this.children = []; this.hidden = false; this.disabled = false; this.textContent = ''; this.listeners = {}; this.parent = null; }
  append(...xs) { for (const x of xs) if (typeof x === 'object') { x.parent = this; this.children.push(x); } }
  prepend(...xs) { this.append(...xs); }
  replaceChildren(...xs) { this.children = []; this.append(...xs); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  get isConnected() { return !!this.parent; }
  setAttribute() {}
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  getContext() { return new Proxy({}, { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true; } }); }
}
class Obj3 {
  constructor() { this.children = []; this.position = { set() {} }; this.center = { set() {} }; this.scale = { set() {} }; }
  add(...c) { this.children.push(...c); }
  remove(c) { this.children = this.children.filter((x) => x !== c); }
  rotateX() { return this; }
  traverse(f) { f(this); for (const c of this.children) c.traverse(f); }
  dispose() { this.disposed = true; }
}
const THREE = new Proxy({}, { get: () => Obj3 });

function sandboxFixture(pose, shown = true) {
  globalThis.document = { createElement: () => new Node0() };
  const page = new Node0(), root = new Obj3(), events = [];
  const sbx = createSandbox({ THREE, root, mount: (n) => page.append(n), getPose: () => pose.current, rec: { push: (e) => events.push(e) }, isShown: () => shown });
  const find = (cls, n = sbx.panel) => (n.className?.split(' ').includes(cls) ? n : n.children.map((c) => find(cls, c)).find(Boolean));
  return { sbx, root, page, events, find };
}

test('createSandbox: drop needs a pose (button disabled, nothing logged), clear() empties and logs', () => {
  const pose = { current: null };
  const { sbx, root, page, events, find } = sandboxFixture(pose);
  try {
    assert.equal(sbx.drop(), null);
    assert.equal(find('sbx-drop').disabled, true);
    assert.match(find('sbx-status').textContent, /Waiting for position/);
    pose.current = { e: NaN, n: 0, headingDeg: 0 };
    assert.equal(sbx.drop(), null);
    assert.equal(events.length, 0);
    pose.current = { e: 10, n: 20, headingDeg: 0 };
    const m = sbx.drop();
    assert.ok(m && m.n > 20 && sbx.markers.length === 1);
    assert.equal(find('sbx-drop').disabled, false);
    assert.equal(find('sbx-clear').hidden, false);
    assert.equal(find('sbx-list').children.length, 1);
    assert.equal(events[0].name, 'test-marker');
    const group = root.children[0];
    assert.equal(group.children.length, 1);
    sbx.clear();
    assert.equal(sbx.markers.length, 0);
    assert.equal(group.children.length, 0);
    assert.equal(find('sbx-clear').hidden, true);
    assert.deepEqual(events.at(-1), { k: 'event', name: 'test-markers-clear' });
  } finally { sbx.dispose(); }
  assert.equal(root.children.length, 0);
  assert.equal(page.children.length, 0);
});

test('createSandbox: no drop before the overlay is shown', () => {
  const { sbx, events, find } = sandboxFixture({ current: { e: 0, n: 0, headingDeg: 0 } }, false);
  try {
    assert.equal(sbx.drop(), null);
    assert.equal(events.length, 0);
    assert.match(find('sbx-status').textContent, /heading/);
  } finally { sbx.dispose(); }
});
