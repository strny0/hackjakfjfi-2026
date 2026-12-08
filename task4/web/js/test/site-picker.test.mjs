import test from 'node:test';
import assert from 'node:assert/strict';
import { arModeText, isDesktop, noDataResults, presetSite, presetTitle, searchWithoutSession, sessionSite, siteMeta, siteName, siteTitle, uploadedResultsUrl, uploadedSiteId } from '../core/site-picker.js';

/** fetch stand-in: /api/sites answers {sites}; manifests listed in `have` exist. */
const fakeFetch = (sites, have = []) => async (url) => {
  if (url === '/api/sites') return { ok: true, json: async () => ({ sites }) };
  return { ok: have.includes(url), json: async () => ({}) };
};

test('uploadedResultsUrl: listed sites from /api/sites, a site of another device by its manifest, else null', async () => {
  const listed = [{ id: 'mine', state: 'done', results_url: '/results/sites/mine/' }, { id: 'busy', state: 'running', results_url: '/results/sites/busy/' }];
  assert.equal(await uploadedResultsUrl('mine', fakeFetch(listed)), '/results/sites/mine/');
  assert.equal(await uploadedResultsUrl('busy', fakeFetch(listed, ['/results/sites/busy/manifest.json'])), null, 'listed, not processed');
  assert.equal(await uploadedResultsUrl('other-dev', fakeFetch(listed, ['/results/sites/other-dev/manifest.json'])), '/results/sites/other-dev/', 'unlisted: read by URL');
  assert.equal(await uploadedResultsUrl('gone', fakeFetch(listed)), null);
  assert.equal(await uploadedResultsUrl('x', async () => { throw new Error('offline'); }), null);
  for (const bad of [null, '', 'room/../x', 'UPPER', '-x']) assert.equal(await uploadedResultsUrl(bad, fakeFetch([], ['/results/sites/x/manifest.json'])), null);
});

const manifest = { sites: { original: {}, field: {}, ntk: {}, street: {} }, default_site: 'ntk', layers: [{ id: 'dose' }], hotspots: 'hotspots.geojson', grid: { center_wgs84: [14, 50] } };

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

test('siteTitle / presetTitle / siteMeta: known sites by id, else the generic survey site', () => {
  assert.equal(siteTitle('fjfi'), 'FJFI statue site');
  assert.equal(siteTitle('ntk'), 'NTK site');
  assert.equal(siteTitle('placed'), null);
  assert.equal(presetTitle({ sites: { ntk: {}, fjfi: {} }, default_site: 'fjfi' }), 'FJFI statue site');
  assert.equal(presetTitle(manifest), 'NTK site');
  assert.equal(presetTitle({ sites: { placed: {} }, default_site: 'placed' }), 'Survey site');
  assert.match(siteMeta('fjfi'), /statue/);
  assert.match(siteMeta('ntk'), /National Technical Library/);
  assert.match(siteMeta('placed'), /survey dataset/);
});

test('siteName: known title, the manifest site name, an uploaded site\'s manifest name, else null', () => {
  const m = { name: 'hackathon', default_site: 'fjfi', sites: { fjfi: {}, ntk_site: { name: 'NTK site' }, mentor: { name: 'Mentor site' }, original: {} } };
  assert.equal(siteName(m, 'fjfi'), 'FJFI statue site');
  assert.equal(siteName(m, 'ntk_site'), 'NTK site');
  assert.equal(siteName(m, 'mentor'), 'Mentor site');
  assert.equal(siteName(m, 'original'), null);
  const up = { name: 'Garage', default_site: 'placed', sites: { placed: {}, original: {} } };
  assert.equal(siteName(up, 'placed', true), 'Garage');
  assert.equal(siteName(up, 'placed'), null);
});

test('arModeText: plain words, the technical reason only with dev', () => {
  const basic = { mode: 'basic', reason: 'camera AR: this browser has no WebXR' };
  assert.equal(arModeText(basic), 'Uses the camera view on this device');
  assert.equal(arModeText({ mode: 'webxr', reason: 'WebXR AR (ARCore tracking)' }), 'Uses full AR tracking (WebXR)');
  assert.equal(arModeText(basic, true), 'Uses the camera view on this device (camera AR: this browser has no WebXR)');
});

test('isDesktop: a PC by user agent and pointer; phones, tablets and iPadOS are not', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
  assert.equal(isDesktop({ ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36' }), true);
  assert.equal(isDesktop({ ua: mac }), true);
  assert.equal(isDesktop({ ua: mac, touch: 5 }), false, 'iPadOS asks for the desktop site');
  assert.equal(isDesktop({ ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile Safari/537.36' }), false);
  assert.equal(isDesktop({ ua: 'Mozilla/5.0 (Linux; Android 14; SM-X710) Chrome/140.0 Safari/537.36' }), false, 'an Android tablet (no Mobi)');
  assert.equal(isDesktop({ ua: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)' }), false, 'an iPad');
  assert.equal(isDesktop({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }), false);
  assert.equal(isDesktop({ ua: 'Mozilla/5.0 (X11; Linux x86_64)', coarse: true }), false, 'a finger as the primary pointer');
  assert.equal(isDesktop(), true);
});
