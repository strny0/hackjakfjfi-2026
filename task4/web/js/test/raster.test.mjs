// Rotated-site raster placement. Contract (pipeline Task 5 emits exactly this):
//   manifest.grid.corners_wgs84 = [[lon,lat] x4] in order [SW, SE, NE, NW] of the grid,
//   and the PNG is grid-aligned with row 0 = north edge (NW..NE), column 0 = west edge (NW..SW).
import test from 'node:test';
import assert from 'node:assert/strict';
import { siteMapper, llToEnu, enuToLl, rasterPlacement } from '../core/geo.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);

// Grid 100 m (E) x 60 m (N) around a centre, rotated by meridian convergence: in EPSG:3045 grid north
// points slightly west of true north at Prague -> the grid's x axis is rotated clockwise by |conv|.
const CONV = -0.45;
const C0 = { lat: 50.09659, lon: 14.41527 };
function gridCorners(conv) {
  const t = (-conv * Math.PI) / 180; // clockwise rotation angle
  const rot = (e, n) => ({ e: e * Math.cos(t) + n * Math.sin(t), n: -e * Math.sin(t) + n * Math.cos(t) });
  return [[-50, -30], [50, -30], [50, 30], [-50, 30]] // SW, SE, NE, NW
    .map(([e, n]) => rot(e, n)).map(({ e, n }) => enuToLl(e, n, C0)).map((p) => [p.lon, p.lat]);
}
const manifest = {
  grid: { center_wgs84: [C0.lon, C0.lat], convergence_deg: CONV, corners_wgs84: gridCorners(CONV) },
  sites: { rot30: { center_lat: 50.10395, center_lon: 14.3903, rotation_deg: 30 } },
};

// Apply a canvas affine [a,b,c,d,e,f] to image pixel (u,v).
const apply = ([a, b, c, d, e, f], u, v) => ({ x: a * u + c * v + e, y: b * u + d * v + f });

test('rotated site (rotation 30 deg, convergence -0.45 deg): corners keep shape and rotate clockwise', () => {
  const m = siteMapper(manifest, 'rot30');
  const enu = manifest.grid.corners_wgs84.map(([lon, lat]) => llToEnu(...Object.values(m.toSite(lat, lon)), m.origin));
  const [sw, se, ne, nw] = enu;
  near(Math.hypot(se.e - sw.e, se.n - sw.n), 100, 0.05, 'south edge length');
  near(Math.hypot(nw.e - sw.e, nw.n - sw.n), 60, 0.05, 'west edge length');
  // South edge direction: grid x axis (east rotated 0.45 cw) rotated a further 30 cw -> bearing 90 + 30.45
  const bearing = (Math.atan2(se.e - sw.e, se.n - sw.n) * 180) / Math.PI;
  near(bearing, 90 + 30 - CONV, 0.01, 'south-edge bearing');
  // Centre stays at the site centre
  near((sw.e + ne.e) / 2, 0, 0.01); near((sw.n + ne.n) / 2, 0, 0.01);
});

test('rasterPlacement maps image corners onto the 4 relocated corners (row 0 = north)', () => {
  const m = siteMapper(manifest, 'rot30');
  const corners = manifest.grid.corners_wgs84.map(([lon, lat]) => m.toSite(lat, lon)); // SW, SE, NE, NW
  const W = 8, H = 5;
  const p = rasterPlacement(corners, W, H);
  const toLl = ({ x, y }) => ({ lon: p.west + (x / p.width) * (p.east - p.west), lat: p.north - (y / p.height) * (p.north - p.south) });
  const expect = { NW: [0, 0, 3], NE: [W, 0, 2], SE: [W, H, 1], SW: [0, H, 0] };
  for (const [name, [u, v, i]] of Object.entries(expect)) {
    const ll = toLl(apply(p.transform, u, v));
    const d = llToEnu(ll.lat, ll.lon, corners[i]);
    near(Math.hypot(d.e, d.n), 0, 0.01, `${name} corner (m)`);
  }
  // Bounding box is exactly the corners' bbox and canvas aspect follows metres.
  near(p.west, Math.min(...corners.map((c) => c.lon)), 1e-12);
  near(p.north, Math.max(...corners.map((c) => c.lat)), 1e-12);
  assert.ok(p.width >= 2 && p.height >= 2 && p.width <= 2048 && p.height <= 2048);
});

test('rasterPlacement: unrotated grid -> axis-aligned scale, no shear', () => {
  const c = [[-50, -30], [50, -30], [50, 30], [-50, 30]].map(([e, n]) => enuToLl(e, n, C0));
  const p = rasterPlacement(c, 10, 6);
  const [a, b, cc, d] = p.transform;
  near(b, 0, 1e-6); near(cc, 0, 1e-6);
  near(a * 10, p.width, 1e-6); near(d * 6, p.height, 1e-6);
});
