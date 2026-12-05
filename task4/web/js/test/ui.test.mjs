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

const { createHud, hotspotLabel } = await import('../ui.js');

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

test('setGuidance: one prioritised dig cue (controlled > unknown zone > uncertain > dig), off-limits banner yields to it', () => {
  const root = new El('div');
  const hud = createHud(root, results);
  const guide = find(root, 'hud-guide'), dist = find(root, 'guide-dist'), name = find(root, 'guide-name'), offl = find(root, 'hud-offlimits');
  const target = { id: 1, nuclide: 'Co-60', label: 'H*(10) anomaly, not confirmed by spectrum', spectrum_consistent: false, peak_uSv_h: 49.59 };
  const g = { distanceM: 0.5, relativeDeg: 0, arrived: true, target, pitRadiusM: 2 };
  hud.setOffLimits(true);
  assert.equal(offl.hidden, false);
  hud.setGuidance({ ...g, sigmaM: 0.4, controlled: true });
  assert.equal(dist.textContent, 'Controlled area');
  assert.match(name.textContent, /RP supervision \+ dosimeter/);
  assert.match(name.textContent, /⚠ H\*\(10\) anomaly, not confirmed by spectrum/);
  assert.equal(offl.hidden, true, 'no second "step back" message next to the cue');
  hud.setOffLimits(false);
  // 2 sigma gate: 1-sigma 4.24 m -> ±8.5 m
  hud.setGuidance({ ...g, sigmaM: 4.24, controlled: false });
  assert.equal(dist.textContent, 'Position ±8.5 m');
  assert.match(name.textContent, /add a landmark before digging/);
  hud.setGuidance({ ...g, sigmaM: 0.4, controlled: false });
  assert.equal(dist.textContent, 'Dig here');
  assert.ok(guide.classList.contains('arrived'));
  // fit RMS above 2 sigma gates too
  hud.setGuidance({ ...g, sigmaM: 0.4, rmsM: 2.5, controlled: false });
  assert.equal(dist.textContent, 'Position ±2.5 m');
  // unknown off-limits zone (isolines missing): never "Dig here"
  hud.setGuidance({ ...g, sigmaM: 0.4, controlled: null });
  assert.equal(dist.textContent, 'Off-limits zone unknown');
  assert.match(name.textContent, /check with RP before digging/);
  // user inside the zone: "Dig here" is downgraded at once, banner stays hidden (one message)
  hud.setGuidance({ ...g, sigmaM: 0.4, controlled: false });
  assert.equal(dist.textContent, 'Dig here');
  hud.setOffLimits(true);
  assert.equal(dist.textContent, 'Controlled area');
  assert.equal(offl.hidden, true);
  assert.ok(!guide.classList.contains('arrived'));
  // banner back when no cue competes with it
  hud.setGuidance({ ...g, distanceM: 30, arrived: false, sigmaM: 0.4, controlled: false });
  assert.equal(offl.hidden, false, 'banner back when the cue is not "controlled"');
  hud.setOffLimits(false);
  // legacy callers (simulator / realmap: no pitRadiusM) keep "Arrived" ...
  hud.setGuidance({ distanceM: 1, relativeDeg: 0, arrived: true, target: { id: 2, nuclide: 'Cs-137' } });
  assert.equal(dist.textContent, 'Arrived');
  assert.equal(name.textContent, '#2 · Cs-137');
  // ... except at a controlled target: the controlled cue, not a green "Arrived"
  hud.setGuidance({ distanceM: 1, relativeDeg: 0, arrived: true, target: { id: 1, nuclide: 'Co-60', controlled: true } });
  assert.equal(dist.textContent, 'Controlled area');
  assert.ok(!guide.classList.contains('arrived'));
  assert.ok(guide.classList.contains('controlled'));
  // cue-aware caller arrived (2 m) but outside the pit radius at a controlled target
  hud.setGuidance({ ...g, distanceM: 1.5, pitRadiusM: 0.5, sigmaM: 0.1, controlled: true });
  assert.equal(dist.textContent, 'Controlled area');
  // a ring above 10 m is not drawn: its value is shown as text
  hud.setGuidance({ ...g, distanceM: 30, arrived: false, sigmaM: 6, controlled: false });
  assert.match(name.textContent, /±12\.0 m \(2σ\)$/);
});

test('hotspotLabel always names the hotspot (spectrum warning even without nuclide/label)', () => {
  assert.equal(hotspotLabel({ id: 3, spectrum_consistent: false, peak_uSv_h: 5 }), '#3 · ⚠ unknown nuclide (not confirmed by spectrum) · 5.0 µSv/h');
});

test('safety detail: stay time to 1 mSv, stop rule, depth not estimated, off-limits as site-plan parameter', () => {
  const root = new El('div');
  const hud = createHud(root, results);
  const box = find(root, 'hud-safety-lines');
  assert.match(box.textContent, /Pick a hotspot/);
  const g = { distanceM: 30, relativeDeg: 0, arrived: false, target: { id: 1, nuclide: 'Co-60', peak_uSv_h: 49.59, depth_m: null }, pitRadiusM: 2, sigmaM: 3 };
  hud.setGuidance(g);
  assert.match(box.textContent, /Pick a hotspot/, 'panel closed: per-frame updates skipped');
  const details = find(root, 'hud-safety');
  details.open = true;
  for (const fn of details.listeners.toggle) fn();
  assert.match(box.textContent, /1 mSv in ~20 h at 49\.6 µSv\/h/);
  assert.match(box.textContent, /dosimeter reads > 2× the mapped value .*stop and call the RPO/);
  assert.match(box.textContent, /Depth not estimated/);
  assert.match(box.textContent, /±6\.0 m \(2σ\)/);
  assert.match(box.textContent, /site-plan parameter/);
});
