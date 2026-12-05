// Cesium viewer factory + data layers draped on the ground (globe or Google 3D tiles).
// Cesium 1.123 is a classic script (global `Cesium`). No ion assets unless an ion token is given.

import { rasterPlacement } from './geo.js';
import { ARROW, arrowParts, bounceHeight, crossSegments, hotspotName } from './overlay-math.js';

const C = () => {
  const c = globalThis.Cesium;
  if (!c) throw new Error('Cesium library not loaded (CDN blocked/offline?)');
  return c;
};

const CUZK_URL = 'https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/tile/{z}/{y}/{x}';
const CUZK_PROBE = 'https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/tile/18/88675/141262';
const OSM_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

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
  viewer.imageryLayers.add(new Cs.ImageryLayer(osmProvider(Cs)));
  if (await cuzkAvailable()) {
    viewer.imageryLayers.add(new Cs.ImageryLayer(new Cs.UrlTemplateImageryProvider({
      url: CUZK_URL, minimumLevel: 7, maximumLevel: 20, rectangle: Cs.Rectangle.fromDegrees(12.0, 48.5, 18.9, 51.1),
      credit: new Cs.Credit('Ortofoto © ČÚZK', true),
    })));
    info.notes.push('Imagery: ČÚZK orthophoto');
  } else {
    info.notes.push('Imagery: OpenStreetMap (ČÚZK unreachable)');
  }
}

async function useOpenData(viewer, info) {
  const Cs = C();
  viewer.scene.globe.show = true;
  if (!viewer.imageryLayers.length) await openImagery(viewer, info);
  if (info.ionToken) {
    try {
      viewer.terrainProvider = await Cs.createWorldTerrainAsync();
      viewer.scene.primitives.add(await Cs.createOsmBuildingsAsync());
      info.mode = 'ion';
      info.notes.push('Terrain + OSM buildings: Cesium ion');
      return;
    } catch (e) {
      info.notes.push(`ion failed (${e.message || e}); flat terrain`);
    }
  }
  viewer.terrainProvider = new Cs.EllipsoidTerrainProvider();
  info.mode = 'open';
  info.notes.push('Terrain: flat (ellipsoid), no 3D buildings');
}

/** createViewer(container, {googleKey, minimal, ionToken}) -> Promise<Cesium.Viewer>.
 *  viewer.hsInfo = {mode: 'google'|'ion'|'open', notes: string[], tileset, onChange}. */
export async function createViewer(container, { googleKey = null, minimal = false, ionToken = null } = {}) {
  const Cs = C();
  if (ionToken) Cs.Ion.defaultAccessToken = ionToken;
  const viewer = new Cs.Viewer(container, {
    baseLayer: false, baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false,
    navigationHelpButton: false, animation: false, timeline: false, fullscreenButton: false, infoBox: false,
    selectionIndicator: false, vrButton: false, scene3DOnly: true,
    terrainProvider: new Cs.EllipsoidTerrainProvider(),
    msaaSamples: minimal ? 1 : 4,
    // Minimap: render at the device's pixel ratio (capped at 2x), not CSS pixels, so the small map stays sharp.
    useBrowserRecommendedResolution: !minimal,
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
  const info = { mode: 'open', notes: [], tileset: null, ionToken, onChange: null };
  viewer.hsInfo = info;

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
      tileset.tileLoad.addEventListener(() => { loaded++; });
      tileset.tileFailed.addEventListener(async (err) => {
        failed++; lastErr = err?.message || String(err);
        if (loaded === 0 && failed >= 3 && info.tileset) {
          viewer.scene.primitives.remove(tileset);
          info.tileset = null;
          info.notes.length = 0;
          info.notes.push(`Google tiles failed (${lastErr.slice(0, 80)})`);
          await useOpenData(viewer, info);
          info.onChange?.(info);
        }
      });
      return viewer;
    } catch (e) {
      info.notes.push(`Google tiles failed (${e.message || e})`);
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
    const [r] = await viewer.scene.sampleHeightMostDetailed([carto], exclude, 0.2);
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

/** Ground height under each arrow (3D tiles if present, else terrain, else 0), then show it. */
async function placeArrows(viewer, arrows) {
  if (!arrows.length) return;
  const Cs = C();
  const carto = arrows.map(({ h }) => Cs.Cartographic.fromDegrees(h.lon, h.lat));
  const own = arrows.flatMap(({ a }) => a.entities);
  let heights = carto.map(() => undefined);
  try {
    if (viewer.scene.sampleHeightSupported && !viewer.scene.globe.show) {
      const r = await viewer.scene.sampleHeightMostDetailed(carto.map((c) => c.clone()), own);
      heights = r.map((c) => c?.height);
    } else {
      const r = await Cs.sampleTerrainMostDetailed(viewer.terrainProvider, carto.map((c) => c.clone()));
      heights = r.map((c) => c?.height);
    }
  } catch { /* fall back to 0 below */ }
  arrows.forEach(({ a }, i) => {
    a.ground = Number.isFinite(heights[i]) ? heights[i] : 0;
    a.place();
    for (const e of a.entities) e.show = true;
  });
  viewer.scene.requestRender();
}

/** addDataLayers(viewer, results, mapper, {hotspots, lineWidth, labels, rasterAlpha, bounce}) -> {setVisible(id, bool), sources}.
 *  Hotspots are marked by a red 3D down-pointing arrow over the peak and a red ground cross at the centre; bounce: animate it (needs continuous rendering).
 *  rasterAlpha: opacity of raster layers (the dose colour map), so the ground shows through.
 *  hotspots: already mapped list [{id, lat, lon, nuclide, peak_uSv_h, radius_m}] (site coords). */
export async function addDataLayers(viewer, results, mapper, { hotspots = [], lineWidth = 3, labels = true, rasterAlpha = 1, bounce = true } = {}) {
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
  const t0 = performance.now();
  const tipAt = () => (bounce ? bounceHeight((performance.now() - t0) / 1000, { base: 0.6 }) : 0.6);
  const red = Cs.Color.fromCssColorString('#ff1a1a');
  const arrows = [];
  for (const h of hotspots) {
    // 3D arrow: cone (tip down at the peak) under a cylinder shaft. Cylinders cannot clamp to 3D tiles,
    // so heights are absolute: ground sampled below (tiles or terrain), the arrow hidden until then.
    const a = { ground: null, entities: [] };
    const at = (key) => Cs.Cartesian3.fromDegrees(h.lon, h.lat, (a.ground ?? 0) + arrowParts(tipAt())[key]);
    const part = (key) => (bounce ? new Cs.CallbackProperty(() => at(key), false) : at(key));
    const solid = { material: red, slices: 32 };
    a.entities.push(hs.entities.add({ show: false, position: part('coneCenter'),
      cylinder: { ...solid, length: ARROW.coneLength, topRadius: ARROW.coneRadius, bottomRadius: 0 } }));
    a.entities.push(hs.entities.add({ show: false, position: part('shaftCenter'),
      cylinder: { ...solid, length: ARROW.shaftLength, topRadius: ARROW.shaftRadius, bottomRadius: ARROW.shaftRadius } }));
    a.place = () => { if (!bounce) { a.entities[0].position = at('coneCenter'); a.entities[1].position = at('shaftCenter'); } };
    arrows.push({ h, a });
    // Red cross on the ground over the centre (clamped polylines drape on terrain and 3D tiles).
    for (const seg of crossSegments(h.lat, h.lon, 1.25)) {
      hs.entities.add({ polyline: { positions: Cs.Cartesian3.fromDegreesArray(seg.flat()), width: lineWidth + 2,
        material: red, clampToGround: true, classificationType: Cs.ClassificationType.BOTH, zIndex: z + 1 } });
    }
    if (labels) {
      hs.entities.add({
        position: Cs.Cartesian3.fromDegrees(h.lon, h.lat, arrowParts(0.6 + 1.0).top + 0.5),
        // label stays clamped relative to ground (labels can clamp to 3D tiles)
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

  placeArrows(viewer, arrows);

  return {
    sources,
    errors,
    setVisible(id, on) { const ds = sources.get(id); if (ds) ds.show = !!on; },
  };
}
