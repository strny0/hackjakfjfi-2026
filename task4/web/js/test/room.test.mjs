import test from 'node:test';
import assert from 'node:assert/strict';
import { roomSite, roomSteps } from '../ar/room.js';
import { llToEnu, siteMapper } from '../core/geo.js';
import { Calibrator } from '../core/calib.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);
// 100 m x 80 m grid about (50.1, 14.4).
const grid = (() => {
  const o = { lat: 50.1, lon: 14.4 }, dLat = 50 / 111200, dLon = 40 / (111200 * Math.cos(50.1 * Math.PI / 180));
  return {
    center_wgs84: [o.lon, o.lat],
    corners_wgs84: [[o.lon - dLon, o.lat - dLat], [o.lon + dLon, o.lat - dLat], [o.lon + dLon, o.lat + dLat], [o.lon - dLon, o.lat + dLat]],
  };
})();

test('roomSite: A and B round-trip to local offsets within 1 mm', () => {
  for (const [q, ab] of [['', 2], ['?roomab=3.5', 3.5]]) {
    const site = roomSite({ grid }, new URLSearchParams(q));
    const origin = { lat: site.center_lat, lon: site.center_lon };
    const [a, b] = site.calibration_points.map((c) => llToEnu(c.lat, c.lon, origin));
    near(a.e, -ab / 2, 1e-3, 'A e'); near(a.n, 0, 1e-3, 'A n');
    near(b.e, ab / 2, 1e-3, 'B e'); near(b.n, 0, 1e-3, 'B n');
    assert.match(site.calibration_points[1].label, new RegExp(`${ab} m from A`));
  }
});

test('roomSite scale: the data area fits ?roomsize metres, markers shrink', () => {
  for (const [q, size] of [['', 3], ['?roomsize=5', 5]]) {
    const site = roomSite({ grid }, new URLSearchParams(q));
    const m = siteMapper({ grid, sites: { room: site } }, 'room');
    const c = grid.corners_wgs84.map(([lon, lat]) => m.toEnu(lat, lon));
    const w = Math.max(...c.map((p) => p.e)) - Math.min(...c.map((p) => p.e));
    const h = Math.max(...c.map((p) => p.n)) - Math.min(...c.map((p) => p.n));
    near(Math.max(w, h), size, 1e-3, 'width'); near(h / w, 100 / 80, 0.01, 'aspect (fixture uses 111.2 km/deg)');
    near(m.markScale, 0.1, 1e-12, 'markScale floor');
  }
  assert.equal(siteMapper({ grid, sites: { x: { center_lat: 50, center_lon: 14 } } }, 'x').scale, 1);
});

test('room lock span: two landmarks 2 m apart lock the fit', () => {
  const site = roomSite({ grid });
  const add = (cal) => {
    cal.setLandmark('A', [0, 0.7, 0], [-1, 0], { sigma: 0.03 });
    cal.setLandmark('B', [0, 0.7, -2], [1, 0], { sigma: 0.03 }); // XR 2 m ahead (-z) = 2 m east
    return cal.estimate(0);
  };
  const est = add(new Calibrator({ lockSpanM: site.lock_span_m }));
  assert.equal(est.locked, true);
  near(est.T.theta * 180 / Math.PI, -90, 1e-6, 'theta');
  near(est.sigmaPosM, 0.03, 1e-6, 'sigmaPos at the marks');
  assert.equal(add(new Calibrator()).locked, false); // default 5 m span
});

test('roomSteps: two guided marks, A first, the distance in the second instruction', () => {
  for (const [q, ab] of [['', 2], ['?roomab=3.5', 3.5]]) {
    const site = roomSite({ grid }, new URLSearchParams(q));
    assert.equal(site.room_ab_m, ab);
    const pts = site.calibration_points.map((c, i) => ({ id: `cp${i}`, en: [i, 0], label: c.label }));
    const steps = roomSteps([...pts, { id: 'cp9', en: [9, 9] }], site.room_ab_m);
    assert.deepEqual(steps.map((s) => s.id), ['cp0', 'cp1']);
    assert.deepEqual(steps[0].en, [0, 0]);
    assert.match(steps[0].text, /first spot/);
    assert.match(steps[1].text, new RegExp(`second spot ${ab} m away`));
  }
  assert.match(roomSteps([{ id: 'a' }, { id: 'b' }])[1].text, / 2 m away/);
});
