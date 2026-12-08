// What the browser derives from a results set at load (and the ALARA route at <= 1 Hz), timed in node on real
// results: which of it could the server precompute? Prints cold (first call) and warm (median) ms per step.
// Usage: node tools/bench-offload.mjs [resultsDir=results] [siteId=original] [cpuFactor=6]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { siteMapper } from '../web/js/core/geo.js';
import { decodeDoseGrid, makeDoseSampler, pitSpec } from '../web/js/core/overlay-math.js';
import { contourLabelSpots, enuParts, collarExtents } from '../web/js/ar/overlay-geom.js';
import { featuresToSite, hotspotsFromGeojson } from '../web/js/core/guidance.js';
import { alaraRoute, bufferSegments } from '../web/js/core/alara.js';
import { doseRgba } from '../web/js/sim/sim-core.js';
globalThis.location ??= { search: '', origin: 'http://localhost', href: 'http://localhost/' };   // splat-source reads it at import
const { doseTexture } = await import('../web/js/sim/splat-tiles.js');

const [dir = 'results', siteId = 'original', factor = '6'] = process.argv.slice(2);
const text = (rel) => readFileSync(join(dir, rel), 'utf8');
const m = JSON.parse(text('manifest.json'));
const mapper = siteMapper(m, siteId);
const doseL = m.layers.find((l) => l.id === 'dose');
const isoL = m.layers.find((l) => l.id === 'isolines');
const gridText = text(doseL.data.file), isoText = text(isoL.file), hsText = text(m.hotspots);

const rows = [];
function bench(name, fn, n = 30) {
  let t = performance.now(); fn(); const cold = performance.now() - t;
  const ts = [];
  for (let i = 0; i < n; i++) { t = performance.now(); fn(); ts.push(performance.now() - t); }
  ts.sort((a, b) => a - b);
  rows.push({ name, cold, warm: ts[n >> 1] });
}

const grid = decodeDoseGrid(JSON.parse(gridText));
const isoGj = JSON.parse(isoText), hsGj = JSON.parse(hsText);
const corners = m.grid.corners_wgs84.map(([lon, lat]) => { const p = mapper.toEnu(lat, lon); return [p.e, p.n]; });
const pits = hsGj.features.map((f) => { const [lon, lat] = f.geometry.coordinates; const { e, n } = mapper.toEnu(lat, lon); return { ...pitSpec(f.properties, mapper), x: e, z: -n }; });
const parts = isoGj.features.flatMap((f) => { const level = Number(f.properties?.level_uSv_h); return enuParts({ features: [f] }, mapper).map((pts) => ({ level, pts })); });
const off = Number(m.off_limits_uSv_h);
const offRings = enuParts(isoGj, mapper, (p) => Number(p.level_uSv_h ?? p.level) === off).map((r) => r.map((p) => [p.e, p.n]));

bench(`dose grid JSON.parse (${(gridText.length / 1024).toFixed(0)} KB)`, () => JSON.parse(gridText));
bench(`decodeDoseGrid ${grid.nx}x${grid.ny}`, () => decodeDoseGrid(JSON.parse(gridText)));
bench('makeDoseSampler', () => makeDoseSampler(grid, corners));
bench(`isolines JSON.parse (${(isoText.length / 1024).toFixed(0)} KB)`, () => JSON.parse(isoText));
bench('isolines enuParts (all levels)', () => isoGj.features.flatMap((f) => enuParts({ features: [f] }, mapper)));
bench('contourLabelSpots', () => contourLabelSpots(parts, pits, 3 * mapper.scale));
bench('isolines featuresToSite', () => featuresToSite(isoGj, mapper));
bench(`hotspots parse+FromGeojson (${hsGj.features.length})`, () => hotspotsFromGeojson(JSON.parse(hsText), mapper));
bench('pits pitSpec + collarExtents', () => collarExtents(hsGj.features.map((f) => { const [lon, lat] = f.geometry.coordinates; const { e, n } = mapper.toEnu(lat, lon); return { ...pitSpec(f.properties, mapper), x: e, z: -n }; })));
bench('offRings (enuParts at the off-limits level)', () => enuParts(isoGj, mapper, (p) => Number(p.level_uSv_h ?? p.level) === off));
// Dose images built in JS: the sim's ground canvas (4 px per cell) and the splat views' RGBA texture.
const lg = doseL.legend || {}, dmin = lg.min > 0 ? lg.min : 10 ** grid.min, dmax = lg.max > dmin ? lg.max : 10 ** grid.max;
bench(`sim doseRgba x4 (${grid.nx * 4}x${grid.ny * 4})`, () => doseRgba(grid, dmin, dmax, 4), 10);
const fakeResults = { manifest: m, json: async () => JSON.parse(gridText) };
const cornersG = corners.map(([e, n]) => ({ e, n }));
for (const tw of [512, 256]) {
  let t = performance.now(); await doseTexture(fakeResults, cornersG, tw); const cold = performance.now() - t;
  t = performance.now(); await doseTexture(fakeResults, cornersG, tw);
  rows.push({ name: `splat doseTexture ${tw}`, cold, warm: performance.now() - t });
}
bench('bufferSegments r=5 m (setZoneBuffer)', () => bufferSegments(offRings, 5), 10);

// ALARA route: from each grid corner to the hottest hotspot, with and without a GPS buffer.
const hot = [...hsGj.features].sort((a, b) => (b.properties.peak_uSv_h ?? 0) - (a.properties.peak_uSv_h ?? 0))[0];
const goal = mapper.toEnu(hot.geometry.coordinates[1], hot.geometry.coordinates[0]);
const goalR = pitSpec(hot.properties, mapper).radius;
const starts = corners.map(([e, n]) => ({ e: e * 1.05, n: n * 1.05 }));
let k = 0;
bench('alaraRoute corner -> hottest, buffer 0', () => alaraRoute(grid, corners, starts[k++ % 4], goal, { goalRadiusM: goalR, offLimitsUSvH: off }), 12);
bench('alaraRoute corner -> hottest, buffer 5 m', () => alaraRoute(grid, corners, starts[k++ % 4], goal, { goalRadiusM: goalR, offLimitsUSvH: off, bufferM: 5 }), 12);

const f = +factor;
console.log(`${dir} (site ${siteId}), node ${process.version}; x${f} = throttled phone estimate`);
console.log('step'.padEnd(48), 'cold ms', ` x${f}`, '  warm ms', ` x${f}`);
let tot = 0;
for (const r of rows) {
  if (!r.name.startsWith('alaraRoute') && !r.name.startsWith('bufferSegments') && !/^(sim|splat) /.test(r.name)) tot += r.cold;
  console.log(r.name.padEnd(48), r.cold.toFixed(2).padStart(7), (r.cold * f).toFixed(1).padStart(5), r.warm.toFixed(2).padStart(9), (r.warm * f).toFixed(1).padStart(5));
}
console.log('load-time total (cold, excl. route/buffer)'.padEnd(48), tot.toFixed(2).padStart(7), (tot * f).toFixed(1).padStart(5));
