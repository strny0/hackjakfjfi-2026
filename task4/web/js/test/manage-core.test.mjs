import test from 'node:test';
import assert from 'node:assert/strict';
import {
  doseDomain, doseColor, doseColorExpr, decadeTicks, importBase, importMeasurements, thinEvery, chunkItems, boundsOf,
  doseRange, mergeSessionRows, filterSessions, filterItems, readingsCsv, csvCell, withoutIds, readingsGeoJSON, sessionFile,
  readPrefs, r7, slug, exportName, nth, listItems, findItem, movePlan, togglePlan, editSpot, ringMid, clearOffset,
  metersPerPixel, rangeForZoom, zoomForRange, toCesiumPitch, fromCesiumPitch, DEFAULT_DOMAIN, sameItems,
} from '../manage/manage-core.js';
import { DOSE_RAMP } from '../core/overlay-math.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);

test('doseDomain: whole decades around the data, default when empty', () => {
  assert.deepEqual(doseDomain([0.16, 3, 49.6]), [0.1, 100]);
  assert.deepEqual(doseDomain([1, 10]), [1, 10]);
  assert.deepEqual(doseDomain([5, 5]), [1, 10]);
  assert.deepEqual(doseDomain([2, 2]), [1, 10]);
  assert.deepEqual(doseDomain([10]), [10, 100]);
  assert.deepEqual(doseDomain([]), DEFAULT_DOMAIN);
  assert.deepEqual(doseDomain([0, -1, NaN]), DEFAULT_DOMAIN);
});

test('doseColor: ramp ends at the domain ends, clamps outside', () => {
  assert.equal(doseColor(0.1, 0.1, 100), DOSE_RAMP[0][1]);
  assert.equal(doseColor(100, 0.1, 100), DOSE_RAMP.at(-1)[1]);
  assert.equal(doseColor(1e6, 0.1, 100), DOSE_RAMP.at(-1)[1]);
  assert.equal(doseColor(0, 0.1, 100), DOSE_RAMP[0][1]);
  assert.match(doseColor(3, 0.1, 100), /^#[0-9a-f]{6}$/);
});

test('doseColorExpr: ascending log stops spanning the domain', () => {
  const e = doseColorExpr(0.1, 100);
  assert.equal(e[0], 'interpolate');
  const stops = e.slice(3).filter((_, i) => i % 2 === 0);
  assert.equal(stops.length, DOSE_RAMP.length);
  near(stops[0], -1, 1e-9); near(stops.at(-1), 2, 1e-9);
  for (let i = 1; i < stops.length; i++) assert.ok(stops[i] > stops[i - 1]);
});

test('decadeTicks', () => {
  assert.deepEqual(decadeTicks(0.1, 100).map((v) => +v.toPrecision(3)), [0.1, 1, 10, 100]);
});

test('importMeasurements: ids, rounding, units, invalid rows dropped', () => {
  const base = importBase(1700000000000);
  assert.match(base, /^imp-[0-9a-z]+$/);
  const ms = importMeasurements([
    { lat: 50.123456789, lon: 14.1, uSv_h: 0.5 },
    { lat: 'x', lon: 14, uSv_h: 1 },
    { lat: 50, lon: 14, uSv_h: -1 },
    { lat: 50, lon: 14, uSv_h: 2, t: 1700000000123, note: 'n' },
    { lat: 50, lon: 14, uSv_h: 3, t: 1700000000 },
  ], { base, nowS: 42 });
  assert.equal(ms.length, 3);
  assert.deepEqual(ms.map((m) => m.id), [`${base}-0`, `${base}-1`, `${base}-2`]);
  assert.equal(ms[0].lat, 50.1234568);
  assert.equal(ms[0].t, 42);
  near(ms[1].t, 1700000000.123, 1e-6);
  assert.equal(ms[2].t, 1700000000);
  assert.equal(ms[1].note, 'n');
  for (const m of ms) { assert.equal(m.added_via, 'import'); assert.ok(!('by' in m)); assert.match(m.id, /^[A-Za-z0-9_.-]{1,32}$/); }
  const many = importMeasurements(Array.from({ length: 70000 }, () => ({ lat: 1, lon: 2, uSv_h: 1 })), { base });
  assert.ok(many.at(-1).id.length <= 32);
  assert.equal(new Set(many.map((m) => m.id)).size, many.length);
});

test('thinEvery', () => {
  assert.deepEqual(thinEvery([1, 2, 3, 4, 5], 2), [1, 3, 5]);
  assert.deepEqual(thinEvery([1, 2, 3], 1), [1, 2, 3]);
  assert.deepEqual(thinEvery([1, 2, 3], 0), [1, 2, 3]);
});

test('chunkItems: by count and by bytes, order kept, nothing lost', () => {
  const items = Array.from({ length: 4500 }, (_, i) => ({ id: `m${i}`, note: 'x'.repeat(40) }));
  const byCount = chunkItems(items, { maxCount: 2000, maxBytes: 1e9 });
  assert.deepEqual(byCount.map((c) => c.length), [2000, 2000, 500]);
  const byBytes = chunkItems(items, { maxCount: 1e9, maxBytes: 20000 });
  for (const c of byBytes) assert.ok(JSON.stringify(c).length <= 20000);
  assert.deepEqual(byBytes.flat(), items);
  assert.deepEqual(chunkItems([]), []);
  const big = chunkItems([{ id: 'x', note: 'y'.repeat(500) }], { maxBytes: 10 }); // an oversized item still goes alone
  assert.equal(big.length, 1);
});

test('sameItems', () => {
  const a = [{ id: 'M1', lat: 1, lon: 2, uSv_h: 3 }];
  assert.ok(sameItems(a, [{ id: 'M1', lat: 1, lon: 2, uSv_h: 3, note: '' }]));
  assert.ok(!sameItems(a, [{ id: 'M1', lat: 1, lon: 2.1, uSv_h: 3 }]));
  assert.ok(!sameItems(a, []));
  assert.ok(!sameItems(a, undefined));
});

test('boundsOf / doseRange', () => {
  assert.deepEqual(boundsOf([{ lat: 1, lon: 2 }, { lat: -1, lon: 5 }, { lat: 'x', lon: 0 }]), { south: -1, west: 2, north: 1, east: 5 });
  assert.equal(boundsOf([]), null);
  assert.deepEqual(doseRange([{ uSv_h: 3 }, { uSv_h: 0.2 }]), [0.2, 3]);
  assert.equal(doseRange([]), null);
});

test('mergeSessionRows / filterSessions', () => {
  const server = [{ id: 'a', title: 'Alpha dig', site: 'ntk', updated: 5 }, { id: 'b', title: 'Beta', updated: 9, created_by: 'Eva' }];
  const local = { a: { editKey: 'K'.repeat(24), title: 'Alpha' }, c: { editKey: 'L'.repeat(24), title: 'Local only', updated: 7 } };
  const rows = mergeSessionRows(server, local);
  assert.deepEqual(rows.map((r) => r.id), ['b', 'c', 'a']);
  assert.equal(rows.find((r) => r.id === 'a').editKey, 'K'.repeat(24));
  assert.equal(rows.find((r) => r.id === 'b').editKey, null);
  assert.ok(rows.find((r) => r.id === 'c').localOnly);
  assert.deepEqual(filterSessions(rows, 'alpha').map((r) => r.id), ['a']);
  assert.deepEqual(filterSessions(rows, 'eva').map((r) => r.id), [], 'the author is not searched');
  assert.deepEqual(filterSessions(rows, '', { mine: true }).map((r) => r.id), ['c', 'a']);
  assert.deepEqual(filterItems([{ id: 'S1', label: 'Pit A' }, { id: 'S2', note: 'fence' }], 'fence').map((i) => i.id), ['S2']);
});

test('readingsCsv / readingsGeoJSON: the server columns, t in seconds', () => {
  const ms = [{ id: 'M1', lat: 50, lon: -14, uSv_h: 1.5, note: 'a, "b"', added_via: 'map', by: '', t: 1700000000.5 }];
  const csv = readingsCsv(ms).trim().split('\n');
  assert.equal(csv[0], 'id,lat,lon,uSv_h,t,note,by');
  assert.equal(csv[1], 'M1,50,-14,1.5,1700000000.5,"a, ""b""",');
  const gj = readingsGeoJSON(ms);
  assert.deepEqual(gj.features[0].geometry.coordinates, [-14, 50]);
  assert.deepEqual(gj.features[0].properties, { id: 'M1', uSv_h: 1.5, t: 1700000000.5, note: 'a, "b"', by: '' });
});

test('csvCell: formula injection guarded on text, numbers untouched', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  for (const v of ['+1', '-2', '@cmd', '\tx']) assert.equal(csvCell(v), `'${v}`);
  assert.equal(csvCell('\rx'), '"\'\rx"');
  assert.equal(csvCell(-14.5), '-14.5');
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell(null), '');
});

test('withoutIds: a retried import sends only what has not landed', () => {
  const ms = [{ id: 'imp-1' }, { id: 'imp-2' }, { id: 'imp-3' }];
  assert.deepEqual(withoutIds(ms, ['imp-2', 'x']).map((m) => m.id), ['imp-1', 'imp-3']);
  assert.deepEqual(withoutIds(ms, new Set()).map((m) => m.id), ['imp-1', 'imp-2', 'imp-3']);
});

test('sessionFile: the plan fields with defaults, no server-only keys', () => {
  const f = sessionFile({ id: 'x', edit_key_hash: 'h', title: 'T', site: 'ntk', spots: [{ id: 'S1' }], hotspots: ['1'], devices: {} });
  assert.deepEqual(f, { title: 'T', site: 'ntk', description: '', created_by: '', hotspots: ['1'], notes: {}, landmarks: [], spots: [{ id: 'S1' }], measurements: [] });
});

test('readPrefs: defaults, stored values only where the user chose them, bad JSON', () => {
  const bm = { ortho: {}, osm: {} };
  const d = readPrefs(() => null, bm);
  assert.equal(d.basemap, 'ortho'); assert.equal(d.overlays.iso, true); assert.deepEqual(d.chosen, {});
  const old = readPrefs(() => JSON.stringify({ basemap: 'osm', overlays: { iso: false, dose: true } }), bm);
  assert.equal(old.basemap, 'ortho', 'not chosen: default'); assert.equal(old.overlays.iso, true); assert.equal(old.overlays.dose, true);
  const p = readPrefs(() => JSON.stringify({ basemap: 'osm', overlays: { iso: false }, chosen: { basemap: 1, iso: 1 } }), bm);
  assert.equal(p.basemap, 'osm'); assert.equal(p.overlays.iso, false);
  assert.equal(readPrefs(() => JSON.stringify({ basemap: 'gone', chosen: { basemap: 1 } }), bm).basemap, 'ortho');
  assert.equal(readPrefs(() => '{bad', bm).basemap, 'ortho');
  assert.equal(readPrefs(() => { throw new Error('storage off'); }, bm).side, true);
});

test('exportName / slug / r7 / nth', () => {
  assert.equal(exportName('Pátek: NTK run!', 'abcdef123456', '-readings', 'csv'), 'patek-ntk-run-abcdef12-readings.csv');
  assert.equal(slug(''), 'session'); assert.equal(slug('***'), 'session');
  assert.equal(r7(14.123456789), 14.1234568);
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 102, 111].map(nth), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '102nd', '111th']);
});

test('listItems / findItem', () => {
  const ms = [{ id: 'a', uSv_h: 2, note: 'wall' }, { id: 'b', uSv_h: 0.5 }, { id: 'c', uSv_h: 9 }];
  assert.deepEqual(listItems(ms).map((m) => m.id), ['a', 'b', 'c']);
  assert.deepEqual(listItems(ms, { sort: 'dose' }).map((m) => m.id), ['c', 'a', 'b']);
  assert.deepEqual(listItems(ms, { sort: 'dose-asc', minDose: 1 }).map((m) => m.id), ['a', 'c']);
  assert.deepEqual(listItems(ms, { q: 'wall' }).map((m) => m.id), ['a']);
  assert.deepEqual(ms.map((m) => m.id), ['a', 'b', 'c'], 'input untouched');
  const s = { spots: [{ id: 'S1' }], measurements: [{ id: 7 }] };
  assert.equal(findItem(s, 'S1').type, 'spot');
  assert.equal(findItem(s, '7').type, 'reading');
  assert.equal(findItem(s, 'x'), null); assert.equal(findItem(s, null), null); assert.equal(findItem({}, 'S1'), null);
});

test('movePlan / togglePlan', () => {
  assert.deepEqual(movePlan([1, 2, 3], '2', -1), ['2', '1', '3']);
  assert.deepEqual(movePlan(['1', '2', '3'], '2', 1), ['1', '3', '2']);
  assert.equal(movePlan(['1', '2'], '1', -1), null);
  assert.equal(movePlan(['1', '2'], '2', 1), null);
  assert.equal(movePlan(['1'], '9', 1), null);
  assert.deepEqual(togglePlan([1, 2], '3'), ['1', '2', '3']);
  assert.deepEqual(togglePlan([1, 2], '1'), ['2']);
});

test('editSpot: trimmed label, dose and radius only when valid', () => {
  const sp = { id: 'S1', label: 'x', kind: 'note', uSv_h: 3, radius_m: 2, lat: 1 };
  assert.deepEqual(editSpot(sp, { label: ' Pit ', kind: 'pit', note: 'n', value: '4.5', radius: '10' }),
    { id: 'S1', label: 'Pit', kind: 'pit', note: 'n', uSv_h: 4.5, radius_m: 10, lat: 1 });
  const e = editSpot(sp, { label: '', kind: 'note', note: '', value: '', radius: '60' });
  assert.equal('uSv_h' in e, false); assert.equal('radius_m' in e, false);
  assert.equal('uSv_h' in editSpot(sp, { label: '', kind: 'note', note: '', value: '-1', radius: '0.05' }), false);
});

test('ringMid / clearOffset', () => {
  assert.deepEqual(ringMid([[0, 0], [2, 0], [2, 4], [0, 4], [0, 0]]), { lat: 2, lon: 1 });
  const m = { left: 0, right: 1000, width: 1000 };
  assert.deepEqual(clearOffset(null, m), [0, 0]);
  assert.deepEqual(clearOffset({ left: 100, right: 900, width: 800 }, m), [0, 0], 'a dialog over most of the map');
  assert.deepEqual(clearOffset({ left: 600, right: 1000, width: 400 }, m), [-200, 0], 'free strip on the left');
  assert.deepEqual(clearOffset({ left: 0, right: 400, width: 400 }, m), [200, 0], 'free strip on the right');
});

test('camera maths: zoom <-> range round trip, pitch mapping', () => {
  near(metersPerPixel(0, 0), 40075016.686 / 512, 1e-6);
  const r = rangeForZoom(18, 50, 800);
  near(zoomForRange(r, 50, 800), 18, 1e-9);
  assert.ok(rangeForZoom(17, 50, 800) > r);
  assert.equal(toCesiumPitch(0), -90);
  assert.equal(toCesiumPitch(60), -30);
  assert.equal(fromCesiumPitch(-30), 60);
  assert.equal(fromCesiumPitch(-90), 0);
});
