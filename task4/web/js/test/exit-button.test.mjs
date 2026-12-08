import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

// Minimal DOM stub: what glass.js el()/icon() and exit-button.js touch.
class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {};
    this.hidden = false; this.className = ''; this.textContent = '';
    const self = this;
    this.classList = {
      add(c) { if (!this.contains(c)) self.className = `${self.className} ${c}`.trim(); },
      remove(c) { self.className = self.className.split(' ').filter((x) => x && x !== c).join(' '); },
      contains(c) { return self.className.split(' ').includes(c); },
    };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  append(...xs) { this.children.push(...xs); }
  querySelector(sel) { return this.find((e) => e.className.split(' ').includes(sel.slice(1))); }
  find(pred) {
    for (const c of this.children) { if (c instanceof El && (pred(c) || c.find(pred))) return pred(c) ? c : c.find(pred); }
    return null;
  }
  click() { for (const fn of this.listeners.click || []) fn(); }
}
globalThis.document = { createElement: (t) => new El(t), documentElement: {} };
mock.timers.enable({ apis: ['setTimeout'] }); // the tips' hide timers would hold the process for 8 s
let replaced = null;
globalThis.location = { href: 'https://example.test/web/?site=room', replace: (u) => { replaced = String(u); } };

const { addExitButton, setNewerBuild } = await import('../ui/exit-button.js');
const byClass = (root, c) => root.find((e) => e.className.split(' ').includes(c));

test('the button floats over the app view, or sits in the WebXR overlay slot', () => {
  const app = new El('div');
  addExitButton(app);
  assert.ok(byClass(app, 'exit-float'));
  const xr = new El('div');
  const slot = new El('div'); slot.className = 'xr-top-right';
  xr.append(slot);
  addExitButton(xr);
  assert.ok(byClass(slot, 'exit-box'));
  assert.equal(byClass(slot, 'exit-float'), null);
});

test('one tap arms the button, a second tap within 3 s goes back to the start page', () => {
  replaced = null;
  const app = new El('div');
  addExitButton(app);
  const b = byClass(app, 'exit-btn');
  b.click();
  assert.ok(b.classList.contains('armed'));
  assert.equal(replaced, null);
  b.click();
  assert.equal(new URL(replaced).searchParams.get('back'), '1');
  assert.equal(new URL(replaced).searchParams.get('site'), 'room');
});

test('setNewerBuild marks existing and later buttons', () => {
  const a = new El('div');
  addExitButton(a);
  setNewerBuild({ build: 2 });
  const b = new El('div');
  addExitButton(b);
  for (const root of [a, b]) {
    assert.ok(byClass(root, 'exit-btn').classList.contains('has-update'));
    assert.equal(byClass(root, 'exit-tip').hidden, false);
  }
});
