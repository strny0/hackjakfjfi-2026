// Frame-time profiler for the AR loop: no allocations per frame, a summary every windowMs for the recorder.

//   perf.begin(t)        at the top of the animation callback (t = rAF / XR frame time)
//   perf.lap('section')  after each stage: adds the ms since the previous lap (or begin) to that section
//   perf.end()           after the last stage
// summary() -> {n, fps, intMs: {p50, p95}, cpuMs: {p50, p95, max}, longPct, droppedPct, sec: {name: {mean, p95}}}
// cpuMs is the main-thread time inside the callback; intMs the frame interval (GPU / compositor stalls show here).
// droppedPct: intervals > 1.5x the median interval. longPct: callbacks over the 60 Hz budget (16.7 ms).

const CAP = 2048;

function pct(arr, n, q) {
  if (!n) return 0;
  const s = Array.from(arr.subarray(0, n)).sort((a, b) => a - b);
  return s[Math.min(n - 1, Math.floor(q * n))];
}
const r1 = (v) => Math.round(v * 10) / 10;

export function createFramePerf({ windowMs = 15000, now = () => performance.now(), onSummary = null } = {}) {
  const cpu = new Float32Array(CAP), intv = new Float32Array(CAP);
  const sec = new Map(); // name -> {buf: Float32Array, n, sum, cur}
  let n = 0, lastT = null, start = 0, lap = 0, winStart = null, frames = 0;

  const section = (name) => {
    let s = sec.get(name);
    if (!s) { s = { buf: new Float32Array(CAP), n: 0, sum: 0, cur: 0 }; sec.set(name, s); }
    return s;
  };

  const api = {
    enabled: true,
    onSummary, // (summary) => void, every windowMs; settable later
    begin(t) {
      if (!api.enabled) return;
      start = lap = now();
      if (winStart == null) winStart = start;
      if (lastT != null && n < CAP) intv[n] = t - lastT;
      lastT = t;
    },
    lap(name) {
      if (!api.enabled || !start) return;
      const x = now();
      section(name).cur += x - lap;
      lap = x;
    },
    end() {
      if (!api.enabled || !start) return;
      const x = now();
      if (n < CAP) {
        cpu[n] = x - start;
        for (const s of sec.values()) { if (s.n < CAP) { s.buf[s.n++] = s.cur; s.sum += s.cur; } s.cur = 0; }
        n++;
      }
      frames++;
      start = 0;
      if (api.onSummary && x - winStart >= windowMs) { const sm = api.summary(x); api.reset(x); api.onSummary(sm); }
    },
    summary(x = now()) {
      const ni = Math.max(0, n - 1); // the first frame of a window has no interval inside it
      const ints = intv.subarray(1, n);
      const med = pct(ints, ni, 0.5);
      let dropped = 0, long = 0;
      for (let i = 0; i < ni; i++) if (ints[i] > 1.5 * med) dropped++;
      for (let i = 0; i < n; i++) if (cpu[i] > 16.7) long++;
      const out = {
        n, secs: r1((x - (winStart ?? x)) / 1000), fps: winStart != null && x > winStart ? r1((frames * 1000) / (x - winStart)) : 0,
        intMs: { p50: r1(med), p95: r1(pct(ints, ni, 0.95)) },
        cpuMs: { p50: r1(pct(cpu, n, 0.5)), p95: r1(pct(cpu, n, 0.95)), max: r1(pct(cpu, n, 1)) },
        longPct: n ? Math.round((100 * long) / n) : 0, droppedPct: ni ? Math.round((100 * dropped) / ni) : 0, sec: {},
      };
      for (const [name, s] of sec) if (s.n) out.sec[name] = { mean: r1(s.sum / s.n), p95: r1(pct(s.buf, s.n, 0.95)) };
      return out;
    },
    reset(x = now()) {
      n = 0; frames = 0; winStart = x;
      for (const s of sec.values()) { s.n = 0; s.sum = 0; s.cur = 0; }
      // keep lastT: the next interval is still a real frame interval
      intv[0] = 0;
    },
  };
  return api;
}
