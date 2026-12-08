import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyFromHash, dayStart, counts, selectRuns, fmtDuration, fmtDistance, age, trackPoints, trailGeoJSON } from '../manage/console-core.js';
import { boundsOf } from '../manage/manage-core.js';

test('keyFromHash: the key from #k=, other fragment parameters kept, nothing without k', () => {
  assert.deepEqual(keyFromHash('#k=s3cr%2Bt'), { key: 's3cr+t', rest: '' });
  assert.deepEqual(keyFromHash('#lang=cs&k=abc'), { key: 'abc', rest: '#lang=cs' });
  assert.equal(keyFromHash(''), null);
  assert.equal(keyFromHash('#k='), null);
  assert.equal(keyFromHash('#run=1'), null);
});

const now = new Date(2026, 11, 6, 15, 0, 0).getTime() / 1000;
const runs = [
  { id: 'log/a', source: 'log', device: 'Android 14 · Chrome 131', site: 'fjfi', mode: 'basic', label: 'R1', name: 'a',
    started: now - 3600, last: now - 3000, duration_s: 600, distance_m: 120, n_errors: 0, reached: ['1'], n_points: 1, n_flags: 0, live: false },
  { id: 'live/b', source: 'live', device: 'iOS 17.4 · Safari 17', site: 'ntk', mode: 'webxr', name: 'b',
    started: now - 60, last: now - 2, duration_s: 58, distance_m: 15, n_errors: 2, reached: [], n_points: 0, n_flags: 1, live: true },
  { id: 'log/c', source: 'log', device: 'Android 14 · Chrome 131', site: 'ntk', mode: 'webxr', name: 'c',
    started: dayStart(now) - 10, last: dayStart(now) + 300, duration_s: 310, distance_m: 0, n_errors: 0, reached: [], live: false },
];

test('dayStart / counts: live phones, runs started today (local), distinct devices, all runs', () => {
  assert.equal(dayStart(now), new Date(2026, 11, 6).getTime() / 1000);
  assert.deepEqual(counts({ now, runs, total: 7, live: [{}, {}] }), { live: 2, today: 2, devices: 2, runs: 7 });
  assert.deepEqual(counts(null, now), { live: 0, today: 0, devices: 0, runs: 0 });
});

test('selectRuns: filters, every search word matches, sorts both ways with newest as the tie break', () => {
  const ids = (o) => selectRuns(runs, o).map((r) => r.id);
  assert.deepEqual(ids({}), ['live/b', 'log/a', 'log/c']);
  assert.deepEqual(ids({ filter: 'live' }), ['live/b']);
  assert.deepEqual(ids({ filter: 'uploaded' }), ['log/a', 'log/c']);
  assert.deepEqual(ids({ filter: 'errors' }), ['live/b']);
  assert.deepEqual(ids({ filter: 'reached' }), ['log/a']);
  assert.deepEqual(ids({ query: 'CHROME ntk' }), ['log/c']);
  assert.deepEqual(ids({ query: 'r1' }), ['log/a']);
  assert.deepEqual(ids({ sort: 'distance' }), ['log/a', 'live/b', 'log/c']);
  assert.deepEqual(ids({ sort: 'distance', asc: true }), ['log/c', 'live/b', 'log/a']);
  assert.deepEqual(ids({ sort: 'site', asc: true }), ['log/a', 'live/b', 'log/c']);
  assert.deepEqual(ids({ sort: 'site' }), ['live/b', 'log/c', 'log/a']);
  assert.deepEqual(ids({ sort: 'events' }), ['live/b', 'log/a', 'log/c']);
  assert.equal(runs[0].id, 'log/a', 'the input is not reordered');
});

test('fmtDuration / fmtDistance / age', () => {
  assert.equal(fmtDuration(42.4), '42 s');
  assert.equal(fmtDuration(600), '10 min');
  assert.equal(fmtDuration(3900), '1 h 05 min');
  assert.equal(fmtDuration(undefined), '-');
  assert.equal(fmtDistance(849.6), '850 m');
  assert.equal(fmtDistance(1240), '1.24 km');
  assert.equal(fmtDistance(null), '-');
  assert.deepEqual(age(now - 5, now), [5, 's']);
  assert.deepEqual(age(now - 600, now), [10, 'min']);
  assert.deepEqual(age(now - 7200, now), [2, 'h']);
  assert.deepEqual(age(now - 3 * 86400, now), [3, 'd']);
});

test('trackPoints: drops broken points, keeps the walked WGS84 positions', () => {
  assert.deepEqual(trackPoints([[50, 14, 0, 5], [null, 14, 1], [50.1, 14.1, 2]]), [{ lat: 50, lon: 14 }, { lat: 50.1, lon: 14.1 }]);
  assert.deepEqual(trackPoints(undefined), []);
});

test('trailGeoJSON: line from two points, start and end markers as lon/lat', () => {
  const fc = trailGeoJSON([{ lat: 50, lon: 14 }, { lat: 50.1, lon: 14.2 }, { lat: 50.2, lon: 14.3 }]);
  assert.equal(fc.type, 'FeatureCollection');
  assert.deepEqual(fc.features.map((f) => f.properties.kind), ['path', 'start', 'end']);
  assert.deepEqual(fc.features[0].geometry.coordinates, [[14, 50], [14.2, 50.1], [14.3, 50.2]]);
  assert.deepEqual(fc.features[1].geometry.coordinates, [14, 50]);
  assert.deepEqual(fc.features[2].geometry.coordinates, [14.3, 50.2]);
  assert.deepEqual(trailGeoJSON([{ lat: 50, lon: 14 }]).features.map((f) => f.properties.kind), ['start']);
  assert.deepEqual(trailGeoJSON([]).features, []);
  assert.deepEqual(trailGeoJSON(undefined).features, []);
});

test('boundsOf (manage-core) on run points: box around the points, broken ones skipped, null when empty', () => {
  assert.deepEqual(boundsOf([{ lat: 50.1, lon: 14.4 }, { lat: 50.2, lon: 14.3 }, { lat: NaN, lon: 1 }, null]),
    { west: 14.3, south: 50.1, east: 14.4, north: 50.2 });
  assert.deepEqual(boundsOf([{ lat: 50, lon: 14 }]), { west: 14, south: 50, east: 14, north: 50 });
  assert.equal(boundsOf([]), null);
  assert.equal(boundsOf(undefined), null);
});
