import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  currentStep, zoneRows, zoneLinks, hotspotSummary, summaryText, nameFromFiles, checkImport, importFields, importStage,
  PLACES, STEPS, TOUR,
} from '../home/home-core.js';
import { shapeSites } from '../manage/manage-sites.js';

const manifest = {
  default_site: 'fjfi',
  sites: {
    ntk: { center_lat: 50.1038874, center_lon: 14.3889236, rotation_deg: -90.9 },
    ntk_site: { center_lat: 50.1038874, center_lon: 14.3889236, rotation_deg: -90.9, name: 'NTK site' },
    fjfi: { center_lat: 50.10287, center_lon: 14.4029233, rotation_deg: 0 },
  },
};
const api = { sites: [
  { id: 'ntk', builtin: true, name: 'NTK site', state: 'done' },
  { id: 'mine-1', name: 'Mine', state: 'done', mine: true, created: '2026-12-05T20:00:00Z', center: { lat: 50.1, lon: 14.4 } },
  { id: 'other-1', name: 'Theirs', state: 'done', mine: false, created: '2026-12-05T19:00:00Z' },
  { id: 'busy-1', name: 'Busy', state: 'running', mine: true, created: '2026-12-05T21:00:00Z' },
] };
const sites = shapeSites(api, manifest, '../results/');
const page = 'https://example.org/web/home.html';

test('steps: import until this device has a zone, then zone, ar, share', () => {
  const none = shapeSites({ sites: [api.sites[0]] }, manifest);
  assert.equal(currentStep(none, null), 'import');
  assert.equal(currentStep(none, 'ntk_site'), 'ar'); // trying an example
  assert.equal(currentStep(sites, null), 'zone');
  assert.equal(currentStep(sites, 'mine-1'), 'ar');
  assert.equal(currentStep(sites, 'mine-1', true), 'share');
  assert.deepEqual(STEPS.map((s) => s.id), ['import', 'zone', 'ar', 'share']);
});

test('zone rows: own zones first (newest first), then the examples, then uploads by others', () => {
  const rows = zoneRows(sites);
  assert.deepEqual(rows.map((r) => r.id).filter((id) => id !== 'ntk'), ['busy-1', 'mine-1', 'ntk_site', 'other-1']); // ntk: listed or not as filterSites decides
  assert.equal(rows[0].ready, false);
  assert.equal(rows.find((r) => r.id === 'ntk_site').kind, 'example');
  for (const r of rows.filter((x) => x.id === 'ntk')) assert.equal(r.kind, 'example');
});

test('zone links: Open in AR goes to the landing chooser, 3D preview to the simulator tabletop', () => {
  const up = sites.find((s) => s.id === 'mine-1');
  const L = zoneLinks(up, page);
  const open = new URL(L.open);
  assert.equal(open.pathname, '/web/open.html');
  assert.equal(open.searchParams.get('site'), 'mine-1');
  assert.equal(open.searchParams.get('results'), '/results/sites/mine-1/');
  const ar = new URL(L.ar);
  assert.equal(ar.pathname, '/web/');
  assert.equal(ar.searchParams.get('mode'), 'ar');
  assert.equal(ar.searchParams.get('site'), 'mine-1');
  const v = new URL(L.view3d);
  assert.equal(v.pathname, '/web/');
  assert.equal(v.searchParams.get('mode'), 'sim');
  assert.equal(v.searchParams.get('view'), 'tabletop');
  const ex = zoneLinks(sites.find((s) => s.id === 'ntk_site'), page);
  assert.equal(new URL(ex.open).searchParams.get('site'), 'ntk_site');
});

test('hotspot summary and its text', () => {
  const fc = { features: [
    { properties: { peak_uSv_h: 49.59, nuclide: 'Co-60' } },
    { properties: { peak_uSv_h: 9.5, nuclide: 'Cs-137' } },
    { properties: { peak_uSv_h: 9.9, nuclide: 'Cs-137' } }] };
  const s = hotspotSummary(fc);
  assert.deepEqual(s, { count: 3, peak: 49.59, nuclides: ['Co-60', 'Cs-137'] });
  assert.equal(summaryText(s), '3 hotspots · peak 49.6 µSv/h · Co-60, Cs-137');
  assert.equal(summaryText(hotspotSummary({ features: [] })), 'No hotspots found');
  assert.equal(summaryText(hotspotSummary(null)), 'No hotspots found');
});

test('import: name from the file, step checks, fields per place', () => {
  assert.equal(nameFromFiles([{ name: 'Dataset (2).zip' }]), 'Dataset');
  assert.equal(nameFromFiles([{ name: 'letna_survey-2026.zip' }]), 'letna survey 2026');
  assert.equal(nameFromFiles([]), '');
  const zip = [{ name: 'Dataset.zip', size: 6e6 }];
  assert.equal(checkImport(1, { files: [], name: 'x' }).ok, false);
  assert.equal(checkImport(1, { files: zip, name: '' }).ok, false);
  assert.equal(checkImport(1, { files: zip, name: 'Dataset' }).ok, true);
  assert.equal(checkImport(2, { place: 'map', lat: NaN, lon: NaN }).ok, false);
  assert.equal(checkImport(2, { place: 'map', lat: 50.1, lon: 14.4 }).ok, true);
  assert.equal(checkImport(2, { place: 'nowhere' }).ok, false);
  const f = (place, extra = {}) => Object.fromEntries(importFields({ files: zip, name: ' Dataset ', place, ...extra }));
  assert.deepEqual(f('stavarna'), { name: 'Dataset', lat: '50.10412', lon: '14.38811', rotation_deg: '0' });
  assert.equal(f('own').lat, undefined); // the dataset's own coordinates
  assert.equal(f('map', { lat: 50.2, lon: 14.5 }).lat, '50.2');
  assert.equal(f('three').rotation_deg, '-155.7');
  assert.ok(JSON.parse(f('three').landmarks).length === 3);
  assert.ok(PLACES.some((p) => p.id === 'stavarna') && PLACES.some((p) => p.id === 'map') && !PLACES.some((p) => p.id === 'custom'));
});

test('import stage from the job', () => {
  assert.equal(importStage({ state: 'running' }).stage, 'analyse');
  assert.equal(importStage({ state: 'queued' }).stage, 'analyse');
  assert.equal(importStage({ state: 'done' }).stage, 'done');
  assert.equal(importStage({ state: 'failed', error: 'bad zip' }).stage, 'failed');
});

test('tour: one card per control, in the order of the flow', () => {
  assert.deepEqual(TOUR.map((s) => s.target), ['import', 'zones', 'open', 'view3d', 'share']);
});
