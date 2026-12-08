// Dose images in the browser: built in JS from dose_grid.json (sim doseCanvas, splat doseTexture) versus loading the
// pipeline's PNGs (export_app.dose_textures). Main-thread busy ms (CDP TaskDuration) and wall ms per path, CPU throttled.
// Needs a server for the modules: .venv/Scripts/python -m hotspots serve --http --no-run --port 8761
// Usage: node tools/bench-dose-png.mjs <resultsDir> <dirWithAppPngs> [http://127.0.0.1:8761] [cpuThrottle=6] [runs=5]
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [resDir, pngDir, base = 'http://127.0.0.1:8761', rate = '6', runs = '5'] = process.argv.slice(2);
if (!resDir || !pngDir) { console.error('usage: node tools/bench-dose-png.mjs <resultsDir> <dirWithAppPngs> [base] [cpu] [runs]'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const m = JSON.parse(readFileSync(join(resDir, 'manifest.json'), 'utf8'));
const doseL = m.layers.find((l) => l.id === 'dose');
const gridText = readFileSync(join(resDir, doseL.data.file), 'utf8');
const b64 = (f) => readFileSync(join(pngDir, f)).toString('base64');
const pngs = { sim: b64('app/dose_sim.png'), s512: b64('app/dose_splat_512.png'), s256: b64('app/dose_splat_256.png') };

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const port = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(edge, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edgeprof-'))}`,
  '--no-first-run', '--window-size=800,600', 'about:blank'], { stdio: 'ignore' });
let targets = [];
for (let i = 0; i < 50 && !targets.length; i++) {
  try { targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === 'page'); } catch { /* starting */ }
  await sleep(200);
}
const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map();
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
  return r.result.result.value;
};
const busy = async () => Object.fromEntries((await send('Performance.getMetrics')).result.metrics.map((x) => [x.name, x.value])).TaskDuration * 1000;

await send('Runtime.enable'); await send('Performance.enable');
await send('Page.navigate', { url: `${base}/results/manifest.json` });   // any page on the origin, for module imports
await sleep(1500);
await evaluate(`(async () => {
  const om = await import('/web/js/core/overlay-math.js'), geo = await import('/web/js/core/geo.js');
  const { doseRgba } = await import('/web/js/sim/sim-core.js'), { doseTexture } = await import('/web/js/sim/splat-tiles.js');
  const m = ${JSON.stringify(m)}, gridText = ${JSON.stringify(gridText)}, L = m.layers.find((l) => l.id === 'dose');
  const [gcLon, gcLat] = m.grid.center_wgs84;
  const cornersG = m.grid.corners_wgs84.map(([lo, la]) => geo.llToEnu(la, lo, { lat: gcLat, lon: gcLon }));
  const results = { manifest: m, json: async () => JSON.parse(gridText) };
  const blobUrl = (b) => URL.createObjectURL(new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], { type: 'image/png' }));
  const pngs = ${JSON.stringify(pngs)};
  const gl = document.createElement('canvas').getContext('webgl2');
  const upload = (src, w, h) => {   // what Cesium does with either source
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    if (src instanceof Uint8Array) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.finish(); gl.deleteTexture(t);
  };
  const urls = Object.fromEntries(Object.entries(pngs).map(([k, b]) => [k, blobUrl(b)]));   // the fetch is off the main thread
  const loadPng = async (k) => { const img = new Image(); img.src = urls[k]; await img.decode(); return img; };
  globalThis.paths = {
    'sim js (doseCanvas)': async () => {
      const g = om.decodeDoseGrid(JSON.parse(gridText));
      const min = L.legend?.min > 0 ? L.legend.min : 10 ** g.min, max = L.legend?.max > min ? L.legend.max : 10 ** g.max;
      const img = doseRgba(g, min, max, 4), cv = document.createElement('canvas');
      cv.width = img.width; cv.height = img.height;
      cv.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
      upload(cv);
    },
    'sim png (dose_sim.png)': async () => upload(await loadPng('sim')),
    'splat js 512 (doseTexture)': async () => { const d = await doseTexture(results, cornersG, 512); upload(d.tex, d.TW, d.TH); },
    'splat png 512': async () => upload(await loadPng('s512')),
    'splat js 256 (doseTexture)': async () => { const d = await doseTexture(results, cornersG, 256); upload(d.tex, d.TW, d.TH); },
    'splat png 256': async () => upload(await loadPng('s256')),
  };
})()`);
await send('Emulation.setCPUThrottlingRate', { rate: +rate });
console.log(`${resDir}: CPU x${rate}, median of ${runs} (first run in brackets); busy = main-thread task ms`);
for (const name of await evaluate('Object.keys(paths)')) {
  const busys = [], walls = [];
  for (let i = 0; i < +runs; i++) {
    await sleep(300);
    const b0 = await busy();
    const wall = await evaluate(`(async () => { const t = performance.now(); await paths[${JSON.stringify(name)}](); return performance.now() - t; })()`);
    await sleep(300);   // let off-thread decode / GC settle into the metrics
    busys.push((await busy()) - b0); walls.push(wall);
  }
  const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
  console.log(name.padEnd(28), `busy ${med(busys).toFixed(1).padStart(6)} (${busys[0].toFixed(1)})`, `wall ${med(walls).toFixed(1).padStart(6)} (${walls[0].toFixed(1)})`);
}
ws.close(); proc.kill();
