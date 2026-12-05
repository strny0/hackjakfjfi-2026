import test from 'node:test';
import assert from 'node:assert/strict';
import { arModeText, noDataResults, presetMeta, presetSite, presetTitle, searchWithoutSession, sessionSite, siteTitle, uploadedSiteId } from '../site-picker.js';

const manifest = { sites: { original: {}, field: {}, ntk: {}, realmap: {} }, default_site: 'ntk', layers: [{ id: 'dose' }], hotspots: 'hotspots.geojson', grid: { center_wgs84: [14, 50] } };

test('presetSite: the default site, else ntk, else the first site', () => {
  assert.equal(presetSite(manifest), 'ntk');
  assert.equal(presetSite({ sites: { a: {}, b: {} }, default_site: 'b' }), 'b');
  assert.equal(presetSite({ sites: { ntk: {}, field: {} }, default_site: 'field' }), 'field');
  assert.equal(presetSite({ sites: { ntk: {}, field: {} }, default_site: 'gone' }), 'ntk');
  assert.equal(presetSite({ sites: { a: {} }, default_site: 'zzz' }), 'a');
  assert.equal(presetSite({}), 'ntk');
});

test('sessionSite: the session site when the results have it, else the preset site with a note', () => {
  assert.deepEqual(sessionSite('field', manifest), { siteId: 'field', note: '' });
  const r = sessionSite('elsewhere', manifest);
  assert.equal(r.siteId, 'ntk');
  assert.match(r.note, /"elsewhere".*ntk/);
  assert.deepEqual(sessionSite(null, manifest), { siteId: 'ntk', note: '' });
});

test('noDataResults: no layers or hotspots, same grid, sites shared, original untouched', () => {
  const results = { manifest, base: new URL('http://x/results/'), json: async () => ({}) };
  const nd = noDataResults(results);
  assert.deepEqual(nd.manifest.layers, []);
  assert.equal(nd.manifest.hotspots, null);
  assert.equal(nd.manifest.grid, manifest.grid);
  assert.equal(nd.manifest.sites, manifest.sites); // a site added later (my-location) is seen by both
  assert.equal(nd.json, results.json);
  assert.equal(nd.noData, true);
  assert.equal(manifest.layers.length, 1);
  assert.equal(manifest.hotspots, 'hotspots.geojson');
});

test('searchWithoutSession: the session link params dropped, the rest kept', () => {
  assert.equal(searchWithoutSession('?session=old&edit=1&back=1'), '?back=1');
  assert.equal(searchWithoutSession('?session=old&edit=KEYKEYKEYKEYKEYKEYKEY&role=operator&site=ntk'), '?site=ntk');
  assert.equal(searchWithoutSession(''), '');
});

test('uploadedSiteId: the uploaded site of a results URL (manage.html View / QR links)', () => {
  assert.equal(uploadedSiteId('https://h.example/results/sites/up-1/'), 'up-1');
  assert.equal(uploadedSiteId('/results/sites/up-1/manifest.json'), 'up-1');
  assert.equal(uploadedSiteId('https://h.example/results/'), null);
  assert.equal(uploadedSiteId('https://h.example/results/sites/up-1/layers/x.png'), null);
  assert.equal(uploadedSiteId(null), null);
});

test('sessionSite: a session on the uploaded site these results come from: the default site, no note', () => {
  const m = { default_site: 'placed', sites: { placed: { center_lat: 50, center_lon: 14 }, original: { center_lat: 50, center_lon: 14 } } };
  assert.deepEqual(sessionSite('up-1', m, 'https://h.example/results/sites/up-1/manifest.json'), { siteId: 'placed', note: '' });
  assert.match(sessionSite('up-2', m, 'https://h.example/results/sites/up-1/manifest.json').note, /not in these results/);
});

test('siteTitle / presetTitle / presetMeta: known sites by id, else the generic survey site', () => {
  assert.equal(siteTitle('fjfi'), 'FJFI statue site');
  assert.equal(siteTitle('ntk'), 'NTK site');
  assert.equal(siteTitle('placed'), null);
  assert.equal(presetTitle({ sites: { ntk: {}, fjfi: {} }, default_site: 'fjfi' }), 'FJFI statue site');
  assert.equal(presetTitle(manifest), 'NTK site');
  assert.equal(presetTitle({ sites: { placed: {} }, default_site: 'placed' }), 'Survey site');
  assert.match(presetMeta({ sites: { fjfi: {} }, default_site: 'fjfi' }), /statue/);
  assert.match(presetMeta({ sites: { placed: {} } }), /survey dataset/);
});

test('arModeText: plain words, the technical reason only with dev', () => {
  const basic = { mode: 'basic', reason: 'camera AR: this browser has no WebXR' };
  assert.equal(arModeText(basic), 'Uses the camera view on this device');
  assert.equal(arModeText({ mode: 'webxr', reason: 'WebXR AR (ARCore tracking)' }), 'Uses full AR tracking (WebXR)');
  assert.equal(arModeText(basic, true), 'Uses the camera view on this device (camera AR: this browser has no WebXR)');
});
