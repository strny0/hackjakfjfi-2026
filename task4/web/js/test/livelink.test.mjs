import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { startLiveLink } from '../share/recorder.js';

/** A request body as JSON: gunzipped when sent with Content-Encoding: gzip (recorder.js encodeBody). */
const bodyJson = (init) => JSON.parse(init.headers?.['Content-Encoding'] === 'gzip' ? gunzipSync(Buffer.from(init.body)).toString() : init.body);

function fakeRec() {
  let t = 1000;
  return { clock: () => t, t0: 0, meta: { label: 'x' }, events: [], advance(ms) { t += ms; } };
}
function fakeFetch(failFirst = 0) {
  const calls = [];
  let n = 0;
  const f = async (url, opts) => {
    calls.push({ url, token: opts.headers['X-Log-Token'], body: bodyJson(opts), enc: opts.headers['Content-Encoding'] });
    return { ok: n++ >= failFirst, status: n > failFirst ? 200 : 503 };
  };
  f.calls = calls;
  return f;
}
const storage = { getItem: () => 'tok' };

test('live link: meta + sync first, then only new events', async () => {
  const rec = fakeRec();
  rec.events.push({ k: 'old', t: 1 }); // before the link: not sent
  const fetch = fakeFetch();
  const link = startLiveLink(rec, { name: 's1', intervalMs: 1e9, fetch, storage, now: () => 5 });
  rec.events.push({ k: 'gps', t: 2 });
  await link.flush();
  assert.equal(fetch.calls[0].url, '/api/live/s1');
  assert.equal(fetch.calls[0].token, undefined); // no token needed
  assert.equal(fetch.calls[0].enc, 'gzip'); // batches go gzipped
  assert.deepEqual(fetch.calls[0].body.events.map((e) => e.k), ['meta', 'sync', 'gps']);
  assert.equal(fetch.calls[0].body.events[1].wall, 5);
  await link.flush(); // nothing new: no POST
  assert.equal(fetch.calls.length, 1);
  rec.events.push({ k: 'pose', t: 3 });
  await link.stop();
  assert.deepEqual(fetch.calls[1].body.events.map((e) => e.k), ['sync', 'pose']);
  assert.equal(link.sent, 2);
  rec.events.push({ k: 'late', t: 4 });
  await link.flush();
  assert.equal(fetch.calls.length, 2);
});

test('live link: from = 0 sends the run so far (behind the gap marker when above maxBatch)', async () => {
  const rec = fakeRec();
  rec.events.push({ k: 'event', name: 'start', t: 1 }, { k: 'pose', t: 2 });
  const fetch = fakeFetch();
  const link = startLiveLink(rec, { name: 's3', from: 0, intervalMs: 1e9, fetch, storage });
  rec.events.push({ k: 'gps', t: 3 });
  await link.flush();
  assert.deepEqual(fetch.calls[0].body.events.map((e) => e.k), ['meta', 'sync', 'event', 'pose', 'gps']);
  assert.equal(link.sent, 3);
  await link.stop();

  const big = fakeRec();
  for (let i = 0; i < 6; i++) big.events.push({ k: 'pose', t: i });
  const f2 = fakeFetch();
  const l2 = startLiveLink(big, { name: 's4', from: 0, maxBatch: 4, intervalMs: 1e9, fetch: f2, storage });
  await l2.flush();
  const ev = f2.calls[0].body.events;
  assert.deepEqual(ev.map((e) => e.k), ['meta', 'sync', 'gap', 'pose', 'pose', 'pose', 'pose']);
  assert.equal(ev[2].dropped, 2);
  await l2.stop();
});

test('live link: failure retries the same events; backlog is cut behind a gap marker', async () => {
  const rec = fakeRec();
  const fetch = fakeFetch(1);
  const states = [];
  const link = startLiveLink(rec, { name: 's2', intervalMs: 1e9, fetch, storage, maxBatch: 3, onState: (s) => states.push(s) });
  for (let i = 0; i < 5; i++) rec.events.push({ k: 'e', t: i });
  await link.flush();
  assert.equal(states[0].ok, false);
  await link.flush();
  const ks = fetch.calls[1].body.events;
  assert.deepEqual(ks.map((e) => e.k), ['meta', 'sync', 'gap', 'e', 'e', 'e']);
  assert.equal(ks[2].dropped, 2);
  assert.deepEqual(ks.slice(3).map((e) => e.t), [2, 3, 4]);
  await link.stop();
});
