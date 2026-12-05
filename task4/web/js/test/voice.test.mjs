import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceGate, guidancePhrase, spokenDirection, spokenMetres } from '../voice.js';

test('spokenDirection: ahead / slightly / turn / behind, positive = right', () => {
  assert.equal(spokenDirection(5), 'ahead');
  assert.equal(spokenDirection(-30), 'slightly left');
  assert.equal(spokenDirection(90), 'turn right');
  assert.equal(spokenDirection(-170), 'behind you');
});

test('spokenMetres rounds coarser with distance', () => {
  assert.equal(spokenMetres(0.4), '1 metre');
  assert.equal(spokenMetres(7.4), '7 metres');
  assert.equal(spokenMetres(23), '25 metres');
  assert.equal(spokenMetres(87), '90 metres');
});

test('guidancePhrase: nuclide spoken, unconfirmed spectrum not named, cues override', () => {
  const g = { target: { id: 2, nuclide: 'Cs-137' }, distanceM: 12, relativeDeg: 20 };
  assert.equal(guidancePhrase(g, null).text, 'Hotspot 2, caesium 137, 10 metres, slightly right.');
  const g1 = { target: { id: 1, nuclide: 'Co-60', spectrum_consistent: false }, distanceM: 3, relativeDeg: 0 };
  assert.equal(guidancePhrase(g1, null).text, 'Hotspot 1, dose anomaly, 3 metres, ahead.');
  assert.match(guidancePhrase(g1, { kind: 'controlled', title: 'Controlled area' }).text, /^Controlled area/);
  assert.equal(guidancePhrase(g, { kind: 'dig', title: 'Dig here' }).text, 'Dig here. Hotspot 2.');
  assert.match(guidancePhrase(g, { kind: 'uncertain', title: 'Position ±1.2 m' }).text, /landmark/);
  assert.match(guidancePhrase(g, { kind: 'uncertain', title: 'Off-limits zone unknown' }).text, /Check with radiation protection/);
  assert.equal(guidancePhrase(null, null), null);
});

test('voice gate: speaks on change only, 4 s apart, urgent cues skip the gap', () => {
  const gate = createVoiceGate(4000);
  const p = (k) => ({ key: k, text: k });
  assert.equal(gate(p('go:2:ahead:10 metres'), 0), 'go:2:ahead:10 metres');
  assert.equal(gate(p('go:2:ahead:10 metres'), 100), null); // same phrase
  assert.equal(gate(p('go:2:ahead:9 metres'), 1000), null); // too soon
  assert.equal(gate(p('go:2:ahead:9 metres'), 4100), 'go:2:ahead:9 metres'); // pending phrase after the gap
  assert.equal(gate(p('dig:2'), 4200), 'dig:2'); // urgent
});
