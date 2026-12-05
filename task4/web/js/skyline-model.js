// Model skyline from the 3D tiles: a hidden, square Cesium viewer (cesium-scene.js createViewer, minimal mode) at
// the estimated eye position renders 8 headings x 45° with a key-colour background; per column the topmost
// geometry pixel gives (azimuth, elevation) -> skyline-core profile. The viewer is destroyed after each run (no
// per-frame cost). Recomputed after moving > 3 m. A renderer can be injected (tests, ?skylinefake=1).
// Design: docs/plans/2026-12-05-skyline-calibration.md.
import { createViewer } from './cesium-scene.js';
import { ProfileAcc, coverageDeg, emptyProfile, headingPitchQuat, modelColumns, perspective } from './skyline-core.js';

const SIZE_PX = 240;        // square drawing buffer: 0.25° per pixel at 60° FOV
const FOV_DEG = 60;
const PITCH_DEG = 15;       // covers -15° .. +45° elevation
const HEADINGS = 8;
const KEY = [255, 0, 255];
const HEADING_TIMEOUT_MS = 6000;
const TOTAL_TIMEOUT_MS = 40000;
const GROUND_TIMEOUT_MS = 15000;
const RECOMPUTE_M = 3;
const RECOMPUTE_MIN_MS = 15000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); // not rAF: window rAF is paused in immersive XR

/** Lowest ground under the eye: centre + 4 samples 3 m away (a roof or tree crown under a bad fix must not lift the eye). */
async function groundUnder(Cs, viewer, lat, lon) {
  const dLat = 3 / 111320, dLon = 3 / (111320 * Math.cos((lat * Math.PI) / 180));
  const pts = [[0, 0], [dLat, 0], [-dLat, 0], [0, dLon], [0, -dLon]].map(([a, b]) => Cs.Cartographic.fromDegrees(lon + b, lat + a));
  if (viewer.hsInfo?.mode === 'google') {
    if (!viewer.scene.sampleHeightSupported) return null;
    const r = await viewer.scene.sampleHeightMostDetailed(pts, [], 0.2);
    const hs = r.map((c) => c?.height).filter(Number.isFinite);
    return hs.length ? Math.min(...hs) : null;
  }
  const r = await Cs.sampleTerrainMostDetailed(viewer.terrainProvider, pts);
  const hs = r.map((c) => c?.height).filter(Number.isFinite);
  return hs.length ? Math.min(...hs) : 0;
}

const tilesLoaded = (scene) => {
  if (scene.globe.show && !scene.globe.tilesLoaded) return false;
  for (let i = 0; i < scene.primitives.length; i++) {
    const p = scene.primitives.get(i);
    if (p && 'tilesLoaded' in p && p.show !== false && !p.tilesLoaded) return false;
  }
  return true;
};

/**
 * Renders the model profile at {lat, lon} with Cesium. onProgress(0..1, text). Throws when there is no 3D model.
 * @returns {Promise<Float32Array>} profile (ENU azimuth bins, elevation deg from the eye)
 */
export async function cesiumSkyline({ lat, lon }, { googleKey = null, ionToken = null, eyeHeightM = 1.6, onProgress = () => {}, isCancelled = () => false } = {}) {
  const Cs = globalThis.Cesium;
  if (!Cs) throw new Error('Cesium not loaded');
  if (!googleKey && !ionToken) throw new Error('no 3D tiles (no Google key)');
  const box = document.createElement('div');
  box.className = 'skyline-render';
  box.style.cssText = `position:fixed;left:-${SIZE_PX * 4}px;top:0;width:${SIZE_PX}px;height:${SIZE_PX}px;opacity:0;pointer-events:none;`;
  document.body.append(box);
  let viewer = null;
  try {
    onProgress(0, 'loading 3D tiles');
    viewer = await createViewer(box, { googleKey, ionToken, minimal: true });
    if (viewer.hsInfo.mode === 'open') throw new Error('no 3D tiles (Google tiles unavailable)');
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

    // sampleHeightMostDetailed only advances inside scene.render(), and nothing renders this viewer: the
    // default render loop is off and window rAF is paused in immersive WebXR anyway. Pump renders meanwhile.
    onProgress(0, 'sampling the ground height');
    let pumping = true;
    const pump = () => { if (!pumping) return; try { sc.render(); } catch { /* next tick */ } setTimeout(pump, 60); };
    pump();
    let g;
    try {
      g = await Promise.race([
        groundUnder(Cs, viewer, lat, lon),
        new Promise((_, rej) => setTimeout(() => rej(new Error('ground height timed out')), GROUND_TIMEOUT_MS)),
        new Promise((_, rej) => { const c = () => { if (!pumping) return; if (isCancelled()) rej(new Error('cancelled')); else setTimeout(c, 200); }; c(); }),
      ]);
    } finally { pumping = false; }
    if (g == null) throw new Error('no ground height under the position');
    onProgress(0, 'loading 3D tiles');
    const dest = Cs.Cartesian3.fromDegrees(lon, lat, g + eyeHeightM);
    const t0 = performance.now();
    const acc = new ProfileAcc(8);
    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    for (let k = 0; k < HEADINGS; k++) {
      const hd = (k * 360) / HEADINGS;
      viewer.camera.setView({ destination: dest, orientation: { heading: Cs.Math.toRadians(hd), pitch: Cs.Math.toRadians(PITCH_DEG), roll: 0 } });
      const tk = performance.now();
      let stable = 0;
      while (stable < 2 && performance.now() - tk < HEADING_TIMEOUT_MS && performance.now() - t0 < TOTAL_TIMEOUT_MS) {
        if (isCancelled()) throw new Error('cancelled');
        sc.render();
        stable = tilesLoaded(sc) ? stable + 1 : 0;
        onProgress((k + Math.min(0.9, (performance.now() - tk) / HEADING_TIMEOUT_MS)) / HEADINGS, `loading 3D tiles ${k + 1}/${HEADINGS}`);
        await sleep(60);
      }
      if (viewer.hsInfo.mode === 'open') throw new Error('no 3D tiles (Google tiles failed)');
      // Read the drawing buffer in the same task as the render (no preserveDrawingBuffer needed).
      sc.render();
      const w = viewer.canvas.width, h = viewer.canvas.height;
      cv.width = w; cv.height = h;
      ctx.drawImage(viewer.canvas, 0, 0);
      const px = ctx.getImageData(0, 0, w, h).data;
      acc.addAll(modelColumns(px, w, h, perspective(FOV_DEG, w / h), headingPitchQuat(hd, PITCH_DEG), KEY));
      onProgress((k + 1) / HEADINGS, `rendered ${k + 1}/${HEADINGS}`);
    }
    return acc.profile();
  } finally {
    try { viewer?.destroy(); } catch { /* already gone */ }
    box.remove();
  }
}

/**
 * Model skyline manager. update(pos) with the current {lat, lon, e, n}: (re)computes when there is no profile yet or
 * the position moved > 3 m (at most every 15 s, never while frozen). state: {status: 'idle'|'loading'|'ready'|
 * 'failed', progress, text, profile, at, error}. onChange(state) on every change.
 * render(pos, {onProgress, isCancelled}) -> Promise<profile> replaces the Cesium renderer (tests, fakes).
 */
export function createSkylineModel({ googleKey = null, ionToken = null, eyeHeightM = 1.6, render = null, onChange = () => {} } = {}) {
  const state = { status: 'idle', progress: 0, text: '', profile: null, at: null, error: null, coverageDeg: 0 };
  let runId = 0, lastStart = -Infinity, frozen = false, disposed = false, lastFailedAt = null;
  const set = (patch) => { Object.assign(state, patch); onChange(state); };
  const renderFn = render ?? ((pos, o) => cesiumSkyline(pos, { googleKey, ionToken, eyeHeightM, ...o }));

  async function run(pos) {
    const id = ++runId;
    lastStart = performance.now();
    set({ status: state.profile ? 'ready' : 'loading', progress: 0, text: 'loading 3D tiles', error: null, pending: true });
    try {
      const profile = await renderFn(pos, {
        onProgress: (p, text) => { if (id === runId && !disposed) set({ progress: p, text }); },
        isCancelled: () => id !== runId || disposed,
      });
      if (id !== runId || disposed) return;
      const cov = coverageDeg(profile);
      if (cov < 90) throw new Error(`3D model too sparse here (${Math.round(cov)}° of skyline)`);
      set({ status: 'ready', progress: 1, text: '', profile, at: { e: pos.e, n: pos.n }, coverageDeg: cov, pending: false });
    } catch (e) {
      if (id !== runId || disposed) return;
      lastFailedAt = { e: pos.e, n: pos.n };
      set({ status: state.profile ? 'ready' : 'failed', error: e?.message || String(e), text: '', pending: false });
    }
  }

  return {
    state,
    update(pos) {
      if (disposed || frozen || !pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) return;
      if (state.pending) return;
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
    dispose() { disposed = true; runId++; },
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
