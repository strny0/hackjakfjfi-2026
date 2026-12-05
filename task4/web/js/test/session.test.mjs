import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sessionIdFromSearch, orderHotspots, initState, reduce, nextOpen, progress, siteToData, headingToData,
  buildStatus, HeartbeatQueue, deviceLabel,
} from '../share/session.js';
import { siteMapper } from '../core/geo.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);
const SESSION = { id: 'abcdefghijklmnop1234', hotspots: ['3', '1', '2'] };
const memStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };
const manifest = {
  grid: { center_wgs84: [14.4152, 50.0966] },
  sites: {
    original: { center_lat: 50.0966, center_lon: 14.4152 },
    moved: { center_lat: 50.1, center_lon: 14.39, rotation_deg: 30, scale: 0.5 },
  },
};

test('sessionIdFromSearch validates the id', () => {
  assert.equal(sessionIdFromSearch('?session=abcdefghijklmnop1234&x=1'), 'abcdefghijklmnop1234');
  assert.equal(sessionIdFromSearch('?session=short'), null);
  assert.equal(sessionIdFromSearch('?session=../../etc/passwd/xxxxxx'), null);
  assert.equal(sessionIdFromSearch(''), null);
});

test('orderHotspots falls back to all hotspots when none match (wrong site)', () => {
  const hs = [{ id: 1 }, { id: 2 }];
  assert.deepEqual(orderHotspots(hs, ['x', 'y']).map((h) => h.id), [1, 2]);
});

test('orderHotspots keeps the session order and drops unknown ids', () => {
  const hs = [{ id: 1 }, { id: 2 }, { id: 3 }];
  assert.deepEqual(orderHotspots(hs, ['3', '9', '1']).map((h) => h.id), [3, 1]);
  assert.equal(orderHotspots(hs, []), hs);
});

test('initState starts at the first hotspot and restores saved progress', () => {
  const s = initState(SESSION);
  assert.deepEqual(s.hs, { 3: 'pending', 1: 'pending', 2: 'pending' });
  assert.equal(s.current, '3');
  const r = initState(SESSION, { hs: { 3: 'done', 1: 'bogus' }, current: '3', readings: [{ uSv_h: 1 }] });
  assert.equal(r.hs['3'], 'done');
  assert.equal(r.hs['1'], 'pending');
  assert.equal(r.current, '1'); // saved current is done: next open one
  assert.equal(r.readings.length, 1);
});

test('reduce: arrive, dig, done advance through the dig order', () => {
  let s = initState(SESSION);
  s = reduce(s, { type: 'arrive', hotspot: 3 });
  assert.equal(s.hs['3'], 'arrived');
  s = reduce(s, { type: 'dig', hotspot: '3' });
  assert.equal(s.hs['3'], 'digging');
  s = reduce(s, { type: 'done', hotspot: '3' });
  assert.equal(s.hs['3'], 'done');
  assert.equal(s.current, '1');
  s = reduce(s, { type: 'skip', hotspot: '1' });
  assert.equal(s.current, '2');
  s = reduce(s, { type: 'done', hotspot: '2' });
  assert.equal(s.current, null);
  assert.deepEqual(progress(s), { done: 2, skipped: 1, open: 0, total: 3 });
  s = reduce(s, { type: 'reopen', hotspot: '1' });
  assert.equal(s.hs['1'], 'pending');
  assert.equal(s.current, '1');
});

test('reduce returns the same object for invalid transitions', () => {
  const s = initState(SESSION);
  assert.equal(reduce(s, { type: 'reopen', hotspot: '3' }), s);
  assert.equal(reduce(s, { type: 'done', hotspot: '9' }), s);
  assert.equal(reduce(s, { type: 'select', hotspot: '3' }), s);
  assert.equal(reduce(s, { type: 'nope', hotspot: '3' }), s);
  const d = reduce(s, { type: 'done', hotspot: '1' });
  assert.equal(reduce(d, { type: 'arrive', hotspot: '1' }), d);
  assert.equal(d.current, '3'); // done on another hotspot keeps the current one
  assert.equal(reduce(s, { type: 'reading', uSv_h: -1 }), s);
  assert.equal(reduce(s, { type: 'reading', uSv_h: 'x' }), s);
});

test('reduce: select and readings', () => {
  let s = reduce(initState(SESSION), { type: 'select', hotspot: 2 });
  assert.equal(s.current, '2');
  s = reduce(s, { type: 'reading', uSv_h: '4.5', note: 'rim', t: 7, lat: 50, lon: 14, hotspot: '2', dlat: NaN });
  assert.deepEqual(s.readings, [{ uSv_h: 4.5, t: 7, note: 'rim', lat: 50, lon: 14, hotspot: '2' }]);
});

test('nextOpen wraps around', () => {
  const s = reduce(initState(SESSION), { type: 'done', hotspot: '1' });
  assert.equal(nextOpen(s, '2'), '3');
  assert.equal(nextOpen(s, null), '3');
});

test('siteToData inverts siteMapper (rotation and scale)', () => {
  const ll = { lat: 50.0969, lon: 14.4158 };
  for (const id of ['original', 'moved']) {
    const p = siteMapper(manifest, id).toSite(ll.lat, ll.lon);
    const q = siteToData(manifest, id, p.lat, p.lon);
    near(q.lat, ll.lat, 1e-8, id); near(q.lon, ll.lon, 1e-8, id);
  }
  assert.equal(headingToData(manifest, 'moved', 10), 340);
  assert.equal(headingToData(manifest, 'original', 370), 10);
});

test('buildStatus: data-frame position and heading, no pose', () => {
  const state = initState(SESSION);
  const p = siteMapper(manifest, 'moved').toSite(50.0967, 14.4153);
  const b = buildStatus({ device: 'P', state, pose: { ...p, e: 1.234, n: 2, headingDeg: 45, accuracyM: 0.5 },
    calib: { acc_m: 0.5 }, manifest, siteId: 'moved', t: 5 });
  assert.equal(b.current, '3');
  assert.equal(b.pos.e, 1.23);
  near(b.data_pos.lat, 50.0967, 2e-6); near(b.data_pos.lon, 14.4153, 2e-6);
  assert.equal(b.data_heading, 15);
  const n = buildStatus({ device: 'P', state, pose: null, calib: null, manifest, siteId: 'moved' });
  assert.equal(n.pos, undefined);
  assert.deepEqual(n.calib, {});
});

test('HeartbeatQueue keeps events until a post succeeds, persists them and posts one at a time', async () => {
  const storage = memStorage();
  const bodies = [];
  let up = false;
  const q = new HeartbeatQueue({ storage, key: 'k', maxEvents: 2, send: async (b) => { bodies.push(b); return up; } });
  q.push({ type: 'done', hotspot: '3' });
  q.push({ type: 'skip', hotspot: '1' });
  q.push({ type: 'reading', uSv_h: 1 });
  assert.equal(await q.flush({ device: 'P' }), false);
  assert.equal(q.pending.length, 3);
  assert.equal(q.failures, 1);
  // a reload restores the queue
  const q2 = new HeartbeatQueue({ storage, key: 'k', maxEvents: 2, send: async (b) => { bodies.push(b); return up; } });
  assert.equal(q2.pending.length, 3);
  up = true;
  const a = q2.flush({ device: 'P' }), b = q2.flush({ device: 'P' });
  assert.equal(a, b); // in flight: same promise
  assert.equal(await a, true);
  assert.deepEqual(bodies.at(-1).events.map((e) => e.type), ['done', 'skip']);
  assert.equal(q2.pending.length, 1);
  await q2.flush({ device: 'P' });
  assert.equal(q2.pending.length, 0);
  assert.equal(JSON.parse(storage.getItem('k')).length, 0);
  assert.ok(q2.lastOk > 0);
});

test('HeartbeatQueue treats a throwing send as offline', async () => {
  const q = new HeartbeatQueue({ send: async () => { throw new Error('offline'); } });
  q.push({ type: 'done', hotspot: '3' });
  assert.equal(await q.flush({}), false);
  assert.equal(q.pending.length, 1);
  const ids = new Set([q.push({ type: 'x' }).eid, q.push({ type: 'x' }).eid]);
  assert.equal(ids.size, 2);
});

test('deviceLabel: ?device= wins and is remembered', () => {
  const s = memStorage();
  assert.equal(deviceLabel('?device=Crew%20A', s), 'Crew A');
  assert.equal(deviceLabel('', s), 'Crew A');
  assert.match(deviceLabel('', memStorage()), /^Phone [a-z0-9]{1,4}$/);
});
