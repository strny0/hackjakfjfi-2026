// Small 3D minimap (second Cesium viewer), heading-up, tap to enlarge. It runs its own render loop (<= 5 Hz as a
// thumbnail, paused when not visible) and rebuilds itself after a lost WebGL context, which stops Cesium for good.
import { createViewer, addDataLayers, groundHeight } from './cesium-scene.js';
import { HOLD_MS, haptic } from './glass.js';
import { segmentPolylines } from '../core/alara.js';
import { quickTier } from './quick-tier.js';

// The minimap draws at the device pixel ratio (<= 2x) and Cesium scales labels by it: a 14 px glyph drawn 2x is
// smeared. Rasterise the glyphs and outline at the device size and scale them back, so the text stays sharp.
function crispText(weight, px) {
  const r = Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1));
  return { font: `${weight} ${Math.round(px * r)}px system-ui, sans-serif`, outlineWidth: Math.round(3 * r), scale: 1 / r };
}
import { enuToLl } from '../core/geo.js';
import { t } from '../i18n/i18n.js';

const ALT_M = 120;          // camera height above the user
const PITCH_DEG = -65;      // oblique top-down
const ALT_EXPANDED_M = 220;
// Loop rates in ms. A render on a pose change waits at least thumbMs (expandedMs when enlarged) after the previous
// one; between them the loop ticks every idleMs (loadMs while tiles stream) so requested renders and tile loads are
// processed. The low device tier (core/device-tier.js) halves every rate.
const RATES = {
  normal: { thumbMs: 200, expandedMs: 66, idleMs: 250, loadMs: 100 },
  low: { thumbMs: 400, expandedMs: 125, idleMs: 500, loadMs: 200 },
};
const PAUSE_CHECK_MS = 250; // how often hidden / covered is re-checked
const REBUILD_DELAY_MS = 2000, REBUILD_WINDOW_MS = 5 * 60e3, REBUILD_MAX = 3;
const REBUILD_FAILS_MAX = 6; // failed rebuilds per minimap (WebGL unavailable): then give up
const BUFFER_ID = 'offlimits-buffer'; // setVisible id of the GPS-uncertainty line (setZoneBuffer)

function arrowCanvas(color = '#2b8cff') {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 48;
  const g = cv.getContext('2d');
  g.translate(24, 24);
  g.beginPath(); g.moveTo(0, -20); g.lineTo(14, 16); g.lineTo(0, 8); g.lineTo(-14, 16); g.closePath();
  g.fillStyle = color; g.fill();
  g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke();
  return cv;
}

/** Page visible, element laid out and intersecting the viewport. */
function onScreen(el) {
  if (document.hidden || el.hidden || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
}

const abortError = () => new DOMException('minimap disposed', 'AbortError');

/** Resolves when `el` is on screen; rejects with an AbortError when `signal` aborts (observers and timers freed). */
function whenOnScreen(el, signal) {
  if (signal?.aborted) return Promise.reject(abortError());
  if (onScreen(el)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let io = null, poll = 0;
    const stop = () => {
      io?.disconnect(); clearInterval(poll);
      document.removeEventListener('visibilitychange', check); signal?.removeEventListener('abort', abort);
    };
    const check = () => { if (onScreen(el)) { stop(); resolve(); } };
    const abort = () => { stop(); reject(abortError()); };
    if (globalThis.IntersectionObserver) { io = new IntersectionObserver(check); io.observe(el); }
    poll = setInterval(check, 500); // `hidden` toggles, no IntersectionObserver
    document.addEventListener('visibilitychange', check);
    signal?.addEventListener('abort', abort);
  });
}

/** createMinimap(container, results, mapper, {googleKey, ionToken, hotspots, signal, plain, tier}) ->
 *  Promise<{update(pose), setTarget(hotspot|null), expand(bool), setVisible(id, on), viewer, diag(), dispose(),
 *           onRebuilt, pickMode(cb|null, {altM}), zoomPick(factor), setPins([{lat, lon, label, kind}]),
 *           setZoneBuffer(rM, segs)}>
 *  Resolves once the minimap has been on screen and its viewer exists (aborting `signal` first disposes it and
 *  rejects with an AbortError). `viewer` is a getter: it changes when the viewer is rebuilt after a lost WebGL
 *  context (hsInfo.onChange / onContextLost hooks are carried over) and is null while a rebuild runs.
 *  onRebuilt: optional callback set by the caller, called with {ok, why, rebuilds, rebuildFails, gaveUp, err}
 *  after a successful rebuild (ok: true) and once when rebuilding is given up (ok: false, gaveUp: true).
 *  dispose(): stops the loop, observers and listeners and frees the viewer and its WebGL context; idempotent.
 *  pickMode: expanded top-down view frozen around the user; a long press calls cb({lat, lon}) instead of toggling.
 *  plain: no data layers (the indoor test's map at the real GPS spot: only the user arrow).
 *  tier: 'low' | 'normal' (core/device-tier.js); default detected here without the GPU probe. 'low' renders less often. */
export async function createMinimap(container, results, mapper, opts = {}) {
  const Cs = globalThis.Cesium;
  const tier = opts.tier === 'low' || opts.tier === 'normal' ? opts.tier : quickTier();
  const cap = RATES[tier];
  // Debug: ?minimap=ion skips Google 3D tiles (the Cesium ion / open-data fallback the phone gets when Google fails).
  const dbg = new URLSearchParams(globalThis.location?.search || '').get('minimap');
  const life = new AbortController(); // aborted by dispose(): DOM listeners, pending whenOnScreen waits
  let disposed = false;

  let viewer = null, layers = null, user = null, target = null;
  const vis = new Map(); // layer id -> on (re-applied after a rebuild)
  let targetHs = null, pinList = [], pins = [];
  let expanded = false;
  let last = null, shown = null, shownAt = 0;
  let pick = null; // {cb, alt, framed}
  let zoneBuf = { r: 0, segs: null }, bufDs = null; // GPS-uncertainty line (setZoneBuffer) and its data source

  // Ellipsoid height of the ground under the user, from the 3D tiles or the ion terrain (groundHeight). Callers
  // pass groundM = 0, but Prague's ground is ~250 m above the ellipsoid: a camera at 120 m would sit under the
  // mesh or the terrain and show the inside of the globe (Brave: Google tiles fail -> ion terrain).
  // `gen` changes when the data source changes (fallback, rebuild): a sample still in flight is then dropped.
  let groundH = 0, groundAt = null, sampling = false, gen = 0;
  const gnd = () => (Number.isFinite(last?.groundM) ? last.groundM : 0) + groundH;
  function sampleGround(lat, lon) {
    if (sampling) return;
    if (groundAt && Math.abs(lat - groundAt.lat) * 111e3 < 30 && Math.abs(lon - groundAt.lon) * 71e3 < 30) return;
    sampling = true;
    const g = gen;
    groundHeight(viewer, lat, lon).then((h) => {
      if (g !== gen || !viewer) return;
      if (Number.isFinite(h)) { groundH = h; groundAt = { lat, lon }; placePins(); if (last) api.update(last, true); }
    }, () => {}).finally(() => { if (g === gen) sampling = false; });
  }
  const resetGround = () => { gen++; sampling = false; groundAt = null; };
  // Google tiles failed and the scene switched to open data / ion terrain: sample again.
  const onDataChange = () => { resetGround(); groundH = 0; if (last) api.update(last, true); };

  // Pins are usually set before the first ground sample: re-place them whenever the ground height is known or
  // changes, or they sit ~250 m under the mesh and, with the tilted camera and no depth test, are drawn far
  // off their spot (towards the camera).
  let pinH = null;
  function placePins() {
    if (!viewer) return;
    const h = gnd() + 0.5;
    pinH = h;
    for (const p of pins) {
      const c = Cs.Cartographic.fromCartesian(p.position.getValue(Cs.JulianDate.now()));
      p.position = Cs.Cartesian3.fromRadians(c.longitude, c.latitude, h);
    }
    if (pins.length) viewer.scene.requestRender();
  }
  function applyPins() {
    for (const p of pins) viewer.entities.remove(p);
    pins = pinList.map((p) => viewer.entities.add({
      position: Cs.Cartesian3.fromDegrees(p.lon, p.lat, gnd() + 0.5),
      point: { pixelSize: 12, color: p.kind === 'landmark' ? Cs.Color.LIME : Cs.Color.CYAN, outlineColor: Cs.Color.BLACK, outlineWidth: 2, disableDepthTestDistance: Number.POSITIVE_INFINITY },
      label: {
        text: p.label || '', ...crispText(600, 13), fillColor: Cs.Color.WHITE, outlineColor: Cs.Color.BLACK,
        style: Cs.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new Cs.Cartesian2(0, -16), disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    }));
    viewer.scene.requestRender();
  }
  function applyTarget() {
    target.show = !!targetHs;
    if (targetHs) {
      target.position = Cs.Cartesian3.fromDegrees(targetHs.lon, targetHs.lat, gnd() + 1);
      target.label.text = `#${targetHs.id}`;
    }
    viewer.scene.requestRender();
  }

  function pickAt(x, y) {
    const c2 = new Cs.Cartesian2(x, y);
    let cart = null;
    if (viewer.hsInfo?.tileset && viewer.scene.pickPositionSupported) cart = viewer.scene.pickPosition(c2);
    if (!cart && viewer.scene.globe.show) {
      const ray = viewer.camera.getPickRay(c2);
      cart = ray ? viewer.scene.globe.pick(ray, viewer.scene) : null;
    }
    if (!cart) cart = viewer.camera.pickEllipsoid(c2, viewer.scene.globe.ellipsoid);
    if (!cart) return null;
    const c = Cs.Cartographic.fromCartesian(cart);
    return { lat: Cs.Math.toDegrees(c.latitude), lon: Cs.Math.toDegrees(c.longitude) };
  }

  // Render loop
  // Cesium's default loop renders on every animation frame (a second WebGL context competing with the XR frame)
  // and stops for good on the first error. Here: our own ticks, paused when nothing would be seen.
  let pending = false, raf = 0, timer = 0;
  let paused = 'starting', pauseAt = -Infinity;
  // renders = frames drawn without error; frameErr / drew: per-tick flags (postRender also fires after a failed frame).
  let ticks = 0, renders = 0, renderErr = 0, errRun = 0, renderErrMsg = '', frameErr = false, drew = false;
  let rate = { t: performance.now(), ticks: 0, renders: 0 };
  let rebuilding = false, rebuilds = 0, rebuildWhy = '', rebuildFails = 0, gaveUp = false, rebuildTimer = 0;
  const rebuildAt = [];
  let carry = null; // hsInfo hooks + loss counters of the last torn-down viewer, until a rebuild succeeds

  function pauseReason() {
    if (document.hidden) return 'page-hidden';
    if (!onScreen(container)) return 'off-screen';
    if (expanded) return '';
    if (Number(getComputedStyle(container).opacity) < 0.05) return 'transparent'; // landscape: sheet open
    const r = container.getBoundingClientRect();
    for (const s of document.querySelectorAll('.sheet.open, .popover.open')) {
      if (s.contains(container)) continue;
      const q = s.getBoundingClientRect();
      const w = Math.min(r.right, q.right) - Math.max(r.left, q.left), h = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
      if (w > 0 && h > 0 && w * h > 0.5 * r.width * r.height) return 'covered';
    }
    return '';
  }
  function checkPause(now = performance.now()) {
    pauseAt = now;
    const was = paused;
    paused = pauseReason();
    if (was && !paused && viewer) {
      viewer.scene.requestRender();
      if (last) api.update(last, true); // pose updates were skipped while paused
    }
  }
  function cancelTick() {
    if (pending) { pending = false; cancelAnimationFrame(raf); clearTimeout(timer); }
  }
  // Tiles still streaming (public tilesLoaded flags): tick faster so they are requested and shown as before.
  const streaming = () => (viewer.scene.globe.show && !viewer.scene.globe.tilesLoaded) || (viewer.hsInfo?.tileset && !viewer.hsInfo.tileset.tilesLoaded);
  function schedule(delay) {
    if (pending || !viewer || rebuilding || disposed) return;
    pending = true;
    const run = () => {
      if (!pending) return;
      pending = false; cancelAnimationFrame(raf); clearTimeout(timer);
      tick();
    };
    // Expanded: smooth (animation frames). The timer also covers a throttled window rAF during an XR session.
    if (expanded && !paused) raf = requestAnimationFrame(run);
    timer = setTimeout(run, delay ?? (paused ? PAUSE_CHECK_MS : streaming() ? cap.loadMs : cap.idleMs));
  }
  /** A pose change was applied: draw it on the next task instead of at the next idle tick. */
  function renderSoon() {
    if (expanded || !pending) return;
    cancelTick();
    schedule(0);
  }
  function kick() {
    if (disposed) return;
    cancelTick();
    if (viewer) checkPause();
    schedule();
  }
  function onRenderError(e) {
    frameErr = true;
    renderErr++;
    renderErrMsg = String(e?.message || e).slice(0, 160);
    if (++errRun >= 3) rebuild('render-error');
  }
  function tick() {
    if (!viewer || rebuilding || disposed) return;
    const now = performance.now();
    if (paused || now - pauseAt >= PAUSE_CHECK_MS) checkPause(now);
    if (!paused) {
      ticks++;
      frameErr = false; drew = false;
      try { viewer.resize(); viewer.render(); } catch (e) { onRenderError(e); }
      // Only a frame that was drawn cleanly ends an error run (requestRenderMode: most ticks draw nothing).
      if (drew && !frameErr) { renders++; errRun = 0; }
    }
    schedule();
  }
  document.addEventListener('visibilitychange', kick, { signal: life.signal });

  /** Destroy a viewer and free its WebGL context now (Chrome otherwise keeps it until GC). Its hsInfo hooks are
   *  cleared first, so the context loss this causes is not reported to the caller. */
  function teardown(v) {
    const cv = v.canvas;
    if (v.hsInfo) { v.hsInfo.onContextLost = null; v.hsInfo.onChange = null; }
    try { if (!v.isDestroyed()) v.destroy(); } catch (e) { console.warn('minimap: destroy failed', e); }
    try { (cv?.getContext('webgl2') || cv?.getContext('webgl'))?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* already lost */ }
    for (const n of container.querySelectorAll(':scope > .cesium-viewer')) n.remove();
  }

  async function build() {
    const old = viewer;
    viewer = null;
    if (old) {
      const i = old.hsInfo;
      if (i) carry = { onChange: i.onChange, onContextLost: i.onContextLost, ctxLost: i.stats?.ctxLost || 0, ctxRestored: i.stats?.ctxRestored || 0 };
      teardown(old);
    }
    const v = await createViewer(container, { googleKey: dbg === 'ion' ? null : opts.googleKey, ionToken: opts.ionToken, minimal: true });
    try {
      if (disposed) throw abortError();
      v.useDefaultRenderLoop = false;
      v.scene.screenSpaceCameraController.enableInputs = false;
      // Ground atmosphere only tints a near-vertical small view; some mobile GPUs draw the globe black with it.
      v.scene.globe.showGroundAtmosphere = false;
      // The camera looks >= 35 deg below the horizon: sky box, sun and moon are never in view. No FXAA pass either.
      for (const o of [v.scene.skyBox, v.scene.sun, v.scene.moon]) if (o) o.show = false;
      v.scene.postProcessStages.fxaa.enabled = false;
      // Low tier: coarser globe tiles (fewer draw commands per frame); the thumbnail is small.
      if (tier === 'low') v.scene.globe.maximumScreenSpaceError = 8;
      const info = v.hsInfo;
      if (carry) {
        info.onChange = carry.onChange; // callers may have wrapped ours
        info.onContextLost = carry.onContextLost;
        info.stats.ctxLost += carry.ctxLost;
        info.stats.ctxRestored += carry.ctxRestored;
      } else info.onChange = onDataChange;
      layers = opts.plain ? { setVisible() {} } : await addDataLayers(v, results, mapper, { hotspots: opts.hotspots || [], lineWidth: 2, labels: false, rasterAlpha: 0.5 });
      if (disposed) throw abortError();
      for (const [id, on] of vis) layers.setVisible(id, on);
      // Own source added after the data layers: its ground lines draw over the semi-transparent dose raster.
      bufDs = await v.dataSources.add(new Cs.CustomDataSource(BUFFER_ID));
      if (disposed) throw abortError();
      user = v.entities.add({
        position: Cs.Cartesian3.fromDegrees(mapper.origin.lon, mapper.origin.lat, 0),
        billboard: { image: arrowCanvas(), width: 28, height: 28, disableDepthTestDistance: Number.POSITIVE_INFINITY },
      });
      target = v.entities.add({
        show: false,
        position: Cs.Cartesian3.fromDegrees(mapper.origin.lon, mapper.origin.lat, 0),
        point: { pixelSize: 16, color: Cs.Color.YELLOW, outlineColor: Cs.Color.BLACK, outlineWidth: 3, disableDepthTestDistance: Number.POSITIVE_INFINITY },
        label: {
          text: '', ...crispText(700, 14), fillColor: Cs.Color.YELLOW, outlineColor: Cs.Color.BLACK,
          style: Cs.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new Cs.Cartesian2(0, -18), disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
      // Only the current viewer may report: a late loss on a torn-down canvas must not rebuild a healthy one.
      v.scene.renderError.addEventListener((_s, e) => { if (viewer === v) onRenderError(e); });
      v.scene.postRender.addEventListener(() => { if (viewer === v) drew = true; });
      v.canvas.addEventListener('webglcontextlost', () => { if (viewer === v) rebuild('context-lost'); });
    } catch (e) {
      const i = v.hsInfo;
      if (i && !carry) carry = { onChange: i.onChange, onContextLost: i.onContextLost, ctxLost: 0, ctxRestored: 0 };
      teardown(v);
      throw e;
    }
    viewer = v;
    carry = null;
    pins = [];
    resetGround();
    shown = null; pinH = null; errRun = 0;
    if (pick) pick.framed = false;
    applyPins();
    applyTarget();
    applyZoneBuffer();
  }

  // Dashed orange line rM outside the off-limits contours (the AR overlay's segments, overlay.js setZoneBuffer, in
  // site ENU metres), drawn on the ground.
  function applyZoneBuffer() {
    bufDs.entities.removeAll();
    bufDs.show = vis.get(BUFFER_ID) !== false;
    const { r, segs } = zoneBuf;
    if (!(r > 0) || !segs?.length) { viewer.scene.requestRender(); return; }
    const material = new Cs.PolylineDashMaterialProperty({ color: Cs.Color.fromCssColorString('#ff9f0a'), dashLength: 16 });
    for (const line of segmentPolylines(segs)) {
      const deg = [];
      for (let k = 0; k < line.length; k += 2) { const p = enuToLl(line[k], line[k + 1], mapper.origin); deg.push(p.lon, p.lat); }
      bufDs.entities.add({ polyline: { positions: Cs.Cartesian3.fromDegreesArray(deg), width: 3, material,
        clampToGround: true, classificationType: Cs.ClassificationType.BOTH, zIndex: 100 } });
    }
    viewer.scene.requestRender();
  }

  function notifyRebuilt(r) {
    try { api.onRebuilt?.(r); } catch (e) { console.error(e); }
  }
  function rebuild(why) {
    if (rebuilding || disposed || gaveUp) return;
    rebuilding = true;
    rebuildWhy = why;
    cancelTick();
    const now = Date.now();
    while (rebuildAt.length && now - rebuildAt[0] > REBUILD_WINDOW_MS) rebuildAt.shift();
    // At most REBUILD_MAX rebuilds per window: after that wait until the oldest one leaves the window.
    const wait = rebuildAt.length >= REBUILD_MAX ? rebuildAt[0] + REBUILD_WINDOW_MS - now : REBUILD_DELAY_MS;
    rebuildTimer = setTimeout(async () => {
      rebuildTimer = 0;
      try {
        await whenOnScreen(container, life.signal);
        rebuildAt.push(Date.now());
        await build();
        rebuilds++;
      } catch (e) {
        if (disposed) return;
        rebuildFails++;
        renderErrMsg = `rebuild: ${e?.message || e}`.slice(0, 160);
        console.error(e);
      }
      rebuilding = false;
      if (viewer) {
        notifyRebuilt({ ok: true, why, rebuilds, rebuildFails, gaveUp: false, err: '' });
        paused = 'rebuilt';
        kick();
      } else if (rebuildFails >= REBUILD_FAILS_MAX) {
        gaveUp = true;
        console.warn(`minimap: gave up after ${rebuildFails} failed rebuilds (${renderErrMsg})`);
        notifyRebuilt({ ok: false, why, rebuilds, rebuildFails, gaveUp: true, err: renderErrMsg });
      } else rebuild('rebuild-failed');
    }, Math.max(REBUILD_DELAY_MS, wait));
  }

  // Tap (no drag) toggles full-screen. In pick mode a long press (HOLD_MS, ring under the finger) reports the
  // ground point, so a stray tap while handling the phone cannot set a landmark; a short tap shows a hint.
  const ring = Object.assign(document.createElement('div'), { className: 'pick-ring', hidden: true });
  const hint = Object.assign(document.createElement('div'), { className: 'pick-hint', textContent: t('Hold to drop the point') });
  container.append(ring, hint);
  let down = null, holdTimer = 0;
  const on = { signal: life.signal };
  const endHold = () => { clearTimeout(holdTimer); ring.hidden = true; ring.classList.remove('run'); };
  container.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    endHold();
    down = { x: e.clientX, y: e.clientY, id: e.pointerId };
    if (!pick) return;
    const r = container.getBoundingClientRect();
    ring.style.left = `${e.clientX - r.left}px`;
    ring.style.top = `${e.clientY - r.top}px`;
    ring.hidden = false;
    void ring.offsetWidth;
    ring.classList.add('run');
    holdTimer = setTimeout(() => {
      endHold();
      const d = down;
      down = null;
      if (!pick || !d || !viewer) return;
      const cr = viewer.canvas.getBoundingClientRect();
      const ll = pickAt(d.x - cr.left, d.y - cr.top);
      if (ll) { haptic(20); pick.cb(ll); }
    }, HOLD_MS);
  }, on);
  container.addEventListener('pointermove', (e) => {
    if (down && e.pointerId === down.id && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) { endHold(); down = null; }
  }, on);
  container.addEventListener('pointercancel', () => { endHold(); down = null; }, on);
  container.addEventListener('contextmenu', (e) => e.preventDefault(), on);
  container.addEventListener('pointerup', (e) => {
    endHold();
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) {
      if (pick) { hint.classList.remove('show'); void hint.offsetWidth; hint.classList.add('show'); }
      else api.expand(!expanded);
    }
    down = null;
  }, on);

  const api = {
    get viewer() { return viewer; },
    /** Set by the caller: called after a rebuild (see createMinimap). */
    onRebuilt: null,
    /** Diagnostics for the recorder: data mode, tile counters, context loss, ground height, camera, render rate
     *  since the previous diag() call (renderFps = frames drawn, tickHz = loop ticks), pause reason, rebuilds. */
    diag() {
      const now = performance.now(), dt = Math.max(1e-3, (now - rate.t) / 1000);
      const renderFps = Math.round((renders - rate.renders) / dt * 10) / 10, tickHz = Math.round((ticks - rate.ticks) / dt * 10) / 10;
      rate = { t: now, ticks, renders };
      const r = { renderFps, tickHz, renders, tier, paused, rebuilds, rebuilding, rebuildWhy, rebuildFails, gaveUp, disposed, renderErr, renderErrMsg,
        groundH: Math.round(groundH * 10) / 10, groundSampled: !!groundAt, expanded };
      if (!viewer) return r;
      const i = viewer.hsInfo || {};
      const cam = Cs.Cartographic.fromCartesian(viewer.camera.positionWC);
      return { mode: i.mode, notes: i.notes, ...(i.stats || {}), ...r,
        camH: Math.round(cam.height), tilesLoaded: i.tileset ? i.tileset.tilesLoaded : undefined, globe: viewer.scene.globe.show, globeLoaded: viewer.scene.globe.show ? viewer.scene.globe.tilesLoaded : undefined,
        w: viewer.canvas.width, h: viewer.canvas.height };
    },
    setVisible(id, on) {
      vis.set(id, on);
      if (!viewer) return;
      if (id === BUFFER_ID) { bufDs.show = !!on; viewer.scene.requestRender(); return; }
      layers.setVisible(id, on);
      viewer.scene.requestRender();
    },
    update(pose, force = false) {
      last = pose;
      // Applied on resume / after a rebuild (checkPause, build -> shown = null).
      if (!viewer || paused) return;
      // requestRenderMode: render only on a visible change (the thumbnail is ~1 m/px: 0.25 m / 1 deg is sub-pixel at
      // the centre), at most ~15 Hz expanded and ~5 Hz as a thumbnail (half that on the low tier, see RATES).
      const now = performance.now();
      const dh = Math.abs((((pose.headingDeg || 0) - (shown?.headingDeg || 0)) % 360 + 540) % 360 - 180);
      const moved = !shown || Math.abs(pose.lat - shown.lat) * 111e3 > 0.25 || Math.abs(pose.lon - shown.lon) * 71e3 > 0.25
        || dh > 1 || pose.groundM !== shown.groundM;
      if (!force && (!moved || now - shownAt < (expanded ? cap.expandedMs : cap.thumbMs))) return;
      shown = pose; shownAt = now;
      sampleGround(pose.lat, pose.lon);
      const ground = (Number.isFinite(pose.groundM) ? pose.groundM : 0) + groundH;
      if (pinH === null || Math.abs(ground + 0.5 - pinH) > 0.3) placePins();
      const pos = Cs.Cartesian3.fromDegrees(pose.lon, pose.lat, ground + 1);
      user.position = pos;
      if (pick) {
        // Picking: straight down, heading-up, frozen once framed so the map holds still under the finger.
        if (!pick.framed) {
          viewer.camera.lookAt(pos, new Cs.HeadingPitchRange(Cs.Math.toRadians(pose.headingDeg || 0), Cs.Math.toRadians(-89.9), pick.alt));
          pick.framed = true;
        }
        viewer.scene.requestRender();
        renderSoon();
        return;
      }
      const alt = expanded ? ALT_EXPANDED_M : ALT_M;
      const pitch = Cs.Math.toRadians(PITCH_DEG);
      viewer.camera.lookAt(pos, new Cs.HeadingPitchRange(Cs.Math.toRadians(pose.headingDeg || 0), pitch, alt / Math.sin(-pitch)));
      if (target.show) {
        const c = Cs.Cartographic.fromCartesian(target.position.getValue(Cs.JulianDate.now()));
        target.position = Cs.Cartesian3.fromDegrees(Cs.Math.toDegrees(c.longitude), Cs.Math.toDegrees(c.latitude), ground + 1);
      }
      viewer.scene.requestRender();
      renderSoon();
    },
    setTarget(hs) {
      targetHs = hs || null;
      if (viewer) applyTarget();
    },
    expand(on) {
      expanded = !!on;
      container.classList.toggle('expanded', expanded);
      kick(); // expanded is never paused for being covered; switch tick rate now
      if (last) api.update(last, true);
    },
    pickMode(cb, { altM = 60 } = {}) {
      pick = cb ? { cb, alt: altM, framed: false } : null;
      container.classList.toggle('picking', !!pick);
      api.expand(!!pick);
    },
    zoomPick(factor) {
      if (!pick) return;
      pick.alt = Math.max(15, Math.min(400, pick.alt * factor));
      pick.framed = false;
      if (last) api.update(last, true);
    },
    /** GPS-uncertainty buffer: dashed line rM metres outside the off-limits rings, as alara.js bufferSegments
     *  [ax, ay, bx, by, ...] in site ENU (the overlay's userData.hd.bufferSegs, computed off the main thread);
     *  0 removes it. Redrawn only when rM or segs change. */
    setZoneBuffer(rM, segs) {
      if (rM === zoneBuf.r && segs === zoneBuf.segs) return;
      zoneBuf = { r: rM, segs };
      if (viewer) applyZoneBuffer();
    },
    setPins(list) {
      pinList = list || [];
      if (viewer) applyPins();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelTick();
      clearTimeout(rebuildTimer); rebuildTimer = 0;
      endHold(); down = null; pick = null;
      life.abort(); // visibilitychange, pointer listeners, pending whenOnScreen waits
      const v = viewer;
      viewer = null; carry = null;
      if (v) teardown(v);
      ring.remove(); hint.remove();
      container.classList.remove('expanded', 'picking');
      if (globalThis.hsMini === api) globalThis.hsMini = undefined;
    },
  };

  if (opts.signal) {
    if (opts.signal.aborted) api.dispose();
    else opts.signal.addEventListener('abort', () => api.dispose(), { once: true, signal: life.signal });
  }
  // Lazy: no viewer (no WebGL context, no tile traffic) until the minimap is first on screen.
  await whenOnScreen(container, life.signal);
  await build();
  kick();

  globalThis.hsMini = api; // automation / debugging
  return api;
}
