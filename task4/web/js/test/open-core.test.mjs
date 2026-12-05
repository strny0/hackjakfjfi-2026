import test from 'node:test';
import assert from 'node:assert/strict';
import { arHref, cancelHref, chooserUrl, joinOutcome, manageHref, parseShare, previewOf, shownSite, stampDate, tabletopPlan } from '../share/open-core.js';

const SID = 'AAAAAAAAAAAAAAAAAAAAAA';
const M = { name: 'hackathon', default_site: 'ntk', generated: '2026-12-05T10:33:37Z', sites: { ntk: {}, original: {} } };
const UP = { name: 'placed', default_site: 'placed', sites: { placed: {}, original: {} } };

test('chooserUrl: the start page link with open.html, same query (folder or index.html)', () => {
  assert.equal(chooserUrl('https://h.dev/web/?site=ntk'), 'https://h.dev/web/open.html?site=ntk');
  assert.equal(chooserUrl('https://h.dev/web/index.html?session=x&role=operator'), 'https://h.dev/web/open.html?session=x&role=operator');
  assert.equal(chooserUrl('./?site=a', 'https://h.dev/web/manage.html'), 'https://h.dev/web/open.html?site=a');
});

test('parseShare: site, results, a well-formed session id and share key only', () => {
  assert.deepEqual(parseShare('?site=ntk'), { session: null, site: 'ntk', results: null, key: null });
  assert.deepEqual(parseShare(`?session=${SID}&role=operator&results=/results/sites/a/`), { session: SID, site: null, results: '/results/sites/a/', key: null });
  assert.equal(parseShare('?session=bad!').session, null);
  assert.equal(parseShare('?site=a&key=0123456789abcdef_-XY').key, '0123456789abcdef_-XY');
  assert.equal(parseShare('?site=a&key=no way').key, null);
  assert.equal(parseShare('?site=a&key=short').key, null);
});

test('manageHref selects the site on the sites page; joinOutcome: edit on 200 ok, else view only with a reason', () => {
  assert.equal(manageHref('garage-1a2b'), 'manage.html?site=garage-1a2b');
  assert.equal(manageHref('a b'), 'manage.html?site=a%20b');
  assert.deepEqual(joinOutcome(200, { ok: true, site: {} }), { edit: true, reason: '' });
  for (const st of [200, 403, 404, 409, 500, 0]) {
    const o = joinOutcome(st, st === 200 ? { ok: false } : null);
    assert.equal(o.edit, false);
    assert.ok(o.reason.length > 10);
  }
  assert.match(joinOutcome(403, null).reason, /not valid any more/);
});

test('arHref: the link query (old QR link) with mode=ar, AR starts on the site; cancel is the bare start page', () => {
  assert.equal(arHref('?results=%2Fr%2F&site=a&key=k0123456789'), './?results=%2Fr%2F&site=a&key=k0123456789&mode=ar');
  assert.equal(arHref('?results=%2Fresults%2Fsites%2Fa%2F&site=a'), './?results=%2Fresults%2Fsites%2Fa%2F&site=a&mode=ar');
  assert.equal(arHref(`?session=${SID}&role=operator`), `./?session=${SID}&role=operator&mode=ar`);
  assert.equal(arHref('?site=fjfi&mode=sim'), './?site=fjfi&mode=ar');
  assert.equal(arHref(''), './?mode=ar');
  assert.equal(arHref(`?session=${SID}`, '/results/sites/a/'), `./?session=${SID}&results=%2Fresults%2Fsites%2Fa%2F&mode=ar`, 'resolved results of an uploaded site');
  assert.equal(arHref('?results=%2Fr%2F&site=a', '/other/'), './?results=%2Fr%2F&site=a&mode=ar', "the link's own results win");
  assert.equal(cancelHref(), './');
});

test('shownSite: the link site when the manifest has it, else the default site', () => {
  assert.equal(shownSite(M, 'original'), 'original');
  assert.equal(shownSite(UP, 'upload-id'), 'placed');
  assert.equal(shownSite(M, null), 'ntk');
});

test('tabletopPlan: WebXR -> the AR tabletop for the shown site (a scan does not change it), simulator as the 3D alternative', () => {
  const p = tabletopPlan({ search: '?results=/results/sites/a/&site=a', here: 'https://h.dev/web/open.html', siteId: 'placed', scene: 'dlouhej-3-difix', xr: 'webxr' });
  assert.equal(p.kind, 'table');
  assert.equal(p.href, './?results=%2Fresults%2Fsites%2Fa%2F&site=room&table=placed&mode=ar');
  assert.equal(p.alt, './?results=%2Fresults%2Fsites%2Fa%2F&site=a&mode=sim&view=tabletop&splat=1');
});

test('tabletopPlan: iPhone / iPad Safari goes through the App Clip with an absolute link', () => {
  const p = tabletopPlan({ search: '?site=ntk', here: 'https://h.dev/web/open.html?site=ntk', siteId: 'ntk', scene: 'ntk-walk', xr: 'clip' });
  assert.equal(p.kind, 'table');
  assert.ok(p.href.startsWith('https://appclip.apple.com/id?p=tools.needle.launch-app.Clip&url='));
  assert.equal(decodeURIComponent(p.href.split('&url=')[1]), 'https://h.dev/web/?site=room&table=ntk&mode=ar');
});

test('tabletopPlan: the AR tabletop drops the session; no AR -> simulator tabletop', () => {
  const tb = tabletopPlan({ search: `?session=${SID}&role=operator&results=/r/&key=0123456789abcdef`, here: 'https://h.dev/web/open.html', siteId: 'ntk', xr: 'webxr' });
  assert.equal(tb.kind, 'table');
  assert.equal(tb.href, './?results=%2Fr%2F&site=room&table=ntk&mode=ar');
  assert.equal(tb.alt, `./?session=${SID}&role=operator&results=%2Fr%2F&key=0123456789abcdef&mode=sim&view=tabletop`);
  const sim = tabletopPlan({ search: '?site=ntk', here: 'https://h.dev/web/open.html', siteId: 'ntk', scene: 'x', xr: 'none' });
  assert.deepEqual(sim, { kind: 'sim', href: './?site=ntk&mode=sim&view=tabletop&splat=1', alt: null });
});

test('tabletopPlan: resolved results are added when the link lacked them', () => {
  const p = tabletopPlan({ search: `?session=${SID}`, here: 'https://h.dev/web/open.html', siteId: 'placed', xr: 'none', results: '/results/sites/a/' });
  assert.equal(p.href, `./?session=${SID}&results=%2Fresults%2Fsites%2Fa%2F&mode=sim&view=tabletop`);
});

test('stampDate: epoch seconds, ms, ISO; null for junk', () => {
  assert.equal(stampDate(1764930000).toISOString(), '2025-12-05T10:20:00.000Z');
  assert.equal(stampDate(1764930000000).toISOString(), '2025-12-05T10:20:00.000Z');
  assert.equal(stampDate('2026-12-05T10:33:37Z').toISOString(), '2026-12-05T10:33:37.000Z');
  assert.equal(stampDate('nope'), null);
  assert.equal(stampDate(null), null);
});

test('previewOf: built-in site, uploaded site, session', () => {
  const b = previewOf({ manifest: M, siteId: 'ntk', hotspotsTotal: 12 });
  assert.deepEqual({ ...b, date: b.date.toISOString() }, { name: 'NTK site', sub: '', hotspots: 12, date: '2026-12-05T10:33:37.000Z' });
  const u = previewOf({ manifest: UP, siteId: 'placed', hotspotsTotal: 3, apiSite: { name: 'Garage', created: '2026-12-01T08:00:00Z' }, resultsHref: '/results/sites/a/' });
  assert.equal(u.name, 'Garage');
  assert.equal(u.date.toISOString(), '2026-12-01T08:00:00.000Z');
  assert.equal(previewOf({ manifest: UP, siteId: 'placed', resultsHref: '/results/sites/a/' }).name, 'placed');
  const placements = { ...M, sites: { ...M.sites, ntk_site: { name: 'NTK site' }, mentor: { name: 'Mentor site' } } };
  assert.equal(previewOf({ manifest: placements, siteId: 'mentor' }).name, 'Mentor site', 'a named placement: its name');
  assert.equal(previewOf({ manifest: placements, siteId: 'original' }).name, 'hackathon', 'no name: the results\' name');
  const s = previewOf({ manifest: M, siteId: 'ntk', hotspotsTotal: 12, session: { title: 'Crew A', hotspots: [3, 1, '1', 2], created: 1764930000 } });
  assert.equal(s.name, 'Crew A');
  assert.equal(s.sub, 'NTK site');
  assert.equal(s.hotspots, 3);
  assert.equal(previewOf({ manifest: M, siteId: 'ntk', hotspotsTotal: 12, session: { title: 'B', hotspots: [] } }).hotspots, 12);
});
