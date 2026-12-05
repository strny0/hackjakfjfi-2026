import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_ID, shapeSites, siteOfSession, sessionsOfSite, siteStateText, siteArLink, checkDatasetFiles, parseCrs,
  parseNuclides, validateWizard, firstInvalidStep, wizardFields, jobView, siteViewLinks, siteViewReason, planReport, makeFrame, framedMap, manifestSite,
  siteShareUrl, PLACEMENT_PRESETS, presetPlacement, centroid, siteFootprint, inRing, siteAt, sitesBounds, sceneNear,
  siteOpenLink, siteScan, deliverablesZipUrl, deliverablesView, deliverablesRunUrl, exportRunView, filterSites, evictedNotice, startSiteRows,
} from '../manage/manage-sites.js';
import { siteMapper } from '../core/geo.js';

const manifest = {
  default_site: 'ntk',
  grid: { center_wgs84: [14.4152, 50.0966], corners_wgs84: [[14.414, 50.096], [14.416, 50.096], [14.416, 50.097], [14.414, 50.097]] },
  sites: {
    original: { center_lat: 50.0966, center_lon: 14.4152, rotation_deg: 0 },
    ntk: { center_lat: 50.1038874, center_lon: 14.3889236, rotation_deg: -90.9 },
  },
};
const f = (name, size = 10) => ({ name, size });

test('shapeSites: no API (404 / offline) gives the built-in site from the manifest', () => {
  const s = shapeSites(null, manifest, '../results/');
  assert.equal(s.length, 1);
  assert.equal(s[0].id, BUILTIN_ID);
  assert.equal(s[0].name, 'Built-in site (FJFI statue)');
  assert.deepEqual(s[0].center, { lat: 50.1038874, lon: 14.3889236 });
  assert.equal(s[0].rotationDeg, -90.9);
  assert.equal(s[0].ready, true);
  assert.equal(s[0].resultsUrl, '../results/');
  assert.equal(shapeSites(null, null)[0].center, null);
  assert.equal(shapeSites({ detail: 'Not Found' }, null).length, 1);
});

test('shapeSites: API sites after the built-in one, newest first, states normalised', () => {
  const api = { sites: [
    { id: 'old', name: 'Old', results_url: '/results/sites/old/', center: { lat: 50, lon: 14 }, rotation_deg: 10, created: '2026-12-01T10:00:00Z', state: 'done' },
    { id: 'ntk', name: 'NTK site', builtin: true, results_url: '/results/', center: null, state: 'done' },
    { id: 'new', name: 'New', center: null, created: '2026-12-05T10:00:00Z', state: 'running' },
    { id: 'odd', created: 1764000000, state: 'weird' },
    { name: 'no id' },
  ] };
  const s = shapeSites(api, manifest, '/results/');
  assert.deepEqual(s.map((x) => x.id), ['ntk', 'new', 'old', 'odd']);
  assert.equal(s[0].builtin, true);
  assert.deepEqual(s[0].center, { lat: 50.1038874, lon: 14.3889236 }, 'the manifest placement wins for the built-in site');
  assert.equal(s[0].name, 'Built-in site (FJFI statue)', 'the display name is the client one (translated), not the API one');
  const nw = s[1];
  assert.equal(nw.ready, false);
  assert.equal(nw.state, 'running');
  assert.equal(nw.resultsUrl, '/results/sites/new/');
  assert.equal(s[2].rotationDeg, 10);
  assert.deepEqual(s[2].center, { lat: 50, lon: 14 });
  assert.equal(s[3].state, 'unknown');
  assert.equal(s[3].name, 'odd');
});

test('shapeSites: named placements of the built-in results are built-in sites of their own', () => {
  const m = { ...manifest, sites: { ...manifest.sites, mentor: { center_lat: 50.1028686, center_lon: 14.4027801, rotation_deg: -155.7, name: 'Mentor site' }, plain: { center_lat: 50.1, center_lon: 14.4 } } };
  const s = shapeSites({ sites: [{ id: 'abc', state: 'done' }] }, m, '/results/');
  assert.deepEqual(s.map((x) => x.id), [BUILTIN_ID, 'mentor', 'abc'], 'named placement after NTK, unnamed ones not listed');
  const p = s[1];
  assert.equal(p.name, 'Mentor site');
  assert.equal(p.builtin, true);
  assert.equal(p.placement, 'mentor');
  assert.equal(p.resultsUrl, '/results/');
  assert.deepEqual(p.center, { lat: 50.1028686, lon: 14.4027801 });
  assert.equal(p.rotationDeg, -155.7);
  assert.equal(p.ready, true);
  assert.equal(siteStateText(p), 'Built in');
  assert.equal(siteOfSession({ site: 'mentor' }, s), 'mentor', 'sessions placed there belong to it');
  assert.equal(siteOfSession({ site: 'ntk' }, s), BUILTIN_ID);
  assert.equal(new URL(siteArLink(p), 'https://x/web/').searchParams.get('site'), 'mentor');
  assert.equal(new URL(siteArLink(p), 'https://x/web/').searchParams.has('results'), false, 'the built-in results');
  const f0 = siteFootprint(m), f1 = siteFootprint(m, 'mentor');
  assert.notDeepEqual(f0, f1, 'footprint drawn where the placement puts the data');
  assert.ok(inRing(50.1028686, 14.4027801, f1));
});

test('shapeSites: built-in site at default_site fjfi, the NTK placement listed by its named alias', () => {
  const ntk = { center_lat: 50.1038874, center_lon: 14.3889236, rotation_deg: -90.9 };
  const m = { ...manifest, default_site: 'fjfi', sites: { ntk, ntk_site: { ...ntk, name: 'NTK site' }, fjfi: { center_lat: 50.10287, center_lon: 14.4029233, rotation_deg: 0 } } };
  const s = shapeSites(null, m, '/results/');
  assert.deepEqual(s.map((x) => x.id), [BUILTIN_ID, 'ntk_site']);
  assert.deepEqual(s[0].center, { lat: 50.10287, lon: 14.4029233 }, 'the built-in card is at the default site');
  assert.equal(s[0].startSite, 'fjfi');
  assert.equal(s[1].name, 'NTK site');
  assert.deepEqual(s[1].center, { lat: 50.1038874, lon: 14.3889236 });
  assert.equal(new URL(siteArLink(s[1]), 'https://x/web/').searchParams.get('site'), 'ntk_site');
  assert.equal(siteOfSession({ site: 'ntk_site' }, s), 'ntk_site');
  const v0 = siteViewLinks(s[0], 'https://x/web/manage.html'), v1 = siteViewLinks(s[1], 'https://x/web/manage.html');
  assert.equal(new URL(v0.view).searchParams.get('site'), 'fjfi', 'View of the built-in card: its default placement');
  assert.equal(new URL(v1.view).searchParams.get('site'), 'ntk_site');
  assert.equal(new URL(v0.walk, 'https://x/').searchParams.get('site'), 'fjfi');
});

test('siteOfSession / sessionsOfSite: uploaded id, else the built-in site', () => {
  const sites = shapeSites({ sites: [{ id: 'abc', state: 'done' }] }, manifest);
  const rows = [{ id: '1', site: 'ntk' }, { id: '2', site: 'abc' }, { id: '3', site: 'room' }, { id: '4' }, { id: '5', site: 'gone' }];
  assert.equal(siteOfSession(rows[1], sites), 'abc');
  assert.equal(siteOfSession(rows[2], sites), BUILTIN_ID);
  assert.equal(siteOfSession(null, sites), BUILTIN_ID);
  assert.deepEqual(sessionsOfSite(rows, sites, 'ntk').map((r) => r.id), ['1', '3', '4', '5']);
  assert.deepEqual(sessionsOfSite(rows, sites, 'abc').map((r) => r.id), ['2']);
});

test('siteStateText / siteArLink', () => {
  const [b, u] = shapeSites({ sites: [{ id: 'a b', state: 'failed' }] }, manifest);
  assert.match(siteStateText(b), /Built in/);
  assert.equal(siteStateText(u), 'Processing failed');
  assert.equal(siteStateText({ state: 'queued' }), 'Waiting to process…');
  assert.equal(siteArLink(b), './?site=ntk', 'built in: the site picked, its results are the default');
  assert.equal(siteArLink(u), './?results=%2Fresults%2Fsites%2Fa%2520b%2F&site=a+b', 'uploaded: its results and the site picked');
  assert.equal(siteArLink({ builtin: true, id: 'original' }, '../web/'), '../web/?site=original');
  assert.equal(siteArLink(u, './', 'ar'), './?results=%2Fresults%2Fsites%2Fa%2520b%2F&site=a+b&mode=ar', 'Open in AR: AR starts on the site');
  assert.equal(siteArLink(b, './', 'ar'), './?site=ntk&mode=ar');
});

test('siteShareUrl: absolute start-page link, same as the server QR (sites.py site_start_url)', () => {
  const page = 'https://h.example/web/manage.html?site=x';
  assert.equal(siteShareUrl({ builtin: true, id: 'ntk' }, page), 'https://h.example/web/?site=ntk');
  const [f] = shapeSites(null, { default_site: 'fjfi', sites: { ntk: { center_lat: 50.1, center_lon: 14.39 }, fjfi: { center_lat: 50.10287, center_lon: 14.4029233 } } });
  assert.equal(f.id, BUILTIN_ID);
  assert.equal(siteShareUrl(f, page), 'https://h.example/web/?site=fjfi', 'built in shown at fjfi: ?site=ntk would open the NTK placement');
  assert.equal(siteArLink(f), './?site=fjfi');
  assert.equal(siteShareUrl({ builtin: false, id: 'abc', resultsUrl: '/results/sites/abc/' }, page),
    'https://h.example/web/?results=%2Fresults%2Fsites%2Fabc%2F&site=abc');
});

test('manifestSite: default site or null', () => {
  assert.equal(manifestSite(manifest).id, 'ntk');
  assert.equal(manifestSite(manifest, 'room'), null);
  assert.equal(manifestSite(null), null);
});

test('checkDatasetFiles: survey data forms', () => {
  assert.deepEqual(checkDatasetFiles([f('Dataset.zip')]), { ok: true, kind: 'dataset', form: 'zip', error: null });
  assert.equal(checkDatasetFiles([f('Dataset.zip')], 'results').kind, 'results');
  assert.equal(checkDatasetFiles([f('a.tif'), f('b.csv'), f('readme.txt')]).form, 'pair');
  assert.equal(checkDatasetFiles([f('a.TIFF')]).form, 'tif');
  assert.equal(checkDatasetFiles([f('Hackathon_data.csv')]).form, 'csv');
  assert.equal(checkDatasetFiles([f('a.zip'), f('b.tif')]).ok, false);
  assert.equal(checkDatasetFiles([f('a.csv'), f('b.csv')]).ok, false);
  assert.equal(checkDatasetFiles([f('readme.txt')]).ok, false);
  assert.equal(checkDatasetFiles([]).ok, false);
  assert.match(checkDatasetFiles([f('x.exe')]).error, /x\.exe/);
  assert.match(checkDatasetFiles([f('a.zip', 400 * 1048576)]).error, /Too large/);
  assert.match(checkDatasetFiles([f('a.tif'), f('b.geojson')], 'dataset').error, /results file/);
  assert.match(checkDatasetFiles([f('a.tif'), f('b.tif')], 'dataset').error, /one GeoTIFF/);
});

test('checkDatasetFiles: finished results, auto-detected', () => {
  assert.deepEqual(checkDatasetFiles([f('iso.geojson'), f('hs.json'), f('maps.kmz')]), { ok: true, kind: 'results', form: 'files', error: null });
  assert.equal(checkDatasetFiles([f('dose.tif'), f('cs137.tif')]).kind, 'results', 'several rasters without a CSV');
  assert.equal(checkDatasetFiles([f('dose.tif'), f('iso.kml')]).kind, 'results');
  assert.equal(checkDatasetFiles([f('dose.tif')], 'results').ok, true);
  const bad = checkDatasetFiles([f('iso.geojson'), f('b.csv')]);
  assert.equal(bad.ok, false);
  assert.equal(bad.kind, 'results');
  assert.match(bad.error, /CSV/);
  assert.equal(checkDatasetFiles([f('readme.txt')], 'results').ok, false);
});

test('parseCrs / parseNuclides', () => {
  assert.equal(parseCrs(''), '');
  assert.equal(parseCrs(' 3045 '), 'EPSG:3045');
  assert.equal(parseCrs('epsg:5514'), 'EPSG:5514');
  assert.equal(parseCrs('EPSG 32633'), 'EPSG:32633');
  assert.equal(parseCrs('WGS84'), null);
  assert.deepEqual(parseNuclides('Cs-137, co60 ,Am241; Tc-99m cs137'), ['Cs-137', 'Co-60', 'Am-241', 'Tc-99m']);
  assert.deepEqual(parseNuclides(''), []);
  assert.equal(parseNuclides('Cs-137, banana'), null);
});

test('validateWizard: per step', () => {
  const v = { files: [f('Dataset.zip')], kind: 'auto', name: 'Test', lat: '', lon: '', rotation: '0', crs: '', nuclides: '' };
  for (const s of ['data', 'name', 'place', 'run']) assert.equal(validateWizard(s, v).ok, true, s);
  assert.ok(validateWizard('data', { ...v, files: [] }).errors.files);
  assert.ok(validateWizard('name', { ...v, name: '  ' }).errors.name);
  assert.ok(validateWizard('name', { ...v, name: 'x'.repeat(61) }).errors.name);
  const e = validateWizard('place', { ...v, lat: '91', lon: '14', rotation: '400', crs: 'abc', nuclides: 'zz-zz' }).errors;
  assert.deepEqual(Object.keys(e).sort(), ['crs', 'lat', 'nuclides', 'rotation']);
  assert.ok(validateWizard('place', { ...v, lat: '50' }).errors.lon, 'one of lat / lon alone is not enough');
  assert.equal(validateWizard('place', { ...v, lat: '50.1', lon: '14.39', rotation: '-90' }).ok, true);
  assert.equal(firstInvalidStep(v), -1);
  assert.equal(firstInvalidStep({ ...v, name: '' }), 1);
});

test('wizardFields: the POST /api/sites form', () => {
  const v = { files: [f('a.tif'), f('b.csv')], kind: 'auto', name: ' Test ', lat: '50.1', lon: '14.39', rotation: '', crs: '5514', nuclides: 'cs137, Co-60' };
  assert.deepEqual(wizardFields(v), [['name', 'Test'], ['kind', 'dataset'], ['lat', '50.1'], ['lon', '14.39'], ['rotation_deg', '0'], ['crs', 'EPSG:5514'], ['nuclides', 'Cs-137,Co-60']]);
  const r = wizardFields({ ...v, files: [f('iso.geojson')], lat: '', crs: '', nuclides: 'Cs-137', rotation: '12.5' });
  assert.deepEqual(r, [['name', 'Test'], ['kind', 'results'], ['rotation_deg', '12.5']], 'results: no placement override, no nuclides');
  const z = { ...v, files: [f('Dataset.zip')], lat: '', crs: '', nuclides: '' };
  assert.deepEqual(wizardFields(z), [['name', 'Test'], ['rotation_deg', '0']], 'a zip on auto: the server detects the kind');
  assert.deepEqual(wizardFields({ ...z, kind: 'results' })[1], ['kind', 'results'], 'an explicit kind is sent');
});

test('jobView', () => {
  assert.deepEqual(jobView({ state: 'running', log_tail: 'step 2' }), { state: 'running', label: 'Processing: the hotspot pipeline or the conversion runs…', finished: false, failed: false, log: 'step 2' });
  const fail = jobView({ state: 'failed', error: 'no CRS' });
  assert.equal(fail.finished, true);
  assert.equal(fail.failed, true);
  assert.match(fail.label, /no CRS/);
  assert.equal(jobView({ state: 'done' }).finished, true);
  assert.equal(jobView(null).state, 'unknown');
});

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('makeFrame: matches geo.js siteMapper and round-trips', () => {
  const fr = makeFrame(manifest, 'ntk');
  const sm = siteMapper(manifest, 'ntk');
  for (const [lat, lon] of [[50.0966, 14.4152], [50.0969, 14.4141], [50.0958, 14.416]]) {
    const v = fr.toView(lat, lon), w = sm.toSite(lat, lon);
    near(v.lat, w.lat); near(v.lon, w.lon);
    const d = fr.toData(v.lat, v.lon);
    near(d.lat, lat); near(d.lon, lon);
  }
  const c = fr.toView(50.0966, 14.4152);
  near(c.lat, 50.1038874); near(c.lon, 14.3889236);
  assert.equal(makeFrame(manifest, 'room').identity, true);
  assert.equal(makeFrame(null, null).identity, true);
});

test('framedMap: draws in the view frame, answers in the data frame', () => {
  const calls = {};
  const raw = {
    map: { tag: 'maplibre' },
    setAnalysis: (a) => { calls.analysis = a; },
    setSession: (s) => { calls.session = s; },
    setPreview: (r, b) => { calls.preview = [r, b]; },
    fitBounds: (b) => { calls.fit = b; },
    flyTo: (lat, lon) => { calls.fly = [lat, lon]; },
    getView: () => ({ lat: 50.1038874, lon: 14.3889236, zoom: 17 }),
    setView: (v) => { calls.view = v; },
    setLandmarks: (l) => { calls.landmarks = l; },
  };
  let fr = makeFrame(manifest, 'ntk');
  const flat = framedMap(raw, () => fr);
  assert.equal(flat.map.tag, 'maplibre', 'other members pass through');
  const spots = [{ id: 's1', lat: 50.0966, lon: 14.4152, kind: 'pit' }];
  flat.setSession({ spots, measurements: [] });
  near(calls.session.spots[0].lat, 50.1038874);
  assert.equal(calls.session.spots[0].kind, 'pit');
  flat.setSession({ spots, measurements: [] });
  const first = calls.session.spots;
  flat.setSession({ spots, measurements: [] });
  assert.equal(calls.session.spots, first, 'cached per array and frame');
  const iso = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { level: 1 }, geometry: { type: 'Polygon', coordinates: [[[14.4152, 50.0966], [14.416, 50.0966], [14.4152, 50.0966]]] } }] };
  flat.setAnalysis({ corners: manifest.grid.corners_wgs84, hotspots: spots, isoData: iso, doseUrl: 'd.png' });
  const ring = calls.analysis.isoData.features[0].geometry.coordinates[0];
  near(ring[0][0], 14.3889236); near(ring[0][1], 50.1038874);
  assert.equal(calls.analysis.isoData.features[0].properties.level, 1);
  assert.equal(calls.analysis.corners.length, 4);
  assert.equal(calls.analysis.doseUrl, 'd.png');
  near(calls.analysis.hotspots[0].lat, 50.1038874);
  const v = flat.getView();
  near(v.lat, 50.0966); near(v.lon, 14.4152);
  assert.equal(v.zoom, 17);
  flat.setView({ lat: 50.0966, lon: 14.4152, zoom: 18 });
  near(calls.view.lat, 50.1038874);
  flat.flyTo(50.0966, 14.4152);
  near(calls.fly[0], 50.1038874);
  flat.fitBounds({ west: 14.414, east: 14.416, south: 50.096, north: 50.097 });
  assert.ok(calls.fit.west < 14.39 && calls.fit.east > 14.388, 'bounds moved to the NTK placement');
  const lm = [{ lat: 1, lon: 2 }];
  flat.setLandmarks(lm);
  assert.equal(calls.landmarks, lm, 'landmarks are real-world positions');
  fr = makeFrame(null, null);
  flat.setSession({ spots, measurements: [] });
  assert.equal(calls.session.spots, spots, 'identity frame: unchanged');
  flat.setAnalysis(null);
  assert.equal(calls.analysis, null);
});

test('siteViewLinks: simulator and 3D walk links, both with ?site=; View never loads the photo scan (no splats)', () => {
  const here = 'https://h.example/web/manage.html?site=up1';
  const b = siteViewLinks({ id: 'ntk', builtin: true, resultsUrl: '/results/', center: { lat: 50.1, lon: 14.4 } }, 'https://h.example/web/manage.html');
  const v = new URL(b.view), w = new URL(b.walk);
  assert.equal(v.pathname, '/web/');
  assert.deepEqual(Object.fromEntries(v.searchParams), { mode: 'sim', results: 'https://h.example/results/', site: 'ntk' });
  assert.equal(w.pathname, '/web/site3d.html');
  assert.deepEqual(Object.fromEntries(w.searchParams), { results: 'https://h.example/results/', site: 'ntk', back: 'https://h.example/web/manage.html' }, 'built in: its manifest placement, no ?place=');
  const u = siteViewLinks({ id: 'up1', builtin: false, resultsUrl: '/results/sites/up1/', center: { lat: 50.09659, lon: 14.41527 }, rotationDeg: 12 }, here);
  assert.deepEqual(Object.fromEntries(new URL(u.view).searchParams), { mode: 'sim', results: 'https://h.example/results/sites/up1/', site: 'up1' });
  assert.deepEqual(Object.fromEntries(new URL(u.walk).searchParams),
    { results: 'https://h.example/results/sites/up1/', site: 'up1', place: '50.09659,14.41527,12', back: here }, 'uploaded: its placement as ?place=');
  assert.equal(new URL(siteViewLinks({ id: 'up2', builtin: false, resultsUrl: '/results/sites/up2/', center: null }, here).walk).searchParams.has('place'), false);
  const at = { lat: 50.1040121, lon: 14.3892426, headingDeg: -90 };
  const p = siteViewLinks({ id: 'ntk', builtin: true, resultsUrl: '/results/' }, here, { at, splat: true });
  assert.equal(new URL(p.view).searchParams.get('at'), '50.1040121,14.3892426,270', 'the map position as ?at= (heading 0..360)');
  assert.equal(new URL(p.view).searchParams.has('splat'), false, 'tiles / 3D map only');
  assert.equal(new URL(p.view).searchParams.get('site'), 'ntk');
  assert.equal(new URL(p.walk).searchParams.get('at'), '50.1040121,14.3892426,270');
  for (const x of [b, u]) assert.equal(new URL(x.view).searchParams.has('splat'), false);
});

test('siteOpenLink: Open in AR goes to the two-choice screen (open.html) with the site and its results', () => {
  const here = 'https://h.example/web/manage.html?site=x';
  assert.equal(siteOpenLink({ id: 'ntk', builtin: true, startSite: 'fjfi', resultsUrl: '/results/' }, here), 'https://h.example/web/open.html?site=fjfi');
  const u = new URL(siteOpenLink({ id: 'up1', builtin: false, resultsUrl: '/results/sites/up1/' }, here));
  assert.equal(u.pathname, '/web/open.html');
  assert.deepEqual(Object.fromEntries(u.searchParams), { results: '/results/sites/up1/', site: 'up1' });
  assert.equal(u.searchParams.has('mode'), false, 'the choice picks the mode');
});

test('siteScan: Walk in 3D only with a photo scan at the site (footprint, else its centre)', () => {
  const scenes = [{ id: 'ntk-walk', origin: { lat: 50.1040121, lon: 14.3892426 } }];
  const fp = [[14.3890, 50.1039], [14.3895, 50.1039], [14.3895, 50.1042], [14.3890, 50.1042]];
  assert.equal(siteScan({ id: 'a' }, fp, scenes).id, 'ntk-walk', 'footprint around the scan');
  assert.equal(siteScan({ id: 'b', center: { lat: 50.104, lon: 14.3892 } }, null, scenes).id, 'ntk-walk', 'no footprint: its centre');
  assert.equal(siteScan({ id: 'c', center: { lat: 50.0966, lon: 14.4152 } }, null, scenes), null, 'Letna: no scan');
  assert.equal(siteScan({ id: 'd' }, [[14.4152, 50.0966], [14.4153, 50.0966], [14.4153, 50.0967]], scenes), null);
  assert.equal(siteScan({ id: 'e', center: { lat: 50.104, lon: 14.3892 } }, null, []), null, 'no scans listed');
});

test('placement presets: NTK from the built-in manifest, Stavárna, three points fitted + landmarks', () => {
  assert.deepEqual(PLACEMENT_PRESETS.map((p) => p.id), ['ntk', 'stavarna', 'three', 'own', 'custom']);
  const withLm = { ...manifest, sites: { ...manifest.sites, ntk: { ...manifest.sites.ntk, calibration_points: [{ lat: 50.104, lon: 14.389, label: 'Lamp' }, { lat: 'x', lon: 1 }] } } };
  const n = presetPlacement('ntk', withLm);
  assert.deepEqual(n, { lat: '50.1038874', lon: '14.3889236', rotation: '-90.9', landmarks: [{ lat: 50.104, lon: 14.389, label: 'Lamp' }] });
  assert.deepEqual(presetPlacement('ntk', null), { lat: '50.1038874', lon: '14.3889236', rotation: '-90.9', landmarks: [] }, 'no manifest: config.yaml values');
  assert.deepEqual(presetPlacement('stavarna'), { lat: '50.10412', lon: '14.38811', rotation: '0', landmarks: [] });
  const t = presetPlacement('three');
  assert.deepEqual([t.lat, t.lon, t.rotation], ['50.1028686', '14.4027801', '-155.7'], 'config.yaml sites.mentor fit');
  assert.deepEqual(centroid([{ lat: 0, lon: 0 }, { lat: 2, lon: 4 }]), { lat: 1, lon: 2 });
  assert.deepEqual(t.landmarks.map((p) => p.label), ['Point 1', 'Point 2', 'Point 3']);
  assert.equal(t.landmarks[1].lat, 50.10296759071703);
  assert.deepEqual(presetPlacement('own'), { lat: '', lon: '', rotation: '0', landmarks: [] });
  assert.equal(presetPlacement('custom'), null);
  assert.equal(presetPlacement('nope'), null);
});

test('wizardFields: landmarks only with a placement', () => {
  const v = { files: [f('Dataset.zip')], kind: 'auto', name: 'T', lat: '50.1', lon: '14.4', rotation: '0', crs: '', nuclides: '', landmarks: [{ lat: 50.1, lon: 14.4, label: 'Point 1' }] };
  assert.deepEqual(wizardFields(v).find(([k]) => k === 'landmarks'), ['landmarks', '[{"lat":50.1,"lon":14.4,"label":"Point 1"}]']);
  assert.equal(wizardFields({ ...v, lat: '', lon: '' }).some(([k]) => k === 'landmarks'), false);
  assert.equal(wizardFields({ ...v, landmarks: [] }).some(([k]) => k === 'landmarks'), false);
});

test('overview: footprints where the site shows the data, site under a point, bounds, nearby scan', () => {
  const fp = siteFootprint(manifest);
  assert.equal(fp.length, 5);
  assert.deepEqual(fp[0], fp[4], 'closed ring');
  const mid = { lat: fp.slice(0, 4).reduce((a, p) => a + p[1], 0) / 4, lon: fp.slice(0, 4).reduce((a, p) => a + p[0], 0) / 4 };
  assert.ok(Math.abs(mid.lat - 50.1038874) < 5e-4 && Math.abs(mid.lon - 14.3889236) < 5e-4, 'at NTK, not at the data frame (Letná)');
  assert.ok(inRing(mid.lat, mid.lon, fp));
  assert.ok(!inRing(50.0966, 14.4152, fp), 'Letná is outside the NTK placement');
  assert.equal(siteFootprint({ grid: {} }), null);
  const sites = [{ id: 'ntk', ready: true, center: { lat: 50.1038874, lon: 14.3889236 } }, { id: 'up', ready: true, center: { lat: 50.10412, lon: 14.38811 } },
    { id: 'q', ready: false, center: { lat: 50.103, lon: 14.4028 } }];
  const fps = { ntk: fp };
  assert.equal(siteAt(mid, sites, fps).id, 'ntk');
  assert.equal(siteAt({ lat: 50.10412, lon: 14.38812 }, sites, fps).id, 'up', 'no footprint: near its centre');
  assert.equal(siteAt({ lat: 50.103, lon: 14.4028 }, sites, fps), null, 'not ready');
  assert.equal(siteAt(mid, [...sites, { id: 'dup', ready: true }], { ...fps, dup: fp }, 'dup').id, 'dup', 'overlapping: the selected one');
  const b = sitesBounds(sites, fps);
  assert.ok(b.west <= 14.38811 && b.east >= 14.4028 && b.south <= 50.103 && b.north >= 50.10412);
  assert.equal(sitesBounds([]), null);
  const scenes = [{ id: 'ntk-walk', origin: { lat: 50.1040121, lon: 14.3892426 } }, { id: 'bad' }];
  assert.equal(sceneNear({ lat: 50.104, lon: 14.3892 }, scenes).id, 'ntk-walk');
  assert.equal(sceneNear({ lat: 50.0966, lon: 14.4152 }, scenes), null, 'Letná: no scan');
  assert.equal(sceneNear({ lat: 50.104, lon: 14.3892 }, null), null);
});

test('siteViewReason: empty when ready, else why View / Walk in 3D are off', () => {
  assert.equal(siteViewReason({ builtin: true, state: 'done', ready: true }), '');
  assert.equal(siteViewReason({ state: 'queued', ready: false }), 'Ready once processed');
  assert.equal(siteViewReason({ state: 'running', ready: false }), 'Ready once processed');
  assert.equal(siteViewReason({ state: 'failed', ready: false }), 'Processing failed');
});

test('planReport: what the server recognised per file', () => {
  assert.equal(planReport(null), null);
  assert.equal(planReport({ id: 'x', job: '/api/sites/x/job' }), null, 'an older server: no report');
  assert.equal(planReport({ state: 'done', plan: { kind: 'dataset', mode: 'pipeline', crs: 'EPSG:3045', files: [] } }), null,
    'a job reply for an old site: empty plan, the wizard keeps the report it has');
  const p = { kind: 'dataset', mode: 'pipeline', crs: 'EPSG:3045 (S-JTSK)', files: [
    { name: 'Hackathon_data.csv', format: 'CSV', roles: ['survey'], recognised: 'survey CSV (X, Y, H10, 1024 spectrum channels)' },
    { name: 'map.tif', format: 'GeoTIFF', roles: ['dose'] }, null, { recognised: 'no name' }] };
  assert.deepEqual(planReport({ id: 'x', plan: p }), {
    kind: 'Survey data: pipeline run', crs: 'EPSG:3045 (S-JTSK)',
    files: [{ name: 'Hackathon_data.csv', text: 'survey CSV (X, Y, H10, 1024 spectrum channels)' }, { name: 'map.tif', text: 'GeoTIFF' }],
  });
  assert.equal(planReport({ ...p, kind: 'results', mode: 'convert' }).kind, 'Finished results: converted, no pipeline run', 'a top-level report');
});

test('deliverablesView: the export dialog lists the zip and what is missing', () => {
  assert.equal(deliverablesZipUrl({ id: 'a b' }), '/api/sites/a%20b/deliverables.zip');
  assert.deepEqual(deliverablesView(null), { files: [], missing: [], crs: '' });
  const v = deliverablesView({ crs: 'EPSG:3045', files: [
    { path: 'results/rough.png', level: 'L0', what: 'overview', bytes: 702270 }, { path: 'results/nuclides.md', level: 'L2', what: 'verdicts', bytes: 900 }, { level: 'L1' }],
  missing: [{ path: 'results/tabletop.mp4', level: 'L4', reason: 'not recorded' }] });
  assert.deepEqual(v.files.map((f) => f.text), ['overview (685.8 kB)'.replace('685.8 kB', '686 kB'), 'verdicts (900 B)']);
  assert.deepEqual(v.missing, [{ path: 'results/tabletop.mp4', level: 'L4', text: 'not recorded' }]);
  assert.equal(v.crs, 'EPSG:3045');
});

test('shapeSites: mine / shared flags of uploaded sites; filterSites by them', () => {
  const s = shapeSites({ sites: [{ id: 'ntk', builtin: true }, { id: 'a', name: 'A', state: 'done', created: 2, mine: true },
    { id: 'b', name: 'B', state: 'done', created: 1, shared: true }, { id: 'c', state: 'done', created: 0 }] }, manifest);
  assert.deepEqual(s.map((x) => [x.id, x.mine, x.shared]), [['ntk', false, false], ['a', true, false], ['b', false, true], ['c', false, false]]);
  assert.deepEqual(filterSites(s, 'mine').map((x) => x.id), ['a']);
  assert.deepEqual(filterSites(s, 'shared').map((x) => x.id), ['b']);
  assert.deepEqual(filterSites(s, 'all').map((x) => x.id), ['a', 'b', 'c']); // the built-in site is not listed
  assert.equal(filterSites(s).length, 3);
});

test('evictedNotice: names from the list before the upload, else ids; the limit in GB; empty when none', () => {
  const s = [{ id: 'a', name: 'Field A' }];
  assert.equal(evictedNotice([], s), '');
  assert.equal(evictedNotice(null, s), '');
  assert.equal(evictedNotice(['a', 'zz'], s, 10 * 1024 ** 3), 'Upload limit 10 GB reached: removed the oldest uploads Field A, zz.');
  assert.equal(evictedNotice(['a'], s), 'Upload limit 10 GB reached: removed the oldest uploads Field A.');
  assert.match(evictedNotice(['a'], s, 2.5 * 1024 ** 3), /limit 2\.5 GB/);
});

test('startSiteRows: built in + own + joined sites with their links, none without a site of its own', () => {
  const sites = shapeSites({ sites: [
    { id: 'ntk', builtin: true, name: 'NTK' },
    { id: 'a b', name: 'Mine', state: 'done', mine: true, results_url: '/results/sites/a%20b/', created: 2 },
    { id: 'j', name: 'Joined', state: 'running', shared: true, created: 1 },
  ] }, null);
  assert.deepEqual(startSiteRows(sites.slice(0, 1)), []);
  const rows = startSiteRows(sites, 'a b');
  assert.deepEqual(rows.map((r) => [r.id, r.kind, r.current, r.ready]), [['ntk', '', false, true], ['a b', 'mine', true, true], ['j', 'shared', false, false]]);
  assert.equal(rows[0].ar, './?site=ntk', 'the built-in site picked by its default placement (no manifest here: its id)');
  assert.equal(rows[1].ar, './?results=%2Fresults%2Fsites%2Fa%2520b%2F&site=a+b');
  assert.equal(rows[1].manage, 'manage.html?site=a%20b');
  assert.equal(rows[2].share, 'manage.html?site=j&share=1');
  assert.equal(startSiteRows(sites)[0].current, false, 'nothing picked: no row in use');
  assert.equal(startSiteRows(sites, 'ntk')[0].current, true);
  const withManifest = shapeSites({ sites: [{ id: 'm', name: 'Mine', state: 'done', mine: true }] }, manifest);
  assert.equal(startSiteRows(withManifest, 'ntk')[0].current, true, 'the built-in site by its default placement');
});

test('exportRunView: the export dialog follows the pipeline run', () => {
  assert.equal(deliverablesRunUrl({ id: 'a b' }), '/api/sites/a%20b/deliverables/run');
  assert.deepEqual(exportRunView(null), { state: null, label: '', active: false, finished: false, failed: false, log: '' });
  assert.deepEqual(exportRunView({ state: 'running', log_tail: 'step 2' }),
    { state: 'running', label: 'Running the pipeline for this site…', active: true, finished: false, failed: false, log: 'step 2' });
  assert.equal(exportRunView({ state: 'queued', queue_position: 3 }).label, 'Queued for the pipeline: 2 runs ahead…');
  assert.equal(exportRunView({ state: 'queued', queue_position: 1 }).label, 'Queued for the pipeline: waiting for its turn…');
  const f = exportRunView({ state: 'failed', error: 'the pipeline failed (exit code 3); see the log' });
  assert.ok(f.failed && f.finished && !f.active && f.label.includes('exit code 3'));
  assert.ok(exportRunView({ state: 'done' }).finished && !exportRunView({ state: 'done' }).failed);
  assert.equal(exportRunView({ state: 'weird' }).state, null);
});
