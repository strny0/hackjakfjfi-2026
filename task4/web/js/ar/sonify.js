// Optional "Geiger click" sound. The clicks are SYNTHESISED from the dose rate the survey MAP gives at the user's
// position: they are not a detector reading. The toggle labels say so (SOUND_LABEL / SOUND_HINT).
// clickRate / nextIntervals are pure (node-tested); createMapClicks is the Web Audio player.

export const SOUND_LABEL = 'Map clicks';
export const SOUND_HINT = 'from the survey map, not a detector';
const SOUND_KEY = 'hotspots.sound.v1';
export const MAX_CLICKS_PER_S = 120;
const BACKGROUND_USV_H = 0.16; // ~1 click/s, like a GM tube at natural background
const LOOKAHEAD_S = 0.1, TIMER_MS = 25;

export const loadSoundPref = () => { try { return globalThis.localStorage?.getItem(SOUND_KEY) === '1'; } catch { return false; } };
export const saveSoundPref = (on) => { try { globalThis.localStorage?.setItem(SOUND_KEY, on ? '1' : '0'); } catch { /* storage off */ } };

/** Clicks per second for a dose rate (uSv/h): proportional like a GM tube, capped; 0 for null / NaN / <= 0. */
export function clickRate(uSvH) {
  if (uSvH == null || !(uSvH > 0)) return 0;
  return Math.min(MAX_CLICKS_PER_S, (uSvH / BACKGROUND_USV_H) * 1.0);
}

/** Poisson process: exponential inter-arrival times (s) whose running sum stays <= horizonS. rng() in [0, 1). */
export function nextIntervals(rate, horizonS, rng = Math.random) {
  const out = [];
  if (!(rate > 0) || !(horizonS > 0)) return out;
  let t = 0;
  for (;;) {
    const dt = -Math.log(1 - rng()) / rate;
    t += dt;
    if (!(t <= horizonS)) return out; // the overshooting arrival is dropped: memoryless, so the next window restarts cleanly
    out.push(dt);
  }
}

/**
 * Web Audio player. start() must run in a user gesture (autoplay policy); it creates the AudioContext.
 * setDose(uSv_h) sets the click rate; stop() closes everything. Clicks are scheduled ~100 ms ahead on the
 * audio clock by a 25 ms timer, so UI / frame jank does not make them stutter.
 */
export function createMapClicks() {
  let ctx = null, buf = null, timer = null, rate = 0, until = 0;
  const resume = () => { if (ctx && !document.hidden && ctx.state === 'suspended') ctx.resume().catch(() => {}); };
  const onVis = () => {
    if (!ctx) return;
    if (document.hidden) ctx.suspend().catch(() => {});
    else resume();
  };
  const tick = () => {
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime, horizon = now + LOOKAHEAD_S;
    let t = Math.max(until, now);
    if (t >= horizon) return;
    for (const dt of nextIntervals(rate, horizon - t)) {
      t += dt;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(t);
    }
    until = horizon;
  };
  return {
    get active() { return !!ctx; },
    start() {
      if (ctx) { resume(); return; }
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      // ~1.5 ms noise burst with fast exponential decay
      const n = Math.max(8, Math.round(ctx.sampleRate * 0.0015));
      buf = ctx.createBuffer(1, n, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp((-6 * i) / n);
      until = 0;
      timer = setInterval(tick, TIMER_MS);
      document.addEventListener('visibilitychange', onVis);
      // A context created without a gesture (preference restored on load) starts suspended: resume on the next tap.
      document.addEventListener('pointerdown', resume, { once: true });
      resume();
    },
    /** Dose rate in uSv/h from the map at the user's position; null = unknown (silent). */
    setDose(uSvH) { rate = clickRate(uSvH); },
    stop() {
      clearInterval(timer);
      timer = null;
      document.removeEventListener('visibilitychange', onVis);
      document.removeEventListener('pointerdown', resume);
      ctx?.close().catch(() => {});
      ctx = buf = null;
      rate = 0;
    },
  };
}
