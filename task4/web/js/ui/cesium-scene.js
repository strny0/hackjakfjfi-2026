// Cesium viewer factory + data layers draped on the ground (globe or Google 3D tiles).
// Cesium 1.123 is a classic script (global `Cesium`). No ion assets unless an ion token is given.

import { rasterPlacement } from '../core/geo.js';
import { doseT, hotspotName, rampColor } from '../core/overlay-math.js';
import { SPOT_COLORS } from '../core/palette.js';
import { t } from '../i18n/i18n.js';
import { watchOpenBuildings } from './open-buildings.js';

const C = () => {
  const c = globalThis.Cesium;
  if (!c) throw new Error('Cesium library not loaded (CDN blocked/offline?)');
  return c;
};

/** Flat (ellipsoid) terrain that stops refining at level 20. Past it the globe would split down to level 25 within
 *  ~40 m of a street-level camera, but the geometry is flat and the imagery ends at level 20 (ČÚZK) / 19 (OSM):
 *  ~30 more draw commands a frame for the same pixels (sim at 6x CPU: 86 -> 58 tiles, screenshot mean diff 0.09/255).
 *  The error is scaled down, not 0: ImageryLayer picks the imagery level from it (0 -> imagery level 0; tiny ->
 *  the provider's maximum level, what level 20 picks anyway). Every imagery provider here needs a maximumLevel:
 *  without one the tiny error asks for z ~40 tiles. */
function flatTerrain(Cs, cap = 20) {
  const tp = new Cs.EllipsoidTerrainProvider();
  const base = tp.getLevelMaximumGeometricError.bind(tp);
  tp.getLevelMaximumGeometricError = (level) => (level >= cap ? base(level) * 1e-6 : base(level));
  return tp;
}

export const CUZK_URL = 'https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/tile/{z}/{y}/{x}';
const CUZK_PROBE = 'https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/tile/18/88675/141262';
export const OSM_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

// One ČÚZK reachability probe per page, shared by the main view and the minimap.
let cuzkProbe = null;
const cuzkAvailable = () => (cuzkProbe ??= probe(CUZK_PROBE));

async function probe(url, ms = 5000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return (await fetch(url, { mode: 'cors', signal: ctl.signal })).ok; } catch { return false; } finally { clearTimeout(t); }
}

const osmProvider = (Cs) => new Cs.UrlTemplateImageryProvider({ url: OSM_URL, maximumLevel: 19, credit: new Cs.Credit('© OpenStreetMap contributors', true) });

/** Imagery layers for open-data mode: OSM everywhere + ČÚZK orthophoto over Czechia (it has no tiles below
 *  level 7 and none outside CZ, so it is restricted to CZ and levels 7–20). */
async function openImagery(viewer, info) {
  const Cs = C();
  const count = (prov) => { prov.errorEvent?.addEventListener?.((err) => { info.stats.imgFailed++; info.stats.lastErr = `imagery: ${err?.message || err}`.slice(0, 160); }); return prov; };
  viewer.imageryLayers.add(new Cs.ImageryLayer(count(osmProvider(Cs))));
  if (await cuzkAvailable()) {
    viewer.imageryLayers.add(new Cs.ImageryLayer(count(new Cs.UrlTemplateImageryProvider({
      url: CUZK_URL, minimumLevel: 7, maximumLevel: 20, rectangle: Cs.Rectangle.fromDegrees(12.0, 48.5, 18.9, 51.1),
      credit: new Cs.Credit('Ortofoto © ČÚZK', true),
    }))));
    info.notes.push(t('Imagery: ČÚZK orthophoto'));
  } else {
    info.notes.push(t('Imagery: OpenStreetMap (ČÚZK unreachable)'));
  }
}

async function useOpenData(viewer, info) {
  const Cs = C();
  viewer.scene.globe.show = true;
  // The imagery probe (up to 5 s), the terrain and the OSM buildings are requested at once, not one after another.
  const imagery = viewer.imageryLayers.length ? null : openImagery(viewer, info);
  if (info.ionToken) {
    const terrain = Cs.createWorldTerrainAsync(), osm = Cs.createOsmBuildingsAsync();
    osm.catch(() => {});
    try {
      viewer.terrainProvider = await terrain;
      viewer.terrainProvider.errorEvent?.addEventListener?.((err) => { info.stats.terrainFailed = (info.stats.terrainFailed || 0) + 1; info.stats.lastErr = `terrain: ${err?.message || err}`.slice(0, 160); });
      viewer.scene.primitives.add(await osm);
      await imagery;
      info.mode = 'ion';
      info.notes.push(t('Terrain + OSM buildings: Cesium ion'));
      return;
    } catch (e) {
      await imagery;
      info.notes.push(t('ion failed ({err}); flat terrain', { err: e.message || e }));
    }
  }
  await imagery;
  viewer.terrainProvider = flatTerrain(Cs);
  info.mode = 'open';
  // No key at all: OpenStreetMap buildings (Overpass footprints, extruded) around where the camera looks.
  const idx = info.notes.push(t('Terrain: flat (ellipsoid); 3D buildings: OpenStreetMap (loading)')) - 1;
  info.buildings = watchOpenBuildings(viewer, { Cs, onNote: (r) => {
    info.notes[idx] = r === 'ok' ? t('Terrain: flat (ellipsoid); 3D buildings: OpenStreetMap') : t('Terrain: flat (ellipsoid), no 3D buildings');
    if (r !== 'ok') info.stats.lastErr = `buildings: ${r}`.slice(0, 160);
    info.onChange?.(info);
  } });
}

/** createViewer(container, {googleKey, minimal, ionToken, msaa}) -> Promise<Cesium.Viewer>.
 *  viewer.hsInfo = {mode: 'google'|'ion'|'open', notes: string[], tileset, onChange,
 *                   stats: {loaded, failed, lastErr, imgFailed, ctxLost, ctxRestored}} (diagnostics). */
export async function createViewer(container, { googleKey = null, minimal = false, ionToken = null, msaa = null } = {}) {
  const Cs = C();
  if (ionToken) Cs.Ion.defaultAccessToken = ionToken;
  const viewer = new Cs.Viewer(container, {
    baseLayer: false, baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false,
    navigationHelpButton: false, animation: false, timeline: false, fullscreenButton: false, infoBox: false,
    selectionIndicator: false, vrButton: false, scene3DOnly: true,
    terrainProvider: flatTerrain(Cs),
    msaaSamples: msaa ?? (minimal ? 1 : 4),
    // Minimap: render at the device's pixel ratio (capped at 2x), not CSS pixels, so the small map stays sharp.
    useBrowserRecommendedResolution: !minimal,
    // Minimal viewers (minimap, skyline model) handle render errors themselves: no full-size "Rendering has
    // stopped" panel over a grey backdrop (what a lost WebGL context would otherwise leave in the minimap).
    showRenderLoopErrors: !minimal,
    // ...and drive their own render (no default rAF loop, not even while the Google tileset is awaited).
    useDefaultRenderLoop: !minimal,
  });
  viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(Cs.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  viewer.scene.globe.depthTestAgainstTerrain = true;
  viewer.camera.frustum.near = 0.2;
  if (minimal) {
    // Minimap budget (tablets): <= 2x pixel ratio, small caches, render only on request.
    viewer.scene.skyAtmosphere.show = false;
    viewer.scene.fog.enabled = false;
    viewer.resolutionScale = Math.min(1, 2 / (globalThis.devicePixelRatio || 1));
    viewer.scene.globe.maximumScreenSpaceError = 4;
    viewer.scene.globe.tileCacheSize = 50;
    viewer.scene.requestRenderMode = true;
    viewer.scene.maximumRenderTimeChange = Infinity;
  }
  const info = { mode: 'open', notes: [], tileset: null, ionToken, onChange: null,
    stats: { loaded: 0, failed: 0, lastErr: '', imgFailed: 0, ctxLost: 0, ctxRestored: 0 } };
  viewer.hsInfo = info;
  // A lost WebGL context (too many contexts on the phone: XR + minimap + hidden skyline viewers) leaves the canvas
  // blank or grey for good: count it so the recorder shows it.
  viewer.canvas.addEventListener('webglcontextlost', () => { info.stats.ctxLost++; info.onContextLost?.(); });
  viewer.canvas.addEventListener('webglcontextrestored', () => { info.stats.ctxRestored++; });

  if (googleKey) {
    try {
      Cs.GoogleMaps.defaultApiKey = googleKey;
      const tileset = await Cs.createGooglePhotorealistic3DTileset(undefined, {
        showCreditsOnScreen: true, maximumScreenSpaceError: minimal ? 12 : 16,
        cacheBytes: minimal ? 160 * 1024 * 1024 : 512 * 1024 * 1024,
      });
      viewer.scene.primitives.add(tileset);
      viewer.scene.globe.show = false;
      info.mode = 'google';
      info.tileset = tileset;
      info.notes.push('Google Photorealistic 3D Tiles');
      // Bad key / quota: first tiles fail and none ever load -> switch to open data.
      let loaded = 0, failed = 0, lastErr = '';
      tileset.tileLoad.addEventListener(() => { loaded++; info.stats.loaded++; });
      tileset.tileFailed.addEventListener(async (err) => {
        failed++; lastErr = err?.message || String(err);
        info.stats.failed++; info.stats.lastErr = lastErr.replace(/key=[^&\s]+/g, 'key=…').slice(0, 160);
        if (loaded === 0 && failed >= 3 && info.tileset) {
          viewer.scene.primitives.remove(tileset);
          info.tileset = null;
          info.notes.length = 0;
          info.notes.push(t('Google tiles failed ({err})', { err: info.stats.lastErr.slice(0, 80) }));
          await useOpenData(viewer, info);
          info.onChange?.(info);
        }
      });
      return viewer;
    } catch (e) {
      info.notes.push(t('Google tiles failed ({err})', { err: e.message || e }));
    }
  }
  await useOpenData(viewer, info);
  return viewer;
}

/** Ellipsoid height of the ground at lat/lon (null if unknown). `exclude`: entities/primitives to ignore. */
export async function groundHeight(viewer, lat, lon, exclude = []) {
  const Cs = C();
  const info = viewer.hsInfo || { mode: 'open' };
  const carto = Cs.Cartographic.fromDegrees(lon, lat);
  if (info.mode === 'google' && info.tileset) {
    if (!viewer.scene.sampleHeightSupported) return null;
    // never stand on the simulator's 3D photo scan (sim-splat.js): only the map mesh counts as ground
    const scan = globalThis.simSplat?.state?.scan;
    const ex = [...exclude, scan?.ts, scan?.haze].filter((o) => o && typeof o === 'object');
    const [r] = await viewer.scene.sampleHeightMostDetailed([carto], ex, 0.2);
    return Number.isFinite(r?.height) ? r.height : null;
  }
  if (info.mode === 'ion') {
    const [r] = await Cs.sampleTerrainMostDetailed(viewer.terrainProvider, [carto]);
    return Number.isFinite(r?.height) ? r.height : null;
  }
  return 0;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`cannot load image ${src}`));
    img.src = src;
  });
}

/** Grid-aligned raster -> north-up canvas covering the lon/lat bbox of the relocated corners.
 *  The rotation (site rotation + grid convergence) is baked into the pixels with an exact affine map
 *  (geo.rasterPlacement, unit-tested), so the Cesium rectangle needs no stRotation (whose sign convention
 *  differs between primitive types). CONTRACT: cornersSite in order [SW, SE, NE, NW]; PNG row 0 = north. */
export function rotatedRaster(img, cornersSite) {
  const p = rasterPlacement(cornersSite, img.width, img.height);
  const cv = document.createElement('canvas');
  cv.width = p.width; cv.height = p.height;
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = false; // keep survey cells crisp
  ctx.setTransform(...p.transform);
  ctx.drawImage(img, 0, 0);
  return { canvas: cv, west: p.west, south: p.south, east: p.east, north: p.north };
}

function lineParts(geometry) {
  if (!geometry) return [];
  switch (geometry.type) {
    case 'LineString': return [geometry.coordinates];
    case 'MultiLineString': return geometry.coordinates;
    case 'Polygon': return geometry.coordinates;
    case 'MultiPolygon': return geometry.coordinates.flat();
    default: return [];
  }
}

function fmtDose(v) { return v >= 10 ? Math.round(v).toString() : v.toFixed(1); }

/** addDataLayers(viewer, results, mapper, {hotspots, lineWidth, labels, rasterAlpha}) -> {setVisible(id, bool), sources}.
 *  rasterAlpha: opacity of raster layers (the dose colour map), so the ground shows through.
 *  hotspots: already mapped list [{id, lat, lon, nuclide, peak_uSv_h, radius_m}] (site coords). */
export async function addDataLayers(viewer, results, mapper, { hotspots = [], lineWidth = 3, labels = true, rasterAlpha = 1 } = {}) {
  const Cs = C();
  const m = results.manifest;
  const sources = new Map();
  const errors = [];
  const toSite = ([lon, lat]) => mapper.toSite(lat, lon);
  const corners = m.grid.corners_wgs84.map(toSite);

  let z = 0;
  for (const layer of m.layers) {
    const ds = new Cs.CustomDataSource(layer.id);
    ds.show = layer.visible !== false;
    sources.set(layer.id, ds);
    await viewer.dataSources.add(ds);
    z++;
    try {
      if (layer.kind === 'raster') {
        const img = await loadImage(results.url(layer.file));
        const r = rotatedRaster(img, corners);
        ds.entities.add({
          rectangle: {
            coordinates: Cs.Rectangle.fromDegrees(r.west, r.south, r.east, r.north),
            material: new Cs.ImageMaterialProperty({ image: r.canvas, transparent: true, color: Cs.Color.WHITE.withAlpha(rasterAlpha) }),
            classificationType: Cs.ClassificationType.BOTH,
            zIndex: z,
          },
        });
      } else if (layer.kind === 'lines') {
        const gj = await results.json(layer.file);
        for (const f of gj.features || []) {
          const key = String(f.properties?.[layer.property]);
          const color = Cs.Color.fromCssColorString(layer.colors?.[key] ?? layer.color ?? '#ffffff');
          for (const part of lineParts(f.geometry)) {
            if (part.length < 2) continue;
            const pos = Cs.Cartesian3.fromDegreesArray(part.flatMap((c) => { const p = toSite(c); return [p.lon, p.lat]; }));
            ds.entities.add({ polyline: { positions: pos, width: lineWidth, material: color, clampToGround: true, classificationType: Cs.ClassificationType.BOTH, zIndex: z } });
          }
        }
      }
    } catch (e) {
      errors.push(`${layer.id}: ${e.message || e}`);
    }
  }

  const hs = new Cs.CustomDataSource('hotspots');
  sources.set('hotspots', hs);
  await viewer.dataSources.add(hs);
  for (const h of hotspots) {
    const ring = [];
    const r = Math.max(1, h.radius_m || 2), k = 111320 * Math.cos(h.lat * Math.PI / 180);
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * 2 * Math.PI;
      ring.push(h.lon + (r * Math.sin(a)) / k, h.lat + (r * Math.cos(a)) / 110574);
    }
    hs.entities.add({ polyline: { positions: Cs.Cartesian3.fromDegreesArray(ring), width: lineWidth, material: Cs.Color.WHITE.withAlpha(0.9), clampToGround: true, classificationType: Cs.ClassificationType.BOTH, zIndex: z + 1 } });
    if (labels) {
      hs.entities.add({
        position: Cs.Cartesian3.fromDegrees(h.lon, h.lat, 1.5),
        label: {
          text: `#${h.id} ${hotspotName(h, '')} ${fmtDose(h.peak_uSv_h ?? 0)} µSv/h`.replace(/\s+/g, ' '),
          font: '600 15px system-ui, sans-serif', fillColor: Cs.Color.WHITE, outlineColor: Cs.Color.BLACK, outlineWidth: 3,
          style: Cs.LabelStyle.FILL_AND_OUTLINE, showBackground: true, backgroundColor: Cs.Color.BLACK.withAlpha(0.55),
          heightReference: Cs.HeightReference.RELATIVE_TO_GROUND, verticalOrigin: Cs.VerticalOrigin.BOTTOM,
          disableDepthTestDistance: Number.POSITIVE_INFINITY, scaleByDistance: new Cs.NearFarScalar(20, 1.0, 400, 0.6),
        },
      });
    }
  }

  return {
    sources,
    errors,
    setVisible(id, on) { const ds = sources.get(id); if (ds) ds.show = !!on; },
  };
}

const MEAS_CSS = '#5ac8fa';
const MEAS_ENTITY_MAX = 500; // above: one PointPrimitiveCollection (addSessionMarks)
const MEAS_DOMAIN = [0.1, 100]; // µSv/h, log colour scale = overlay.js / manage-core.js
const KIND_CAP = { source: 'Suspected source', pit: 'Pit', note: 'Note' };
const diamondCache = new Map();
function diamondImage(color) {
  if (!diamondCache.has(color)) {
    const cv = document.createElement('canvas');
    cv.width = 40; cv.height = 56;
    const g = cv.getContext('2d');
    g.beginPath(); g.moveTo(20, 2); g.lineTo(38, 28); g.lineTo(20, 54); g.lineTo(2, 28); g.closePath();
    g.fillStyle = color; g.fill();
    g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.9)'; g.stroke();
    diamondCache.set(color, cv);
  }
  return diamondCache.get(color);
}

/**
 * Dig-session items in the simulator: custom spots as coloured diamonds (kind colour, dashed ground ring at
 * radius_m, label) and measurements as small teal dots with their value. Above MEAS_ENTITY_MAX measurements
 * (a walk-around log) they are one PointPrimitiveCollection instead: dose-coloured dots, no labels, at the
 * ground height sampled once at their centre (thousands of clamped entities + labels stall the simulator).
 * Spots are survey-data lat/lon, drawn on the site via mapper.toSite. -> {update(session), source}
 */
export async function addSessionMarks(viewer, mapper) {
  const Cs = C();
  const ds = new Cs.CustomDataSource('session-marks');
  await viewer.dataSources.add(ds);
  const label = (text, color, size = 14) => ({
    text, font: `600 ${size}px system-ui, sans-serif`, fillColor: Cs.Color.fromCssColorString(color), outlineColor: Cs.Color.BLACK, outlineWidth: 3,
    style: Cs.LabelStyle.FILL_AND_OUTLINE, showBackground: true, backgroundColor: Cs.Color.BLACK.withAlpha(0.6),
    heightReference: Cs.HeightReference.RELATIVE_TO_GROUND, verticalOrigin: Cs.VerticalOrigin.BOTTOM,
    pixelOffset: new Cs.Cartesian2(0, -30), disableDepthTestDistance: Number.POSITIVE_INFINITY, scaleByDistance: new Cs.NearFarScalar(20, 1.0, 400, 0.6),
  });
  let points = null, pointsRun = 0;
  const dropPoints = () => { if (points) { viewer.scene.primitives.remove(points); points = null; } }; // remove() destroys it
  // Readings as primitives, built after one ground sample. Their pick id is an empty entity of `ds`, so callers
  // that exclude ds.entities.values from height sampling (simulator.js walker) skip them too.
  async function addPoints(list, run) {
    const at = list.map((m) => ({ s: mapper.toSite(m.lat, m.lon), v: m.uSv_h }));
    const lat = at.reduce((a, p) => a + p.s.lat, 0) / at.length, lon = at.reduce((a, p) => a + p.s.lon, 0) / at.length;
    const h = (await groundHeight(viewer, lat, lon, ds.entities.values).catch(() => null)) ?? 0;
    if (run !== pointsRun) return; // a newer update() replaced these
    const host = ds.entities.add({ id: 'session-meas-points' });
    const col = new Cs.PointPrimitiveCollection();
    const white = Cs.Color.WHITE.withAlpha(0.9), shade = new Map();
    for (const { s, v } of at) {
      const k = Math.round(255 * doseT(v, ...MEAS_DOMAIN));
      if (!shade.has(k)) shade.set(k, new Cs.Color(...rampColor(k / 255), 1));
      col.add({ position: Cs.Cartesian3.fromDegrees(s.lon, s.lat, h + 0.3), pixelSize: 7, color: shade.get(k), outlineColor: white,
        outlineWidth: 1, disableDepthTestDistance: Number.POSITIVE_INFINITY, id: host });
    }
    points = viewer.scene.primitives.add(col);
  }
  function update(session) {
    ds.entities.removeAll();
    dropPoints();
    const run = ++pointsRun;
    for (const p of session?.spots || []) {
      const s = mapper.toSite(p.lat, p.lon), color = SPOT_COLORS[p.kind] || SPOT_COLORS.pit;
      const r = Number(p.radius_m) > 0 ? Number(p.radius_m) * (mapper.scale || 1) : 1, k = 111320 * Math.cos(s.lat * Math.PI / 180);
      const ring = [];
      for (let i = 0; i <= 48; i++) { const a = (i / 48) * 2 * Math.PI; ring.push(s.lon + (r * Math.sin(a)) / k, s.lat + (r * Math.cos(a)) / 110574); }
      ds.entities.add({ polyline: { positions: Cs.Cartesian3.fromDegreesArray(ring), width: 3, clampToGround: true, classificationType: Cs.ClassificationType.BOTH,
        material: new Cs.PolylineDashMaterialProperty({ color: Cs.Color.fromCssColorString(color), dashLength: 12 }) } });
      const value = Number.isFinite(p.uSv_h) ? ` · ${fmtDose(p.uSv_h)} µSv/h` : '';
      ds.entities.add({
        id: `spot-${p.id}`,
        position: Cs.Cartesian3.fromDegrees(s.lon, s.lat, 1.2),
        billboard: { image: diamondImage(color), width: 20, height: 28, heightReference: Cs.HeightReference.RELATIVE_TO_GROUND, verticalOrigin: Cs.VerticalOrigin.BOTTOM, disableDepthTestDistance: Number.POSITIVE_INFINITY },
        label: label(`${p.label || t(KIND_CAP[p.kind] || 'Spot')}${value}`, color),
      });
    }
    const meas = session?.measurements || [];
    if (meas.length > MEAS_ENTITY_MAX) {
      addPoints(meas, run).catch((e) => console.error('session marks:', e));
      return;
    }
    for (const m of meas) {
      const s = mapper.toSite(m.lat, m.lon);
      ds.entities.add({
        id: `meas-${m.id}`,
        position: Cs.Cartesian3.fromDegrees(s.lon, s.lat, 0.3),
        point: { pixelSize: 9, color: Cs.Color.fromCssColorString(MEAS_CSS), outlineColor: Cs.Color.WHITE, outlineWidth: 1.5, heightReference: Cs.HeightReference.RELATIVE_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY },
        label: { ...label(`${fmtDose(m.uSv_h)} µSv/h`, MEAS_CSS, 12), pixelOffset: new Cs.Cartesian2(0, -8) },
      });
    }
  }
  return { update, source: ds };
}
