import test from 'node:test';
import assert from 'node:assert/strict';
import { resultsUrlFromLocation, loadResults, makeResults } from '../core/data.js';

test('resultsUrlFromLocation', () => {
  assert.equal(resultsUrlFromLocation({ search: '?results=https://x/r/' }), 'https://x/r/');
  assert.equal(resultsUrlFromLocation({ search: '' }), '../results/');
  assert.equal(resultsUrlFromLocation({ search: '?a=1' }), '../results/');
});

test('Results.url resolves relative to manifest', () => {
  const r = makeResults({ version: 1 }, 'https://h/a/results/manifest.json');
  assert.equal(r.url('app/dose.png'), 'https://h/a/results/app/dose.png');
  assert.equal(r.base.href, 'https://h/a/results/manifest.json');
});

test('loadResults accepts folder URL and manifest URL; json() resolves relative', async () => {
  const calls = [];
  const fetchFn = async (u) => { calls.push(String(u)); return { ok: true, json: async () => (u.endsWith('manifest.json') ? { version: 1 } : { hello: u }) }; };
  const r = await loadResults('https://o/other/', { fetchFn });
  assert.deepEqual(r.manifest, { version: 1 });
  assert.equal(r.url('x/y.json'), 'https://o/other/x/y.json');
  const j = await r.json('x/y.json');
  assert.equal(j.hello, 'https://o/other/x/y.json');
  const r2 = await loadResults('https://o/other/manifest.json', { fetchFn });
  assert.equal(r2.url('a.png'), 'https://o/other/a.png');
  await assert.rejects(loadResults('https://o/', { fetchFn: async () => ({ ok: false, status: 404 }) }));
});

test('loadResultsZip with injected JSZip, results/ prefix optional', async () => {
  const { loadResultsZip } = await import('../core/data.js');
  const files = { 'results/manifest.json': '{"version":1}', 'results/app/dose.png': 'PNG', 'results/h.geojson': '{"a":1}' };
  const fakeZip = { files: {} };
  for (const [k, v] of Object.entries(files)) fakeZip.files[k] = { dir: false, async: async (t) => (t === 'string' ? v : new Blob([v])) };
  const JSZip = { loadAsync: async () => fakeZip };
  const created = [];
  const objectUrl = (b, name) => { created.push(name); return 'blob:' + name; };
  const r = await loadResultsZip(new Blob(['x']), { JSZip, objectUrl });
  assert.equal(r.manifest.version, 1);
  assert.equal(r.url('app/dose.png'), 'blob:app/dose.png');
  assert.deepEqual(await r.json('h.geojson'), { a: 1 });
});
