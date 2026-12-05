import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPins, compassNeedsCheck, deviceTag, fmtAccuracy, guidedStep, loadSaved, logLabel, nearestPins, nextRunName, persistSaved, storageKey,
} from '../ar/calib-ui.js';
import { Calibrator } from '../core/calib.js';

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};

test('fmtAccuracy', () => {
  assert.equal(fmtAccuracy(null), null);
  assert.equal(fmtAccuracy({ sigmaPosM: 0.43, sigmaThetaDeg: 1.2 }), '± 0.4 m · ± 1°');
  assert.equal(fmtAccuracy({ sigmaPosM: 12.6, sigmaThetaDeg: 0.46 }), '± 13 m · ± 0.5°');
  assert.equal(fmtAccuracy({ sigmaPosM: Infinity, sigmaThetaDeg: 8 }), '± ? m · ± 8°');
});

test('compassNeedsCheck: ignored, or wide spread with enough samples', () => {
  assert.equal(compassNeedsCheck(null), false);
  assert.equal(compassNeedsCheck({ compassIgnored: true, compass: null }), true);
  assert.equal(compassNeedsCheck({ compass: { n: 30, spreadDeg: 40 } }), true);
  assert.equal(compassNeedsCheck({ compass: { n: 5, spreadDeg: 40 } }), false);
  assert.equal(compassNeedsCheck({ compass: { n: 30, spreadDeg: 10 } }), false);
});

test('saved landmarks round-trip through storage in calibrator.toJSON() format', () => {
  const st = memStorage();
  assert.deepEqual(loadSaved(st, 'x'), []);
  const cal = new Calibrator();
  cal.setLandmark('cp0', [1, 0, -2], [10, 20], { sigma: 0.3, label: 'Gate' });
  cal.setLandmark('tap1', [3, 0, -2], [12, 21], { sigma: 0.4, label: 'Point 1' });
  persistSaved(st, 'x', cal.toJSON().landmarks);
  assert.ok(st.m.has(storageKey('x')));
  const back = loadSaved(st, 'x');
  assert.deepEqual(back.map((l) => [l.id, l.q, l.label, l.sigma]), [['cp0', [10, 20], 'Gate', 0.3], ['tap1', [12, 21], 'Point 1', 0.4]]);
  assert.deepEqual(loadSaved(st, 'other'), []);
  persistSaved(st, 'x', []);
  assert.ok(!st.m.has(storageKey('x')));
  st.setItem(storageKey('bad'), '{not json');
  assert.deepEqual(loadSaved(st, 'bad'), []);
  assert.deepEqual(loadSaved(null, 'x'), []);
});

test('buildPins: calibration points plus non-duplicate saved landmarks', () => {
  const cps = [{ id: 'cp0', label: 'Gate', en: [0, 0] }];
  const saved = [
    { id: 'cp0', q: [0, 0], label: 'Gate' },          // same id
    { id: 'tapA', q: [0.2, 0.1], label: 'Near gate' }, // within 0.5 m of a point
    { id: 'tapB', q: [8, 3], label: 'Corner', sigma: 0.4 },
  ];
  const pins = buildPins(cps, saved);
  assert.deepEqual(pins.map((p) => [p.id, p.kind]), [['cp0', 'cp'], ['tapB', 'saved']]);
  assert.deepEqual(pins[1].en, [8, 3]);
  assert.equal(pins[1].sigma, 0.4);
});

test('nearestPins: nearest first, capped; no position keeps the order', () => {
  const pins = [0, 50, 10, 30, 20, 40, 60].map((e, i) => ({ id: i, en: [e, 0] }));
  assert.deepEqual(nearestPins(pins, [21, 0], 3).map((p) => p.id), [4, 3, 2]);
  assert.equal(nearestPins(pins, [0, 0]).length, 6);
  assert.deepEqual(nearestPins(pins, null, 2).map((p) => p.id), [0, 1]);
});

test('nextRunName counts up per AR start and survives broken storage', () => {
  const st = memStorage();
  assert.equal(nextRunName(st), 'R1');
  assert.equal(nextRunName(st), 'R2');
  assert.equal(nextRunName(null), 'R1');
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(nextRunName(broken), 'R1');
});

test('logLabel: mode-site-run-device, run name sanitised', () => {
  const android = 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36';
  assert.equal(deviceTag(android), 'android');
  assert.equal(deviceTag('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)'), 'ios');
  assert.equal(deviceTag('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'desktop');
  assert.equal(logLabel({ mode: 'webxr', siteId: 'ntk', runName: 'R3', ua: android }), 'webxr-ntk-R3-android');
  assert.equal(logLabel({ mode: 'xrsim', siteId: 'ntk', runName: ' a b/c ', ua: '' }), 'xrsim-ntk-a_b_c-desktop');
  assert.equal(logLabel({ mode: 'webxr', siteId: 'ntk', runName: '', ua: '' }), 'webxr-ntk-run-desktop');
});

test('guidedStep: the first unmarked step, -1 when none or all done', () => {
  const steps = [{ id: 'cp0' }, { id: 'cp1' }];
  const has = (...ids) => (id) => ids.includes(id);
  assert.equal(guidedStep(null, has()), -1);
  assert.equal(guidedStep([], has()), -1);
  assert.equal(guidedStep(steps, has()), 0);
  assert.equal(guidedStep(steps, has('cp0')), 1);
  assert.equal(guidedStep(steps, has('cp1')), 0); // undo of mark 1 only: redo it first
  assert.equal(guidedStep(steps, has('cp0', 'cp1')), -1);
});
