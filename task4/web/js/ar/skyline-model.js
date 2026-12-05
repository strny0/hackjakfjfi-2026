// Model skyline from the 3D tiles: a hidden, square Cesium viewer (cesium-scene.js createViewer, minimal mode) at
// the estimated eye position renders 8 headings x 45° with a key-colour background; per column the topmost
// geometry pixel gives (azimuth, elevation) -> skyline-core profile. The viewer is never rendered per frame; it is
// kept for 3 minutes after a run (a recompute after walking reuses its loaded tiles), then destroyed. After 4 of 8
// headings the partial profile is published (onPartial). Full profiles are cached in localStorage (3 m, 24 h),
// except when they come from Google's Map Tiles (a Google key is set): their terms do not allow storing derived data.
// Recomputed after moving > 3 m. A renderer can be injected (tests, ?skylinefake=1).
// Design: docs/plans/2026-12-05-skyline-calibration.md.
import { createViewer } from '../sim/cesium-scene.js';
import { ProfileAcc, coverageDeg, emptyProfile, headingPitchQuat, modelColumns, perspective } from '../core/skyline-core.js';

const SIZE_PX = 240;        // square drawing buffer: 0.25° per pixel at 60° FOV
const FOV_DEG = 60;
const PITCH_DEG = 15;       // covers -15° .. +45° elevation
const HEADINGS = 8;
const KEY = [255, 0, 255];
const HEADING_TIMEOUT_MS = 6000;
const TOTAL_TIMEOUT_MS = 40000;
const GROUND_TIMEOUT_MS = 15000;
const HEADING_ORDER = [0, 4, 2, 6, 1, 5, 3, 7]; // opposite pairs first (inside-the-mesh check after two)
const INSIDE_BLOCKED = 0.8; // share of blocked columns in the first two headings that means the eye is inside
const RECOMPUTE_M = 3;
const RECOMPUTE_MIN_MS = 15000;
const KEEP_MS = 180000;     // hidden viewer kept this long after a run
const PARTIAL_AFTER = 4;    // headings rendered before the partial profile is published (4 x 60° = 240°)
const PARTIAL_MIN_DEG = 120;
const CACHE_KEY = 'hotspots.skyline.cache.v1';
const CACHE_M = 3, CACHE_TTL_MS = 24 * 3600e3, CACHE_N = 20;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); // not rAF: window rAF is paused in immersive XR

/** Ground samples under the eye: centre + 4 points 3 m away (ellipsoid heights, metres). */
async function groundUnder(Cs, viewer, lat, lon) {
  const dLat = 3 / 111320, dLon = 3 / (111320 * Math.cos((lat * Math.PI) / 180));
  const pts = [[0, 0], [dLat, 0], [-dLat, 0], [0, dLon], [0, -dLon]].map(([a, b]) => Cs.Cartographic.fromDegrees(lon + b, lat + a));
  if (viewer.hsInfo?.mode === 'google') {
    if (!viewer.scene.sampleHeightSupported) return [];
    const r = await viewer.scene.sampleHeightMostDetailed(pts, [], 0.2);
    return r.map((c) => c?.height).filter(Number.isFinite);
  }
  const r = await Cs.sampleTerrainMostDetailed(viewer.terrainProvider, pts);
  const hs = r.map((c) => c?.height).filter(Number.isFinite);
  return hs.length ? hs : [0];
}

/**
 * Ground heights to try, in order: the median sample, then higher samples (each > 1 m above the previous), at most 3.
 * The mesh is rough under trees, slopes and pits (field site: 256.9 .. 274.1 m within 3 m): the lowest sample can
 * put the eye under the surface, where every column is blocked; the median ignores one stray low and high sample,
 * and a higher candidate is tried when the eye turns out to be inside the mesh.
 */
export function groundCandidates(hs) {
  const s = hs.filter(Number.isFinite).sort((x, y) => x - y);
  if (!s.length) return [];
  const out = [s[(s.length - 1) >> 1]];
  for (const h of s) if (h > out.at(-1) + 1 && out.length < 3) out.push(h);
  return out;
}

const tilesLoaded = (scene) => {
  if (scene.globe.show && !scene.globe.tilesLoaded) return false;
  for (let i = 0; i < scene.primitives.length; i++) {
    const p = scene.primitives.get(i);
    if (p && 'tilesLoaded' in p && p.show !== false && !p.tilesLoaded) return false;
  }
  return true;
};

// One hidden viewer, kept between runs for KEEP_MS (its tiles and the Google tiles session are reused).
let kept = null; // {viewer, box, key, timer}
export function dropSkylineViewer() {
  if (!kept) return;
  clearTimeout(kept.timer);
  try { kept.viewer.destroy(); } catch { /* already gone */ }
  kept.box.remove();
  kept = null;
}
async function acquireViewer(Cs, googleKey, ionToken) {
  const key = `${googleKey || ''}|${ionToken || ''}`;
  const st = kept?.viewer.hsInfo?.stats;
  if (kept && kept.key === key && !kept.viewer.isDestroyed?.() && !(st && st.ctxLost > st.ctxRestored)) {
    const k = kept; clearTimeout(k.timer); kept = null;
    return k;
  }
  dropSkylineViewer();
  const box = document.createElement('div');
  box.className = 'skyline-render';
  box.style.cssText = `position:fixed;left:-${SIZE_PX * 4}px;top:0;width:${SIZE_PX}px;height:${SIZE_PX}px;opacity:0;pointer-events:none;`;
  document.body.append(box);
  try {
    const viewer = await createViewer(box, { googleKey, ionToken, minimal: true });
    viewer.useDefaultRenderLoop = false;
    viewer.resolutionScale = 1 / (globalThis.devicePixelRatio || 1);
    const sc = viewer.scene;
    sc.requestRenderMode = false;
    sc.backgroundColor = new Cs.Color(KEY[0] / 255, KEY[1] / 255, KEY[2] / 255, 1);
    if (sc.skyBox) sc.skyBox.show = false;
    if (sc.sun) sc.sun.show = false;
    if (sc.moon) sc.moon.show = false;
    sc.skyAtmosphere.show = false;
    sc.fog.enabled = false;
    sc.globe.showGroundAtmosphere = false;
    sc.highDynamicRange = false;
    if (sc.postProcessStages?.fxaa) sc.postProcessStages.fxaa.enabled = false;
    if (viewer.hsInfo.tileset) viewer.hsInfo.tileset.maximumScreenSpaceError = 8;
    viewer.resize();
    viewer.camera.frustum.fov = (FOV_DEG * Math.PI) / 180;
    return { viewer, box, key };
  } catch (e) { box.remove(); throw e; }
}
function releaseViewer(k, keep) {
  if (!k) return;
  if (!keep || k.viewer.isDestroyed?.()) { try { k.viewer.destroy(); } catch { /* gone */ } k.box.remove(); return; }
  dropSkylineViewer();
  kept = k;
  k.timer = setTimeout(dropSkylineViewer, KEEP_MS);
}

// localStorage profile cache: [{lat, lon, eye, t, p: elevations (0.1°, null = no data)}].
const distM = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180));
function cacheRead() {
  try { const v = JSON.parse(globalThis.localStorage?.getItem(CACHE_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function cacheGet(pos, eye, now = Date.now()) {
  let best = null, bd = Infinity;
  for (const c of cacheRead()) {
    if (c.eye !== eye || now - c.t > CACHE_TTL_MS || !Array.isArray(c.p)) continue;
    const d = distM(c, pos);
    if (d <= CACHE_M && d < bd) { bd = d; best = c; }
  }
  if (!best) return null;
  const P = Float32Array.from(best.p, (v) => (v == null ? NaN : v / 10));
  P.stats = { cached: true, ageS: Math.round((now - best.t) / 1000), distM: Math.round(bd * 10) / 10 };
  return P;
}
export function cachePut(pos, eye, profile, now = Date.now()) {
  try {
    const keep = cacheRead().filter((c) => now - c.t <= CACHE_TTL_MS && !(c.eye === eye && distM(c, pos) <= 1));
    keep.push({ lat: Math.round(pos.lat * 1e7) / 1e7, lon: Math.round(pos.lon * 1e7) / 1e7, eye, t: now,
      p: Array.from(profile, (v) => (Number.isFinite(v) ? Math.round(v * 10) : null)) });
    globalThis.localStorage?.setItem(CACHE_KEY, JSON.stringify(keep.slice(-CACHE_N)));
  } catch { /* quota / private mode */ }
}

/**
 * Renders the model profile at {lat, lon} with Cesium. onProgress(0..1, text). Throws when there is no 3D model.
 * @returns {Promise<Float32Array>} profile (ENU azimuth bins, elevation deg from the eye)
 */
export async function cesiumSkyline({ lat, lon }, { googleKey = null, ionToken = null, eyeHeightM = 1.6, onProgress = () => {}, onPartial = null, isCancelled = () => false } = {}) {
  const Cs = globalThis.Cesium;
  if (!Cs) throw new Error('Cesium not loaded');
  if (!googleKey && !ionToken) throw new Error('no 3D tiles (no Google key)');
  let k = null, failed = false;
  try {
    onProgress(0, kept ? 'reusing 3D tiles' : 'loading 3D tiles');
    k = await acquireViewer(Cs, googleKey, ionToken);
    const viewer = k.viewer;
    if (viewer.hsInfo.mode === 'open') throw new Error('no 3D tiles (Google tiles unavailable)');
    const sc = viewer.scene;

    // sampleHeightMostDetailed only advances inside scene.render(), and nothing renders this viewer: the
    // default render loop is off and window rAF is paused in immersive WebXR anyway. Pump renders meanwhile.
    onProgress(0, 'sampling the ground height');
    let pumping = true;
    const pump = () => { if (!pumping) return; try { sc.render(); } catch { /* next tick */ } setTimeout(pump, 60); };
    pump();
    let hs;
    try {
      hs = await Promise.race([
        groundUnder(Cs, viewer, lat, lon),
        new Promise((_, rej) => setTimeout(() => rej(new Error('ground height timed out')), GROUND_TIMEOUT_MS)),
        new Promise((_, rej) => { const c = () => { if (!pumping) return; if (isCancelled()) rej(new Error('cancelled')); else setTimeout(c, 200); }; c(); }),
      ]);
    } finally { pumping = false; }
    const cands = groundCandidates(hs);
    if (!cands.length) throw new Error('no ground height under the position');
    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    const samples = hs.map((h) => Math.round(h * 10) / 10);
    for (let ci = 0; ci < cands.length; ci++) {
      const profile = await renderAt(cands[ci], ci === cands.length - 1, ci);
      if (profile) { profile.stats.samples = samples; return profile; }
    }
    throw new Error('no ground height under the position');

    // One pass at ground g. Opposite headings first: when both are almost fully blocked the eye is inside the
    // mesh (under a roof, in a tree crown or below a slope), and unless this is the last candidate the pass stops
    // (null) so a higher ground is tried.
    async function renderAt(g, last, attempt) {
      onProgress(0, attempt ? 'loading 3D tiles (eye raised)' : 'loading 3D tiles');
      const dest = Cs.Cartesian3.fromDegrees(lon, lat, g + eyeHeightM);
      const t0 = performance.now();
      const acc = new ProfileAcc(8);
      const stats = { sky: 0, blocked: 0, found: 0, timedOut: 0, ground: g, attempt, mode: viewer.hsInfo.mode };
      for (let i = 0; i < HEADINGS; i++) {
        const k = HEADING_ORDER[i];
        const hd = (k * 360) / HEADINGS;
        viewer.camera.setView({ destination: dest, orientation: { heading: Cs.Math.toRadians(hd), pitch: Cs.Math.toRadians(PITCH_DEG), roll: 0 } });
        const tk = performance.now();
        let stable = 0;
        while (stable < 2 && performance.now() - tk < HEADING_TIMEOUT_MS && performance.now() - t0 < TOTAL_TIMEOUT_MS) {
          if (isCancelled()) throw new Error('cancelled');
          sc.render();
          stable = tilesLoaded(sc) ? stable + 1 : 0;
          onProgress((i + Math.min(0.9, (performance.now() - tk) / HEADING_TIMEOUT_MS)) / HEADINGS, `loading 3D tiles ${i + 1}/${HEADINGS}`);
          await sleep(60);
        }
        if (viewer.hsInfo.mode === 'open') throw new Error('no 3D tiles (Google tiles failed)');
        if (stable < 2) stats.timedOut++;
        // Read the drawing buffer in the same task as the render (no preserveDrawingBuffer needed).
        sc.render();
        const w = viewer.canvas.width, h = viewer.canvas.height;
        cv.width = w; cv.height = h;
        ctx.drawImage(viewer.canvas, 0, 0);
        const px = ctx.getImageData(0, 0, w, h).data;
        acc.addAll(modelColumns(px, w, h, perspective(FOV_DEG, w / h), headingPitchQuat(hd, PITCH_DEG), KEY, 60, stats));
        onProgress((i + 1) / HEADINGS, `rendered ${i + 1}/${HEADINGS}`);
        if (i === 1 && !last && stats.blocked > INSIDE_BLOCKED * (stats.sky + stats.blocked + stats.found)) return null;
        if (onPartial && i + 1 >= PARTIAL_AFTER && i + 1 < HEADINGS) {
          const part = acc.profile();
          part.stats = { ...stats, partial: i + 1 };
          try { onPartial(part); } catch { /* listener */ }
        }
      }
      const profile = acc.profile();
      profile.stats = stats;
      return profile;
    }
  } catch (e) {
    failed = true;
    throw e;
  } finally {
    // Kept only after a good run (a failed run may have a lost context or a broken tiles session) and not after
    // a cancel (dispose: the AR session ended).
    const st = k?.viewer.hsInfo?.stats;
    releaseViewer(k, !!k && !failed && !isCancelled() && k.viewer.hsInfo?.mode !== 'open' && !(st && st.ctxLost > st.ctxRestored));
  }
}

/**
 * Model skyline manager. update(pos) with the current {lat, lon, e, n}: (re)computes when there is no profile yet or
 * the position moved > 3 m (at most every 15 s, never while frozen). state: {status: 'idle'|'loading'|'ready'|
 * 'failed', progress, text, profile, at, error}. onChange(state) on every change.
 * render(pos, {onProgress, isCancelled}) -> Promise<profile> replaces the Cesium renderer (tests, fakes).
 * cache: the localStorage profile cache; off by default with a Google key (Map Tiles terms: no stored copies).
 */
export function createSkylineModel({ googleKey = null, ionToken = null, eyeHeightM = 1.6, render = null, cache = !render && !googleKey, onChange = () => {} } = {}) {
  // Profiles cached by an older build may come from Google tiles: drop them.
  if (googleKey && !cache) { try { globalThis.localStorage?.removeItem(CACHE_KEY); } catch { /* storage off */ } }
  const state = { status: 'idle', progress: 0, text: '', profile: null, at: null, error: null, coverageDeg: 0, partial: false, cached: false };
  let runId = 0, lastStart = -Infinity, frozen = false, disposed = false, lastFailedAt = null;
  const set = (patch) => { Object.assign(state, patch); onChange(state); };
  const renderFn = render ?? ((pos, o) => cesiumSkyline(pos, { googleKey, ionToken, eyeHeightM, ...o }));

  async function run(pos) {
    const id = ++runId;
    lastStart = performance.now();
    const hit = cache ? cacheGet(pos, eyeHeightM) : null;
    if (hit && coverageDeg(hit) >= 90) {
      set({ status: 'ready', progress: 1, text: '', profile: hit, at: { e: pos.e, n: pos.n }, coverageDeg: coverageDeg(hit), error: null, pending: false, partial: false, cached: true });
      return;
    }
    set({ status: state.profile ? 'ready' : 'loading', progress: 0, text: 'loading 3D tiles', error: null, pending: true });
    try {
      const profile = await renderFn(pos, {
        onProgress: (p, text) => { if (id === runId && !disposed) set({ progress: p, text }); },
        // A partial profile (4 of 8 headings) is shown and matched against until the full one is done, unless a
        // full profile from an earlier run is there.
        onPartial: (part) => {
          if (id !== runId || disposed || (state.profile && !state.partial)) return;
          const cov = coverageDeg(part);
          if (cov >= PARTIAL_MIN_DEG) set({ status: 'ready', profile: part, at: { e: pos.e, n: pos.n }, coverageDeg: cov, partial: true, cached: false });
        },
        isCancelled: () => id !== runId || disposed,
      });
      if (id !== runId || disposed) return;
      const cov = coverageDeg(profile);
      if (cov < 90) {
        // Why: 'sky' columns = no geometry at all (tiles not loaded), 'blocked' = geometry up to the frame top
        // (eye inside the mesh or under a canopy), timedOut = headings rendered before their tiles settled.
        const st = profile.stats, n = st ? st.sky + st.blocked + st.found : 0;
        const why = n ? `; empty ${Math.round((100 * st.sky) / n)}%, blocked ${Math.round((100 * st.blocked) / n)}%, tiles unsettled ${st.timedOut}/${HEADINGS}` : '';
        console.warn('skyline model sparse', st);
        throw new Error(`3D model too sparse here (${Math.round(cov)}° of skyline${why})`);
      }
      set({ status: 'ready', progress: 1, text: '', profile, at: { e: pos.e, n: pos.n }, coverageDeg: cov, pending: false, partial: false, cached: false });
      if (cache) cachePut(pos, eyeHeightM, profile);
    } catch (e) {
      if (id !== runId || disposed) return;
      lastFailedAt = { e: pos.e, n: pos.n };
      // A partial profile stays usable; the full run is retried slowly (update) instead of never.
      set({ status: state.profile ? 'ready' : 'failed', error: e?.message || String(e), text: '', pending: false });
    }
  }

  return {
    state,
    update(pos) {
      if (disposed || frozen || !pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) return;
      if (state.pending) return;
      if (state.partial && performance.now() - lastStart > 60000) { run(pos); return; } // the full run failed: retry
      const ref = state.at ?? lastFailedAt;
      const moved = ref ? Math.hypot(pos.e - ref.e, pos.n - ref.n) : Infinity;
      if (moved <= RECOMPUTE_M) return;
      if (ref && performance.now() - lastStart < RECOMPUTE_MIN_MS) return;
      if (!state.at && lastFailedAt && performance.now() - lastStart < 60000) return; // failed: retry slowly
      run(pos);
    },
    /** Keep the current profile (during an alignment). */
    freeze(on) { frozen = !!on; },
    /** Force a recompute at pos. */
    recompute(pos) { if (!disposed && pos) run(pos); },
    dispose() { disposed = true; runId++; dropSkylineViewer(); },
  };
}

/** Deterministic city-like profile (blocks 3-15° wide, 2-25° high) for ?skylinefake=1 and tests. */
export function fakeProfile(seed = 1) {
  let s = seed >>> 0;
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const P = emptyProfile();
  let i = 0;
  while (i < P.length) {
    const w = Math.round((3 + 12 * r()) / 0.5), h = 2 + 23 * r();
    for (let k = 0; k < w && i < P.length; k++, i++) P[i] = h;
  }
  return P;
}
