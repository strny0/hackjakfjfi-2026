import test from 'node:test';
import assert from 'node:assert/strict';
import { buildingHeight, cellOf, cellsAround, overpassQuery, parseMvtBuildings, parseOverpass } from '../sim/open-buildings.js';

test('cellOf: z14 tile of NTK, bounds contain the point', () => {
  const c = cellOf(50.104, 14.389);
  assert.deepEqual([c.z, c.x, c.y, c.key], [14, 8846, 5549, '14_8846_5549']);
  assert.ok(c.south < 50.104 && c.north > 50.104 && c.west < 14.389 && c.east > 14.389);
});

test('cellsAround: one tile in the middle, neighbours near an edge', () => {
  const c = cellOf(50.1, 14.38);
  assert.equal(cellsAround((c.south + c.north) / 2, (c.west + c.east) / 2).length, 1);
  const near = cellsAround(c.north - 0.001, c.east - 0.001);
  assert.equal(near.length, 4);
  assert.equal(near[0].key, c.key);
});

test('buildingHeight: height, levels, defaults, min_height', () => {
  assert.deepEqual(buildingHeight({ building: 'yes', height: '23.5' }), { height: 23.5, minHeight: 0 });
  assert.deepEqual(buildingHeight({ building: 'yes', height: '30 ft' }), { height: 9.1, minHeight: 0 });
  assert.deepEqual(buildingHeight({ building: 'yes', 'building:levels': '5', 'roof:levels': '1' }), { height: 19.2, minHeight: 0 });
  assert.deepEqual(buildingHeight({ building: 'garage' }), { height: 3, minHeight: 0 });
  assert.deepEqual(buildingHeight({ building: 'yes' }), { height: 10, minHeight: 0 });
  assert.deepEqual(buildingHeight({ building: 'yes', height: '12', min_height: '4' }), { height: 12, minHeight: 4 });
  assert.equal(buildingHeight({ building: 'yes', height: '5', min_height: '9' }).minHeight, 0);
});

test('overpassQuery: buildings in the bbox with geometry', () => {
  const q = overpassQuery({ south: 1, west: 2, north: 3, east: 4 });
  assert.match(q, /way\["building"\]\(1,2,3,4\)/);
  assert.match(q, /out geom/);
});

test('parseOverpass: closed ways and relation outers; open ways and building=no dropped', () => {
  const sq = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }, { lat: 0, lon: 0 }];
  const list = parseOverpass({ elements: [
    { type: 'way', tags: { building: 'yes', 'building:levels': '2' }, geometry: sq },
    { type: 'way', tags: { building: 'yes' }, geometry: sq.slice(0, 3) },
    { type: 'way', tags: { building: 'no' }, geometry: sq },
    { type: 'relation', tags: { building: 'yes', type: 'multipolygon' }, members: [{ type: 'way', role: 'outer', geometry: sq }, { type: 'way', role: 'inner', geometry: sq }] },
  ] });
  assert.equal(list.length, 2);
  assert.equal(list[0].height, 6.4);
  assert.deepEqual(list[0].ring[1], [1, 0]);
});

// Hand-encoded MVT: one layer "building", one polygon feature (a 10x10 square at tile units 0..), tags render_height=12.
function varint(n) { const b = []; while (n > 127) { b.push((n & 127) | 128); n >>>= 7; } b.push(n); return b; }
const field = (f, bytes) => [...varint(f * 8 + 2), ...varint(bytes.length), ...bytes];
const str = (s) => [...new TextEncoder().encode(s)];
const zz = (v) => (v << 1) ^ (v >> 31);
test('parseMvtBuildings: outer ring to lon/lat with render_height; other layers ignored', () => {
  // clockwise in tile coords (y down): (0,0) -> (10,0) -> (10,10) -> (0,10)
  const geom = [9, zz(0), zz(0), (3 << 3) | 2, zz(10), zz(0), zz(0), zz(10), zz(-10), zz(0), 15];
  const feat = [...varint(2 * 8 + 2), ...varint(2), 0, 0, ...varint(3 * 8), 3, ...field(4, geom.flatMap(varint))];
  const value = [...varint(5 * 8), 12];
  const layer = [...field(1, str('building')), ...field(2, feat), ...field(3, str('render_height')), ...field(4, value), ...varint(5 * 8), ...varint(4096)];
  const other = [...field(1, str('water')), ...field(2, feat)];
  const buf = new Uint8Array([...field(3, other), ...field(3, layer)]);
  const c = cellOf(50.104, 14.389);
  const list = parseMvtBuildings(buf, c);
  assert.equal(list.length, 1);
  assert.equal(list[0].height, 12);
  assert.equal(list[0].ring.length, 5);
  assert.ok(Math.abs(list[0].ring[0][0] - c.west) < 1e-6 && Math.abs(list[0].ring[0][1] - c.north) < 1e-6);
  assert.ok(list[0].ring[1][0] > c.west && list[0].ring[2][1] < c.north);
});
