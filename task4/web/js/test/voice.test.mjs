import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceGate, guidancePhrase, speechMs, spokenDirection, spokenMetres } from '../ar/voice.js';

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

test('voice gate: speaks on change only, 4 s apart; urgent cues wait 1.5 s and may cut a direction phrase', () => {
  const gate = createVoiceGate(4000, 1500);
  const p = (k) => ({ key: k, text: k });
  assert.equal(gate(p('go:2:ahead:10 metres'), 0), 'go:2:ahead:10 metres');
  assert.equal(gate(p('go:2:ahead:10 metres'), 100), null); // same phrase
  assert.equal(gate(p('go:2:ahead:9 metres'), 1000), null); // too soon
  assert.equal(gate(p('go:2:ahead:9 metres'), 4100), 'go:2:ahead:9 metres'); // pending phrase after the gap
  assert.equal(gate(p('dig:2'), 4200), null); // urgent, but 1.5 s apart
  assert.equal(gate({ key: 'dig:2', text: 'Dig here. Hotspot 2.' }, 5600), 'Dig here. Hotspot 2.'); // cuts the direction phrase
  assert.equal(gate(p('ctl:2'), 7200), null); // never cuts another urgent phrase ("Dig here" ~ 1.7 s from 5.6 s)
  assert.equal(gate(p('ctl:2'), 7400), 'ctl:2');
});

test('voice gate: an alert noted as urgent holds direction and cue phrases until it has been spoken', () => {
  const gate = createVoiceGate(4000, 1500);
  const alertText = 'Off-limits zone. Step back.';
  gate.note(10000, alertText, true);
  const done = 10000 + speechMs(alertText);
  assert.equal(gate({ key: 'ctl:1', text: 'c' }, 11600), null); // past the 1.5 s gap but the alert is still talking
  assert.equal(gate({ key: 'ctl:1', text: 'c' }, done + 1), 'c');
  gate.reset();
  assert.equal(gate({ key: 'ctl:1', text: 'c' }, done + 2), 'c'); // reset: the same phrase is spoken again
});

test('direction and distance words keep the last spoken word near a boundary (hysteresis)', () => {
  assert.equal(spokenDirection(17, 'ahead'), 'ahead'); // 2° past 15°: keep
  assert.equal(spokenDirection(21, 'ahead'), 'slightly right');
  assert.equal(spokenDirection(17, 'behind you'), 'slightly right'); // prev is not a neighbour: no hold
  assert.equal(spokenMetres(7.6, '7 metres'), '7 metres');
  assert.equal(spokenMetres(7.9, '7 metres'), '8 metres');
  assert.equal(spokenMetres(23, '20 metres'), '20 metres'); // 25 bucket starts at 22.5, h = 1.5 m
  assert.equal(spokenMetres(24.5, '20 metres'), '25 metres');
  assert.equal(spokenMetres(NaN), null);
});

test('guidancePhrase: no phrase without a distance, no direction word without a heading', () => {
  const t = { id: 3, nuclide: 'Cs-137' };
  assert.equal(guidancePhrase({ target: t, distanceM: NaN, relativeDeg: 0 }, null), null);
  assert.equal(guidancePhrase({ target: t, distanceM: 4 }, null).text, 'Hotspot 3, caesium 137, 4 metres.');
  const ph = guidancePhrase({ target: t, distanceM: 7.6, relativeDeg: 17 }, null, { dir: 'ahead', dist: '7 metres' });
  assert.equal(ph.text, 'Hotspot 3, caesium 137, 7 metres, ahead.');
});
