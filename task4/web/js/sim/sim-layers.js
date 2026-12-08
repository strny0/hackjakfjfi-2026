// Simulator ground layers (Cesium): the data lie on a sampled ground lattice instead of being draped over trees,
// cars and walls (ClassificationType.BOTH on Google tiles did that, and clampToGround polylines are expensive).
import { enuToLl, llToEnu } from '../core/geo.js';
import { decodeDoseGrid, doseT, fmtDose, hotspotName, pitRadius, rampColor } from '../core/overlay-math.js';
import { GROUND_N, clampN, declutter, doseRgba, gridPoint, gridSize, latticeN, latticeUv, lineParts, makeGround } from './sim-core.js';
import { t } from '../i18n/i18n.js';

const FINE_CELL_M = 2.5;  // then a finer lattice (this cell size, GROUND_N..FINE_N_MAX per side) so the layers hug the
const FINE_N_MAX = 61;    // ground next to the walker
const FINE_N_MAX_PICK = 41; // Google tiles: every sample is a pick render, so fewer
const MESH_CELL_M = 1;    // raster mesh cell (m), MESH_N_MIN..MESH_N_MAX vertices per side
const MESH_N_MIN = 33, MESH_N_MAX = 129;
const LIFT_M = 0.12;      // rasters above the ground
const LINE_LIFT_M = 0.22; // lines and rings above the ground
const BEAM_M = 2.6;       // hotspot beam height (the label sits on top)
const SIM_PICK_ID = { simLayer: true }; // id of every primitive here: exclude it from height sampling

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`cannot load image ${src}`));
    img.src = src;
  });
}

/** Raw ground heights (ellipsoid m) on an n x n lattice, or null where unknown. Google: picks against the tiles; ion:
 *  terrain; open data: 0. `exclude`: objects to ignore when picking. */
async function sampleLattice(viewer, mapper, cornersEnu, exclude, n) {
  const Cs = globalThis.Cesium, info = viewer.hsInfo || { mode: 'open' };
  const cartos = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const p = gridPoint(cornersEnu, latticeUv(i, n), latticeUv(j, n));
      const ll = enuToLl(p.e, p.n, mapper.origin);
      cartos.push(Cs.Cartographic.fromDegrees(ll.lon, ll.lat));
    }
  }
  if (info.mode === 'google' && info.tileset && viewer.scene.sampleHeightSupported) {
    // Each point is a render pass and a pixel read-back on the main thread: one call for the whole lattice froze
    // the page for seconds (17 s for 61 x 61), small chunks keep every task under ~0.1 s.
    const out = [];
    for (let k = 0; k < cartos.length; k += 16) out.push(...await viewer.scene.sampleHeightMostDetailed(cartos.slice(k, k + 16), exclude, 0.2));
    return out.map((c) => (Number.isFinite(c?.height) ? c.height : null));
  }
  if (info.mode === 'ion') {
    const out = await Cs.sampleTerrainMostDetailed(viewer.terrainProvider, cartos);
    return out.map((c) => (Number.isFinite(c?.height) ? c.height : null));
  }
  return cartos.map(() => 0);
}

/** Textured mesh over the survey grid following the ground. image: canvas or image, row 0 = north, grid-aligned. */
function rasterMesh(Cs, image, cornersEnu, mapper, ground, alpha) {
  const n = clampN(gridSize(cornersEnu) / MESH_CELL_M + 1, MESH_N_MIN, MESH_N_MAX);
  const pos = new Float64Array(n * n * 3), nrm = new Float32Array(n * n * 3), st = new Float32Array(n * n * 2);
  const tmp = new Cs.Cartesian3();
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1), v = j / (n - 1), k = j * n + i;
      const p = gridPoint(cornersEnu, u, v), ll = enuToLl(p.e, p.n, mapper.origin);
      const c = Cs.Cartesian3.fromDegrees(ll.lon, ll.lat, ground.uv(u, v) + LIFT_M, undefined, tmp);
      pos.set([c.x, c.y, c.z], k * 3);
      const up = Cs.Ellipsoid.WGS84.geodeticSurfaceNormal(c, new Cs.Cartesian3());
      nrm.set([up.x, up.y, up.z], k * 3);
      st.set([u, v], k * 2);
    }
  }
  const idx = new Uint16Array((n - 1) * (n - 1) * 6);
  let o = 0;
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx.set([a, b, d, a, d, c], o); o += 6;
    }
  }
  const geometry = new Cs.Geometry({
    attributes: {
      position: new Cs.GeometryAttribute({ componentDatatype: Cs.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: pos }),
      normal: new Cs.GeometryAttribute({ componentDatatype: Cs.ComponentDatatype.FLOAT, componentsPerAttribute: 3, values: nrm }),
      st: new Cs.GeometryAttribute({ componentDatatype: Cs.ComponentDatatype.FLOAT, componentsPerAttribute: 2, values: st }),
    },
    indices: idx, primitiveType: Cs.PrimitiveType.TRIANGLES, boundingSphere: Cs.BoundingSphere.fromVertices(pos),
  });
  return new Cs.Primitive({
    geometryInstances: new Cs.GeometryInstance({ geometry, id: SIM_PICK_ID }),
    appearance: new Cs.MaterialAppearance({
      material: Cs.Material.fromType('Image', { image, color: new Cs.Color(1, 1, 1, alpha) }),
      materialSupport: Cs.MaterialAppearance.MaterialSupport.TEXTURED, translucent: true, flat: true, faceForward: true,
      vertexShaderSource: depthBiasVs(Cs),
    }),
    // Pickable, so scene.sampleHeight can skip it by SIM_PICK_ID: unpickable it still writes the depth the sampling
    // reads, and the walker and the fine ground lattice would stand on the drape.
    asynchronous: false, allowPicking: true, compressVertices: false,
  });
}

/** The textured appearance's vertex shader, with each vertex moved toward the eye along its view ray by 1.5 % of its
 *  distance (at most 3 m): the same pixel, only nearer in depth. Rendered terrain / tiles get coarser with distance than
 *  the sampled heights, so a fixed lift that hugs the ground next to the walker is swallowed 30 m away; this is not. */
let biasVs = null;
function depthBiasVs(Cs) {
  if (biasVs) return biasVs;
  const src = Cs.MaterialAppearance.MaterialSupport.TEXTURED.vertexShaderSource;
  const end = 'gl_Position = czm_modelViewProjectionRelativeToEye * p;';
  // Perspective views only: the orthographic pass of scene.sampleHeight would see the drape lifted.
  biasVs = !src.includes(end) ? src : src.replace(end, `vec4 pe = czm_modelViewRelativeToEye * p;
    float dist = length(pe.xyz);
    if (czm_projection[3][3] == 0.0) pe.xyz *= 1.0 - min(0.015, 3.0 / max(dist, 1.0));
    gl_Position = czm_projection * pe;`);
  return biasVs;
}

/** Dose canvas (AR colours and fade) from the layer's log10 grid. */
function doseCanvas(grid, legend) {
  const g = decodeDoseGrid(grid);
  const min = legend?.min > 0 ? legend.min : 10 ** g.min, max = legend?.max > min ? legend.max : 10 ** g.max;
  const img = doseRgba(g, min, max, 4);
  const cv = document.createElement('canvas');
  cv.width = img.width; cv.height = img.height;
  cv.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  return cv;
}

/** The dose canvas as the pipeline drew it (export_app.dose_textures dose_sim.png, the same pixels; ~13 ms to load
 *  instead of ~100 ms at a 6x CPU throttle), else drawn here. */
async function doseImage(results, l) {
  if (l.textures?.sim) {
    try { return await loadImage(results.url(l.textures.sim)); }
    catch (e) { console.warn(`${l.textures.sim}: ${e.message || e}: drawing the dose canvas`); }
  } else console.warn('no precomputed sim dose image in the results: drawing the dose canvas');
  return doseCanvas(await results.json(l.data.file), l.legend);
}

const css = (rgb, a = 1) => `rgba(${rgb.map((x) => Math.round(x * 255)).join(',')},${a})`;

/** Built at once on flat ground at baseHeight, rebuilt on the sampled ground when it arrives and on rebuild() (Google ->
 *  open data switch). hotspots: mapped [{id, lat, lon, peak_uSv_h, radius_m, ...}] (site coords). */
export async function addSimLayers(viewer, results, mapper, { hotspots = [], lineWidth = 3, labelsEl = null, baseHeight = 0 } = {}) {
  const Cs = globalThis.Cesium, scene = viewer.scene, m = results.manifest;
  const cornersEnu = m.grid.corners_wgs84.map(([lon, lat]) => mapper.toEnu(lat, lon));
  const errors = [];
  const vis = new Map(m.layers.map((l) => [l.id, l.visible !== false]));
  vis.set('hotspots', true);
  const doseL = m.layers.find((l) => l.id === 'dose') || m.layers.find((l) => l.kind === 'raster' && l.data?.file);
  const lo = doseL?.legend?.min > 0 ? doseL.legend.min : 0.1, hi = doseL?.legend?.max > lo ? doseL.legend.max : 100;
  const hot = (h) => rampColor(doseT(h.peak_uSv_h, lo, hi));

  // Inputs loaded once: images / dose canvases and line features.
  const images = new Map(), lines = new Map();
  await Promise.all(m.layers.map(async (l) => {
    try {
      if (l.kind === 'raster') {
        if (l.data?.file && l.data.encoding === 'log10-json') images.set(l.id, { image: await doseImage(results, l), alpha: 1 });
        else images.set(l.id, { image: await loadImage(results.url(l.file)), alpha: 0.75 });
      } else if (l.kind === 'lines') {
        lines.set(l.id, { layer: l, gj: await results.json(l.file) });
      }
    } catch (e) { errors.push(`${l.id}: ${e.message || e}`); }
  }));

  let root = null, sampled = false, ground = makeGround(new Array(GROUND_N * GROUND_N).fill(baseHeight), cornersEnu);
  const parts = new Map(); // layer id -> [primitive]
  const at = (lat, lon, lift) => {
    const p = mapper.toEnu(lat, lon); // survey lat/lon -> site ENU
    const ll = enuToLl(p.e, p.n, mapper.origin);
    return Cs.Cartesian3.fromDegrees(ll.lon, ll.lat, (ground.at(p.e, p.n) ?? ground.uv(0.5, 0.5)) + lift);
  };
  const siteAt = (lat, lon, lift) => { // site lat/lon (hotspots are mapped already)
    const p = enuToLlInv(lat, lon);
    return Cs.Cartesian3.fromDegrees(lon, lat, (ground.at(p.e, p.n) ?? ground.uv(0.5, 0.5)) + lift);
  };
  const enuToLlInv = (lat, lon) => llToEnu(lat, lon, mapper.origin); // site lat/lon -> site ENU

  // Extra lift (m) of everything along the site's up: rendered terrain / tiles far from the camera are coarser than
  // the sampled heights and would swallow the layers, so the tabletop lifts them a bit (setLift).
  const o = Cs.Cartesian3.fromDegrees(mapper.origin.lon, mapper.origin.lat, 0);
  const up = Cs.Ellipsoid.WGS84.geodeticSurfaceNormal(o, new Cs.Cartesian3());
  let lift = 0;
  const liftMatrix = () => Cs.Matrix4.fromTranslation(Cs.Cartesian3.multiplyByScalar(up, lift, new Cs.Cartesian3()));

  function build() {
    if (root) scene.primitives.remove(root); // destroys the old primitives
    root = scene.primitives.add(new Cs.PrimitiveCollection());
    parts.clear();
    const put = (id, prim) => {
      prim.show = vis.get(id) !== false;
      prim.modelMatrix = liftMatrix();
      root.add(prim);
      (parts.get(id) || parts.set(id, []).get(id)).push(prim);
    };
    for (const l of m.layers) {
      const img = images.get(l.id);
      if (img) { put(l.id, rasterMesh(Cs, img.image, cornersEnu, mapper, ground, img.alpha)); continue; }
      const ln = lines.get(l.id);
      if (!ln) continue;
      const col = new Cs.PolylineCollection();
      const mats = new Map();
      for (const f of ln.gj.features || []) {
        const key = String(f.properties?.[l.property]);
        const cssCol = l.colors?.[key] ?? l.color ?? '#ffffff';
        if (!mats.has(cssCol)) mats.set(cssCol, Cs.Material.fromType('Color', { color: Cs.Color.fromCssColorString(cssCol) }));
        for (const part of lineParts(f.geometry)) {
          if (part.length < 2) continue;
          col.add({ positions: part.map(([lon, lat]) => at(lat, lon, LINE_LIFT_M)), width: lineWidth, material: mats.get(cssCol), id: SIM_PICK_ID });
        }
      }
      put(l.id, col);
    }
    // Hotspots: a ring at the dig radius and a light beam, in the dose colour of their peak.
    const hs = new Cs.PolylineCollection();
    for (const h of hotspots) {
      const c = hot(h), color = new Cs.Color(c[0], c[1], c[2], 1);
      const r = pitRadius(h, mapper), p0 = enuToLlInv(h.lat, h.lon), ring = [];
      for (let i = 0; i <= 64; i++) {
        const a = (i / 64) * 2 * Math.PI, ll = enuToLl(p0.e + r * Math.sin(a), p0.n + r * Math.cos(a), mapper.origin);
        ring.push(siteAt(ll.lat, ll.lon, LINE_LIFT_M));
      }
      hs.add({ positions: ring, width: lineWidth + 1, material: Cs.Material.fromType('Color', { color }), id: SIM_PICK_ID });
      hs.add({ positions: [siteAt(h.lat, h.lon, 0), siteAt(h.lat, h.lon, BEAM_M)], width: 10, id: SIM_PICK_ID,
        material: Cs.Material.fromType('PolylineGlow', { color, glowPower: 0.3, taperPower: 1 }) });
    }
    put('hotspots', hs);
    labels.place(hotspots.map((h) => ({ id: h.id, pos: siteAt(h.lat, h.lon, BEAM_M + 0.2) })));
    scene.requestRender();
  }

  const labels = makeLabels(viewer, labelsEl, hotspots, hot);
  build();

  // Sample the real ground, then rebuild on it: a quick coarse lattice first (`ready`: the walker can start), then a
  // fine one in the background so the layers hug the ground next to the walker. Our own primitives are excluded by
  // their pick id, the 3D photo scan (sim-splat.js) by its tilesets.
  const fineN = () => latticeN(cornersEnu, FINE_CELL_M, GROUND_N, viewer.hsInfo?.mode === 'google' ? FINE_N_MAX_PICK : FINE_N_MAX);
  const splatSets = () => { const sc = globalThis.simSplat?.state?.scan; return sc ? [sc.ts, sc.haze].filter(Boolean) : []; };
  let gen = 0;
  async function samplePass(n, g) {
    const raw = await sampleLattice(viewer, mapper, cornersEnu, [SIM_PICK_ID, ...splatSets()], n);
    if (g !== gen) return false; // a rebuild() started over
    ground = makeGround(raw, cornersEnu, n, viewer.hsInfo?.mode === 'ion');
    sampled = true;
    build();
    return true;
  }
  function resample() {
    const g = ++gen;
    const coarse = samplePass(GROUND_N, g).catch((e) => { errors.push(`ground: ${e.message || e}`); build(); return false; });
    const fine = () => fineN() > GROUND_N && (viewer.hsInfo?.mode || 'open') !== 'open';
    coarse.then((ok) => (ok && fine() ? samplePass(fineN(), g) : null)).catch((e) => console.warn('fine ground', e));
    return coarse;
  }
  const ready = resample();

  return {
    errors,
    ready,
    labels,
    exclude: [SIM_PICK_ID],
    /** Ground height (ellipsoid m) at site ENU (e, n) from the sampled lattice, null off it or before it is in. */
    groundAt: (e, n) => (sampled ? ground.at(e, n) : null),
    rebuild: () => { sampled = false; ground = makeGround(new Array(GROUND_N * GROUND_N).fill(0), cornersEnu); build(); return resample(); },
    /** Lift all layers by m metres (0: on the sampled ground). Cheap: no rebuild. */
    setLift(m) {
      if (Math.abs(m - lift) < 0.02) return;
      lift = m;
      for (const list of parts.values()) for (const p of list) p.modelMatrix = liftMatrix();
      scene.requestRender();
    },
    setVisible(id, on) {
      vis.set(id, !!on);
      for (const p of parts.get(id) || []) p.show = !!on;
      if (id === 'hotspots') labels.show(!!on);
      scene.requestRender();
    },
  };
}

/** HTML labels over the viewer, placed each rendered frame (call update() from scene.postRender). */
function makeLabels(viewer, el, hotspots, hot) {
  const Cs = globalThis.Cesium, scene = viewer.scene;
  if (!el) return { place() {}, update() {}, setFrom() {}, show() {} };
  const toWin = Cs.SceneTransforms.worldToWindowCoordinates || Cs.SceneTransforms.wgs84ToWindowCoordinates;
  const items = hotspots.map((h) => {
    const div = document.createElement('div');
    div.className = 'sim-label';
    const c = hot(h);
    div.style.setProperty('--hot', css(c));
    const kick = Object.assign(document.createElement('b'), { textContent: `#${h.id}` });
    const name = Object.assign(document.createElement('span'), { className: 'sim-label-name', textContent: hotspotName(h, t('Unidentified')) });
    const dose = Object.assign(document.createElement('span'), { className: 'sim-label-dose', textContent: fmtDose(h.peak_uSv_h) });
    const dist = Object.assign(document.createElement('span'), { className: 'sim-label-dist' });
    const top = document.createElement('div');
    top.append(kick, name);
    const bottom = document.createElement('div');
    bottom.append(dose, dist);
    div.append(top, bottom);
    el.append(div);
    return { id: h.id, div, dist, pos: null, shown: null, lastD: null, x: NaN, y: NaN };
  });
  let on = true, from = null;
  const win = new Cs.Cartesian2(), rel = new Cs.Cartesian3();
  return {
    place(list) { for (const it of items) it.pos = list.find((p) => p.id === it.id)?.pos ?? null; },
    show(v) { on = v; el.hidden = !v; },
    /** Distances from this point (the walker in the tabletop view); null: from the camera. */
    setFrom(pos) { from = pos ? Cs.Cartesian3.clone(pos, from || undefined) : null; },
    update() {
      if (!on) return;
      const cam = scene.camera, w = el.clientWidth, hgt = el.clientHeight, vis = [];
      for (const it of items) {
        it.ok = false;
        if (!it.pos) continue;
        Cs.Cartesian3.subtract(it.pos, cam.positionWC, rel);
        const ahead = Cs.Cartesian3.dot(rel, cam.directionWC);
        const p = ahead > 0.5 ? toWin(scene, it.pos, win) : null;
        if (!(p && p.x > -100 && p.y > -60 && p.x < w + 100 && p.y < hgt + 60)) continue;
        it.ok = true;
        it.ax = Math.round(p.x); it.ay = Math.round(p.y);
        it.div.style.opacity = Cs.Cartesian3.magnitude(rel) > 250 ? '0.55' : '';
        const d = from ? Cs.Cartesian3.distance(it.pos, from) : Cs.Cartesian3.magnitude(rel);
        const dr = d < 10 ? Math.round(d * 10) / 10 : Math.round(d);
        if (dr !== it.lastD) { it.dist.textContent = d < 10 ? `${dr.toFixed(1)} m` : `${dr} m`; it.lastD = dr; it.w = 0; }
        if (!it.w || it.shown !== true) { it.w = it.div.offsetWidth; it.h = it.div.offsetHeight + 6; }
        vis.push(it);
      }
      const ys = declutter(vis, 64); // 64: under the status pills when the beam top is above the screen
      vis.forEach((it, k) => {
        const y = ys[k], stem = it.ay - y;
        if (it.ax !== it.x || y !== it.y) {
          it.div.style.transform = `translate(${it.ax}px, ${y}px) translate(-50%, -100%)`;
          it.div.style.setProperty('--stem', `${stem}px`);
          it.div.classList.toggle('moved', stem > 0);
          it.x = it.ax; it.y = y;
        }
      });
      for (const it of items) if (it.ok !== it.shown) { it.div.style.visibility = it.ok ? '' : 'hidden'; it.shown = it.ok; }
    },
  };
}

let styled = false;
/** The labels' container over the viewer (z-index over every canvas in it, under the HUD). */
export function labelsLayer(viewEl) {
  if (!styled) {
    styled = true;
    const st = document.createElement('style');
    st.textContent = `
#sim-labels { position: absolute; inset: 0; z-index: 6; pointer-events: none; overflow: hidden; contain: strict; }
#sim-labels .sim-label { position: absolute; left: 0; top: 0; will-change: transform; padding: 5px 10px 6px; border-radius: 10px;
  background: rgba(16, 18, 24, .78); box-shadow: 0 2px 10px rgba(0, 0, 0, .35), inset 0 0 0 1px rgba(255, 255, 255, .12);
  border-left: 3px solid var(--hot); color: #fff; font: 600 14px/1.25 system-ui, -apple-system, 'Segoe UI', sans-serif;
  white-space: nowrap; -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility; margin-top: -6px; }
#sim-labels .sim-label b { color: var(--hot); margin-right: 6px; font-weight: 700; }
#sim-labels .sim-label-dose { font-weight: 700; }
#sim-labels .sim-label-dist { margin-left: 8px; color: rgba(235, 235, 245, .74); font-weight: 500; font-size: 12.5px; }
#sim-labels .sim-label::after { content: ''; position: absolute; left: 50%; bottom: -6px; margin-left: -6px; border: 6px solid transparent;
  border-bottom: 0; border-top-color: rgba(16, 18, 24, .78); }
#sim-labels .sim-label.moved::after { display: none; }
#sim-labels .sim-label.moved::before { content: ''; position: absolute; left: 50%; top: 100%; width: 2px; margin-left: -1px;
  height: calc(var(--stem, 0px) + 6px); background: var(--hot); opacity: .85; }
`;
    document.head.append(st);
  }
  const el = document.createElement('div');
  el.id = 'sim-labels';
  viewEl.append(el);
  return el;
}
