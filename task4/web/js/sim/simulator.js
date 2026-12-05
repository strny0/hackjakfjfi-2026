// Simulator mode: first-person WASD walker over Cesium (Google 3D tiles or open data), data on the ground,
// hotspot guidance, 3D minimap, tabletop orbit view (T).
import { siteMapper, enuToLl, llToEnu } from '../core/geo.js';
import { guidance, nearestFirst, bufferRadiusM, offLimitsProximity, featuresToSite, hotspotsFromGeojson } from '../ar/guidance.js';
import { createViewer, addSessionMarks, groundHeight } from './cesium-scene.js';
import { addSimLayers, labelsLayer, simLegendResults } from './sim-layers.js';
import { sessionHotspots } from '../share/session.js';
import { followSession } from '../manage/manager-bar.js';
import { createMinimap } from './minimap.js';
import { createHud } from '../ui.js';
import { DRAG_DEG_PER_PX, GPS_SIGMA_M, WALK_KEYS, makeGpsSimulator, stepWalk } from '../ar/walker.js';
import { atParam, parseAt, simBackHref, site3dHref, wheelPx, zoomPast } from './site3d-core.js';
import { initSimSplat } from './sim-splat.js';
import { listScenes } from './splat-source.js';
import { scanNearSite } from './site3d-core.js';
import { siteTitle } from '../site-picker.js';
import { t } from '../i18n/i18n.js';

const ORBIT_DPS = 6;     // tabletop auto-orbit
const MIN_RANGE = 15, MAX_RANGE = 2000;   // tabletop orbit range (m)
const PINCH_PAST_PX = 80; // pinch on past the closest tabletop range (or in, in first person) to switch views
const AT_MAX_M = 5000;   // ?at= further than this from the site is ignored
const D2R = Math.PI / 180;

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

/** Entry point used by start.js. */
export async function start({ results, siteId, googleKey = null, root = null, view = null, ionToken = null, digSession = null, editKey = null }) {
  if (root) root.hidden = true;
  if (new URLSearchParams(location.search).get('google') === '0') googleKey = null; // open data (tests, no tile quota)
  return startSimulator(document.body, results, siteId, { googleKey, view, ionToken, digSession, editKey });
}

function fatal(root, err) {
  const box = document.createElement('div');
  box.className = 'fatal';
  box.textContent = t('Simulator failed: {err}', { err: err?.message || err });
  root.append(box);
}

/** startSimulator(root, results, siteId, {googleKey, ionToken, view: 'tabletop'|null, digSession, editKey}) */
export async function startSimulator(root, results, siteId, opts = {}) {
  const app = document.createElement('div');
  app.className = 'app sim';
  const viewEl = document.createElement('div');
  viewEl.className = 'view';
  const miniEl = document.createElement('div');
  miniEl.className = 'minimap';
  app.append(viewEl, miniEl);
  root.append(app);

  let layers = null, mini = null, target = null, hotspots = [], places = null;
  let hud;
  try {
    hud = createHud(app, simLegendResults(results), {   // dose legend in the AR colours the ground shows
      onLayerToggle: (id, on) => { layers?.setVisible(id, on); mini?.setVisible(id, on); },
      onTargetSelect: (hs) => { target = hs; mini?.setTarget(hs); listDirty = true; },
    });
  } catch (e) { fatal(app, e); console.error(e); throw e; }
  let listDirty = true;
  const errors = [];
  const status = (extra = {}) => hud.setStatus(extra);
  status({ message: t('Loading 3D scene…') });

  try {
    const Cs = globalThis.Cesium;
    if (!Cs) throw new Error('Cesium library not loaded (CDN blocked/offline?)');
    const m = results.manifest;
    const mapper = siteMapper(m, siteId);

    // The viewer (map tiles, terrain) and the site's data are requested at once.
    const viewerP = createViewer(viewEl, { googleKey: opts.googleKey, ionToken: opts.ionToken, msaa: 2 });
    viewerP.catch(() => {});
    let offFeatures = [];
    const isoLayer = m.layers.find((l) => l.id === 'isolines') || m.layers.find((l) => l.kind === 'lines' && l.property === 'level_uSv_h');
    await Promise.all([
      m.hotspots && results.json(m.hotspots).then((gj) => { hotspots = hotspotsFromGeojson(gj, mapper); }).catch((e) => { errors.push(`hotspots: ${e.message}`); }),
      isoLayer && results.json(isoLayer.file).then((gj) => { offFeatures = featuresToSite(gj, mapper); }).catch((e) => { errors.push(`isolines: ${e.message}`); }),
    ]);
    const offLevel = Number(m.off_limits_uSv_h);

    const viewer = await viewerP;
    const info = viewer.hsInfo;
    const scene = viewer.scene;
    scene.screenSpaceCameraController.enableInputs = false;
    // Draw only when something changed (camera moves, tiles arrive, layers toggled): standing still costs nothing.
    scene.requestRenderMode = true;
    scene.maximumRenderTimeChange = Infinity;
    // Put the camera above the site at once so tiles start streaming while we set up.
    viewer.camera.setView({ destination: Cs.Cartesian3.fromDegrees(mapper.origin.lon, mapper.origin.lat, 600) });

    // Data on a sampled ground mesh (not draped over trees / walls), hotspot labels as HTML over the canvas.
    const labelsEl = labelsLayer(viewEl);
    layers = await addSimLayers(viewer, results, mapper, { hotspots, lineWidth: 3, labelsEl });
    errors.push(...layers.errors);
    scene.postRender.addEventListener(() => layers.labels.update());
    // Dig session: the list is the plan (pipeline hotspots in order, then custom pits / sources); its spots and
    // measurements are drawn as extra marks and follow the manager's live edits.
    const allHs = hotspots;
    let marks = null;
    if (opts.digSession) {
      hotspots = sessionHotspots(allHs, opts.digSession, mapper);
      try { marks = await addSessionMarks(viewer, mapper); marks.update(opts.digSession); scene.requestRender(); } catch (e) { errors.push(`session marks: ${e.message}`); }
    }
    target = hotspots[0] || null;

    // Site extent in local ENU (metres about the site centre).
    const cornersEnu = m.grid.corners_wgs84.map(([lon, lat]) => mapper.toEnu(lat, lon));
    const radius = Math.max(...cornersEnu.map((c) => Math.hypot(c.e, c.n)));
    const minN = Math.min(...cornersEnu.map((c) => c.n));

    // Walker state (site ENU).
    const s = { e: 0, n: minN - 6, headingDeg: 0, pitchDeg: -12, groundM: 0, groundTarget: 0, centerGroundM: 0 };
    // ?at=lat,lon[,heading] (WGS84, heading in degrees from true north) starts the walker there, e.g. from
    // site3d.html's "Open in simulator". Read here because start.js passes no start position.
    // A stale ?at= of another site (the start page keeps the query) is ignored: ?at= counts with its own ?site=.
    const q = new URLSearchParams(location.search);
    const at = !q.get('site') || q.get('site') === siteId ? parseAt(q.get('at')) : null;
    if (at) {
      const p = llToEnu(at.lat, at.lon, mapper.origin);
      if (Math.hypot(p.e, p.n) < AT_MAX_M) Object.assign(s, { e: p.e, n: p.n, headingDeg: at.headingDeg });
    }
    // Never stand on our own marks / layers or on the 3D photo scan (sim-splat.js): its floaters would lift the walker.
    const splatTilesets = () => { const sc = globalThis.simSplat?.state?.scan; return sc ? [sc.ts, sc.haze].filter(Boolean) : []; };
    const exclude = () => [...(marks ? marks.source.entities.values : []), person, ...layers.exclude, ...splatTilesets()];

    const person = viewer.entities.add({
      show: false,
      position: Cs.Cartesian3.fromDegrees(mapper.origin.lon, mapper.origin.lat, 0.85),
      cylinder: { length: 1.7, topRadius: 0.25, bottomRadius: 0.25, material: Cs.Color.fromCssColorString('#2b8cff') },
      point: { pixelSize: 10, color: Cs.Color.fromCssColorString('#2b8cff'), outlineColor: Cs.Color.WHITE, outlineWidth: 2, disableDepthTestDistance: Number.POSITIVE_INFINITY },
    });

    async function sampleGround(lat, lon) {
      if (info.mode === 'open') return 0;
      const pts = [[0, 0], [1.2, 0], [-1.2, 0], [0, 1.2], [0, -1.2]].map(([de, dn]) => enuToLl(de, dn, { lat, lon }));
      const hs = await Promise.all(pts.map((p) => groundHeight(viewer, p.lat, p.lon, exclude()).catch(() => null)));
      const ok = hs.filter(Number.isFinite);
      return ok.length ? Math.min(...ok) : null; // min: ignore poles / tree crowns / car roofs next to the user
    }

    /** A start {e, n, headingDeg} on open ground 14 or 22 m from hotspot h, facing it, or null. Open: the 3D scene
     *  (Google tiles, or ion terrain plus OSM buildings) is within 1 m of the cleaned ground lattice at the spot and on
     *  the way to the hotspot, so no wall, tree crown or roof is over or in front of the walker. South first. */
    async function openStart(h) {
      if (!scene.sampleHeightSupported) return null;
      const c = llToEnu(h.lat, h.lon, mapper.origin), cands = [];
      for (const r of [14, 22]) {
        for (const a of [180, 150, 210, 120, 240, 90, 270, 60, 300, 30, 330, 0]) {
          const e = c.e + r * Math.sin(a * D2R), n = c.n + r * Math.cos(a * D2R);
          const pts = [0, 0.2, 0.4, 0.6, 0.8].map((f) => ({ e: e + f * (c.e - e), n: n + f * (c.n - n) }));
          if (pts.every((p) => layers.groundAt(p.e, p.n) != null)) cands.push({ e, n, a, pts });
        }
      }
      // A few candidates per pick (each point is a render pass and a pixel read-back): the first clear one wins,
      // usually in the first batch.
      for (let b = 0; b < cands.length; b += 3) {
        const batch = cands.slice(b, b + 3);
        const cartos = batch.flatMap((k) => k.pts.map((p) => { const ll = enuToLl(p.e, p.n, mapper.origin); return Cs.Cartographic.fromDegrees(ll.lon, ll.lat); }));
        const hit = await scene.sampleHeightMostDetailed(cartos, exclude(), 0.2);
        let i0 = 0;
        for (const k of batch) {
          const base = i0;
          i0 += k.pts.length;
          const clear = k.pts.every((p, j) => { const z = hit[base + j]?.height; return !Number.isFinite(z) || z < layers.groundAt(p.e, p.n) + 1; });
          if (clear) return { e: k.e, n: k.n, headingDeg: (k.a + 180) % 360 };
        }
      }
      return null;
    }

    // Google -> open-data fallback can fire at any time (also during the initial sampling below):
    // the globe is then flat at 0 m, so drop any tile heights. The frame loop picks up s.modeChanged.
    const flatGround = () => {
      s.groundM = s.groundTarget = s.centerGroundM = 0; s.modeChanged = true;
      layers.rebuild();
      if (globalThis.hotspotsSim) globalThis.hotspotsSim.tiles = null;
    };
    info.onChange = flatGround;
    let startLl = enuToLl(s.e, s.n, mapper.origin);
    if (info.mode !== 'open') {
      status({ message: t('Sampling ground height…') });
      // The layers' ground lattice covers the grid and its surroundings; a point off it is picked on its own.
      await withTimeout(layers.ready, 20000).catch(() => null);
      // No ?at=: the fixed start south of the grid can be inside a building (ion OSM) or under a tree (Google).
      // Start instead on open ground a few metres from the first hotspot, facing it.
      if (!at && target && info.mode !== 'open') {
        const t0 = performance.now();
        const open = await withTimeout(openStart(target), 10000).catch((e) => { console.warn('open start', e); return null; });
        if (!open) console.warn(`open start: none near the first hotspot (${((performance.now() - t0) / 1000).toFixed(1)} s), fixed start`);
        if (open) { Object.assign(s, open); startLl = enuToLl(s.e, s.n, mapper.origin); }
      }
      const lat0 = (e, n, ll) => layers.groundAt(e, n) ?? withTimeout(sampleGround(ll.lat, ll.lon), 15000).catch(() => null);
      const [g0, gc] = await Promise.all([lat0(s.e, s.n, startLl), lat0(0, 0, mapper.origin)]);
      if (info.mode === 'open') flatGround(); // fell back while sampling: tile heights are stale
      else {
        if (Number.isFinite(g0)) s.groundM = s.groundTarget = g0; else errors.push(t('ground height unknown at start (using 0 m)'));
        s.centerGroundM = Number.isFinite(gc) ? gc : s.groundM;
      }
    }

    // Input
    const keys = new Set();
    let tabletop = false, noiseOn = false;
    const orbit = { headingDeg: 0, pitchDeg: -35, range: Math.max(60, 2.4 * radius), userUntil: 0 };
    // Tabletop orbit centre (site ENU): where the walker was when the tabletop came on (the site centre for a
    // tabletop start without ?at=), so switching views keeps the place; zooming in stands you there.
    const orbitC = { e: 0, n: 0 };
    const groundOr = (e, n, dflt) => layers.groundAt(e, n) ?? dflt;
    const isField = (t) => t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) && t.type !== 'checkbox';
    window.addEventListener('keydown', (e) => {
      if (isField(e.target)) return;
      if (e.code === 'KeyT' && !e.repeat) { setTabletop(!tabletop); return; }
      if (e.code === 'KeyM' && !e.repeat) { mini?.expand(!miniEl.classList.contains('expanded')); return; }
      if (WALK_KEYS.test(e.code)) {
        keys.add(e.code);
        if (e.code.startsWith('Arrow')) e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => keys.delete(e.code));
    window.addEventListener('blur', () => keys.clear());

    const canvas = viewer.canvas;
    canvas.style.touchAction = 'none';
    let drag = null, pinch = null;
    const pointers = new Map();
    const fingerGap = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    canvas.addEventListener('pointerdown', (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.setPointerCapture(e.pointerId);
      if (pointers.size === 2) { drag = null; const d = fingerGap(); pinch = { d, edge: d }; }
      else if (pointers.size === 1) drag = { x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener('pointermove', (e) => {
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pointers.size >= 2) { pinchTo(fingerGap()); return; }
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag = { x: e.clientX, y: e.clientY };
      if (tabletop) {
        orbit.headingDeg -= dx * DRAG_DEG_PER_PX;
        orbit.pitchDeg = Math.max(-89, Math.min(-5, orbit.pitchDeg - dy * DRAG_DEG_PER_PX));
        orbit.userUntil = performance.now() + 4000;
      } else {
        s.headingDeg = (s.headingDeg - dx * DRAG_DEG_PER_PX + 360) % 360;
        s.pitchDeg = Math.max(-89, Math.min(60, s.pitchDeg + dy * DRAG_DEG_PER_PX));
      }
    });
    const endDrag = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      const [rest] = pointers.values();
      drag = pointers.size === 1 ? { ...rest } : null;
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    // Zoom: the tabletop range; zooming on past the closest range stands you at the orbit target in first
    // person (same heading), zooming out in first person goes back to the tabletop. Two wheel notches past the
    // limit (zoomPast) or PINCH_PAST_PX of pinch, so the notch or pinch that reaches the limit does not switch.
    const past = { sum: 0, t: 0 };
    function standAtTarget() {
      Object.assign(s, { e: orbitC.e, n: orbitC.n, headingDeg: ((orbit.headingDeg % 360) + 360) % 360, pitchDeg: -12 });
      s.groundM = s.groundTarget = groundOr(s.e, s.n, orbitC.e || orbitC.n ? s.groundM : s.centerGroundM);
      lastSample.t = 0;   // sample the ground here on the next frame
      setTabletop(false);
    }
    function backToTabletop() {
      setTabletop(true);
      orbit.range = Math.max(orbit.range, 40);
    }
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const px = -wheelPx(e), now = performance.now();   // > 0: zoom in
      if (!tabletop) { if (zoomPast(past, -px, now)) backToTabletop(); return; }
      if (orbit.range <= MIN_RANGE) { if (zoomPast(past, px, now)) standAtTarget(); return; }
      past.sum = 0;
      orbit.range = Math.max(MIN_RANGE, Math.min(MAX_RANGE, orbit.range * Math.exp(-px * 0.001)));
    }, { passive: false });
    function pinchTo(d) {
      // pinch.edge: the finger gap where the limit was reached (tabletop) or the widest gap (first person).
      if (!tabletop) {
        pinch.edge = Math.max(pinch.edge, d);
        if (pinch.edge - d > PINCH_PAST_PX) { pinch = null; backToTabletop(); }
        return;
      }
      if (orbit.range <= MIN_RANGE && d > pinch.d) {
        if (d - pinch.edge > PINCH_PAST_PX) { pinch = null; standAtTarget(); }
        return;
      }
      orbit.range = Math.max(MIN_RANGE, Math.min(MAX_RANGE, orbit.range * pinch.d / Math.max(1, d)));
      orbit.userUntil = performance.now() + 4000;
      pinch.d = pinch.edge = d;
    }

    function setTabletop(on, centre = s) {
      tabletop = !!on;
      person.show = tabletop;
      if (!tabletop) viewer.camera.lookAtTransform(Cs.Matrix4.IDENTITY);
      else { orbit.headingDeg = s.headingDeg; orbitC.e = centre.e; orbitC.n = centre.n; }
      scene.requestRender();
      ttBtn.textContent = tabletop ? t('First-person view (T)') : t('Tabletop view (T)');
      if (places) places.hidden = !tabletop;
      globalThis.simSplat?.setView?.(tabletop);   // the scan's haze: at eye level only
      statusDirty = true;
    }

    // Simulator controls in the HUD
    const noiseCb = Object.assign(document.createElement('input'), { type: 'checkbox', id: 'sim-noise' });
    noiseCb.addEventListener('change', () => { noiseOn = noiseCb.checked; statusDirty = true; });
    const noiseLbl = document.createElement('label');
    noiseLbl.htmlFor = 'sim-noise';
    noiseLbl.append(noiseCb, ` ${t('Simulated GPS noise (σ {m} m)', { m: GPS_SIGMA_M })}`);
    const ttBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: t('Tabletop view (T)') });
    ttBtn.addEventListener('click', () => { setTabletop(!tabletop); ttBtn.blur(); });
    // Walk in 3D: the same results and site on site3d.html (map -> photo scan), Back returns here.
    const zip = results.base?.protocol === 'zip:';
    const walk3d = Object.assign(document.createElement('button'), {
      type: 'button', disabled: zip,
      textContent: zip ? t('Walk in 3D (needs results from a URL, not a zip)') : t('Walk in 3D'),
    });
    walk3d.addEventListener('click', () => {
      const resultsHref = results.base.href;
      const here = herePose();   // site3d starts walking here
      location.href = site3dHref({ resultsHref, siteId, place: m.sites?.[siteId], at: here,
        back: simBackHref(location.href, { resultsHref, siteId, at: here }) });
    });
    const help = Object.assign(document.createElement('small'), {
      className: 'help',
      textContent: t('W A S D walk · Shift ×3 · drag or arrow keys look · T tabletop · zoom in or out to switch · M / click minimap to enlarge'),
    });
    hud.controls.append(noiseLbl, ttBtn, walk3d, help);

    // Tabletop bar (top centre, tabletop view only): one place to look at the results in 3D. The places of these
    // results (where they were measured, and every site with a 3D photo scan, whose scan then fills the middle of
    // the table), and the AR table (the same scan as a diorama on a real table) where this device has WebXR AR.
    places = document.createElement('div');
    places.className = 'tt-bar glass';
    places.hidden = true;
    const placeRow = Object.assign(document.createElement('div'), { className: 'tt-places' });
    const ttHint = Object.assign(document.createElement('small'), { className: 'tt-hint',
      textContent: t('Drag to turn · scroll or pinch to zoom · zoom in all the way to stand on the ground') });
    const arTable = Object.assign(document.createElement('a'), { className: 'btn btn-s tt-ar', hidden: true, textContent: t('Put it on a real table (AR)') });
    places.append(placeRow, ttHint, arTable);
    // Phones: inside the HUD panel (the bottom of the screen has the status, guidance and minimap).
    if (typeof matchMedia === 'function' && matchMedia('(max-width: 700px)').matches) { places.classList.add('tt-inline'); hud.controls.prepend(places); }
    else app.append(places);
    const goSite = (id) => {
      const u = new URL(location.href);
      u.searchParams.set('site', id); u.searchParams.set('view', 'tabletop');
      for (const k of ['at', 'splat']) u.searchParams.delete(k);   // another place: its scan (if any) on
      location.href = u.href;
    };
    (async () => {
      const index = await listScenes().catch(() => []);
      const scanAt = (id) => {
        try {
          const mp = siteMapper(m, id);
          return scanNearSite(index, m.grid.corners_wgs84.map(([lo, la]) => mp.toSite(la, lo)));
        } catch { return null; }
      };
      // Places: where it was measured, then every site with a scan; placements that are the same (ntk / ntk_site)
      // count once, as the open site when it is one of them.
      const placeKey = (id) => { const x = m.sites?.[id] || {}; return JSON.stringify([x.lat, x.lon, x.rotation_deg, x.scale, x.center_lat, x.center_lon]); };
      const scanOff = new URLSearchParams(location.search).get('splat') === '0';
      const nameOf = (id) => t(siteTitle(id) || m.sites?.[id]?.name || id);
      const label = (id, scan) => (id === 'original' ? t('Where it was measured')
        : scan && !(id === siteId && scanOff) ? t('{site} · with our 3D scan', { site: nameOf(id) }) : nameOf(id));
      const ids = [...(m.sites?.original ? ['original'] : []), ...Object.keys(m.sites || {}).filter((id) => id !== 'original' && scanAt(id))];
      const seen = new Map(), opts = [];
      for (const id0 of [...ids, siteId]) {
        const k = placeKey(id0), id = k === placeKey(siteId) ? siteId : id0;
        if (seen.has(k) || (!m.sites?.[id] && id !== siteId)) continue;
        seen.set(k, id);
        opts.push({ id, label: label(id, !!scanAt(id)) });
      }
      for (const o of opts) {
        const b = Object.assign(document.createElement('button'), { type: 'button', className: `btn btn-s${o.id === siteId ? ' on' : ''}`, textContent: o.label });
        b.setAttribute('aria-pressed', String(o.id === siteId));
        if (o.id !== siteId) b.addEventListener('click', () => goSite(o.id));
        placeRow.append(b);
      }
      placeRow.hidden = opts.length < 2;
      // AR tabletop (start page ?site=room&table=<site>, js/ar): the same site laid onto a real table between two
      // marked corners. Needs WebXR AR (Chrome on Android); ?xrsim=1 shows it for testing.
      const xrOk = navigator.xr?.isSessionSupported ? await navigator.xr.isSessionSupported('immersive-ar').catch(() => false) : false;
      if (xrOk || new URLSearchParams(location.search).get('xrsim') === '1') {
        const q = new URLSearchParams({ site: 'room', table: siteId, mode: 'ar' });
        const r = new URLSearchParams(location.search).get('results');
        if (r) q.set('results', r);
        arTable.href = `?${q}`;
        arTable.hidden = false;
      }
    })().catch((e) => console.warn('tabletop places', e));

    // Where the view is (walker, or the tabletop's orbit centre) as {lat, lon, headingDeg}: links and ?at=.
    function herePose() {
      const p = tabletop ? orbitC : s;
      return { ...enuToLl(p.e, p.n, mapper.origin), headingDeg: tabletop ? ((orbit.headingDeg % 360) + 360) % 360 : s.headingDeg };
    }
    // Keep ?site=&at= in the address (about 1 Hz) so a reload, a shared link or Back come to the same place.
    let lastUrlAt = '';
    function syncUrl() {
      const a = atParam(herePose());
      if (!a || a === lastUrlAt) return;
      lastUrlAt = a;
      try {
        const u = new URL(location.href);
        u.searchParams.set('site', siteId);
        u.searchParams.set('at', a);
        history.replaceState(history.state, '', u.href);
      } catch { /* sandboxed / file: */ }
    }

    // Frame loop
    const gps = makeGpsSimulator();
    const listeners = new Set();
    let last = performance.now(), lastSlow = 0, lastUrl = 0, statusDirty = true, sampling = false, lastSample = { t: 0, e: s.e, n: s.n };
    let pose = null;

    scene.preUpdate.addEventListener(() => {
      const now = performance.now();
      if (s.modeChanged) { s.modeChanged = false; statusDirty = true; }
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;

      stepWalk(s, keys, dt);

      const ll = enuToLl(s.e, s.n, mapper.origin);

      // Ground height (smoothed): the layers' lattice on the site, else picked (async, sparse: it is not free).
      const gHere = info.mode === 'open' ? null : layers.groundAt(s.e, s.n);
      if (gHere != null) s.groundTarget = gHere;
      else if (!sampling && info.mode !== 'open' && (Math.hypot(s.e - lastSample.e, s.n - lastSample.n) > 1.5 || now - lastSample.t > 3000)) {
        sampling = true;
        lastSample = { t: now, e: s.e, n: s.n };
        withTimeout(sampleGround(ll.lat, ll.lon), 5000)
          .then((g) => { if (Number.isFinite(g) && info.mode !== 'open') s.groundTarget = g; })
          .catch(() => {})
          .finally(() => { sampling = false; });
      }
      s.groundM += (s.groundTarget - s.groundM) * Math.min(1, dt * 4);

      // Camera
      const eye = Number(m.eye_height_m) || 1.6;
      if (tabletop) {
        if (now > orbit.userUntil) orbit.headingDeg += ORBIT_DPS * dt;
        const cll = enuToLl(orbitC.e, orbitC.n, mapper.origin);
        const center = Cs.Cartesian3.fromDegrees(cll.lon, cll.lat, groundOr(orbitC.e, orbitC.n, orbitC.e || orbitC.n ? s.groundM : s.centerGroundM));
        viewer.camera.lookAt(center, new Cs.HeadingPitchRange(orbit.headingDeg * D2R, orbit.pitchDeg * D2R, orbit.range));
        layers.setLift(Math.min(3, Math.max(0.1, orbit.range / 150)));
        const walker = Cs.Cartesian3.fromDegrees(ll.lon, ll.lat, s.groundM + 0.85);
        person.position = walker;
        layers.labels.setFrom(walker); // distances from the walker, as in the list, not from the camera
      } else {
        layers.labels.setFrom(null);
        layers.setLift(0.1);
        // Never below the rendered terrain (ion): the eye inside the hill turns the lower half of the view black.
        const tH = info.mode === 'ion' ? scene.globe.getHeight(Cs.Cartographic.fromDegrees(ll.lon, ll.lat)) : undefined;
        const eyeH = Math.max(s.groundM, Number.isFinite(tH) ? tH : -Infinity) + eye;
        viewer.camera.setView({
          destination: Cs.Cartesian3.fromDegrees(ll.lon, ll.lat, eyeH),
          orientation: { heading: s.headingDeg * D2R, pitch: s.pitchDeg * D2R, roll: 0 },
        });
      }

      // Pose -> (GPS noise hook / fusion) -> listeners
      const truth = { lat: ll.lat, lon: ll.lon, headingDeg: s.headingDeg, pitchDeg: s.pitchDeg, groundM: s.groundM, t: now };
      pose = gps.fusePose(truth, now, noiseOn);
      for (const cb of listeners) { try { cb(pose); } catch (e) { console.error(e); } }

      // HUD (guidance every frame, list/status at 4 Hz)
      hud.setGuidance(target ? { ...guidance(pose, target), target } : null);
      if (now - lastUrl > 1000) { lastUrl = now; syncUrl(); }
      if (now - lastSlow > 250 || listDirty || statusDirty) {
        lastSlow = now;
        hud.setHotspots(nearestFirst(hotspots, pose), target?.id ?? null);
        listDirty = false;
        const bufR = bufferRadiusM(pose.accuracyM); // zone grown by the GPS 1-sigma
        hud.setOffLimits(Number.isFinite(offLevel) && offLimitsProximity(pose, offFeatures, offLevel, bufR), bufR);
        if (statusDirty) {
          const notes = [...info.notes, ...errors].join(' · ');
          status({ gpsAccuracyM: pose.accuracyM, tracking: tabletop ? t('tabletop view') : t('simulated walk'), message: notes, error: errors.length > 0 });
          statusDirty = false;
        }
      }
    });

    const api = {
      viewer,
      onPose(cb) { listeners.add(cb); return () => listeners.delete(cb); },
      getPose: () => pose,
      get minimap() { return mini; },
      setTabletop,
      setTarget(hs) { target = hs; mini?.setTarget(hs); listDirty = true; },
      teleport(lat, lon, headingDeg = s.headingDeg) {
        const p = llToEnu(lat, lon, mapper.origin);
        if (!Number.isFinite(p.e) || !Number.isFinite(p.n)) return; // NaN would hang the ground sampling
        s.e = p.e; s.n = p.n; if (Number.isFinite(headingDeg)) s.headingDeg = headingDeg;
      },
      hotspots,
    };
    globalThis.hsSim = api; // automation hook (video recording, debugging)

    if (opts.view === 'tabletop') setTabletop(true, at ? s : { e: 0, n: 0 });

    if (opts.digSession) {
      api.session = followSession({
        session: opts.digSession, editKey: opts.editKey, manifest: m, siteId, getPose: () => pose, parent: app, via: 'sim',
        onSession: (sess) => {
          marks?.update(sess);
          scene.requestRender();
          hotspots = sessionHotspots(allHs, sess, mapper);
          const keep = target && hotspots.find((h) => h.id === target.id);
          if (keep !== target) { target = keep || hotspots[0] || null; mini?.setTarget(target); }
          listDirty = true;
        },
      });
    }

    // Minimap: a second WebGL viewer, whose shader compiles and tile loads would stall the main view while it
    // fills in. Started once the main view's ground tiles are in (at most 6 s) and the page is idle.
    // A failure must not kill the simulator.
    const settled = new Promise((resolve) => {
      let off = null;
      const done = () => {
        if (!off) return;
        off(); off = null; clearTimeout(cap);
        if (globalThis.requestIdleCallback) requestIdleCallback(resolve, { timeout: 1500 }); else setTimeout(resolve, 200);
      };
      const cap = setTimeout(done, 6000);
      off = scene.postRender.addEventListener(() => { if (info.tileset ? info.tileset.tilesLoaded : scene.globe.tilesLoaded) done(); });
      scene.requestRender();
    });
    settled.then(() => createMinimap(miniEl, results, mapper, { googleKey: opts.googleKey, ionToken: opts.ionToken, hotspots: allHs }))
      .then((mm) => {
        mini = mm;
        for (const id of [...m.layers.map((l) => l.id), 'hotspots']) {
          const cb = document.getElementById(`lt-${id}`);
          if (cb) mm.setVisible(id, cb.checked);
        }
        mm.setTarget(target);
        // The minimap adds its own sampled ground to groundM (AR passes 0); ours is ellipsoid metres, so the arrow and
        // target would float ~270 m up and drift off the dose layer in the tilted view.
        api.onPose((p) => mm.update({ ...p, groundM: 0 }));
      })
      .catch((e) => { miniEl.hidden = true; errors.push(`minimap: ${e.message || e}`); statusDirty = true; console.error(e); });

    // Hook for add-ons (the photo-scan layer): the viewer, the site and where its results live.
    let resultsBase = null;
    try { resultsBase = new URL('./', results.base).href; } catch { /* zip: */ }
    globalThis.hotspotsSim = {
      Cs, viewer, tiles: info.tileset || null, siteId, manifest: m, resultsBase, results, layers, mapper,
      layersEl: app.querySelector('.hud-layers'), requestRender: () => viewer.scene.requestRender(), isTabletop: () => tabletop,
    };
    initSimSplat(globalThis.hotspotsSim).catch((e) => console.warn('3D photo scan', e));

    return api;
  } catch (e) {
    console.error(e);
    status({ message: t('Simulator failed: {err}', { err: e?.message || e }), error: true });
    throw e;
  }
}
