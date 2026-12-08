import test from 'node:test';
import assert from 'node:assert/strict';
import {
  atParam, backHref, cesiumAtLeast, parseAt, parsePlace, pickScenes, pickSiteId, placementFor, savedFor, scanNearSite, simBackHref, site3dHref, wheelPx, zoomPast,
} from '../core/site3d-core.js';
import { enuToLl } from '../core/geo.js';

const NTK = { lat: 50.1038874, lon: 14.3889236 };
const manifest = {
  name: 'hackathon', default_site: 'ntk', grid: { center_wgs84: [14.4152, 50.0966] },
  sites: { original: { center_lat: 50.0966, center_lon: 14.4152, rotation_deg: 0 }, ntk: { center_lat: NTK.lat, center_lon: NTK.lon, rotation_deg: -90.9 } },
};
const R = 'http://h/results/manifest.json';

test('pickSiteId: the wanted site when present, else default_site, ntk, first', () => {
  assert.equal(pickSiteId(manifest, 'original'), 'original');
  assert.equal(pickSiteId(manifest, 'nope'), 'ntk');
  assert.equal(pickSiteId(manifest, null), 'ntk');
  assert.equal(pickSiteId({ sites: { a: {}, placed: {} }, default_site: 'placed' }, null), 'placed');
  assert.equal(pickSiteId({ sites: { a: {} } }, null), 'a');
});

test('parsePlace: lat,lon[,rot]', () => {
  assert.deepEqual(parsePlace('50.1,14.4,12'), { lat: 50.1, lon: 14.4, rot: 12 });
  assert.deepEqual(parsePlace('50.1,14.4'), { lat: 50.1, lon: 14.4, rot: 0 });
  assert.equal(parsePlace(''), null);
  assert.equal(parsePlace(null), null);
  assert.equal(parsePlace('x,14'), null);
});

test('placementFor: the site placement, else the place, else the grid centre', () => {
  assert.deepEqual(placementFor({ manifest, siteId: 'ntk' }), { lat: NTK.lat, lon: NTK.lon, rot: -90.9, from: 'site ntk' });
  assert.deepEqual(placementFor({ manifest, siteId: 'gps', place: { lat: 1, lon: 2, rot: 3 } }), { lat: 1, lon: 2, rot: 3, from: 'site gps' });
  assert.deepEqual(placementFor({ manifest: { grid: manifest.grid, sites: {} }, siteId: 'x' }), { lat: 50.0966, lon: 14.4152, rot: 0, from: 'survey grid' });
});

test('placementFor: the splat editor save only counts for the same results and site', () => {
  const saved = { lat: NTK.lat + 0.0005, lon: NTK.lon, rot: 10, results: R, site: 'ntk' };
  assert.equal(placementFor({ manifest, siteId: 'ntk', resultsHref: R, stored: saved }).from, 'splat editor');
  assert.equal(placementFor({ manifest, siteId: 'original', resultsHref: R, stored: saved }).from, 'site original');
  assert.equal(placementFor({ manifest, siteId: 'ntk', resultsHref: 'http://h/results/sites/a/manifest.json', stored: saved }).from, 'site ntk');
  // older saves (no results/site recorded): NTK experiments, so only for ntk
  const old = { lat: 50.2, lon: 14.5, rot: 10 };
  assert.equal(savedFor(old, R, 'ntk'), true);
  assert.equal(savedFor(old, R, 'placed'), false);
  assert.equal(placementFor({ manifest, siteId: 'ntk', stored: { lat: 'x' } }).from, 'site ntk');
});

test('pickScenes: within 1 km of the site (capture radius counts), index order, one per place, capped', () => {
  const at = (e, n) => enuToLl(e, n, NTK);
  const index = [
    { id: 'far', name: 'far', ...at(3000, 0), radius_m: 30 },
    { id: 'no-tiles', name: 'splat only', origin: at(0, 600), tiles: false },
    { id: 'mid', name: 'mid', ...at(0, 600), radius_m: 30 },
    { id: 'near-difix', name: 'near', origin: at(15, 0) },          // splat-source index shape
    { id: 'near', name: 'near', origin: at(15, 0) },                // same capture: a variant, skipped
    { id: 'next-door', name: 'next door', origin: at(18, 4) },      // 5 m away: same place, skipped
    { id: 'edge', name: 'edge', ...at(1100, 0), radius_m: 150 },   // capture reaches within 1 km
    { id: 'bad', name: 'no position' },
  ];
  const got = pickScenes(index, NTK);
  assert.deepEqual(got.map((s) => s.id), ['mid', 'near-difix', 'edge']);
  assert.ok(Math.abs(got[1].distM - 15) < 0.01);
  assert.deepEqual(pickScenes({ scenes: index }, NTK, { max: 1 }).map((s) => s.id), ['mid']);
  assert.deepEqual(pickScenes(index, NTK, { sameM: 0 }).map((s) => s.id), ['mid', 'near-difix', 'near', 'next-door']);
  assert.deepEqual(pickScenes(null, NTK), []);
  assert.deepEqual(pickScenes(index, enuToLl(0, 50000, NTK)), []);
});

test('backHref: ?back= on the same server, else the fallback', () => {
  const here = 'https://a.test/web/site3d.html?x=1';
  assert.equal(backHref('index.html?mode=sim', here, 'index.html'), 'https://a.test/web/index.html?mode=sim');
  assert.equal(backHref('https://a.test/web/manage.html', here, 'index.html'), 'https://a.test/web/manage.html');
  assert.equal(backHref('https://evil.test/', here, 'index.html'), 'https://a.test/web/index.html');
  assert.equal(backHref('javascript:alert(1)', here, 'index.html'), 'https://a.test/web/index.html');
  assert.equal(backHref(null, here, 'index.html?results=r'), 'https://a.test/web/index.html?results=r');
});

test('site3dHref + simBackHref: simulator -> 3D site -> simulator', () => {
  const href = site3dHref({ resultsHref: R, siteId: 'ntk', place: manifest.sites.ntk, back: 'https://h/web/?mode=sim' });
  const q = new URLSearchParams(href.split('?')[1]);
  assert.ok(href.startsWith('site3d.html?'));
  assert.equal(q.get('results'), R);
  assert.equal(q.get('site'), 'ntk');
  assert.deepEqual(parsePlace(q.get('place')), { lat: NTK.lat, lon: NTK.lon, rot: -90.9 });
  assert.equal(q.get('back'), 'https://h/web/?mode=sim');
  assert.equal(new URLSearchParams(site3dHref({ resultsHref: R, siteId: 'x' }).split('?')[1]).has('place'), false);

  const back = new URL(simBackHref('https://h/web/index.html?dev=1&back=1&session=abc', { resultsHref: R, siteId: 'ntk' }));
  assert.equal(back.searchParams.get('mode'), 'sim');
  assert.equal(back.searchParams.get('site'), 'ntk');
  assert.equal(back.searchParams.get('results'), R);
  assert.equal(back.searchParams.get('session'), 'abc');
  assert.equal(back.searchParams.get('dev'), '1');
  assert.equal(back.searchParams.has('back'), false);
});

test('atParam + parseAt: walker pose round trip, bad values rejected', () => {
  assert.equal(atParam({ lat: 50.103887412, lon: 14.38892361, headingDeg: -90.04 }), '50.1038874,14.3889236,270');
  assert.equal(atParam({ lat: 50, lon: 14 }), '50,14,0');
  assert.equal(atParam({ lat: NaN, lon: 14 }), null);
  assert.equal(atParam(null), null);
  assert.deepEqual(parseAt('50.1038874,14.3889236,270'), { lat: 50.1038874, lon: 14.3889236, headingDeg: 270 });
  assert.deepEqual(parseAt('50,14'), { lat: 50, lon: 14, headingDeg: 0 });
  assert.deepEqual(parseAt('50,14,-30'), { lat: 50, lon: 14, headingDeg: 330 });
  for (const bad of [null, '', '50', '50,', 'a,b', '50,14,x', '91,14', '50,181']) assert.equal(parseAt(bad), null, String(bad));
});

test('site3dHref + simBackHref carry the walker position both ways', () => {
  const at = { lat: 50.1, lon: 14.39, headingDeg: 45 };
  const h = new URL(site3dHref({ resultsHref: 'http://x/results/', siteId: 'ntk', at }), 'http://x/web/');
  assert.deepEqual(parseAt(h.searchParams.get('at')), at);
  assert.equal(site3dHref({ resultsHref: 'r', at: { lat: NaN, lon: 1 } }).includes('at='), false);
  const sim = new URL(simBackHref('http://x/web/?mode=sim&at=1,2,3', { resultsHref: 'http://x/results/', siteId: 'ntk', at }));
  assert.equal(sim.searchParams.get('at'), '50.1,14.39,45');
  assert.equal(new URL(simBackHref('http://x/web/?at=1,2,3', { resultsHref: 'r' })).searchParams.has('at'), false);
});

test('zoomPast: two wheel notches past the limit within the gap, not one, not slow ones', () => {
  const acc = { sum: 0, t: 0 };
  assert.equal(zoomPast(acc, 100, 1000), false);
  assert.equal(zoomPast(acc, 100, 1200), true);
  assert.equal(acc.sum, 0);
  assert.equal(zoomPast(acc, 100, 2000), false);
  assert.equal(zoomPast(acc, 100, 2700), false, 'a pause starts over');
  assert.equal(zoomPast(acc, -100, 2800), false, 'zooming back starts over');
  assert.equal(zoomPast(acc, 100, 2900), false);
  assert.equal(zoomPast(acc, 4, 2950, { need: 4 }), true, 'custom need (pinch px)');
  const fresh = {};
  assert.equal(zoomPast(fresh, 150, 10), false);
  assert.equal(zoomPast(fresh, 60, 20), true);
  assert.equal(wheelPx({ deltaY: 3, deltaMode: 1 }), 100);
  assert.equal(wheelPx({ deltaY: -120, deltaMode: 0 }), -120);
});

test('placementFor: an editor save far from the site (e.g. made at another place) is ignored', () => {
  const far = { lat: 50.0966, lon: 14.4152, rot: 0, results: R, site: 'ntk' };   // Letna, ~2 km away
  assert.equal(placementFor({ manifest, siteId: 'ntk', resultsHref: R, stored: far }).from, 'site ntk');
  const legacyFar = { lat: 50.0966, lon: 14.4152, rot: 0 };
  assert.equal(placementFor({ manifest, siteId: 'ntk', resultsHref: R, stored: legacyFar }).from, 'site ntk');
  const legacyNear = { lat: NTK.lat, lon: NTK.lon + 0.001, rot: 5 };
  assert.equal(placementFor({ manifest, siteId: 'ntk', resultsHref: R, stored: legacyNear }).from, 'splat editor');
});

test('scanNearSite: first 3D-tiles scan within 60 m of the data area (0 inside), else null', () => {
  const sq = [[-50, -50], [50, -50], [50, 50], [-50, 50]].map(([e, n]) => enuToLl(e, n, NTK));
  const at = (e, n) => enuToLl(e, n, NTK);
  const idx = [
    { id: 'notiles', origin: at(0, 0), tiles: false },
    { id: 'far', origin: at(200, 0) },
    { id: 'edge', origin: at(100, 0) },
    { id: 'inside', origin: at(10, 10) },
  ];
  assert.equal(scanNearSite(idx, sq).id, 'edge');
  assert.ok(Math.abs(scanNearSite(idx, sq).distM - 50) < 0.5);
  assert.equal(scanNearSite(idx.slice(3), sq).distM, 0);
  assert.equal(scanNearSite([{ id: 'far', origin: at(200, 0) }], sq), null);
  assert.equal(scanNearSite({ scenes: [{ id: 'r', origin: at(150, 0), radius_m: 50 }] }, sq).id, 'r');
  assert.equal(scanNearSite(idx, []), null);
  assert.equal(scanNearSite(null, sq), null);
});

test('cesiumAtLeast: dotted versions', () => {
  assert.equal(cesiumAtLeast('1.148.1', '1.148'), true);
  assert.equal(cesiumAtLeast('1.123', '1.135'), false);
  assert.equal(cesiumAtLeast('1.135', '1.135'), true);
  assert.equal(cesiumAtLeast('2.0', '1.135'), true);
  assert.equal(cesiumAtLeast(undefined, '1.135'), false);
});
