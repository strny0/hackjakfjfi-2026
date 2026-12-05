import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveLinkUi, liveStartMode, liveStreamName } from '../ar/live-link-ui.js';

test('liveStartMode: server off hides it; otherwise ?live= wins, then the server setting; no config stays opt-in', () => {
  assert.equal(liveStartMode('1', 'off'), 'hide');
  for (const cfg of ['auto', 'optin', undefined]) {
    assert.equal(liveStartMode('1', cfg), 'start');
    assert.equal(liveStartMode('0', cfg), 'optin');
  }
  assert.equal(liveStartMode(null, 'auto'), 'start');
  assert.equal(liveStartMode(null, 'optin'), 'optin');
  assert.equal(liveStartMode(null, 'off'), 'hide');
  assert.equal(liveStartMode(null, undefined), 'optin');
  assert.equal(liveStartMode('yes', 'bogus'), 'optin');
});

test('liveStreamName: run name + 4 random chars, lower-case [a-z0-9-], at most 60 chars', () => {
  assert.equal(liveStreamName('R12', () => 0.5), 'r12-i');
  const n = liveStreamName('R3', () => 0.123456789);
  assert.match(n, /^r3-[a-z0-9]{1,4}$/);
  assert.equal(liveStreamName('  NTK site / run#1', () => 0.75), 'ntk-site-run-1-r');
  assert.ok(liveStreamName('x'.repeat(100)).length <= 60);
});

// Minimal DOM stand-in: just what glass.js el / section and the live link UI touch.
class Node0 {
  constructor() {
    this.children = []; this.hidden = false; this.textContent = ''; this.listeners = {}; this.classes = new Set();
    this.classList = { toggle: (c, on) => (on ? this.classes.add(c) : this.classes.delete(c)) };
  }
  append(...xs) { for (const x of xs) if (typeof x === 'object') this.children.push(x); }
  setAttribute() {}
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  click() { for (const f of this.listeners.click ?? []) f(); }
}

function fixture({ search = '', config, ended = false, toast = null } = {}) {
  globalThis.document = { createElement: () => new Node0() };
  const events = [], links = [], fetches = [], added = [];
  const rec = { push: (e) => events.push(e) };
  const start = (r, o) => {
    assert.equal(r, rec);
    assert.equal(o.from, 0, 'the run so far is sent too');
    const l = { name: o.name, flushes: 0, stopped: 0, onState: o.onState, flush() { this.flushes++; }, stop() { this.stopped++; return 'last'; } };
    links.push(l);
    return l;
  };
  const fetch = async (url) => {
    fetches.push(url);
    if (config === 'fail') throw new Error('offline');
    return { ok: config !== undefined, json: async () => ({ liveLink: config }) };
  };
  const ui = createLiveLinkUi({ rec, runName: () => 'R7', params: new URLSearchParams(search), addSection: (n) => added.push(n),
    toast, isEnded: () => ended, fetch, start });
  const buttons = (n = ui.section) => (n.type === 'button' ? [n] : n.children.flatMap((c) => buttons(c)));
  const [liveBtn, flagBtn] = buttons();
  const status = ui.section.children.find((c) => c.className === 'skyline-status');
  return { ui, events, links, fetches, added, liveBtn, flagBtn, status };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

test('createLiveLinkUi: ?live=1 starts at once without asking the server', async () => {
  const f = fixture({ search: 'live=1', config: 'off' });
  assert.deepEqual(f.added, [f.ui.section]);
  assert.equal(f.links.length, 1);
  assert.match(f.links[0].name, /^r7-[a-z0-9]{1,4}$/);
  assert.equal(f.links[0].flushes, 1);
  assert.deepEqual(f.events, [{ k: 'event', name: 'live-start', stream: f.links[0].name }]);
  assert.equal(f.ui.live, f.links[0]);
  assert.equal(f.liveBtn.textContent, 'Stop live link');
  assert.ok(f.liveBtn.classes.has('chip-primary'));
  assert.equal(f.flagBtn.hidden, false);
  assert.match(f.status.textContent, /^Live: r7-.* · connecting…$/);
  f.links[0].onState({ ok: true, sent: 42 });
  assert.match(f.status.textContent, /· 42 events sent$/);
  f.links[0].onState({ ok: false, error: 'HTTP 503' });
  assert.match(f.status.textContent, /· retrying \(HTTP 503\)$/);
  await settle();
  assert.deepEqual(f.fetches, []);
});

test('createLiveLinkUi: ?live=0 stays opt-in without asking the server', async () => {
  const f = fixture({ search: 'live=0', config: 'auto' });
  await settle();
  assert.deepEqual(f.fetches, []);
  assert.equal(f.links.length, 0);
  assert.equal(f.ui.section.hidden, false);
  assert.equal(f.liveBtn.textContent, 'Start live link');
  assert.equal(f.flagBtn.hidden, true);
});

test('createLiveLinkUi: server liveLink auto starts, optin waits, off hides, no / failed config waits', async () => {
  const auto = fixture({ config: 'auto' });
  assert.equal(auto.links.length, 0, 'the config is read asynchronously');
  await settle();
  assert.deepEqual(auto.fetches, ['/api/config']);
  assert.equal(auto.links.length, 1);

  for (const config of ['optin', undefined, 'fail']) {
    const f = fixture({ config });
    await settle();
    assert.equal(f.links.length, 0, String(config));
    assert.equal(f.ui.section.hidden, false, String(config));
  }

  const off = fixture({ config: 'off' });
  await settle();
  assert.equal(off.links.length, 0);
  assert.equal(off.ui.section.hidden, true);
});

test('createLiveLinkUi: auto does not start once the run has ended or a link is already running', async () => {
  const ended = fixture({ config: 'auto', ended: true });
  await settle();
  assert.equal(ended.links.length, 0);

  const f = fixture({ config: 'auto' });
  f.liveBtn.click(); // the user started it before the config arrived
  await settle();
  assert.equal(f.links.length, 1);
});

test('createLiveLinkUi: the button toggles the link; flag is logged and flushed; stop() ends it', async () => {
  const f = fixture({ search: 'live=0' });
  f.liveBtn.click();
  assert.equal(f.links.length, 1);
  f.liveBtn.click();
  assert.equal(f.links[0].stopped, 1);
  assert.equal(f.ui.live, null);
  assert.equal(f.liveBtn.textContent, 'Start live link');
  assert.equal(f.flagBtn.hidden, true);

  f.liveBtn.click();
  const l = f.links[1];
  assert.equal(l.flushes, 1);
  f.flagBtn.click();
  const flag = f.events.at(-1);
  assert.equal(flag.k, 'flag');
  assert.ok(Number.isFinite(flag.wall));
  assert.equal(l.flushes, 2);
  assert.match(f.status.textContent, /flagged: tell the developer what you saw$/, 'no toast: feedback in the status line');

  assert.equal(f.ui.stop(), 'last');
  assert.equal(l.stopped, 1);
  assert.equal(f.ui.live, null);
  assert.equal(f.ui.stop(), undefined, 'a second stop is a no-op');
});

test('createLiveLinkUi: with a toast the flag feedback goes there', () => {
  const toasts = [];
  const f = fixture({ search: 'live=1', toast: (t) => toasts.push(t) });
  f.flagBtn.click();
  assert.deepEqual(toasts, ['Flagged: tell the developer what you saw']);
});
