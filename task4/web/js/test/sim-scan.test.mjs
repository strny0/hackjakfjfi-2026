import test from 'node:test';
import assert from 'node:assert/strict';
import { gridToScene, routeStartPose, scanArea, sceneToGrid } from '../sim/scan-core.js';

test('scanArea: the bounds box as a polygon, null when bounds are missing or not numbers', () => {
  assert.deepEqual(scanArea({ bounds_enu: { min: [-1, -2, 0], max: [3, 4, 5] } }), [[-1, -2], [3, -2], [3, 4], [-1, 4]]);
  assert.equal(scanArea({}), null);
  assert.equal(scanArea(null), null);
  assert.equal(scanArea({ bounds_enu: { min: [0, 'x'], max: [1, 1] } }), null);
});

test('routeStartPose: nearest route point, heading along the route', () => {
  const route = Array.from({ length: 20 }, (_, i) => [i, 0]); // walking east
  const p = routeStartPose(route, { x: 5.2, y: 3 });
  assert.deepEqual([p.e, p.n], [5, 0]);
  assert.ok(Math.abs(p.heading - Math.PI / 2) < 1e-9);
  const end = routeStartPose(route, { x: 30, y: 0 }); // last point: looks back along the last 6
  assert.equal(end.e, 19);
  assert.ok(Math.abs(end.heading - Math.PI / 2) < 1e-9);
  assert.deepEqual(routeStartPose(null), { e: 0, n: 0, heading: 0 });
});

test('sceneToGrid rotates clockwise by rotDeg and gridToScene inverts it', () => {
  const [ge, gn] = sceneToGrid(0, 10, 90);
  assert.ok(Math.abs(ge + 10) < 1e-9 && Math.abs(gn) < 1e-9);
  for (const rot of [0, 17.5, -120]) {
    const [de, dn] = gridToScene(...sceneToGrid(3, -4, rot), rot);
    assert.ok(Math.abs(de - 3) < 1e-9 && Math.abs(dn + 4) < 1e-9);
  }
});
