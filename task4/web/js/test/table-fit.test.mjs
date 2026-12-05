import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { faceFromQuat, gridFrame, roomSite, tableLayout, tableSite } from '../ar/room.js';
import { applyT, invApplyT } from '../core/calib.js';

const near = (a, b, eps = 1e-9, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b}`);
const nearV = (a, b, eps = 1e-9) => { near(a[0], b[0], eps, 'x'); near(a[1], b[1], eps, 'y'); };
// Site [e, n] -> XR floor uv through the overlay matrix: enuToXrMatrix(T) after a uniform scale f.
const toUv = (fit, en) => invApplyT(fit.T, [fit.f * en[0], fit.f * en[1]]);
const corners = (g) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => [
  g.c[0] + (x * g.w / 2) * Math.cos(g.angle) - (y * g.h / 2) * Math.sin(g.angle),
  g.c[1] + (x * g.w / 2) * Math.sin(g.angle) + (y * g.h / 2) * Math.cos(g.angle)]);

test('tableLayout: axis-aligned table, square map: centred, scaled to the short side, north away from the viewer', () => {
  const g = { c: [0, 0], w: 1, h: 1, angle: 0 };
  const fit = tableLayout([-1, -0.5], [1, 0.5], [0, 1], g);
  nearV(fit.rect.c, [0, 0]);
  near(fit.rect.w, 2); near(fit.rect.d, 1);
  near(fit.f, 0.95); near(fit.phi, 0);
  nearV(toUv(fit, [0, 0]), [0, 0]);
  nearV(toUv(fit, [0.5, 0.5]), [0.475, 0.475]);
});

test('tableLayout: rotated grid in a rotated, offset table: centre, scale, rotation and fit inside the rectangle', () => {
  const g = { c: [3, -2], w: 2, h: 1, angle: 0.3 };
  const face = [Math.cos(1.1), Math.sin(1.1)];          // viewer looks along 1.1 rad
  const right = [face[1], -face[0]];
  const c = [5, 5], W = 0.8, D = 1.6;                    // table longer away from the viewer
  const a = [c[0] - (W / 2) * right[0] - (D / 2) * face[0], c[1] - (W / 2) * right[1] - (D / 2) * face[1]];
  const b = [c[0] + (W / 2) * right[0] + (D / 2) * face[0], c[1] + (W / 2) * right[1] + (D / 2) * face[1]];
  const fit = tableLayout(a, b, [face[0] * 3, face[1] * 3], g);
  near(fit.rect.w, W, 1e-9); near(fit.rect.d, D, 1e-9);
  nearV(toUv(fit, g.c), c);                                // grid centre on the table centre
  near(fit.f, 0.95 * Math.min(D / g.w, W / g.h));         // long side (2) along the long direction (D)
  // The grid's SW-SE side (its long side) runs along the viewing direction.
  const [sw, se] = corners(g).map((p) => toUv(fit, p));
  const dir = [se[0] - sw[0], se[1] - sw[1]];
  near(Math.abs(dir[0] * face[0] + dir[1] * face[1]), Math.hypot(...dir), 1e-9);
  near(Math.hypot(...dir), g.w * fit.f, 1e-9);
  // Every grid corner inside the rectangle, and the fit tight to the margin on the limiting side.
  let maxD = 0;
  for (const p of corners(g).map((q) => toUv(fit, q))) {
    const v = [p[0] - c[0], p[1] - c[1]];
    const x = Math.abs(v[0] * right[0] + v[1] * right[1]), y = Math.abs(v[0] * face[0] + v[1] * face[1]);
    assert.ok(x <= W / 2 + 1e-9 && y <= D / 2 + 1e-9, `corner ${p} outside`);
    maxD = Math.max(maxD, y);
  }
  near(maxD, 0.95 * D / 2, 1e-9);
  // applyT(T, uv) / f gives the site metres back (the HUD pose).
  const back = applyT(fit.T, toUv(fit, [3.4, -1.7]));
  nearV([back[0] / fit.f, back[1] / fit.f], [3.4, -1.7], 1e-9);
});

test('tableLayout: no view direction uses across A-B; corners in line with the view give a square', () => {
  const g = { c: [0, 0], w: 1, h: 1, angle: 0 };
  const a = tableLayout([0, 0], [2, 0], null, g);
  near(a.rect.w, Math.SQRT2); near(a.rect.d, Math.SQRT2);
  nearV(toUv(a, [0, 0]), [1, 0]);
  const b = tableLayout([0, 0], [0, 1], [0, 1], g);
  near(b.rect.w, Math.SQRT1_2); near(b.rect.d, Math.SQRT1_2);
});

test('faceFromQuat: level phone and phone pointed down both face away (-Z)', () => {
  nearV(faceFromQuat([0, 0, 0, 1]), [0, 1]);
  const h = Math.SQRT1_2;
  nearV(faceFromQuat([-h, 0, 0, h]), [0, 1], 1e-12);     // pitched 90 deg down: the top edge points away
  const yaw = faceFromQuat([0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4)]); // turned 90 deg left
  nearV(yaw, [-1, 0], 1e-12);
});

test('tableSite / roomSite ?table=: the shown site\'s place and rotation, grid 1 m long, two corner marks', () => {
  const m = JSON.parse(readFileSync(new URL('./fixtures/results/manifest.json', import.meta.url), 'utf8'));
  const g = gridFrame(m.grid.corners_wgs84.map(([lon, lat]) => ({ e: (lon - m.grid.center_wgs84[0]) * 71e3, n: (lat - m.grid.center_wgs84[1]) * 111e3 })));
  assert.ok(g.w > 0 && g.h > 0);
  const s = roomSite(m, new URLSearchParams('table=ntk'));
  assert.equal(s.table, true); assert.equal(s.room, true); assert.equal(s.table_site, 'ntk');
  assert.equal(s.center_lat, m.sites.ntk.center_lat);
  assert.equal(s.rotation_deg, m.sites.ntk.rotation_deg || 0);
  assert.equal(s.calibration_points.length, 2);
  const unknown = tableSite(m, 'nope');
  assert.equal(unknown.table_site, m.default_site);
  assert.ok(Math.abs(1 / unknown.scale - 101) < 5, `grid side ${1 / unknown.scale}`);
  assert.equal(roomSite(m).table, undefined);
});
