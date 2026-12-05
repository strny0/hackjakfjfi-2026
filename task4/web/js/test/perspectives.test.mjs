// Manager / operator / admin perspectives: identity, analytics events, session editing helpers and the
// session.js dig-list additions (custom spots).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getUid, getName, setName, apiHeaders, mySessions, rememberSession, forgetSession, editKeyFor, roleFromSearch, UID_RE,
} from '../share/identity.js';
import { analyticsEvent, track, EVENT_TYPES } from '../manage/analytics.js';
import {
  newItemId, makeSpot, makeMeasurement, applyLocal, operatorLink, managerLink, fieldLink, summarize, duplicateBody,
  createSession, patchSession, deleteSession,
} from '../share/session-edit.js';
import { digIds, spotHotspots, sessionHotspots, initState, watchSession } from '../share/session.js';

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};
const SID = 'abcdefghijklmnop1234';
const KEY = 'K'.repeat(32);
const LOC = { origin: 'https://example.org', pathname: '/web/manage.html' };

test('getUid: new uuid, stored, stable, mirrored to the cookie; bad stored value replaced', () => {
  const storage = memStorage(), d = { cookie: '' };
  const uid = getUid({ storage, document: d });
  assert.match(uid, UID_RE);
  assert.equal(storage.getItem('hotspots.uid'), uid);
  assert.match(d.cookie, new RegExp(`hs_uid=${uid}`));
  assert.equal(getUid({ storage, document: d }), uid);
  // localStorage cleared: the cookie brings the same id back
  const fresh = memStorage();
  assert.equal(getUid({ storage: fresh, document: { cookie: `x=1; hs_uid=${uid}` } }), uid);
  // a malformed stored value is not trusted
  const bad = memStorage(); bad.setItem('hotspots.uid', '<script>');
  assert.match(getUid({ storage: bad, document: null }), UID_RE);
  assert.notEqual(bad.getItem('hotspots.uid'), '<script>');
});

test('display name: trimmed, capped, cleared by empty', () => {
  const s = memStorage();
  assert.equal(getName(s), '');
  assert.equal(setName('  Jana  ', s), 'Jana');
  assert.equal(getName(s), 'Jana');
  setName('x'.repeat(100), s);
  assert.equal(getName(s).length, 60);
  setName('', s);
  assert.equal(getName(s), '');
});

test('apiHeaders: uid always, edit key only when given', () => {
  const storage = memStorage();
  const h = apiHeaders(null, { storage, document: null });
  assert.match(h['X-Hotspots-User'], UID_RE);
  assert.ok(!('X-Edit-Key' in h));
  assert.equal(apiHeaders(KEY, { storage, document: null })['X-Edit-Key'], KEY);
});

test('mySessions: remember, update keeps the key, forget; invalid ids and keys rejected', () => {
  const s = memStorage();
  assert.deepEqual(mySessions(s), {});
  assert.equal(rememberSession('short', { editKey: KEY }, s), false);
  assert.equal(rememberSession(SID, { editKey: KEY, title: 'A' }, s), true);
  rememberSession(SID, { title: 'B', updated: 5 }, s);
  assert.deepEqual(mySessions(s)[SID], { editKey: KEY, title: 'B', updated: 5 });
  assert.equal(editKeyFor(SID, s), KEY);
  rememberSession(SID, { editKey: 'bad key!' }, s);
  assert.equal(editKeyFor(SID, s), KEY, 'an invalid key does not overwrite');
  forgetSession(SID, s);
  assert.equal(editKeyFor(SID, s), null);
  s.setItem('hotspots.mySessions', '[1,2]');
  assert.deepEqual(mySessions(s), {});
});

test('roleFromSearch: manager link remembers the key; edit=1 uses it; plain and role=operator are operator', () => {
  const s = memStorage();
  assert.deepEqual(roleFromSearch('', s), { sessionId: null, editKey: null, role: null });
  assert.deepEqual(roleFromSearch('?session=bad', s), { sessionId: null, editKey: null, role: null });
  assert.deepEqual(roleFromSearch(`?session=${SID}`, s), { sessionId: SID, editKey: null, role: 'operator' });
  assert.deepEqual(roleFromSearch(`?session=${SID}&edit=1`, s), { sessionId: SID, editKey: null, role: 'operator' }, 'no stored key');
  assert.deepEqual(roleFromSearch(`?session=${SID}&edit=${KEY}`, s), { sessionId: SID, editKey: KEY, role: 'manager' });
  assert.equal(editKeyFor(SID, s), KEY);
  assert.deepEqual(roleFromSearch(`?session=${SID}&edit=1`, s), { sessionId: SID, editKey: KEY, role: 'manager' });
  assert.deepEqual(roleFromSearch(`?session=${SID}&edit=${KEY}&role=operator`, s), { sessionId: SID, editKey: null, role: 'operator' });
  assert.deepEqual(roleFromSearch(`?session=${SID}`, s).role, 'operator', 'a plain link stays operator even with a stored key');
});

test('analyticsEvent: known types only, page capped, session validated, props primitives only', () => {
  assert.equal(analyticsEvent('u', 'nope', 'index'), null);
  for (const t of ['page_view', 'mode_start', 'session_create', 'session_edit', 'spot_add', 'measurement_add', 'share_open', 'calib_done']) {
    assert.ok(EVENT_TYPES.has(t), t);
  }
  const ev = analyticsEvent('uid-12345678', 'spot_add', 'p'.repeat(99), {
    session: SID, props: { via: 'ar', n: 3, ok: true, nan: NaN, obj: { a: 1 }, long: 'x'.repeat(200), nil: null },
  });
  assert.equal(ev.page.length, 40);
  assert.equal(ev.session, SID);
  assert.deepEqual(ev.props, { via: 'ar', n: 3, ok: true, long: 'x'.repeat(80), nil: null });
  assert.ok(!('session' in analyticsEvent('u', 'page_view', 'x', { session: '../etc' })));
  assert.ok(!('props' in analyticsEvent('u', 'page_view', 'x', { props: { o: {} } })));
});

test('track: fetch keepalive without sendBeacon, never throws, unknown type not sent', async () => {
  const sent = [];
  const f = (url, init) => { sent.push([url, JSON.parse(init.body), init.keepalive]); return Promise.resolve({ ok: true }); };
  assert.equal(track('mode_start', { props: { mode: 'sim' } }, { page: 'index', navigator: {}, fetch: f }), true);
  assert.equal(sent[0][0], '/api/analytics');
  assert.equal(sent[0][1].type, 'mode_start');
  assert.equal(sent[0][1].page, 'index');
  assert.equal(sent[0][2], true);
  assert.equal(track('bogus', {}, { navigator: {}, fetch: f }), false);
  assert.equal(sent.length, 1);
  const boom = () => Promise.reject(new Error('offline'));
  assert.equal(track('page_view', {}, { page: 'x', navigator: {}, fetch: boom }), true);
  const beacons = [];
  assert.equal(track('page_view', {}, { page: 'x', navigator: { sendBeacon: (u, b) => beacons.push(u) > 0 }, fetch: f }), true);
  assert.deepEqual(beacons, ['/api/analytics']);
  assert.equal(sent.length, 1, 'beacon used instead of fetch');
});

test('newItemId: prefix, unique against spots, measurements and hotspots', () => {
  const seq = [0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5];
  let i = 0;
  const rnd = () => seq[i++ % seq.length];
  const id = newItemId({ hotspots: ['SAAAA'], spots: [], measurements: [] }, 'S', rnd);
  assert.match(id, /^S[A-Z2-9]{4,}$/);
  assert.notEqual(id, 'SAAAA');
});

test('makeSpot / makeMeasurement: rounding, kinds, optional values, invalid dose rejected', () => {
  const s = { hotspots: ['1'], spots: [], measurements: [] };
  const p = makeSpot(s, { lat: 50.123456789, lon: 14.987654321, kind: 'weird', label: 'L'.repeat(100), uSv_h: '0.42', radius_m: '200', via: 'ar', by: 'Jana' });
  assert.equal(p.kind, 'pit');
  assert.equal(p.lat, 50.1234568);
  assert.equal(p.label.length, 80);
  assert.equal(p.uSv_h, 0.42);
  assert.ok(!('radius_m' in p), 'radius out of range dropped');
  assert.equal(p.added_via, 'ar');
  assert.equal(p.by, 'Jana');
  assert.match(p.id, /^S/);
  const q = makeSpot(s, { lat: 1, lon: 2, kind: 'source', uSv_h: '', radius_m: 3, by: '' });
  assert.equal(q.kind, 'source');
  assert.ok(!('uSv_h' in q));
  assert.equal(q.radius_m, 3);
  assert.equal(makeMeasurement(s, { lat: 1, lon: 2, uSv_h: '', by: '' }), null);
  assert.equal(makeMeasurement(s, { lat: 1, lon: 2, uSv_h: -1, by: '' }), null);
  const m = makeMeasurement(s, { lat: 1, lon: 2, uSv_h: '1.5', note: 'n', via: 'sim', by: '' });
  assert.equal(m.uSv_h, 1.5);
  assert.match(m.id, /^M/);
});

test('applyLocal: upsert by id, delete, plan fields, input untouched', () => {
  const s = { title: 'A', hotspots: ['1'], spots: [{ id: 'S1', lat: 1, lon: 1, kind: 'pit' }], measurements: [{ id: 'M1', uSv_h: 1 }] };
  const out = applyLocal(s, { title: 'B', spots: [{ id: 'S1', kind: 'source' }, { id: 'S2', kind: 'note' }], delete: ['M1'], hotspots: ['2', '1'] });
  assert.equal(out.title, 'B');
  assert.deepEqual(out.hotspots, ['2', '1']);
  assert.deepEqual(out.spots, [{ id: 'S1', lat: 1, lon: 1, kind: 'source' }, { id: 'S2', kind: 'note' }]);
  assert.deepEqual(out.measurements, []);
  assert.equal(s.title, 'A');
  assert.equal(s.spots[0].kind, 'pit');
});

test('links: operator, manager (key), field app modes', () => {
  assert.equal(operatorLink(SID, LOC), `https://example.org/web/?session=${SID}&role=operator`);
  assert.equal(managerLink(SID, KEY, LOC), `https://example.org/web/manage.html?session=${SID}&edit=${KEY}`);
  assert.equal(fieldLink(SID, { editKey: KEY, mode: 'sim' }, LOC), `https://example.org/web/?session=${SID}&edit=${KEY}&mode=sim`);
  assert.equal(fieldLink(SID, { editKey: KEY, operator: true, site: 'ntk' }, LOC), `https://example.org/web/?session=${SID}&role=operator&site=ntk`);
});

test('summarize and duplicateBody: counts; the copy has the plan but no owner, progress or devices', () => {
  const s = { id: SID, title: 'Dig', site: 'ntk', hotspots: ['1', '2'], spots: [{ id: 'S1', kind: 'pit' }, { id: 'S2', kind: 'source' }, { id: 'S3', kind: 'note' }],
    measurements: [{ id: 'M1' }], devices: { d: {} }, owner: 'u', events: [1], notes: { 1: 'x' } };
  assert.deepEqual(summarize(s), { hotspots: 2, spots: 3, measurements: 1, pits: 1, sources: 1 });
  const d = duplicateBody(s);
  assert.equal(d.title, 'Dig (copy)');
  assert.deepEqual(d.hotspots, ['1', '2']);
  assert.equal(d.spots.length, 3);
  for (const k of ['id', 'devices', 'owner', 'events', 'edit_key', 'edit_key_hash']) assert.ok(!(k in d), k);
});

test('createSession / patchSession / deleteSession: headers, key remembered then forgotten, 403 readable', async () => {
  const storage = memStorage(), calls = [];
  const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const f = async (url, init) => {
    calls.push({ url, ...init });
    if (init.method === 'POST') return ok({ id: SID, url: `/web/?session=${SID}`, edit_key: KEY });
    if (init.method === 'PATCH') return init.headers['X-Edit-Key'] === KEY ? ok({ id: SID, title: 'T2', updated: 9 }) : ok({ detail: 'no' }, 403);
    return ok(null, 204);
  };
  const res = await createSession({ title: 'T' }, { fetch: f, storage });
  assert.equal(res.edit_key, KEY);
  assert.equal(calls[0].url, '/api/sessions');
  assert.match(calls[0].headers['X-Hotspots-User'], UID_RE);
  assert.equal(editKeyFor(SID, storage), KEY);
  const s = await patchSession(SID, KEY, { title: 'T2' }, { fetch: f, storage });
  assert.equal(s.title, 'T2');
  assert.equal(mySessions(storage)[SID].title, 'T2');
  await assert.rejects(patchSession(SID, 'W'.repeat(32), {}, { fetch: f, storage }), (e) => e.status === 403 && /edit key/.test(e.message));
  await deleteSession(SID, KEY, { fetch: f, storage });
  assert.equal(calls.at(-1).method, 'DELETE');
  assert.equal(calls.at(-1).headers['X-Edit-Key'], KEY);
  assert.equal(editKeyFor(SID, storage), null);
});

const ALL = [{ id: '1', lat: 0, lon: 0 }, { id: '2', lat: 0, lon: 0 }, { id: '3', lat: 0, lon: 0 }];
const SPOTS = [
  { id: 'SPIT', lat: 50.1, lon: 14.1, kind: 'pit', label: 'Pit A', uSv_h: 2 },
  { id: 'SNOTE', lat: 50.2, lon: 14.2, kind: 'note' },
  { id: 'SSRC', lat: 50.3, lon: 14.3, kind: 'source', radius_m: 4 },
];

test('digIds: planned hotspots then pit / source spots, notes left out, no duplicates', () => {
  assert.deepEqual(digIds({ hotspots: ['2', '1'], spots: SPOTS }), ['2', '1', 'SPIT', 'SSRC']);
  assert.deepEqual(digIds({ hotspots: ['1'], spots: [{ id: '1', kind: 'pit' }] }), ['1']);
  assert.deepEqual(digIds(null), []);
});

test('spotHotspots: data frame by default, mapped to site with e/n; labels and defaults', () => {
  const raw = spotHotspots({ spots: SPOTS });
  assert.equal(raw.length, 3);
  assert.deepEqual([raw[0].lat, raw[0].lon, raw[0].label, raw[0].custom, raw[0].peak_uSv_h], [50.1, 14.1, 'Pit A', true, 2]);
  assert.equal(raw[1].label, 'Note');
  assert.equal(raw[1].radius_m, 1);
  assert.equal(raw[2].radius_m, 4);
  assert.equal(spotHotspots({ spots: SPOTS }, null, { digOnly: true }).length, 2);
  const mapper = { toSite: (lat, lon) => ({ lat: lat + 1, lon: lon + 1 }), origin: { lat: 51.1, lon: 15.1 } };
  const m = spotHotspots({ spots: [SPOTS[0]] }, mapper)[0];
  assert.equal(m.lat, 51.1);
  assert.ok(Math.abs(m.e) < 1e-6 && Math.abs(m.n) < 1e-6, 'at the origin');
});

test('sessionHotspots: no session -> all; ordered plan + custom dig spots; empty plan with spots -> spots only', () => {
  assert.equal(sessionHotspots(ALL, null), ALL);
  assert.deepEqual(sessionHotspots(ALL, { hotspots: ['3', '1'], spots: SPOTS }).map((h) => h.id), ['3', '1', 'SPIT', 'SSRC']);
  assert.deepEqual(sessionHotspots(ALL, { hotspots: [], spots: SPOTS }).map((h) => h.id), ['SPIT', 'SSRC']);
  assert.deepEqual(sessionHotspots(ALL, { hotspots: [], spots: [] }).map((h) => h.id), ['1', '2', '3']);
});

test('initState: custom spots join the dig order; saved progress kept for them', () => {
  const s = { id: SID, hotspots: ['2'], spots: SPOTS };
  const st = initState(s, { hs: { SPIT: 'done', '2': 'done' }, current: 'SSRC' });
  assert.deepEqual(st.order, ['2', 'SPIT', 'SSRC']);
  assert.equal(st.hs.SPIT, 'done');
  assert.equal(st.current, 'SSRC');
});

test('watchSession: SSE frames, planOnly skips heartbeats, stop closes; poll fallback without EventSource', async () => {
  let inst = null;
  class FakeES {
    constructor(url) { this.url = url; this.h = {}; this.closed = false; inst = this; }
    addEventListener(t, fn) { this.h[t] = fn; }
    close() { this.closed = true; }
  }
  const got = [];
  const stop = watchSession(SID, (s) => got.push(s.plan_rev), { planOnly: true, since: 1, EventSource: FakeES });
  assert.equal(inst.url, `/api/sessions/${SID}/events?split=1`);
  const frame = (s) => inst.h.session({ data: JSON.stringify(s) });
  frame({ plan_rev: 1, rev: 5 });
  frame({ plan_rev: 2, rev: 6 });
  frame({ plan_rev: 2, rev: 7 });
  inst.h.session({ data: '{bad' });
  assert.deepEqual(got, [2]);
  stop();
  assert.equal(inst.closed, true);
  frame({ plan_rev: 3, rev: 8 });
  assert.deepEqual(got, [2]);

  const polled = [];
  const f = async (url) => { polled.push(url); return { ok: true, status: 200, json: async () => ({ rev: 4 }) }; };
  const stop2 = watchSession(SID, (s) => polled.push(s.rev), { EventSource: null, fetch: f, pollMs: 60000 });
  await new Promise((r) => setTimeout(r, 10));
  stop2();
  assert.deepEqual(polled, [`/api/sessions/${SID}`, 4]);
});
