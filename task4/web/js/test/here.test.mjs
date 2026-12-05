import test from 'node:test';
import assert from 'node:assert/strict';
import { hereSite, hereYaml, bestFix } from '../ar/here.js';
import { siteMapper } from '../core/geo.js';

test('hereSite is a manifest site centred on the fix', () => {
  assert.deepEqual(hereSite(50.1, 14.4), { center_lat: 50.1, center_lon: 14.4, rotation_deg: 0 });
  assert.equal(hereSite(50.1, 14.4, -30).rotation_deg, 330);
  assert.equal(hereSite(50.1, 14.4, '').rotation_deg, 0);
  // Used like a configured site: the grid centre maps onto the fix.
  const manifest = { grid: { center_wgs84: [14.41, 50.09] }, sites: { here: hereSite(50.1, 14.4, 15) } };
  const p = siteMapper(manifest, 'here').toSite(50.09, 14.41);
  assert.ok(Math.abs(p.lat - 50.1) < 1e-12 && Math.abs(p.lon - 14.4) < 1e-12);
});

test('hereYaml: 7 decimals, config.yaml lat/lon keys', () => {
  assert.equal(hereYaml(hereSite(50.103951234, 14.39, 12.5)),
    'here: {lat: 50.1039512, lon: 14.3900000, rotation_deg: 12.5}');
});

function fakeGeo(events) {
  const g = { cleared: [] };
  g.watchPosition = (ok, err) => {
    for (const [ms, ev] of events) setTimeout(() => (ev.code ? err(ev) : ok({ coords: ev })), ms);
    return 7;
  };
  g.clearWatch = (id) => g.cleared.push(id);
  return g;
}
const fix = (accuracy) => ({ latitude: 50, longitude: 14, accuracy });

test('bestFix stops at the first good fix and reports improvements', async () => {
  const seen = [];
  const geo = fakeGeo([[1, fix(40)], [2, fix(60)], [3, fix(12)], [4, fix(5)]]);
  const f = await bestFix(geo, { onFix: (b) => seen.push(b.accuracyM) });
  assert.deepEqual(f, { lat: 50, lon: 14, accuracyM: 12 });
  assert.deepEqual(seen, [40, 12]);
  assert.deepEqual(geo.cleared, [7]);
});

test('bestFix takes the best fix on timeout, rejects without one', async () => {
  assert.equal((await bestFix(fakeGeo([[1, fix(40)], [2, fix(25)]]), { timeoutMs: 20 })).accuracyM, 25);
  await assert.rejects(bestFix(fakeGeo([[1, { code: 1, message: 'denied' }]]), { timeoutMs: 1000 }), /denied/);
  await assert.rejects(bestFix(fakeGeo([]), { timeoutMs: 10 }), /no GPS fix/);
});
