// Run map of the admin console (console.html): a real-world map with a 2D | 3D switch. 2D is MapLibre with the
// keyless raster basemaps of the manage page (manage-map.js: OpenStreetMap, Esri satellite, ČÚZK orthophoto), 3D is
// the manage page's Cesium view (manage-3d.js: Google 3D tiles when /api/config has a key, else open data), loaded
// only when 3D is first chosen. Both draw the walked GPS path (dark casing, yellow line), start (green ring) and end
// (red dot), the site's hotspots as numbered marks with their reach ring (reached ones cyan) and the phone.
// Everything is WGS84 as walked. The 2D map also keeps the camera for 3D: a fit is done there and handed over.
import { loadMapLibre, basemapStyle, circleRing, BASEMAPS } from './manage-map.js';
import { trailGeoJSON, boundsOf } from './console-core.js';
import { t } from '../i18n/i18n.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
const C = { path: '#ffd60a', start: '#30d158', end: '#ff453a', hot: '#ff453a', reached: '#64d2ff', phone: '#0a84ff' };
const BASEMAP_KEY = 'hotspots.console.basemap';
const MIN_3D_PITCH = 45; // a fit is straight down; the 3D view looks at it from the side

const ring = (p, r) => ({ type: 'Feature', properties: { reached: !!p.reached }, geometry: { type: 'Polygon', coordinates: [circleRing(p.lat, p.lon, r)] } });

function hotspotImage(label, reached) {
  const c = document.createElement('canvas');
  c.width = 28; c.height = 28;
  const g = c.getContext('2d');
  g.beginPath(); g.arc(14, 14, 11, 0, Math.PI * 2);
  g.fillStyle = reached ? C.reached : 'rgba(255,69,58,0.55)'; g.fill();
  g.lineWidth = 2.5; g.strokeStyle = reached ? '#ffffff' : C.hot; g.stroke();
  g.fillStyle = reached ? '#0b0d10' : '#ffffff'; g.font = '700 12px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(label, 14, 14.5);
  return c;
}

/**
 * createRunMap(box, {onStatus}) -> Promise<api>. box: an empty, positioned element; the 2D and 3D views fill it.
 * api.set({points: [{lat, lon}], hotspots: [{id, lat, lon, reach_m, reached}] | null, phone: {lat, lon, acc_m} | null},
 * fit): fit true frames the path and phone (a new selection); false keeps the camera unless nobody moved it since
 * the last fit, then it follows. api.set3d(on), api.setBasemap(id), api.basemap.
 */
export async function createRunMap(box, { onStatus = () => {} } = {}) {
  const ml = await loadMapLibre();
  const flatEl = Object.assign(document.createElement('div'), { className: 'con-flat' });
  const globeEl = Object.assign(document.createElement('div'), { className: 'con-globe', hidden: true });
  box.append(flatEl, globeEl);
  const map = new ml.Map({
    container: flatEl, style: basemapStyle(), center: [14.4029, 50.1029], zoom: 16, maxZoom: 21, maxPitch: 70,
    attributionControl: { compact: true }, dragRotate: true, pitchWithRotate: true, fadeDuration: 150,
  });
  map.addControl(new ml.NavigationControl({ visualizePitch: true }), 'bottom-right');
  map.addControl(new ml.ScaleControl({ unit: 'metric', maxWidth: 100 }), 'bottom-left');
  await new Promise((res) => (map.loaded() ? res() : map.once('load', res)));

  map.addSource('reach', { type: 'geojson', data: EMPTY });
  map.addSource('trail', { type: 'geojson', data: EMPTY });
  map.addSource('phone-acc', { type: 'geojson', data: EMPTY });
  map.addSource('phone', { type: 'geojson', data: EMPTY });
  const reachedExpr = ['boolean', ['get', 'reached'], false];
  map.addLayer({ id: 'reach-fill', type: 'fill', source: 'reach', paint: { 'fill-color': ['case', reachedExpr, C.reached, C.hot], 'fill-opacity': 0.14 } });
  map.addLayer({ id: 'reach-line', type: 'line', source: 'reach', paint: { 'line-color': ['case', reachedExpr, C.reached, C.hot], 'line-width': 1.5, 'line-dasharray': [2, 2] } });
  const isPath = ['==', ['get', 'kind'], 'path'];
  map.addLayer({ id: 'trail-casing', type: 'line', source: 'trail', filter: isPath, layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#0b0d10', 'line-opacity': 0.7, 'line-width': 7 } });
  map.addLayer({ id: 'trail-line', type: 'line', source: 'trail', filter: isPath, layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': C.path, 'line-width': 3.5 } });
  map.addLayer({ id: 'trail-ends', type: 'circle', source: 'trail', filter: ['!', isPath], paint: {
    'circle-radius': 6, 'circle-color': ['match', ['get', 'kind'], 'end', C.end, '#0b0d10'],
    'circle-stroke-color': ['match', ['get', 'kind'], 'end', '#ffffff', C.start], 'circle-stroke-width': ['match', ['get', 'kind'], 'end', 2, 3] } });
  map.addLayer({ id: 'phone-acc', type: 'fill', source: 'phone-acc', paint: { 'fill-color': C.phone, 'fill-opacity': 0.15 } });
  map.addLayer({ id: 'phone', type: 'circle', source: 'phone', paint: { 'circle-radius': 7, 'circle-color': C.phone, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2.5 } });

  let basemap = (() => { try { return localStorage.getItem(BASEMAP_KEY); } catch { return null; } })();
  if (!BASEMAPS[basemap]) basemap = 'ortho'; // the walk reads best on the orthophoto (OSM outside Czechia)
  const applyBasemap = () => {
    const on = new Set(BASEMAPS[basemap].layers);
    for (const l of ['bm-osm', 'bm-sat', 'bm-ortho']) map.setLayoutProperty(l, 'visibility', on.has(l) ? 'visible' : 'none');
  };
  applyBasemap();

  const hsMarkers = [];
  let last = { points: [], hotspots: null, phone: null };
  let moved = false; // the user moved the 2D camera since the last fit
  map.on('movestart', (e) => { if (e.originalEvent) moved = true; });

  let g3d = null, g3dLoad = null, is3d = false, ds = null;

  function draw2d() {
    const { points, hotspots, phone } = last;
    map.getSource('trail').setData(trailGeoJSON(points));
    map.getSource('reach').setData({ type: 'FeatureCollection', features: (hotspots || []).map((h) => ring(h, h.reach_m || 3)) });
    map.getSource('phone').setData(phone ? { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [phone.lon, phone.lat] } } : EMPTY);
    map.getSource('phone-acc').setData(phone && phone.acc_m > 0 ? ring(phone, Math.min(phone.acc_m, 200)) : EMPTY);
    for (const m of hsMarkers) m.remove();
    hsMarkers.length = 0;
    for (const h of hotspots || []) {
      const el = document.createElement('div');
      el.className = `con-hs${h.reached ? ' reached' : ''}`;
      el.textContent = String(h.id);
      el.title = h.reached ? t('Hotspot #{id}, reached', { id: h.id }) : t('Hotspot #{id}', { id: h.id });
      hsMarkers.push(new ml.Marker({ element: el, anchor: 'center' }).setLngLat([h.lon, h.lat]).addTo(map));
    }
  }

  function draw3d() {
    if (!g3d) return;
    const Cs = globalThis.Cesium;
    const { points, hotspots, phone } = last;
    const ground = { heightReference: Cs.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY };
    ds.entities.removeAll();
    const line = (coords, width, color, z) => ds.entities.add({ polyline: { positions: Cs.Cartesian3.fromDegreesArray(coords.flat()), width,
      material: Cs.Color.fromCssColorString(color), clampToGround: true, classificationType: Cs.ClassificationType.BOTH, zIndex: z } });
    for (const h of hotspots || []) {
      line(circleRing(h.lat, h.lon, h.reach_m || 3), 2.5, h.reached ? C.reached : C.hot, 1);
      ds.entities.add({ position: Cs.Cartesian3.fromDegrees(h.lon, h.lat), billboard: { image: hotspotImage(String(h.id), h.reached), ...ground } });
    }
    if (points.length > 1) {
      const coords = points.map((p) => [p.lon, p.lat]);
      line(coords, 8, 'rgba(11,13,16,0.7)', 2);
      line(coords, 4, C.path, 3);
    }
    const dot = (p, color, outline, w) => ds.entities.add({ position: Cs.Cartesian3.fromDegrees(p.lon, p.lat),
      point: { pixelSize: 11, color: Cs.Color.fromCssColorString(color), outlineColor: Cs.Color.fromCssColorString(outline), outlineWidth: w, ...ground } });
    if (points.length) dot(points[0], '#0b0d10', C.start, 3);
    if (points.length > 1) dot(points[points.length - 1], C.end, '#ffffff', 2);
    if (phone) dot(phone, C.phone, '#ffffff', 2.5);
    g3d.viewer.scene.requestRender();
  }

  /** Frame the path and phone on the 2D map (instantly when it is under the 3D view). */
  function fit(animate) {
    const b = boundsOf([...last.points, ...(last.phone ? [last.phone] : [])]);
    if (!b) return false;
    const pad = 0.00012; // about 10 m, so a lone point gets a street-level view
    map.fitBounds([[b.west - pad, b.south - pad], [b.east + pad, b.north + pad]],
      { padding: 40, maxZoom: 19, duration: animate ? 600 : 0, bearing: map.getBearing(), pitch: map.getPitch() });
    return true;
  }
  /** Where the 2D map looks, as manage-3d.js show() takes it. */
  const view3d = () => {
    const c = map.getCenter();
    return { lat: c.lat, lon: c.lng, zoom: map.getZoom(), bearing: map.getBearing(), pitch: Math.max(map.getPitch(), MIN_3D_PITCH), heightPx: map.getCanvas().clientHeight };
  };

  return {
    get basemap() { return basemap; },
    get is3d() { return is3d; },
    set(next, fitNow = false) {
      last = { points: next.points || [], hotspots: next.hotspots || null, phone: next.phone || null };
      draw2d();
      draw3d();
      if (fitNow) {
        moved = false;
        if (fit(!is3d) && is3d) g3d?.show(view3d()).catch(() => {});
      } else if (!moved && !is3d) fit(true); // a live walk stays in view until the user moves the map
    },
    setBasemap(id) {
      if (!BASEMAPS[id]) return;
      basemap = id;
      try { localStorage.setItem(BASEMAP_KEY, id); } catch { /* storage off */ }
      applyBasemap();
    },
    /** 2D <-> 3D like manage.js: 3D starts where the map looks, and hands its view back. Throws when 3D fails. */
    async set3d(on) {
      if (on === is3d) return;
      if (on) {
        is3d = true;
        globeEl.hidden = false;
        try {
          g3d ??= await (g3dLoad ??= import('./manage-3d.js').then(async (mod) => {
            const g = await mod.open3d(globeEl, { onStatus });
            ds = new globalThis.Cesium.CustomDataSource('run');
            await g.viewer.dataSources.add(ds);
            return g;
          }));
        } catch (e) {
          g3dLoad = null; is3d = false; globeEl.hidden = true; onStatus('');
          throw e;
        }
        if (!is3d) return;
        draw3d();
        await g3d.show(view3d());
      } else {
        is3d = false;
        const v = g3d?.hide();
        globeEl.hidden = true;
        onStatus('');
        map.resize();
        if (v && Number.isFinite(v.zoom)) map.jumpTo({ center: [v.lon, v.lat], zoom: Math.min(21, Math.max(3, v.zoom)), bearing: v.bearing, pitch: Math.min(70, Math.max(0, v.pitch)) });
      }
    },
    resize() { map.resize(); },
  };
}
