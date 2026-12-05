// L4 deliverable recorder: node tools/record-tabletop.mjs "https://kam-bagr.jastr.dev/web/?mode=sim&site=original&view=tabletop" out 1280 720 30000 40000 tools/record-tabletop.steps.json
// then: ffmpeg -f concat -safe 0 -i out/list.ffconcat -vf "fps=30,format=yuv420p" -c:v libx264 -preset slow -crf 30 -movflags +faststart results/tabletop.mp4
// Record a page via CDP screencast (headless Edge, GPU) -> frames + ffconcat with real timestamps.
// Usage: node rec.mjs url outDir W H warmMs recMs [scriptJson]
// scriptJson: [{at: ms-from-record-start, eval: js}]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [url, out, W = '1280', H = '720', warm = '25000', rec = '30000', scriptFile] = process.argv.slice(2);
const script = scriptFile ? JSON.parse(readFileSync(scriptFile, 'utf8')) : [];
mkdirSync(out, { recursive: true });
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const port = 9300 + Math.floor(Math.random() * 500);
const prof = mkdtempSync(join(tmpdir(), 'edgeprof-'));
const gpu = process.env.SWS ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'];
const proc = spawn(edge, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run',
  ...gpu, `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) {
  try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (targets.length) break; } catch {}
  await sleep(200);
}
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map(); const frames = []; let recording = false;
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Page.screencastFrame') {
    send('Page.screencastFrameAck', { sessionId: m.params.sessionId });
    if (recording) frames.push({ t: m.params.metadata.timestamp, data: m.params.data });
  }
  if (m.method === 'Runtime.exceptionThrown') console.log('[exception]', m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
});
await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: +W, height: +H, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });
await sleep(+warm);
const gl = await send('Runtime.evaluate', { expression: "(() => { const c = document.createElement('canvas').getContext('webgl2'); const d = c && c.getExtension('WEBGL_debug_renderer_info'); return d ? c.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'n/a'; })()", returnByValue: true });
console.log('renderer:', gl.result?.result?.value);
await send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: +W, maxHeight: +H, everyNthFrame: 1 });
recording = true;
const t0 = Date.now();
for (const s of script.sort((a, b) => a.at - b.at)) {
  const wait = s.at - (Date.now() - t0);
  if (wait > 0) await sleep(wait);
  const r = await send('Runtime.evaluate', { expression: s.eval, awaitPromise: true, returnByValue: true });
  console.log('[eval]', s.at, JSON.stringify(r.result?.result?.value ?? r.result?.exceptionDetails?.text ?? null).slice(0, 200));
}
const left = +rec - (Date.now() - t0);
if (left > 0) await sleep(left);
recording = false;
await send('Page.stopScreencast');
let list = 'ffconcat version 1.0\n';
frames.forEach((f, i) => {
  const name = `f${String(i).padStart(5, '0')}.jpg`;
  writeFileSync(join(out, name), Buffer.from(f.data, 'base64'));
  const dur = i + 1 < frames.length ? frames[i + 1].t - f.t : 1 / 30;
  list += `file ${name}\nduration ${dur.toFixed(4)}\n`;
});
writeFileSync(join(out, 'list.ffconcat'), list);
const span = frames.length > 1 ? frames.at(-1).t - frames[0].t : 0;
console.log(`frames ${frames.length} over ${span.toFixed(1)} s = ${(frames.length / Math.max(span, 0.001)).toFixed(1)} fps`);
ws.close(); proc.kill();
process.exit(0);
