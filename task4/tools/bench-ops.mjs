// ops.html idle cost: main-thread busy ms per second while nothing changes (only the 1 s age tick runs).
// Needs a server: .venv/Scripts/python -m hotspots serve --http --no-run --port 8761 --logs <tmp>/logs
// Usage: node tools/bench-ops.mjs [http://127.0.0.1:8761] [measurements=10201] [seconds=10] [cpuThrottle=6]
// Creates a session (measurements on the results grid, 3 phones with a heartbeat), opens ops.html in headless
// Edge with the session's edit key (SSE, so no polling) and reads Performance.getMetrics before and after.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [base = 'http://127.0.0.1:8761', nMeas = '10201', secs = '10', rate = '6'] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = async (path, body, headers = {}) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${await r.text()}`);
  return r.json();
};

const m = await (await fetch(`${base}/results/manifest.json`)).json();
const hs = (await (await fetch(`${base}/results/${m.hotspots}`)).json()).features.map((f) => String(f.properties.id));
const [[lon0, lat0], , [lon1, lat1]] = m.grid.corners_wgs84;
const side = Math.ceil(Math.sqrt(+nMeas));
const measurements = Array.from({ length: +nMeas }, (_, i) => ({
  id: `m${i}`, lat: lat0 + (lat1 - lat0) * (Math.floor(i / side) / side), lon: lon0 + (lon1 - lon0) * ((i % side) / side), uSv_h: 0.1 + (i % 97) / 10,
}));
const s = await post('/api/sessions', { title: 'bench-ops', hotspots: hs, measurements });
for (const [k, d] of ['pixel', 'iphone', 'tablet'].entries()) {
  await post(`/api/sessions/${s.id}/status`, {
    device: d, current: hs[k], hotspots: Object.fromEntries(hs.map((h, j) => [h, j < k ? 'done' : 'pending'])),
    calib: { acc_m: 0.4 + k, acc_deg: 2, source: 'landmarks' }, data_pos: { lat: (lat0 + lat1) / 2, lon: (lon0 + lon1) / 2 + k * 1e-4 },
    readings: [{ uSv_h: 1.2, dlat: lat0, dlon: lon0, hotspot: hs[0] }], events: [{ type: 'join' }],
  }, { 'X-Operator-Key': s.operator_key });
}

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const port = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(edge, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edgeprof-'))}`,
  '--no-first-run', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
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
  if (msg.method === 'Runtime.exceptionThrown') console.log('[exception]', msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
});
await send('Runtime.enable'); await send('Page.enable'); await send('Performance.enable');
await send('Page.navigate', { url: `${base}/web/ops.html` });
await sleep(1500);
const mine = JSON.stringify({ [s.id]: { editKey: s.edit_key, title: 'bench-ops', updated: null } });
await send('Runtime.evaluate', { expression: `localStorage.setItem('hotspots.mySessions', ${JSON.stringify(mine)})` });
await send('Page.navigate', { url: `${base}/web/ops.html?session=${s.id}` });
await sleep(6000);
const live = (await send('Runtime.evaluate', { expression: "document.getElementById('live').textContent", returnByValue: true })).result.result.value;
await send('Emulation.setCPUThrottlingRate', { rate: +rate });
const metrics = async () => Object.fromEntries((await send('Performance.getMetrics')).result.metrics.map((x) => [x.name, x.value]));
const a = await metrics();
await sleep(+secs * 1000);
const b = await metrics();
const per = (k) => ((b[k] - a[k]) * 1000 / +secs).toFixed(1);
console.log(`ops.html ${nMeas} measurements, 3 phones, ${live}, CPU x${rate}, ${secs} s idle:`);
console.log(`  busy ${per('TaskDuration')} ms/s (script ${per('ScriptDuration')}, layout ${per('LayoutDuration')}, style ${per('RecalcStyleDuration')})`);
ws.close(); proc.kill();
process.exit(0);
