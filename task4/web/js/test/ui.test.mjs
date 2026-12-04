import test from 'node:test';
import assert from 'node:assert/strict';

// Tiny hand-written DOM stub: just what ui.js touches.
class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {};
    this.style = {}; this.hidden = false; this.className = ''; this._text = '';
    const self = this;
    this.classList = {
      toggle(c, on) { const s = new Set(self.className.split(' ').filter(Boolean)); (on ?? !s.has(c)) ? s.add(c) : s.delete(c); self.className = [...s].join(' '); },
      add(c) { this.toggle(c, true); }, remove(c) { this.toggle(c, false); },
      contains(c) { return self.className.split(' ').includes(c); },
    };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  _adopt(x) { const n = typeof x === 'string' ? new Text(x) : x; n.parent?.removeChild?.(n); n.parent = this; return n; }
  append(...xs) { for (const x of xs) this.children.push(this._adopt(x)); }
  prepend(...xs) { this.children.unshift(...xs.map((x) => this._adopt(x))); }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parent = null; }
  remove() { this.parent?.removeChild(this); }
  contains(n) { for (let x = n; x; x = x.parent) if (x === this) return true; return false; }
  get isConnected() { return !!this.parent; }
  replaceChildren(...xs) { for (const c of this.children) c.parent = null; this.children = []; this._text = ''; this.append(...xs); }
  set innerHTML(v) { this.children = []; this._html = v; }
  set textContent(v) { this.children = []; this._text = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
}
class Text { constructor(t) { this.textContent = t; } }
globalThis.document = { createElement: (t) => new El(t) };
globalThis.window ??= { addEventListener() {}, removeEventListener() {} };

const { createHud } = await import('../ui.js');

const find = (el, cls) => {
  if (el.className?.split?.(' ').includes(cls)) return el;
  for (const c of el.children || []) { const r = find(c, cls); if (r) return r; }
  return null;
};

const results = {
  manifest: {
    off_limits_uSv_h: 10,
    layers: [
      { id: 'dose', title: 'H*(10) rate', kind: 'raster', unit: 'µSv/h', visible: true,
        legend: { min: 0.1, max: 120, scale: 'log', stops: [[0.1, '#440154'], [120, '#fde725']] } },
      { id: 'isolines', kind: 'lines', visible: true },
      { id: 'cs137', title: 'Cs-137', kind: 'raster', present: true, visible: false },
      { id: 'co60', title: 'Co-60', kind: 'raster', present: false, visible: false },
      { id: 'ir192', title: 'Ir-192', kind: 'raster', present: false },
    ],
  },
};

test('setStatus({message}) puts the message into the status element', () => {
  const root = new El('div');
  const hud = createHud(root, results);
  const status = find(root, 'hud-status');
  assert.ok(status, 'status element exists');
  assert.equal(status.textContent, '');
  hud.setStatus({ message: 'Location permission denied', error: true });
  assert.match(status.textContent, /Location permission denied/);
  assert.ok(status.classList.contains('error'));
  hud.setStatus({ gpsAccuracyM: 4.2, message: 'No compass' });
  assert.match(status.textContent, /GPS ±4\.2 m/);
  assert.match(status.textContent, /No compass/);
});

test('absent nuclides do not throw and are listed under "Not detected"', () => {
  const root = new El('div');
  assert.doesNotThrow(() => createHud(root, results));
  assert.match(root.textContent, /Not detected/);
  assert.match(root.textContent, /Co-60/);
});

test('manifest without layers / legend does not throw', () => {
  assert.doesNotThrow(() => createHud(new El('div'), { manifest: { layers: [{ id: 'x', kind: 'raster', present: false }] } }));
  assert.doesNotThrow(() => createHud(new El('div'), { manifest: {} }));
});
