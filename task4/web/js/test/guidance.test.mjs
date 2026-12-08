import test from 'node:test';
import assert from 'node:assert/strict';
import { enuToLl } from '../core/geo.js';
import { guidance, nearestFirst, insideOffLimits, offLimitsAlarm, bufferRadiusM, offLimitsEdgeM, offLimitsProximity } from '../core/guidance.js';

const O = { lat: 50.09659, lon: 14.41527 };
const at = (e, n) => enuToLl(e, n, O);
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} !~ ${b}`);

test('target 10 m east, heading 0 -> right turn of 90 deg', () => {
  const g = guidance({ ...O, headingDeg: 0 }, at(10, 0));
  near(g.distanceM, 10, 0.01, 'distance');
  near(g.bearingDeg, 90, 0.01, 'bearing');
  near(g.relativeDeg, 90, 0.01, 'relative');
  assert.equal(g.arrived, false);
});

test('heading 90 -> straight ahead; relative wraps into (-180, 180]', () => {
  near(guidance({ ...O, headingDeg: 90 }, at(10, 0)).relativeDeg, 0, 0.01);
  near(guidance({ ...O, headingDeg: 350 }, at(10, 0)).relativeDeg, 100, 0.01);
  near(guidance({ ...O, headingDeg: 180 }, at(10, 0)).relativeDeg, -90, 0.01);
});

test('arrived within 2 m', () => {
  assert.equal(guidance({ ...O, headingDeg: 0 }, at(1, 0)).arrived, true);
  assert.equal(guidance({ ...O, headingDeg: 0 }, at(3, 0)).arrived, false);
});

test('nearestFirst orders by distance and annotates distanceM', () => {
  const hs = [{ id: 1, ...at(30, 0) }, { id: 2, ...at(0, 5) }, { id: 3, ...at(-12, -2) }];
  const out = nearestFirst(hs, { ...O, headingDeg: 0 });
  assert.deepEqual(out.map((h) => h.id), [2, 3, 1]);
  near(out[0].distanceM, 5, 0.01);
  assert.equal(hs[0].id, 1, 'input not mutated');
});

test('insideOffLimits: square polygon at level 10', () => {
  const sq = [at(-5, -5), at(5, -5), at(5, 5), at(-5, 5), at(-5, -5)].map((p) => [p.lon, p.lat]);
  const fc = [
    { type: 'Feature', properties: { level_uSv_h: 10 }, geometry: { type: 'Polygon', coordinates: [sq] } },
  ];
  assert.equal(insideOffLimits({ ...O }, fc, 10), true);
  assert.equal(insideOffLimits({ ...at(8, 0) }, fc, 10), false);
  assert.equal(insideOffLimits({ ...O }, fc, 100), false, 'other level ignored');
  // closed LineString contours (pipeline output) work too, and a FeatureCollection is accepted
  const ls = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { level_uSv_h: 10 }, geometry: { type: 'LineString', coordinates: sq } }] };
  assert.equal(insideOffLimits({ ...at(2, 3) }, ls, 10), true);
  assert.equal(insideOffLimits({ ...at(2, 30) }, ls, 10), false);
  assert.equal(insideOffLimits({ ...O }, [], 10), false);
});

test('hotspotsFromGeojson / featuresToSite relocate with the site mapper', async () => {
  const { hotspotsFromGeojson, featuresToSite } = await import('../core/guidance.js');
  const mapper = { toSite: (lat, lon) => ({ lat: lat + 1, lon: lon + 2 }) };
  const gj = { type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { id: 2, peak_uSv_h: 4, nuclide: 'unknown' }, geometry: { type: 'Point', coordinates: [14, 50] } },
    { type: 'Feature', properties: { id: 1, peak_uSv_h: 120, nuclide: 'Cs-137' }, geometry: { type: 'Point', coordinates: [14.5, 50.5] } },
  ] };
  const hs = hotspotsFromGeojson(gj, mapper);
  assert.deepEqual(hs.map((h) => h.id), [1, 2], 'sorted by id');
  assert.equal(hs[0].lat, 51.5); assert.equal(hs[0].lon, 16.5); assert.equal(hs[0].nuclide, 'Cs-137');
  const f = featuresToSite({ features: [{ properties: { level_uSv_h: 10 }, geometry: { type: 'Polygon', coordinates: [[[14, 50], [15, 51]]] } }] }, mapper);
  assert.deepEqual(f[0].geometry.coordinates, [[[16, 51], [17, 52]]]);
  assert.equal(f[0].properties.level_uSv_h, 10);
});

test('offLimitsAlarm buzzes on entry only, at most once per quiet period', () => {
  const a = offLimitsAlarm(15000);
  assert.equal(a(false, 0), false);
  assert.equal(a(true, 1000), true); // step inside
  assert.equal(a(true, 2000), false); // still inside
  assert.equal(a(false, 3000), false); // GPS jitter out...
  assert.equal(a(true, 4000), false); // ...and back in within 15 s: silent
  assert.equal(a(false, 20000), false);
  assert.equal(a(true, 21000), true); // a real re-entry later buzzes again
});

test('offLimitsAlarm re-alarms on buffer -> inside, not on re-checks or boundary jitter', () => {
  const a = offLimitsAlarm(15000);
  assert.equal(a(false, 0), false);
  assert.equal(a('buffer', 1000), true); // into the GPS-uncertainty buffer
  assert.equal(a('buffer', 3000), false); // 2 s re-check, same state
  assert.equal(a('inside', 5000), true); // escalation into the zone: buzz again despite the recent buffer buzz
  assert.equal(a('inside', 7000), false);
  assert.equal(a('buffer', 8000), false); // de-escalation is silent
  assert.equal(a('inside', 9000), false); // jitter on the zone edge within 15 s: silent
  assert.equal(a(false, 10000), false);
  assert.equal(a('buffer', 11000), false); // jitter on the buffer edge within 15 s: silent
  assert.equal(a('inside', 25000), true); // a later re-entry buzzes again
  const b = offLimitsAlarm(15000);
  assert.equal(b('inside', 0), true); // straight in (no buffer / fast walk)
  assert.equal(b('buffer', 1000), false);
});

test('bufferRadiusM: clamped to 0.5..15 m, rounded up to 0.5 m; no (or zero) sigma -> no buffer', () => {
  assert.equal(bufferRadiusM(0), 0);
  assert.equal(bufferRadiusM(-1), 0);
  assert.equal(bufferRadiusM(0.2), 0.5);
  assert.equal(bufferRadiusM(3), 3);
  assert.equal(bufferRadiusM(3.01), 3.5);
  assert.equal(bufferRadiusM(4.6), 5);
  assert.equal(bufferRadiusM(80), 15);
  assert.equal(bufferRadiusM(undefined), 0);
  assert.equal(bufferRadiusM(NaN), 0);
  assert.equal(bufferRadiusM(Infinity), 0);
});

test('offLimitsProximity: inside, within the buffer of the zone edge, or outside', () => {
  const sq = [at(-5, -5), at(5, -5), at(5, 5), at(-5, 5)].map((p) => [p.lon, p.lat]); // open ring: closed implicitly
  const fc = [{ type: 'Feature', properties: { level_uSv_h: 10 }, geometry: { type: 'LineString', coordinates: sq } }];
  near(offLimitsEdgeM(at(8, 0), fc, 10), 3, 0.01, 'east side');
  near(offLimitsEdgeM(at(0, -9), fc, 10), 4, 0.01, 'closing edge (south)');
  near(offLimitsEdgeM(at(8, 9), fc, 10), 5, 0.01, 'corner');
  near(offLimitsEdgeM(O, fc, 10), 5, 0.01, 'inside: distance to the edge');
  assert.equal(offLimitsEdgeM(O, fc, 100), Infinity);
  assert.equal(offLimitsProximity(O, fc, 10, 5), 'inside');
  assert.equal(offLimitsProximity(at(8, 0), fc, 10, 3.5), 'buffer');
  assert.equal(offLimitsProximity(at(8, 0), fc, 10, 2.5), false);
  assert.equal(offLimitsProximity(at(8, 0), fc, 10, 0), false);
  assert.equal(offLimitsProximity(at(8, 9), fc, 10, 4.9), false);
  assert.equal(offLimitsProximity(at(8, 9), fc, 10, 5.1), 'buffer');
});
