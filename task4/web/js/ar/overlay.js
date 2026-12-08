// Ground overlay as a THREE.Group (x = east, y = up, z = -north, origin = site centre): the HD dose shader quad
// (or the PNG fallback), contour lines and labels, dig pits, stake-out pegs, the ALARA route and the zone buffer.
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { siteMapper } from '../core/geo.js';
import { alaraRoute, bufferSegments } from '../core/alara.js';
import { decodeDoseGrid, doseT, makeDoseSampler, pitSpec, rampLut, stakeoutPegs } from '../core/overlay-math.js';
import { COLLAR_FRAG, COLLAR_VERT, DOSE_FRAG, DOSE_VERT, PIT_FRAG, PIT_VERT } from './overlay-shaders.js';
import { labelSprite } from './overlay-labels.js';
import { collarExtents, contourLabelSpots, enuParts, lineParts, routePositions } from './overlay-geom.js';

// Draw order (transparent, by renderOrder): dose 1, lines 10+, collar 20, pit 21, stems 22, route 23,
// contour labels 30, pit labels 31.

const LINE_Y = 0.02;        // 2 cm above ground
const ROUTE_Y = 0.03;       // 3 cm above ground
const ROUTE_STEP_M = 0.5;   // route line piece length (see setRoute)
const BUFFER_Y = 0.025;     // off-limits + position uncertainty line (setZoneBuffer)
const LINE_WIDTH_M = 0.12;  // world-unit line width
const LAYER_DY = 0.002;     // raster stacking (2 mm per layer) on top of polygonOffset
const DEFAULT_LEVELS = { 1: '#ffd400', 10: '#ff7f00', 100: '#d7191c' };

const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const toV3 = (enu, y) => new THREE.Vector3(enu.e, y, -enu.n);
function LAYER_Y(i) { return i * LAYER_DY; }

// ALARA route and zone buffer in a module worker (alara-worker.js): alaraRoute takes 16-20 ms warm and 70-89 ms cold at
// 6x CPU, too long for a frame. Without workers (node), or when the worker fails to load or does not answer within
// ALARA_TIMEOUT_MS, the same call runs inline on a later task. call() returns a Promise; dispose() ends the worker.
const ALARA_TIMEOUT_MS = 10000;
function alaraClient(grid, corners, rings) {
  const run = (m) => (m.op === 'route' ? alaraRoute(grid, corners, m.start, m.goal, m.opts) : bufferSegments(rings, m.rM));
  const inline = (m) => new Promise((res, rej) => setTimeout(() => { try { res(run(m)); } catch (e) { rej(e); } }, 0));
  const jobs = new Map();
  let w = null, off = typeof Worker === 'undefined', seq = 0;
  const drop = (why) => {
    if (!off) console.warn('ALARA worker off, inline from now:', why);
    off = true;
    try { w?.terminate(); } catch { /* gone */ }
    w = null;
    const pending = [...jobs.values()];
    jobs.clear();
    for (const j of pending) j.fallback();
  };
  return {
    call(m) {
      if (!off && !w) {
        try {
          w = new Worker(new URL('./alara-worker.js', import.meta.url), { type: 'module' });
          w.onmessage = (e) => {
            const j = jobs.get(e.data?.id);
            if (!j) return;
            jobs.delete(e.data.id); clearTimeout(j.timer);
            if (e.data.error) j.reject(new Error(e.data.error)); else j.resolve(e.data.r);
          };
          w.onerror = (e) => { e.preventDefault?.(); drop(e.message || 'worker error'); };
          w.postMessage({ op: 'init', grid: { nx: grid.nx, ny: grid.ny, value: grid.value, mask: grid.mask }, corners, rings });
        } catch (e) { drop(String(e?.message || e)); }
      }
      if (!w) return inline(m);
      return new Promise((resolve, reject) => {
        const id = ++seq;
        const j = { resolve, reject, fallback: () => { clearTimeout(j.timer); inline(m).then(resolve, reject); } };
        j.timer = setTimeout(() => { if (jobs.has(id)) drop('timeout'); }, ALARA_TIMEOUT_MS);
        jobs.set(id, j);
        try { w.postMessage({ id, ...m }); } catch (e) { jobs.delete(id); drop(String(e?.message || e)); j.fallback(); }
      });
    },
    dispose() {
      off = true;
      try { w?.terminate(); } catch { /* gone */ }
      w = null;
      for (const j of jobs.values()) clearTimeout(j.timer);
      jobs.clear();
    },
  };
}

function quadGeometry(results, mapper, y) {
  const c = results.manifest.grid.corners_wgs84.map(([lon, lat]) => toV3(mapper.toEnu(lat, lon), y));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(c.flatMap((v) => [v.x, v.y, v.z]), 3)); // SW SE NE NW
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]); // CCW seen from above (+y)
  return geo;
}

let _blank = null;
/** 1x1 transparent stand-in for a raster not loaded yet: the material keeps its map (same shader program). */
function blankTexture() {
  _blank ??= Object.assign(new THREE.DataTexture(new Uint8Array(4), 1, 1), { needsUpdate: true, colorSpace: THREE.SRGBColorSpace });
  return _blank;
}

/** lazy: leave the PNG unloaded until mesh.userData.load() (setLayerVisible on). */
function rasterLayer(layer, results, mapper, index, lazy = false) {
  const load = () => {
    const tex = new THREE.TextureLoader().load(results.url(layer.file));
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };
  const mat = new THREE.MeshBasicMaterial({
    map: lazy ? blankTexture() : load(), transparent: true, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -1 - index, polygonOffsetUnits: -1 - index,
  });
  const mesh = new THREE.Mesh(quadGeometry(results, mapper, LAYER_Y(index)), mat);
  mesh.renderOrder = 1 + index;
  if (lazy) mesh.userData.load = () => { mat.map = load(); };
  return mesh;
}

function linesLayer(gj, layer, mapper, index) {
  const byColor = new Map();
  for (const f of gj.features || []) {
    const key = String(f.properties?.[layer.property]);
    const color = layer.colors?.[key] ?? layer.color ?? '#ffffff';
    if (!byColor.has(color)) byColor.set(color, []);
    const arr = byColor.get(color);
    for (const part of lineParts(f.geometry)) {
      for (let i = 0; i + 1 < part.length; i++) {
        for (const [lon, lat] of [part[i], part[i + 1]]) {
          const v = toV3(mapper.toEnu(lat, lon), LINE_Y + LAYER_Y(index));
          arr.push(v.x, v.y, v.z);
        }
      }
    }
  }
  const g = new THREE.Group();
  for (const [color, pos] of byColor) {
    if (!pos.length) continue;
    const geo = new LineSegmentsGeometry();
    geo.setPositions(pos);
    const mat = new LineMaterial({ color: new THREE.Color(color), linewidth: LINE_WIDTH_M * mapper.markScale, worldUnits: true, transparent: true, depthWrite: false });
    const l = new LineSegments2(geo, mat);
    l.renderOrder = 10 + index;
    g.add(l);
  }
  return g;
}

function lutTexture() {
  const t = new THREE.DataTexture(rampLut(256), 256, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}


/** Line / ring width unit in device px. Called from each shared-uniform mesh's onBeforeRender (dose, pits,
 *  collar) so it stays current when any one of them is hidden. */
const updatePx = (u, renderer) => { u.uPx.value = renderer.xr.isPresenting ? 1.5 : renderer.getPixelRatio(); };

function hdDoseMesh(layer, g, results, mapper, shared, levels) {
  const half = new Uint16Array(g.nx * g.ny * 2);
  for (let i = 0; i < g.nx * g.ny; i++) {
    half[2 * i] = THREE.DataUtils.toHalfFloat(g.value[i]);
    half[2 * i + 1] = THREE.DataUtils.toHalfFloat(g.mask[i]);
  }
  const tex = new THREE.DataTexture(half, g.nx, g.ny, THREE.RGFormat, THREE.HalfFloatType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  const lg = layer.legend ?? {};
  const lmin = lg.min > 0 ? Math.log10(lg.min) : g.min, lmax = lg.max > lg.min ? Math.log10(lg.max) : g.max;
  const lv = levels.slice(0, 4);
  const u = shared.uniforms;
  Object.assign(u, {
    uField: { value: tex }, uSize: { value: new THREE.Vector2(g.nx, g.ny) },
    uLmin: { value: lmin }, uLmax: { value: lmax > lmin ? lmax : lmin + 1 },
    uLevels: { value: new THREE.Vector4(...[0, 1, 2, 3].map((i) => (lv[i] ? Math.log10(lv[i].level) : 99))) },
    uNLevels: { value: lv.length },
    // sRGB end to end (no colour-space conversion), matching the PNG / CSS legend
    uLevelCol: { value: [0, 1, 2, 3].map((i) => new THREE.Vector3(...hexRgb(lv[i]?.color ?? '#ffffff'))) },
  });
  const mat = new THREE.ShaderMaterial({
    uniforms: u, vertexShader: DOSE_VERT, fragmentShader: DOSE_FRAG,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  const mesh = new THREE.Mesh(quadGeometry(results, mapper, 0.004), mat);
  mesh.name = 'dose-hd';
  mesh.renderOrder = 1;
  mesh.frustumCulled = false;
  mesh.onBeforeRender = (renderer) => updatePx(u, renderer);
  return mesh;
}


const SEG = 64;

/** Polar grid (rings x SEG) around each pit, merged; index winding faces +y. attrs(pit, rho, cos, sin) -> per-vertex data. */
function polarMesh(pits, rhosOf, attrs) {
  const pos = [], idx = [], extra = new Map();
  let base = 0;
  for (const p of pits) {
    const rhos = rhosOf(p);
    for (const rho of rhos) {
      for (let j = 0; j <= SEG; j++) {
        const a = (j / SEG) * 2 * Math.PI, cx = Math.cos(a), sz = Math.sin(a);
        pos.push(p.x + p.radius * rho * cx, 0, p.z + p.radius * rho * sz);
        for (const [name, vals] of Object.entries(attrs(p, rho, cx, sz))) {
          if (!extra.has(name)) extra.set(name, { size: vals.length, data: [] });
          extra.get(name).data.push(...vals);
        }
      }
    }
    const row = SEG + 1;
    for (let i = 0; i + 1 < rhos.length; i++) {
      for (let j = 0; j < SEG; j++) {
        const a = base + i * row + j, b = a + row, c = b + 1, d = a + 1;
        idx.push(a, c, b, a, d, c);
      }
    }
    base += rhos.length * row;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  for (const [name, { size, data }] of extra) geo.setAttribute(name, new THREE.Float32BufferAttribute(data, size));
  geo.setIndex(idx);
  return geo;
}

const css = (rgb, a = 1) => `rgba(${rgb.map((v) => Math.round(v * 255)).join(',')},${a})`;
const _cam = new THREE.Vector3(), _inv = new THREE.Matrix4();

function pitsLayer(gj, mapper, shared, legend) {
  const group = new THREE.Group();
  const pitsG = new THREE.Group(); pitsG.name = 'pits';
  const labelsG = new THREE.Group(); labelsG.name = 'labels';
  group.add(pitsG, labelsG);
  const feats = [...(gj?.features || [])].sort((a, b) => (b.properties.peak_uSv_h ?? 0) - (a.properties.peak_uSv_h ?? 0));
  const pits = feats.map((f, i) => {
    const [lon, lat] = f.geometry.coordinates;
    const { e, n } = mapper.toEnu(lat, lon);
    const spec = pitSpec(f.properties, mapper);
    const t = doseT(f.properties.peak_uSv_h, legend?.min ?? 0.1, legend?.max ?? 100);
    return { ...spec, i, id: f.properties.id, props: f.properties, e, n, x: e, z: -n, t };
  });
  collarExtents(pits).forEach((out, i) => { pits[i].out = out; });
  const u = shared.uniforms;
  const lab = { index: new Map(), sprites: [] };
  if (pits.length) {
    const pitRhos = Array.from({ length: 23 }, (_, i) => (i / 22) ** 0.8);
    const pitGeo = polarMesh(pits, () => pitRhos, (p, rho, cx, sz) => ({
      aPit: [rho, p.i, p.depth, p.radius], aDir: [cx, sz], aInfo: [p.depthKnown ? 1 : 0, p.t],
    }));
    const pit = new THREE.Mesh(pitGeo, new THREE.ShaderMaterial({
      uniforms: u, vertexShader: PIT_VERT, fragmentShader: PIT_FRAG, transparent: true, depthWrite: true,
    }));
    pit.name = 'pit-mesh'; pit.renderOrder = 21; pit.frustumCulled = false;
    u.uCamLocal ??= { value: new THREE.Vector3() };
    pit.onBeforeRender = (renderer, scene, camera) => {
      updatePx(u, renderer);
      u.uTime.value = performance.now() / 1000;
      _cam.setFromMatrixPosition(camera.matrixWorld);
      u.uCamLocal.value.copy(_cam).applyMatrix4(_inv.copy(pit.matrixWorld).invert());
    };
    const collarGeo = polarMesh(pits, (p) => [0, 0.03, 0.08, 0.15, 0.25, 0.4, 0.6, 0.85, 1].map((s) => 1 + s * (p.out - 1)),
      (p, rho) => ({ aRim: [rho, p.i, p.t, p.out] }));
    const collar = new THREE.Mesh(collarGeo, new THREE.ShaderMaterial({
      uniforms: u, vertexShader: COLLAR_VERT, fragmentShader: COLLAR_FRAG, transparent: true, depthWrite: true,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, // a hair behind coplanar ground marks
    }));
    collar.name = 'pit-collar'; collar.renderOrder = 20; collar.frustumCulled = false;
    collar.onBeforeRender = (renderer) => updatePx(u, renderer);
    const labelY = Math.max(0.22, 1.15 * mapper.markScale);
    const stemPos = pits.flatMap((p) => [p.x, -p.depth, p.z, p.x, labelY, p.z]);
    const stemGeo = new THREE.BufferGeometry();
    stemGeo.setAttribute('position', new THREE.Float32BufferAttribute(stemPos, 3));
    const stems = new THREE.LineSegments(stemGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75, depthWrite: false }));
    stems.name = 'pit-stems'; stems.renderOrder = 22; stems.frustumCulled = false;
    pitsG.add(collar, pit, stems);
    for (const p of pits) {
      const hot = css(rampColorOf(p.t));
      const s = labelSprite([
        { text: p.label.kicker, size: 22, weight: 700, color: hot, track: 2.5 },
        { text: p.label.title, size: 44, weight: 600, color: '#ffffff' },
        { text: p.label.detail, size: 30, weight: 500, color: 'rgba(235,235,245,0.62)' },
      ], {}, { k: 0.055, min: 0.045, max: 1.4 });
      s.position.set(p.x, labelY, p.z);
      s.renderOrder = 31;
      s.name = `pit-label-${p.id}`;
      labelsG.add(s);
      lab.sprites.push({ id: p.id, sprite: s });
      // Compat marker (former hotspot group): name + feature properties in userData.
      const m = new THREE.Object3D();
      m.name = `hotspot-${p.id}`;
      m.userData = { ...p.props, e: p.e, n: p.n };
      m.position.set(p.x, 0, p.z);
      pitsG.add(m);
      lab.index.set(p.id, p.i);
    }
  }
  return { group, pitsG, labelsG, lab, pits };
}

let _lutCache = null;
function rampColorOf(t) {
  _lutCache ??= rampLut(256);
  const i = Math.round(Math.min(1, Math.max(0, t)) * 255) * 4;
  return [_lutCache[i] / 255, _lutCache[i + 1] / 255, _lutCache[i + 2] / 255];
}

/** Value pills on the isolines ("10 µSv/h"), placed away from the pits (contourLabelSpots). */
function contourLabels(gj, layer, mapper, pits) {
  const g = new THREE.Group();
  g.name = 'contour-labels';
  const parts = (gj.features || []).flatMap((f) => {
    const level = Number(f.properties?.[layer.property]);
    return Number.isFinite(level) ? enuParts({ features: [f] }, mapper).map((pts) => ({ level, pts })) : [];
  });
  for (const { level, e, n } of contourLabelSpots(parts, pits, 3 * mapper.scale)) {
    const color = layer.colors?.[String(level)] ?? layer.color ?? '#ffffff';
    const s = labelSprite([{ text: `${Number(level.toPrecision(3))} µSv/h`, size: 30, weight: 600, color: '#fff' }], { dot: color, padX: 20, padY: 12 },
      { k: 0.032, min: 0.025, max: 0.7 });
    s.position.set(e, 0.02 * mapper.markScale, -n);
    s.renderOrder = 30;
    g.add(s);
  }
  return g;
}

/** Stake-out pegs on the raw off-limits contour: orange posts with number labels, added to g on the first
 *  setLayer(root, 'pegs', true). */
function pegsLayer(gj, level, mapper, g) {
  const rings = enuParts(gj, mapper, (p) => p.smoothed === false && Number(p.level_uSv_h) === level)
    .map((ring) => ring.map((p) => ({ x: p.e, z: -p.n })));
  const pegs = stakeoutPegs(rings, 3 * mapper.scale);
  if (!pegs.length) return g;
  const h = mapper.markScale, w = 0.04 * h;
  const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(w, h, w), new THREE.MeshBasicMaterial({ color: 0xff6a00 }), pegs.length);
  posts.frustumCulled = false;
  const mx = new THREE.Matrix4();
  pegs.forEach((p, i) => {
    posts.setMatrixAt(i, mx.makeTranslation(p.x, h / 2, p.z));
    const s = labelSprite([{ text: String(p.n), size: 44, weight: 700, color: '#ffffff' }], { dot: '#ff6a00', padX: 16, padY: 10 },
      { k: 0.04, min: 0.03, max: 0.5 });
    s.position.set(p.x, h, p.z);
    s.renderOrder = 31;
    g.add(s);
  });
  posts.renderOrder = 22;
  g.add(posts);
  return g;
}

/** Returns Promise<THREE.Group>. visible: Set of layer ids (default: manifest `visible` flags; "hotspots" = pits).
 *  hd: false skips the HD dose shader (PNG dose + line contours instead).
 *  lazy (default = hd): hidden rasters / lines layers are loaded on their first setLayerVisible(on). */
export async function buildOverlay(results, siteId, { visible, hd: useHd = true, lazy = useHd } = {}) {
  const m = results.manifest;
  const mapper = siteMapper(m, siteId);
  const root = new THREE.Group();
  root.name = 'overlay';
  root.userData.mapper = mapper;
  const vis = visible ?? new Set([...m.layers.filter((l) => l.visible).map((l) => l.id), 'hotspots']);
  const shared = {
    uniforms: {
      uLut: { value: lutTexture() }, uOpacity: { value: 1 }, uShowDose: { value: 1 }, uShowContours: { value: 1 },
      uPx: { value: 1 }, uTime: { value: 0 }, uPulse: { value: 0 }, uFocus: { value: -1 },
      uRingStep: { value: 0.1 * mapper.markScale }, uPitOpacity: { value: 1 },
    },
  };
  const doseL = m.layers.find((l) => l.id === 'dose' && l.kind === 'raster');
  const isoL = m.layers.find((l) => l.id === 'isolines' && l.kind === 'lines');
  let grid = null;
  if (useHd && doseL?.data?.file && doseL.data.encoding === 'log10-json') {
    // decode inside the try: a malformed grid must fall back to the PNG path, not break the overlay
    try { grid = decodeDoseGrid(await results.json(doseL.data.file)); } catch (e) { console.warn('dose grid unavailable, PNG fallback', e); }
  }
  const isoGj = isoL ? await results.json(isoL.file).catch(() => null) : null;
  const hsGj = m.hotspots ? await results.json(m.hotspots).catch(() => null) : null;
  const hs = pitsLayer(hsGj, mapper, shared, doseL?.legend);
  const levels = Object.entries(isoL?.colors ?? DEFAULT_LEVELS).map(([k, color]) => ({ level: Number(k), color }))
    .filter((l) => l.level > 0).sort((a, b) => a.level - b.level);
  const hd = { shared, state: { dose: true, contours: true, pits: true, labels: true, pegs: false, route: false, buffer: true }, dose: null, contourLabels: null, low: false, ...hs };
  hd.pegsG = new THREE.Group();
  hd.pegsG.name = 'pegs';
  hd.pegsG.visible = false;
  hd.buildPegs = () => { hd.buildPegs = null; pegsLayer(isoGj, Number(m.off_limits_uSv_h), mapper, hd.pegsG); };
  hd.routeG = new THREE.Group();
  hd.routeG.name = 'route';
  hd.routeG.visible = false;
  hd.routeW = LINE_WIDTH_M * mapper.markScale;
  hd.bufferG = new THREE.Group();
  hd.bufferG.name = 'offlimits-buffer';
  hd.bufferR = 0;
  hd.bufferSegs = new Map(); // rM -> bufferSegments (setZoneBuffer)
  const offLevel = Number(m.off_limits_uSv_h); // off-limits rings in site ENU [[e, n], ...] for setZoneBuffer
  hd.offRings = enuParts(isoGj, mapper, (p) => Number(p.level_uSv_h ?? p.level) === offLevel).map((ring) => ring.map((p) => [p.e, p.n]));
  root.userData.hd = hd;
  let i = 0;
  for (const layer of m.layers) {
    let g;
    if (layer === doseL && grid) g = hd.dose = hdDoseMesh(layer, grid, results, mapper, shared, levels);
    else if (layer === isoL && grid) g = hd.contourLabels = isoGj ? contourLabels(isoGj, layer, mapper, hs.pits) : new THREE.Group();
    else if (layer.kind === 'raster') g = rasterLayer(layer, results, mapper, i, lazy && !vis.has(layer.id));
    else if (layer.kind === 'lines' && (layer === isoL || vis.has(layer.id) || !lazy)) g = linesLayer(layer === isoL ? (isoGj ?? {}) : await results.json(layer.file), layer, mapper, i);
    else if (layer.kind === 'lines') {
      const idx = i;
      g = new THREE.Group(); // filled on the first setLayerVisible(on)
      g.userData.load = () => results.json(layer.file).then((gj) => linesLayer(gj, layer, mapper, idx));
    } else continue;
    const wrap = new THREE.Group();
    wrap.add(g);
    wrap.name = layer.id;
    wrap.visible = vis.has(layer.id);
    root.add(wrap);
    i++;
  }
  hs.group.name = 'hotspots';
  hs.group.visible = vis.has('hotspots');
  root.add(hs.group, hd.pegsG, hd.routeG, hd.bufferG);
  if (grid) {
    // Map dose at a site ENU point (Geiger clicks, sonify.js); the same grid the colour field is drawn from.
    const corners = results.manifest.grid.corners_wgs84.map(([lon, lat]) => { const p = mapper.toEnu(lat, lon); return [p.e, p.n]; });
    root.userData.doseAt = makeDoseSampler(grid, corners);
    // ALARA walking route start -> goal rim ({e, n} site ENU); see alara.js. A Promise (computed in alara-worker.js,
    // alaraClient) of the route, or null when already there (< 2 m). On a shrunk site (scale k) ENU metres are k x
    // real: walk at k m/s and report real metres. bufferM: position uncertainty (ENU = ground metres), the zone grows
    // by it.
    const alara = root.userData.alara = alaraClient(grid, corners, hd.offRings);
    root.userData.route = (start, goal, goalRadiusM, bufferM = 0) => {
      const k = mapper.scale || 1;
      const opts = { goalRadiusM, offLimitsUSvH: Number(m.off_limits_uSv_h) || Infinity, speedMps: k, bufferM };
      return alara.call({ op: 'route', start: { e: start.e, n: start.n }, goal: { e: goal.e, n: goal.n }, opts })
        .then((r) => (r && r.lengthM >= 2 * k ? { ...r, lengthM: r.lengthM / k, zoneM: r.zoneM / k } : null));
    };
    // In HD the dose wrap carries both the colour field and the contours; drive them by uniforms.
    if (doseL) { root.getObjectByName('dose').visible = true; setLayer(root, 'dose', vis.has('dose')); }
    if (isoL) { root.getObjectByName('isolines').visible = true; setLayer(root, 'contours', vis.has('isolines')); }
  }
  return root;
}

function syncHd(hd) {
  const { state: s, shared: { uniforms: u } } = hd;
  u.uShowDose.value = s.dose ? 1 : 0;
  u.uShowContours.value = s.contours ? 1 : 0;
  if (hd.dose) hd.dose.visible = s.dose || s.contours;
  if (hd.contourLabels) hd.contourLabels.visible = s.contours && s.labels && !!hd.dose && !hd.low;
  hd.pitsG.visible = s.pits;
  hd.labelsG.visible = s.labels;
  if (s.pegs) hd.buildPegs?.();
  hd.pegsG.visible = s.pegs;
  hd.routeG.visible = s.route;
  hd.bufferG.visible = s.buffer;
}

/** name: 'dose' | 'contours' | 'pits' | 'labels' | 'pegs' | 'route' | 'buffer'. Returns false for an unknown name. */
export function setLayer(root, name, on) {
  const hd = root?.userData?.hd;
  if (!hd || !(name in hd.state)) return false;
  hd.state[name] = !!on;
  if (!hd.dose) { // PNG fallback: dose / contours are plain layer groups
    const id = name === 'dose' ? 'dose' : name === 'contours' ? 'isolines' : null;
    const g = id ? root.getObjectByName(id) : null;
    if (g) g.visible = !!on;
    if (g && on) for (const c of g.children) loadLazy(root, c); // a hidden layer left unloaded by buildOverlay
  }
  syncHd(hd);
  return true;
}

/** (Re)build the low-dose route line from site-ENU points [{e, n}]; null / < 2 points clears it. Shown by setLayer(root, 'route'). */
export function setRoute(root, points) {
  const hd = root?.userData?.hd;
  if (!hd) return;
  for (const o of hd.routeG.children.splice(0)) { o.geometry.dispose(); o.material.dispose(); }
  if (!points || points.length < 2) return;
  const geo = new LineSegmentsGeometry();
  geo.setPositions(routePositions(points, ROUTE_Y, ROUTE_STEP_M));
  const mat = new LineMaterial({ color: new THREE.Color('#33ff88'), linewidth: hd.routeW, worldUnits: true, transparent: true, depthWrite: false });
  root.traverse((o) => { if (o !== mat && o.material?.isLineMaterial) mat.resolution.copy(o.material.resolution); }); // as setLineResolution left them
  const l = new LineSegments2(geo, mat);
  l.renderOrder = 23;
  hd.routeG.add(l);
}

/** Dashed orange line rM metres (site ENU = ground metres) outside the off-limits contour: the zone grown by the user's
 *  position uncertainty (alara.js bufferSegments). Rebuilt only when rM changes; 0 clears it. Shown by
 *  setLayer(root, 'buffer'). */
export function setZoneBuffer(root, rM) {
  const hd = root?.userData?.hd;
  if (!hd || rM === hd.bufferR) return;
  hd.bufferR = rM;
  for (const o of hd.bufferG.children.splice(0)) { o.geometry.dispose(); o.material.dispose(); }
  if (!(rM > 0)) return;
  // Segments per radius (bufferRadiusM steps of 0.5 m): from the cache, else from the worker (drawn on arrival if rM is
  // still current), else inline (PNG fallback: no grid, no worker).
  const segs = hd.bufferSegs.get(rM), alara = root.userData.alara;
  if (segs) drawZoneBuffer(root, hd, segs);
  else if (!alara) { const s = bufferSegments(hd.offRings, rM); hd.bufferSegs.set(rM, s); drawZoneBuffer(root, hd, s); }
  else {
    alara.call({ op: 'buffer', rM }).then((s) => {
      hd.bufferSegs.set(rM, s);
      if (hd.bufferR === rM && !hd.bufferG.children.length) drawZoneBuffer(root, hd, s);
    }).catch((e) => console.error('zone buffer', e));
  }
}

function drawZoneBuffer(root, hd, segs) {
  if (!segs.length) return;
  const pos = [];
  for (let k = 0; k < segs.length; k += 4) pos.push(segs[k], BUFFER_Y, -segs[k + 1], segs[k + 2], BUFFER_Y, -segs[k + 3]);
  const geo = new LineSegmentsGeometry();
  geo.setPositions(pos);
  const k = hd.routeW / LINE_WIDTH_M; // markScale
  const mat = new LineMaterial({ color: new THREE.Color('#ff9f0a'), linewidth: hd.routeW * 0.8, worldUnits: true, transparent: true,
    depthWrite: false, dashed: true, dashSize: 0.6 * k, gapSize: 0.4 * k });
  root.traverse((o) => { if (o !== mat && o.material?.isLineMaterial) mat.resolution.copy(o.material.resolution); }); // as setLineResolution left them
  const l = new LineSegments2(geo, mat);
  l.computeLineDistances(); // segments come chained along each curve: continuous dashes
  l.renderOrder = 23;
  hd.bufferG.add(l);
}

/** Overall opacity of the dose colour field and contours (0..1). Pits and labels stay solid. */
export function setOpacity(root, v) {
  const hd = root?.userData?.hd;
  if (!hd) return;
  const a = Math.min(1, Math.max(0, Number(v) || 0));
  hd.shared.uniforms.uOpacity.value = a;
  if (!hd.dose) for (const id of ['dose', 'isolines']) root.getObjectByName(id)?.traverse((o) => { if (o.material) o.material.opacity = a; });
}

/** Highlight one hotspot's pit (brighter rim, others dimmed); null clears. Returns whether the id exists. */
export function focus(root, hotspotId) {
  const hd = root?.userData?.hd;
  if (!hd) return false;
  const idx = hotspotId == null ? undefined : hd.lab.index.get(hotspotId) ?? hd.lab.index.get(Number(hotspotId));
  hd.shared.uniforms.uFocus.value = idx ?? -1;
  for (const { id, sprite } of hd.lab.sprites) {
    const on = idx === undefined || hd.lab.index.get(id) === idx;
    sprite.material.opacity = on ? 1 : 0.4;
    sprite.userData.size.k = idx !== undefined && on ? 0.064 : 0.055;
    sprite.renderOrder = on ? 32 : 31;
  }
  return idx !== undefined;
}

/** Manifest layer id (or 'hotspots') on/off; HD-aware ('dose' / 'isolines' map to the shader toggles). The first
 *  "on" of a layer left unbuilt by buildOverlay loads it (a raster's PNG; a lines layer's GeoJSON, added when in). */
export function setLayerVisible(group, id, bool) {
  const hd = group?.userData?.hd;
  if (hd?.dose && id === 'dose') return setLayer(group, 'dose', bool);
  if (hd?.dose && id === 'isolines') return setLayer(group, 'contours', bool);
  const g = group.getObjectByName(id);
  if (g) g.visible = !!bool;
  if (g && bool) for (const c of g.children) loadLazy(group, c);
  return !!g;
}

function loadLazy(root, o) {
  const load = o.userData.load;
  if (!load) return;
  delete o.userData.load;
  Promise.resolve(load())
    .then((built) => {
      if (!built) return;
      // LineMaterial needs the viewport size: the last setLineResolution one
      let res = root.userData.lineRes;
      if (!res) root.traverse((x) => { if (!res && x.material?.isLineMaterial) res = x.material.resolution.toArray(); });
      if (res) built.traverse((x) => { if (x.material?.isLineMaterial) x.material.resolution.set(res[0], res[1]); });
      o.add(built);
    })
    .catch((e) => { o.userData.load = load; console.warn('overlay layer load failed', e); });
}

/** 'low': drop the contour pills (several transparent sprites, each re-sized every frame) on weak devices. */
export function setDetail(root, detail) {
  const hd = root?.userData?.hd;
  if (!hd) return;
  hd.low = detail === 'low';
  syncHd(hd);
}

/** LineMaterial needs the viewport size; call on resize / before render. */
export function setLineResolution(group, width, height) {
  group.userData.lineRes = [width, height]; // for layers built later (loadLazy)
  group.traverse((o) => { if (o.material?.isLineMaterial) o.material.resolution.set(width, height); });
}

