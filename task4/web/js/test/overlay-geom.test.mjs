import test from 'node:test';
import assert from 'node:assert/strict';
import { collarExtents, contourLabelSpots, enuParts, lineParts, routePositions } from '../ar/overlay-geom.js';

// Identity-ish mapper: lon -> e, lat -> n.
const mapper = { toEnu: (lat, lon) => ({ e: lon, n: lat }) };

test('lineParts: lines and polygon rings, unknown types empty', () => {
  const ls = [[0, 0], [1, 1]];
  assert.deepEqual(lineParts({ type: 'LineString', coordinates: ls }), [ls]);
  assert.deepEqual(lineParts({ type: 'MultiLineString', coordinates: [ls, ls] }), [ls, ls]);
  assert.deepEqual(lineParts({ type: 'Polygon', coordinates: [ls] }), [ls]);
  assert.deepEqual(lineParts({ type: 'MultiPolygon', coordinates: [[ls], [ls, ls]] }), [ls, ls, ls]);
  assert.deepEqual(lineParts({ type: 'Point', coordinates: [0, 0] }), []);
  assert.deepEqual(lineParts(null), []);
});

test('enuParts: filters by properties and maps to ENU', () => {
  const gj = { features: [
    { properties: { level: 1 }, geometry: { type: 'LineString', coordinates: [[1, 2], [3, 4]] } },
    { properties: { level: 10 }, geometry: { type: 'LineString', coordinates: [[5, 6], [7, 8]] } },
  ] };
  assert.deepEqual(enuParts(gj, mapper, (p) => p.level === 10), [[{ e: 5, n: 6 }, { e: 7, n: 8 }]]);
  assert.equal(enuParts(gj, mapper).length, 2);
  assert.deepEqual(enuParts(null, mapper), []);
});

test('collarExtents: 3 radii alone, short of a neighbour, never below 1.08', () => {
  assert.deepEqual(collarExtents([{ x: 0, z: 0, radius: 1 }]), [3]);
  const [a, b] = collarExtents([{ x: 0, z: 0, radius: 1 }, { x: 3, z: 0, radius: 1 }]);
  assert.equal(a, 2); // 3 m apart, neighbour opening 1 m: 2 radii
  assert.equal(b, 2);
  assert.deepEqual(collarExtents([{ x: 0, z: 0, radius: 1 }, { x: 1, z: 0, radius: 1 }]), [1.08, 1.08]);
});

test('routePositions: pieces <= step, chained, z = -n', () => {
  const pos = routePositions([{ e: 0, n: 0 }, { e: 2, n: 0 }, { e: 2, n: 1 }], 0.03, 0.5);
  assert.equal(pos.length, (4 + 2) * 6);
  for (let i = 0; i < pos.length; i += 6) {
    assert.ok(Math.hypot(pos[i + 3] - pos[i], pos[i + 5] - pos[i + 2]) <= 0.5 + 1e-9);
    assert.equal(pos[i + 1], 0.03);
    if (i) assert.deepEqual(pos.slice(i, i + 3), pos.slice(i - 3, i)); // starts where the last piece ended
  }
  assert.deepEqual(pos.slice(-3), [2, 0.03, -1]);
  assert.deepEqual(routePositions([{ e: 0, n: 0 }], 0, 0.5), []);
});

test('contourLabelSpots: 2 longest parts per level, the vertex farthest from pits', () => {
  const line = (n, len) => ({ level: 10, pts: [{ e: 0, n }, { e: len / 2, n }, { e: len, n }] });
  const spots = contourLabelSpots([line(0, 4), line(5, 10), line(9, 20)], [], 3);
  assert.equal(spots.length, 2);
  assert.deepEqual(spots.map((s) => s.n).sort(), [5, 9]); // the 4 m part is the third longest
  // A pit at the line's west end: the label moves to the east end.
  const [s] = contourLabelSpots([line(0, 20)], [{ x: 0, z: 0, radius: 1 }], 3);
  assert.deepEqual(s, { level: 10, e: 20, n: 0 });
  // Too short, or hugging a pit: no label.
  assert.deepEqual(contourLabelSpots([line(0, 2)], [], 3), []);
  assert.deepEqual(contourLabelSpots([{ level: 1, pts: [{ e: 0, n: 0 }, { e: 4, n: 0 }] }], [{ x: 2, z: 0, radius: 5 }], 3), []);
});
