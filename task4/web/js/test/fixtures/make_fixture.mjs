// Regenerates the hand-written fixture results folder. Run: node make_fixture.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';
import { enuToLl } from '../../core/geo.js';

const dir = new URL('./results/', import.meta.url).pathname;
const C = { lon: 14.41527, lat: 50.09659 }, conv = -0.45, H = 50.5;
const crc = (b) => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  let r = 0xffffffff; for (const x of b) r = t[(r ^ x) & 255] ^ (r >>> 8); return (r ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const t = Buffer.from(type), l = Buffer.alloc(4), c = Buffer.alloc(4);
  l.writeUInt32BE(data.length); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([l, t, data, c]); };
function png(w, h, rgba) {
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; for (let x = 0; x < w * 4; x++) raw[y * (w * 4 + 1) + 1 + x] = rgba(x >> 2, y, x & 3); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// north-up raster: row 0 = north. Hotspot near (e=+15, n=+10).
const val = (x, y) => { const e = (x + 0.5) / 8 * 101 - 50.5, n = 50.5 - (y + 0.5) / 8 * 101; return Math.exp(-((e - 15) ** 2 + (n - 10) ** 2) / 400); };
const ramp = (v) => [Math.round(68 + 185 * v), Math.round(1 + 230 * v), Math.round(84 - 50 * v)];
fs.mkdirSync(dir + 'app', { recursive: true });
fs.writeFileSync(dir + 'app/dose.png', png(8, 8, (x, y, ch) => { const v = val(x, y); return ch === 3 ? (v < 0.1 ? 0 : 200) : ramp(v)[ch]; }));
const c = Math.cos(conv * Math.PI / 180), s = Math.sin(conv * Math.PI / 180);
const ll = (ge, gn) => { const p = enuToLl(ge * c - gn * s, ge * s + gn * c, { lat: C.lat, lon: C.lon }); return [+p.lon.toFixed(7), +p.lat.toFixed(7)]; };
const corners = [ll(-H, -H), ll(H, -H), ll(H, H), ll(-H, H)];
const circle = (r) => { const pts = []; for (let i = 0; i <= 32; i++) { const a = i / 32 * 2 * Math.PI; pts.push(ll(15 + r * Math.cos(a), 10 + r * Math.sin(a))); } return pts; };
const fc = (features) => JSON.stringify({ type: 'FeatureCollection', features });
fs.writeFileSync(dir + 'isolines_total.geojson', fc([
  { type: 'Feature', properties: { level_uSv_h: 1 }, geometry: { type: 'LineString', coordinates: circle(30) } },
  { type: 'Feature', properties: { level_uSv_h: 10 }, geometry: { type: 'LineString', coordinates: circle(12) } },
  { type: 'Feature', properties: { level_uSv_h: 100 }, geometry: { type: 'MultiLineString', coordinates: [circle(3)] } },
]));
const hp = ll(15, 10);
fs.writeFileSync(dir + 'hotspots.geojson', fc([
  { type: 'Feature', properties: { id: 1, peak_uSv_h: 120.5, nuclide: 'Cs-137', net_cps: 950, radius_m: 3.2 }, geometry: { type: 'Point', coordinates: hp } },
  { type: 'Feature', properties: { id: 2, peak_uSv_h: 4.2, nuclide: 'unknown', net_cps: 40, radius_m: 2 }, geometry: { type: 'Point', coordinates: ll(-30, -20) } },
]));
const manifest = {
  version: 1, name: 'fixture', crs: 'EPSG:3045',
  grid: { bounds_3045: [0, 0, 101, 101], center_3045: [50.5, 50.5], center_wgs84: [C.lon, C.lat], convergence_deg: conv, corners_wgs84: corners },
  layers: [
    { id: 'dose', title: 'H*(10) rate', kind: 'raster', file: 'app/dose.png', unit: 'µSv/h',
      legend: { min: 0.1, max: 120, scale: 'log', stops: [[0.1, '#440154'], [3, '#21908c'], [120, '#fde725']] }, visible: true },
    { id: 'isolines', title: 'Isolines', kind: 'lines', file: 'isolines_total.geojson', property: 'level_uSv_h',
      colors: { '1': '#ffd400', '10': '#ff7f00', '100': '#d7191c' }, visible: true },
  ],
  hotspots: 'hotspots.geojson', off_limits_uSv_h: 10,
  sites: { original: { center_lat: C.lat, center_lon: C.lon, rotation_deg: 0 }, ntk: { center_lat: 50.10395, center_lon: 14.3903, rotation_deg: 0 } },
  default_site: 'original', eye_height_m: 1.6, generated: '2026-12-04T00:00:00Z',
};
fs.writeFileSync(dir + 'manifest.json', JSON.stringify(manifest, null, 2) + '\n');
console.log('fixture written to', dir);
