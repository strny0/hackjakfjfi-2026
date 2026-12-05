import test from 'node:test';
import assert from 'node:assert/strict';
import { TOUR_KEY, TOUR_STEPS, tourDecision, markTourSeen, tourStep } from '../tour-core.js';

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

test('TOUR_STEPS: what, upload, overview, 3D, AR, sharing', () => {
  assert.deepEqual(TOUR_STEPS.map((s) => s.id), ['what', 'upload', 'overview', 'explore', 'ar', 'share']);
  for (const s of TOUR_STEPS) { assert.ok(s.title && s.text, s.id); assert.ok(!/[—–]/.test(s.title + s.text), 'no dashes ' + s.id); }
  assert.match(TOUR_STEPS.at(-1).text, /Tour button/, 'the last step says where to replay');
});

test('tourDecision: offered once, forced by ?tour=1, not for shared session links', () => {
  const s = mem();
  assert.equal(tourDecision('', s), 'offer');
  assert.equal(tourDecision('?tour=1', s), 'start');
  assert.equal(tourDecision('?session=abc', s), 'none');
  assert.equal(tourDecision('?tour=0', s), 'none');
  assert.equal(tourDecision('?mode=sim&site=ntk', s), 'none', 'simulator deep link');
  assert.equal(tourDecision('?xrsim=1', s), 'none');
  markTourSeen(s);
  assert.ok(s.getItem(TOUR_KEY));
  assert.equal(tourDecision('', s), 'none');
  assert.equal(tourDecision('?tour=1', s), 'start', 'forced even when seen');
  assert.equal(tourDecision('', { getItem() { throw new Error('off'); } }), 'none', 'storage off');
});

test('tourStep: the manage tutorial step model', () => {
  let s = tourStep(null, 'start', TOUR_STEPS.length);
  for (let i = 0; i < TOUR_STEPS.length - 1; i++) s = tourStep(s, 'next', TOUR_STEPS.length);
  assert.deepEqual(s, { i: 5, open: true });
  assert.equal(tourStep(s, 'next', TOUR_STEPS.length).open, false);
});
