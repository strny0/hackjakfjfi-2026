import test from 'node:test';
import assert from 'node:assert/strict';
import { TUTORIAL_KEY, TUTORIAL_STEPS, tutorialStep, shouldOfferTutorial, markTutorialSeen, findTarget } from '../manage/manage-tutorial.js';

test('TUTORIAL_STEPS: the six steps in order', () => {
  assert.deepEqual(TUTORIAL_STEPS.map((s) => s.id), ['site', 'view', 'session', 'spots', 'share', 'new-site']);
  for (const s of TUTORIAL_STEPS) assert.ok(s.title && s.text && s.target, s.id);
});

test('tutorialStep: start, next, back, skip, done on the last step', () => {
  let s = tutorialStep(null, 'next');
  assert.deepEqual(s, { i: 0, open: false }, 'closed: nothing moves');
  s = tutorialStep(s, 'start');
  assert.deepEqual(s, { i: 0, open: true });
  assert.deepEqual(tutorialStep(s, 'back'), { i: 0, open: true }, 'back stops at the first step');
  s = tutorialStep(s, 'next');
  s = tutorialStep(s, 'next');
  assert.deepEqual(s, { i: 2, open: true });
  assert.deepEqual(tutorialStep(s, 'back'), { i: 1, open: true });
  assert.deepEqual(tutorialStep(s, 'skip'), { i: 2, open: false });
  assert.deepEqual(tutorialStep(s, 'bogus'), s);
  s = { i: 5, open: true };
  assert.deepEqual(tutorialStep(s, 'next'), { i: 5, open: false }, 'Next on the last step closes');
  assert.deepEqual(tutorialStep({ i: 1, open: true }, 'next', 2), { i: 1, open: false });
  assert.deepEqual(tutorialStep({ i: 3, open: false }, 'start'), { i: 0, open: true }, 'start again from the top');
});

const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };

test('shouldOfferTutorial / markTutorialSeen: once per browser', () => {
  const st = memStore();
  assert.equal(shouldOfferTutorial(st), true);
  markTutorialSeen(st);
  assert.ok(st.m.get(TUTORIAL_KEY));
  assert.equal(shouldOfferTutorial(st), false);
  const off = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.equal(shouldOfferTutorial(off), false, 'storage off: no offer');
  assert.doesNotThrow(() => markTutorialSeen(off));
});

test('findTarget: first visible element of the selector list', () => {
  const mk = (name, w, hidden = false) => ({ name, getBoundingClientRect: () => ({ width: w, height: w }), closest: (sel) => (sel === '[hidden]' && hidden ? {} : null) });
  const els = {
    '[data-tut="share"]': [mk('share-hidden', 10, true)],
    '[data-tut="sessions"]': [mk('zero', 0), mk('sessions', 20)],
  };
  const doc = { querySelectorAll: (sel) => els[sel] || [] };
  assert.equal(findTarget('[data-tut="share"], [data-tut="sessions"]', doc).name, 'sessions');
  assert.equal(findTarget('[data-tut="nope"]', doc), null);
  assert.equal(findTarget('', doc), null);
});
