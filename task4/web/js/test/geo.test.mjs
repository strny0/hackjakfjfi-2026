import test from 'node:test';
import assert from 'node:assert/strict';
import { llToEnu, enuToLl, bearingDeg, distanceM, siteMapper } from '../core/geo.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);
const origin = { lat: 50.1, lon: 14.4 };

test('llToEnu 0.001 deg north', () => {
  const { e, n } = llToEnu(50.101, 14.4, origin);
  near(n, 111.2, 0.5, 'n');
  near(e, 0, 1e-9, 'e');
});

test('enuToLl round trip', () => {
  const p = { lat: 50.1034, lon: 14.4021 };
  const { e, n } = llToEnu(p.lat, p.lon, origin);
  const q = enuToLl(e, n, origin);
  near(q.lat, p.lat, 1e-9); near(q.lon, p.lon, 1e-9);
});

test('bearing and distance', () => {
  near(bearingDeg(origin, { lat: 50.101, lon: 14.4 }), 0, 1e-6);
  near(bearingDeg(origin, { lat: 50.1, lon: 14.401 }), 90, 1e-2);
  near(bearingDeg(origin, { lat: 50.099, lon: 14.4 }), 180, 1e-6);
  near(distanceM(origin, { lat: 50.101, lon: 14.4 }), 111.2, 0.5);
});

const manifest = {
  sites: {
    original: { center_lat: 50.1, center_lon: 14.4, rotation_deg: 0 },
    rot: { center_lat: 50.2, center_lon: 14.5, rotation_deg: 90 },
    ntk: { center_lat: 50.10395, center_lon: 14.3903, rotation_deg: 0 },
  },
  grid: { center_wgs84: [14.4, 50.1] },
};

test('siteMapper identity for original', () => {
  const m = siteMapper(manifest, 'original');
  const r = m.toSite(50.1005, 14.4003);
  near(r.lat, 50.1005, 1e-9); near(r.lon, 14.4003, 1e-9);
  const enu = m.toEnu(50.1005, 14.4003);
  const direct = llToEnu(50.1005, 14.4003, origin);
  near(enu.e, direct.e, 1e-6); near(enu.n, direct.n, 1e-6);
});

test('siteMapper rotation 90 cw: 10 m north -> 10 m east', () => {
  const m = siteMapper(manifest, 'rot');
  const p = enuToLl(0, 10, origin);
  const enu = m.toEnu(p.lat, p.lon);
  near(enu.e, 10, 0.01, 'e'); near(enu.n, 0, 0.01, 'n');
  const s = m.toSite(p.lat, p.lon);
  const back = llToEnu(s.lat, s.lon, { lat: 50.2, lon: 14.5 });
  near(back.e, 10, 0.01); near(back.n, 0, 0.01);
  assert.equal(m.origin.lat, 50.2);
});

test('siteMapper translation only (ntk)', () => {
  const m = siteMapper(manifest, 'ntk');
  const enu = m.toEnu(50.1, 14.4);
  near(enu.e, 0, 1e-6); near(enu.n, 0, 1e-6);
  assert.throws(() => siteMapper(manifest, 'nope'));
});
