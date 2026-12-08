// Older-device benchmark: headless Edge/Chrome over the DevTools Protocol (Node 22+ WebSocket, no npm deps) with
// CPU throttling (default 6x) and a phone viewport (412x915, dpr 2.625, mobile). Each scenario is loaded cold
// (cache and service worker off) and reports load metrics; steady scenarios then record rAF frame intervals,
// long tasks and main-thread busy % over a window, with a scripted walk (W held, a drag, S held) where the
// camera moves. Medians of --runs runs.
//
// Server (from task4/): .venv/Scripts/python -m hotspots serve --http --no-run --port 8790 [--sessions <scratch>]
// Run:   node tools/perf-bench.mjs [--base=http://localhost:8790/web/] [--cpu=6] [--runs=3] [--only=sim,ar]
//          [--steady=15] [--net=slow4g|3g] [--warm] [--json] [--profile[=10]] [--cpuprofile-dir=<dir>]
//          [--session=<id> | --make-session] [--cores=N] [--tier=low] [--browser=<exe>] [--gpu=swiftshader]
// --profile adds one profiled run per steady scenario that has `profile` (sim, ar) and prints the top N
//   self-time functions of the steady window. --make-session POSTs a session for ops.html (written to the
//   server's sessions dir, so start the server with --sessions <scratch dir>). --tier/--cores change what the
//   app's device-tier detection sees (default: untouched).
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (!m) throw new Error(`bad argument ${a}`);
  return [m[1], m[2] ?? true];
}));
const BASE = String(args.base || 'http://localhost:8790/web/').replace(/\/?$/, '/');
const CPU = Number(args.cpu ?? 6);
const RUNS = Number(args.runs ?? 3);
const STEADY_S = args.steady != null ? Number(args.steady) : null;
const LOAD_MAX_MS = Number(args['load-timeout'] ?? 45000);
const QUIET_MS = 2000;
const PROFILE_TOP = args.profile ? (args.profile === true ? 10 : Number(args.profile)) : 0;
const NETS = {
  slow4g: { latency: 150, downloadThroughput: 1.6e6 / 8 * 0.9, uploadThroughput: 750e3 / 8 * 0.9 },
  '3g': { latency: 562.5, downloadThroughput: 1.6e6 / 8 * 0.9 / 2.5, uploadThroughput: 750e3 / 8 * 0.9 / 2.5 },
};
if (args.net && !NETS[args.net]) throw new Error(`--net must be one of ${Object.keys(NETS)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const origin = new URL(BASE).origin;

// Input scripts (CSS px; the viewport is 412x915).
const key = (code, k, vk) => ({ code, key: k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
const KW = key('KeyW', 'w', 87), KS = key('KeyS', 's', 83);
async function walk(cdp, seconds) {
  const end = Date.now() + seconds * 1000;
  const c = (await cdp.eval(`(() => { const cs = [...document.querySelectorAll('canvas')].map((c) => c.getBoundingClientRect())
    .sort((a, b) => b.width * b.height - a.width * a.height); const r = cs[0]; return r ? [r.x + r.width / 2, r.y + r.height / 2] : [206, 457]; })()`)) || [206, 457];
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...KW });
  await sleep(Math.min(5000, end - Date.now()));
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...KW });
  if (Date.now() >= end) return;
  const [x, y] = c;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 40 && Date.now() < end; i++) {
    const dx = 120 * Math.sin((i / 40) * Math.PI * 2), dy = 30 * Math.sin((i / 40) * Math.PI);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + dx, y: y + dy, button: 'left', buttons: 1 });
    await sleep(50);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  if (Date.now() >= end) return;
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...KS });
  await sleep(Math.min(3000, end - Date.now()));
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...KS });
  const left = end - Date.now();
  if (left > 0) await sleep(left);
}

const SCENARIOS = [
  { name: 'landing', path: 'index.html' }, // nothing picked yet
  { name: 'start', path: 'index.html?site=ntk' },
  { name: 'sim', path: 'sim.html?site=ntk&google=0', steady: 15, walk: true, profile: true },
  { name: 'ar', path: 'ar.html?xrsim=1', steady: 15, walk: true, profile: true },
  { name: 'manage', path: 'manage.html', steady: 10 },
  { name: 'ops', path: 'ops.html', steady: 10, session: true },
  { name: 'site3d', path: 'site3d.html' },
  { name: 'splat', path: 'splat.html' },
];

// Injected before any page script: rAF interval recorder, long tasks, LCP, first canvas.
const INSTRUMENT = `(() => {
  if (window.top !== window) return;
  const pb = window.__pb = { rec: false, frames: [], lt: [], lcp: 0, canvasAt: 0, keys: 0, moves: 0 };
  addEventListener('keydown', () => { pb.keys++; }, true);
  addEventListener('pointermove', () => { pb.moves++; }, true);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) pb.lt.push([e.startTime, e.duration]); }).observe({ entryTypes: ['longtask'] }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) pb.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch {}
  const tick = (t) => {
    if (pb.rec) pb.frames.push(t);
    if (!pb.canvasAt && t < 60000) { const c = document.querySelector('canvas'); if (c && c.width > 0) pb.canvasAt = t; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;

function findBrowser() {
  const cands = [args.browser, process.env.PERF_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  const b = cands.find((p) => p && existsSync(p));
  if (!b) throw new Error('no Edge/Chrome found: pass --browser=<exe>');
  return b;
}

class Cdp {
  constructor(ws, sessionId) { Object.assign(this, { ws, sessionId }); }
  send(method, params = {}) { return this.ws.call(method, params, this.sessionId); }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r.result?.value;
  }
}

async function launch() {
  const prof = mkdtempSync(join(tmpdir(), 'perfbench-'));
  const gpu = args.gpu === 'swiftshader' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'];
  const proc = spawn(findBrowser(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', ...gpu, 'about:blank'], { stdio: 'ignore' });
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    try { port = readFileSync(join(prof, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim(); } catch {}
  }
  if (!port) throw new Error('browser did not start');
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const sock = new WebSocket(webSocketDebuggerUrl);
  await new Promise((r, j) => { sock.addEventListener('open', r); sock.addEventListener('error', j); });
  let id = 0;
  const pending = new Map(), handlers = new Map();
  sock.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (p) m.error ? p.j(new Error(`${p.method}: ${m.error.message}`)) : p.r(m.result);
    } else handlers.get(m.sessionId)?.(m);
  });
  const ws = {
    call: (method, params, sessionId) => new Promise((r, j) => {
      const i = ++id;
      pending.set(i, { r, j, method });
      sock.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
    }),
    on: (sessionId, fn) => handlers.set(sessionId, fn),
    off: (sessionId) => handlers.delete(sessionId),
  };
  const close = async () => {
    try { await ws.call('Browser.close'); } catch {}
    sock.close();
    await sleep(500);
    try { proc.kill(); } catch {}
    try { rmSync(prof, { recursive: true, force: true }); } catch {}
  };
  return { ws, close };
}

async function makeSession() {
  const r = await fetch(new URL('/api/sessions', origin), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'perf-bench', site: 'ntk' }),
  });
  if (!r.ok) throw new Error(`POST /api/sessions: ${r.status} ${await r.text()}`);
  return (await r.json()).id;
}

function urlFor(sc, session) {
  const u = new URL(sc.path, BASE);
  if (sc.session && session) u.searchParams.set('session', session);
  if (args.tier) u.searchParams.set('tier', args.tier);
  return u.href;
}

async function runOnce(ws, sc, url, { steadyS, profile }) {
  const { targetId } = await ws.call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await ws.call('Target.attachToTarget', { targetId, flatten: true });
  const cdp = new Cdp(ws, sessionId);
  const net = new Map(); // requestId -> {type, bytes, done}
  let loaded = false, lastNet = Date.now(), exceptions = 0, firstErr = '';
  ws.on(sessionId, (m) => {
    const p = m.params;
    switch (m.method) {
      case 'Network.requestWillBeSent':
        if (!net.has(p.requestId)) net.set(p.requestId, { type: p.type, bytes: 0, done: false, t: Date.now() });
        lastNet = Date.now(); break;
      case 'Network.dataReceived': lastNet = Date.now(); break;
      case 'Network.responseReceived': {
        const r = net.get(p.requestId);
        if (r) r.type = p.type;
        break;
      }
      case 'Network.loadingFinished': case 'Network.loadingFailed': {
        const r = net.get(p.requestId);
        if (r) { r.done = true; r.bytes = p.encodedDataLength || 0; }
        lastNet = Date.now(); break;
      }
      case 'Page.loadEventFired': loaded = true; break;
      case 'Runtime.exceptionThrown':
        exceptions++;
        firstErr ||= (p.exceptionDetails.exception?.description || p.exceptionDetails.text || '').split('\n')[0];
        break;
    }
  });
  await Promise.all(['Page.enable', 'Network.enable', 'Runtime.enable', 'Performance.enable'].map((m) => cdp.send(m)));
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: INSTRUMENT });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: true });
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  if (args.cores) await cdp.send('Emulation.setHardwareConcurrencyOverride', { hardwareConcurrency: Number(args.cores) });
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: !args.warm });
  await cdp.send('Network.setBypassServiceWorker', { bypass: true });
  if (args.net) await cdp.send('Network.emulateNetworkConditions', { offline: false, ...NETS[args.net] });

  const t0 = Date.now();
  await cdp.send('Page.navigate', { url });
  // Load window: the load event, then QUIET_MS without network events (a silent long poll or SSE does not hold it), capped.
  while (Date.now() - t0 < LOAD_MAX_MS) {
    await sleep(100);
    if (loaded && Date.now() - lastNet >= QUIET_MS) break;
  }
  const quietMs = Math.min(lastNet, Date.now()) - t0;
  const page = await cdp.eval(`(() => { const n = performance.getEntriesByType('navigation')[0]; const pb = window.__pb || {};
    return { load: n ? n.loadEventEnd : 0, lcp: pb.lcp || 0, canvas: pb.canvasAt || 0, lt: pb.lt || [],
      fatal: document.querySelector('.fatal')?.textContent || '' }; })()`);
  const reqs = [...net.values()];
  const load = {
    loadMs: page.load, lcpMs: page.lcp, canvasMs: page.canvas, quietMs, timedOut: Date.now() - t0 >= LOAD_MAX_MS,
    jsKB: reqs.filter((r) => r.type === 'Script').reduce((a, r) => a + r.bytes, 0) / 1024,
    totalKB: reqs.reduce((a, r) => a + r.bytes, 0) / 1024, requests: reqs.length,
    longTasks: page.lt.length, longTaskMs: page.lt.reduce((a, [, d]) => a + d, 0),
  };
  let steady = null, cpuProfile = null;
  if (steadyS) {
    const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    if (profile) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
      await cdp.send('Profiler.start');
    }
    const m0 = await metrics();
    const ltStart = await cdp.eval('(window.__pb.frames = [], window.__pb.keys = window.__pb.moves = 0, window.__pb.rec = true, window.__pb.lt.length)');
    const w0 = Date.now();
    if (sc.walk) await walk(cdp, steadyS); else await sleep(steadyS * 1000);
    const r = await cdp.eval(`(() => { const pb = window.__pb; pb.rec = false; return { f: pb.frames, lt: pb.lt.slice(${ltStart}), keys: pb.keys, moves: pb.moves }; })()`);
    const wall = (Date.now() - w0) / 1000;
    const m1 = await metrics();
    if (profile) cpuProfile = (await cdp.send('Profiler.stop')).profile;
    const iv = r.f.slice(1).map((t, i) => t - r.f[i]).sort((a, b) => a - b);
    const q = (p) => (iv.length ? iv[Math.min(iv.length - 1, Math.floor(p * iv.length))] : NaN);
    steady = {
      fps: r.f.length / wall, p50: q(0.5), p95: q(0.95), max: iv.length ? iv[iv.length - 1] : NaN,
      slowPct: iv.length ? (100 * iv.filter((d) => d > 33.4).length) / iv.length : NaN,
      longTasks: r.lt.length, longTaskMs: r.lt.reduce((a, [, d]) => a + d, 0),
      busyPct: (100 * (m1.TaskDuration - m0.TaskDuration)) / wall,
      scriptPct: (100 * (m1.ScriptDuration - m0.ScriptDuration)) / wall,
      layoutPct: (100 * (m1.LayoutDuration + m1.RecalcStyleDuration - m0.LayoutDuration - m0.RecalcStyleDuration)) / wall,
      heapMB: m1.JSHeapUsedSize / 1048576, keyEvents: r.keys, pointerMoves: r.moves,
    };
  }
  ws.off(sessionId);
  await ws.call('Target.closeTarget', { targetId }).catch(() => {});
  return { load, steady, exceptions, firstErr: page.fatal || firstErr, cpuProfile };
}

// From a CPU profile: self time per function (file:line), the pseudo nodes ((program), (idle), (garbage collector))
// apart, and inclusive time per app function (web/ frames anywhere on the stack), which says which app callback
// drives the library time.
const PSEUDO = /^\((program|idle|garbage collector|root)\)$/;
function topSelf(profile, n) {
  const byId = new Map(profile.nodes.map((nd) => [nd.id, nd]));
  const parent = new Map();
  for (const nd of profile.nodes) for (const c of nd.children || []) parent.set(c, nd.id);
  const keyOf = (cf) => {
    if (!cf.url) return cf.functionName ? (PSEUDO.test(cf.functionName) ? cf.functionName : `${cf.functionName} (native)`) : '(native)';
    const file = cf.url.replace(BASE, 'web/').replace(origin, '').replace(/^https:\/\/cdn\.jsdelivr\.net\/npm\//, 'cdn:');
    return `${cf.functionName || '(anonymous)'}  ${file}:${cf.lineNumber + 1}`;
  };
  const self = new Map(), incl = new Map();
  const { samples, timeDeltas } = profile;
  let total = 0;
  for (let i = 0; i < samples.length; i++) {
    const dt = (timeDeltas[i + 1] ?? 0) / 1000;
    total += dt;
    const k = keyOf(byId.get(samples[i]).callFrame);
    self.set(k, (self.get(k) || 0) + dt);
    const seen = new Set();
    for (let id = samples[i]; id != null; id = parent.get(id)) {
      const cf = byId.get(id).callFrame;
      if (cf.url.startsWith(BASE)) seen.add(keyOf(cf));
    }
    for (const a of seen) incl.set(a, (incl.get(a) || 0) + dt);
  }
  const busy = total - (self.get('(idle)') || 0);
  const rows = [...self].sort((a, b) => b[1] - a[1]);
  return {
    totalMs: total, busyMs: busy, pseudo: rows.filter(([k]) => PSEUDO.test(k)),
    fns: rows.filter(([k]) => !PSEUDO.test(k)).slice(0, n), app: [...incl].sort((a, b) => b[1] - a[1]).slice(0, n),
  };
}

const median = (xs) => {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const medObj = (objs) => (objs[0] ? Object.fromEntries(Object.keys(objs[0]).map((k) =>
  [k, typeof objs[0][k] === 'boolean' ? objs.some((o) => o[k]) : median(objs.map((o) => o[k]))])) : null);
const f0 = (x) => (Number.isFinite(x) ? Math.round(x).toString() : '-');
const f1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');
function table(head, rows) {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const num = (c) => /^[-+\d.]+\+?$/.test(String(c));
  const line = (r) => `| ${r.map((c, i) => (num(c) ? String(c).padStart(w[i]) : String(c).padEnd(w[i]))).join(' | ')} |`;
  return [line(head), `|${w.map((x) => '-'.repeat(x + 1) + ':').join('|')}|`, ...rows.map(line)].join('\n');
}

const only = args.only ? String(args.only).split(',') : null;
const scenarios = SCENARIOS.filter((s) => !only || only.includes(s.name));
let session = typeof args.session === 'string' ? args.session : null;
if (!session && args['make-session'] && scenarios.some((s) => s.session)) session = await makeSession();
const { ws, close } = await launch();
const out = { cpu: CPU, runs: RUNS, net: args.net || 'none', base: BASE, session, date: new Date().toISOString(), scenarios: {} };
try {
  const ver = await ws.call('Browser.getVersion');
  out.browser = ver.product;
  for (const sc of scenarios) {
    const url = urlFor(sc, session);
    const steadyS = sc.steady ? (STEADY_S ?? sc.steady) : 0;
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      const r = await runOnce(ws, sc, url, { steadyS });
      process.stderr.write(`${sc.name} run ${i + 1}/${RUNS}: load ${f0(r.load.loadMs)} ms, quiet ${f0(r.load.quietMs)} ms`
        + `${r.steady ? `, p95 ${f1(r.steady.p95)} ms, busy ${f0(r.steady.busyPct)}%` : ''}${r.exceptions ? `, ${r.exceptions} exceptions (${r.firstErr})` : ''}\n`);
      runs.push(r);
    }
    const res = {
      url, load: medObj(runs.map((r) => r.load)), steady: medObj(runs.filter((r) => r.steady).map((r) => r.steady)),
      exceptions: Math.max(...runs.map((r) => r.exceptions)), error: runs.find((r) => r.firstErr)?.firstErr || '',
    };
    if (PROFILE_TOP && sc.profile && steadyS) {
      const r = await runOnce(ws, sc, url, { steadyS, profile: true });
      res.profile = topSelf(r.cpuProfile, PROFILE_TOP);
      if (args['cpuprofile-dir']) {
        mkdirSync(args['cpuprofile-dir'], { recursive: true });
        writeFileSync(join(args['cpuprofile-dir'], `${sc.name}.cpuprofile`), JSON.stringify(r.cpuProfile));
      }
    }
    out.scenarios[sc.name] = res;
  }
} finally { await close(); }

if (args.json) console.log(JSON.stringify(out, null, 2));
else {
  const S = Object.entries(out.scenarios);
  console.log(`${out.browser}, CPU ${CPU}x, net ${out.net}, 412x915 @2.625, ${args.warm ? 'warm' : 'cold'} cache, median of ${RUNS}\n`);
  console.log(table(['load', 'load ms', 'LCP ms', 'canvas ms', 'quiet ms', 'JS KB', 'total KB', 'req', 'LT n', 'LT ms', 'exc'],
    S.map(([n, r]) => [n, f0(r.load.loadMs), f0(r.load.lcpMs), f0(r.load.canvasMs), f0(r.load.quietMs) + (r.load.timedOut ? '+' : ''),
      f0(r.load.jsKB), f0(r.load.totalKB), f0(r.load.requests), f0(r.load.longTasks), f0(r.load.longTaskMs), r.exceptions])));
  const st = S.filter(([, r]) => r.steady);
  if (st.length) {
    console.log('\n' + table(['steady', 'fps', 'p50 ms', 'p95 ms', 'max ms', '>33ms %', 'LT n', 'LT ms', 'busy %', 'script %', 'layout %', 'heap MB'],
      st.map(([n, r]) => [n, f1(r.steady.fps), f1(r.steady.p50), f1(r.steady.p95), f0(r.steady.max), f1(r.steady.slowPct),
        f0(r.steady.longTasks), f0(r.steady.longTaskMs), f0(r.steady.busyPct), f0(r.steady.scriptPct), f0(r.steady.layoutPct), f0(r.steady.heapMB)])));
  }
  for (const [n, r] of S.filter(([, x]) => x.error)) console.log(`\n${n}: ${r.error}`);
  for (const [n, r] of S.filter(([, x]) => x.profile)) {
    const p = r.profile;
    console.log(`\n${n}: top ${PROFILE_TOP} self time over the steady window (busy ${f0(p.busyMs)} of ${f0(p.totalMs)} ms; `
      + `${p.pseudo.map(([k, ms]) => `${k} ${f0(ms)}`).join(', ')})`);
    console.log(table(['self ms', '%busy', 'function  file:line'], p.fns.map(([k, ms]) => [f0(ms), f1((100 * ms) / p.busyMs), k])));
    console.log(`
${n}: top ${PROFILE_TOP} app functions by inclusive time (self + everything they call)`);
    console.log(table(['incl ms', '%busy', 'function  file:line'], p.app.map(([k, ms]) => [f0(ms), f1((100 * ms) / p.busyMs), k])));
  }
}
