// Flat map of the dig session manager (manage.html): MapLibre GL JS from the CDN (loaded on first use), raster
// basemaps without keys (OpenStreetMap, Esri World Imagery, ČÚZK orthophoto over Czechia), session readings
// as one GPU circle layer coloured by dose (log scale), spots as draggable HTML markers by kind with a dashed
// ring at radius_m, an import preview, and optional analysis overlays (dose raster, isolines, pipeline
// hotspots, site landmarks). Wheel / drag / right-drag (rotate + tilt) / double-click / keyboard come from
// MapLibre. Coordinates are the session's survey-data lat/lon.
import { doseColorExpr, DEFAULT_DOMAIN } from './manage-core.js';
import { fmtValue } from '../ui/hud.js';
import { t } from '../i18n/i18n.js';

const ML_URL = 'https://cdn.jsdelivr.net/npm/maplibre-gl@6.21.0/dist/maplibre-gl.mjs';
let mlLoad = null;
export const loadMapLibre = () => (mlLoad ??= import(ML_URL));

export const SPOT_COLORS = { source: '#ff375f', pit: '#bf5af2', note: '#e5e5ea' };
export const BASEMAPS = {
  osm: { name: 'Map', layers: ['bm-osm'] },
  sat: { name: 'Satellite', layers: ['bm-sat'] },
  ortho: { name: 'Orthophoto CZ', layers: ['bm-osm', 'bm-ortho'] }, // open data only: OSM outside Czechia
};
const VIEW_KEY = 'hotspots.digmap.view';
const EMPTY = { type: 'FeatureCollection', features: [] };
const ISO_COLORS = { 1: '#ffd400', 10: '#ff7f00', 100: '#d7191c' };

/** MapLibre style with the keyless raster basemaps (layers bm-osm, bm-sat, bm-ortho; OSM shown), also for console.html. */
export function basemapStyle() {
  const raster = (tiles, attribution, extra = {}) => ({ type: 'raster', tiles, tileSize: 256, attribution, ...extra });
  return {
    version: 8,
    sources: {
      osm: raster(['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], '© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors', { maxzoom: 19 }),
      sat: raster(['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
        'Imagery © <a href="https://www.esri.com" target="_blank">Esri</a>, Maxar, Earthstar Geographics, and the GIS User Community', { maxzoom: 19 }),
      ortho: raster(['https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/tile/{z}/{y}/{x}'], 'Ortofoto © <a href="https://cuzk.gov.cz" target="_blank">ČÚZK</a>',
        { minzoom: 7, maxzoom: 20, bounds: [12.0, 48.5, 18.9, 51.1] }),
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#14171c' } },
      { id: 'bm-osm', type: 'raster', source: 'osm', paint: { 'raster-fade-duration': 150 } },
      { id: 'bm-sat', type: 'raster', source: 'sat', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 150 } },
      { id: 'bm-ortho', type: 'raster', source: 'ortho', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 150 } },
    ],
  };
}

/** A circle of r metres about (lat, lon) as a closed [[lon, lat]…] ring. */
export function circleRing(lat, lon, r, n = 48) {
  const k = 111320 * Math.cos((lat * Math.PI) / 180), ring = [];
  for (let i = 0; i <= n; i++) { const a = (i / n) * 2 * Math.PI; ring.push([lon + (r * Math.sin(a)) / k, lat + (r * Math.cos(a)) / 110574]); }
  return ring;
}

const readingsFc = (ms) => ({
  type: 'FeatureCollection',
  features: ms.map((m) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [m.lon, m.lat] }, properties: { id: String(m.id), v: m.uSv_h } })),
});

/**
 * createFlatMap(container, handlers) -> Promise<api>. handlers: onPick({type: 'spot'|'reading', id} | null),
 * onPlace({lat, lon}), onMove({type, id}, {lat, lon}), onHover(id | null), onHotspot(id), onView(); center: [lon, lat]
 * where the map starts without a saved view (the selected site).
 */
export async function createFlatMap(container, handlers = {}) {
  const ml = await loadMapLibre();
  const saved = (() => { try { return JSON.parse(localStorage.getItem(VIEW_KEY) || 'null'); } catch { return null; } })();
  const map = new ml.Map({
    container, style: basemapStyle(), center: saved?.center || handlers.center || [14.3889, 50.1039], zoom: saved?.zoom ?? 17, bearing: saved?.bearing || 0,
    pitch: saved?.pitch || 0, maxZoom: 22.5, maxPitch: 80, attributionControl: { compact: true }, dragRotate: true,
    pitchWithRotate: true, cooperativeGestures: false, fadeDuration: 150,
  });
  map.addControl(new ml.NavigationControl({ visualizePitch: true }), 'bottom-right');
  map.addControl(new ml.ScaleControl({ unit: 'metric', maxWidth: 120 }), 'bottom-left');
  await new Promise((res) => (map.loaded() ? res() : map.once('load', res)));

  let domain = [...DEFAULT_DOMAIN], mode = 'select', editable = false, selected = null, hover = null, measIds = new Set();
  let lastMeasurements = null, spots = [], markerClick = 0, minDose = 0;
  const markers = new Map(); // spot id -> {marker, el, p}
  const hsMarkers = new Map();
  const lmMarkers = [];
  const siteMarkers = []; // name labels of the overview
  let sites = [], onSite = null;
  const pop = new ml.Popup({ closeButton: false, closeOnClick: false, offset: 10, className: 'dig-pop', maxWidth: '260px' });

  // every site's data area where it is shown (the overview), under everything else
  map.addSource('sites', { type: 'geojson', data: EMPTY, promoteId: 'id' });
  map.addSource('sites-pts', { type: 'geojson', data: EMPTY });
  const siteOn = ['boolean', ['get', 'on'], false], sitePending = ['boolean', ['get', 'pending'], false];
  map.addLayer({ id: 'sites-fill', type: 'fill', source: 'sites', paint: {
    'fill-color': ['case', sitePending, '#ff9f0a', siteOn, '#0a84ff', '#64d2ff'], 'fill-opacity': ['case', siteOn, 0.06, 0.16] } });
  map.addLayer({ id: 'sites-line', type: 'line', source: 'sites', filter: ['!', sitePending], paint: {
    'line-color': ['case', siteOn, '#0a84ff', '#64d2ff'], 'line-width': ['case', siteOn, 2.5, 1.5] } });
  map.addLayer({ id: 'sites-new', type: 'line', source: 'sites', filter: sitePending, paint: {
    'line-color': '#ff9f0a', 'line-width': 2.5, 'line-dasharray': [3, 2] } });
  map.addLayer({ id: 'sites-pts', type: 'circle', source: 'sites-pts', paint: {
    'circle-radius': 5, 'circle-color': '#ff9f0a', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5 } });
  map.addSource('rings', { type: 'geojson', data: EMPTY });
  map.addSource('readings', { type: 'geojson', data: EMPTY, promoteId: 'id', buffer: 32, tolerance: 0 });
  map.addSource('preview', { type: 'geojson', data: EMPTY });
  map.addSource('preview-box', { type: 'geojson', data: EMPTY });
  map.addSource('drag', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'rings', type: 'line', source: 'rings', paint: { 'line-color': ['get', 'c'], 'line-width': 2, 'line-dasharray': [2, 2], 'line-opacity': 0.9 } });
  const sel = ['boolean', ['feature-state', 'sel'], false], hov = ['boolean', ['feature-state', 'hover'], false];
  const rad = (base) => ['case', sel, base * 1.6 + 3, hov, base * 1.3 + 1, base];
  map.addLayer({
    id: 'readings', type: 'circle', source: 'readings',
    paint: {
      'circle-color': doseColorExpr(...domain),
      'circle-radius': ['interpolate', ['exponential', 1.6], ['zoom'], 12, rad(1.5), 16, rad(3), 19, rad(7), 22, rad(16)],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 15, ['case', sel, 3, hov, 2, 0], 18, ['case', sel, 3, hov, 2, 0.8]],
      'circle-stroke-color': ['case', sel, '#ffffff', hov, '#ffffff', 'rgba(0,0,0,0.6)'],
      'circle-opacity': ['case', ['boolean', ['feature-state', 'hidden'], false], 0, 0.95],
      'circle-stroke-opacity': ['case', ['boolean', ['feature-state', 'hidden'], false], 0, 1],
    },
  });
  map.addLayer({ id: 'preview-box', type: 'line', source: 'preview-box', paint: { 'line-color': '#ff9f0a', 'line-width': 2, 'line-dasharray': [3, 2] } });
  map.addLayer({
    id: 'preview', type: 'circle', source: 'preview',
    paint: { 'circle-color': doseColorExpr(...domain), 'circle-radius': ['interpolate', ['exponential', 1.6], ['zoom'], 12, 1.5, 16, 3, 19, 6, 22, 14],
      'circle-stroke-color': '#ff9f0a', 'circle-stroke-width': 1, 'circle-opacity': 0.9 },
  });
  map.addLayer({ id: 'drag', type: 'circle', source: 'drag', paint: { 'circle-radius': 9, 'circle-color': '#ffffff', 'circle-opacity': 0.35, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });

  const setFs = (id, st) => { if (id != null && measIds.has(String(id))) map.setFeatureState({ source: 'readings', id: String(id) }, st); };
  const saveView = () => {
    const c = map.getCenter();
    try { localStorage.setItem(VIEW_KEY, JSON.stringify({ center: [c.lng, c.lat], zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() })); } catch { /* storage off */ }
    handlers.onView?.();
  };
  map.on('moveend', saveView);
  map.on('zoom', () => labelZoom());
  map.on('click', 'sites-fill', (e) => {
    if (mode !== 'select' || Date.now() - markerClick < 300) return;
    const id = e.features?.[0]?.properties?.id;
    const s = sites.find((x) => x.id === id);
    if (s && !s.on && !s.pending) onSite?.(id); // inside the selected site a click picks readings
  });

  // picking
  const readingAt = (point, pad = 4) => {
    if (!map.getLayer('readings')) return null;
    const f = map.queryRenderedFeatures([[point.x - pad, point.y - pad], [point.x + pad, point.y + pad]], { layers: ['readings'] });
    if (!f.length) return null;
    let best = f[0], bd = Infinity; // nearest centre wins among overlapping circles
    for (const x of f) {
      const p = map.project(x.geometry.coordinates);
      const d = (p.x - point.x) ** 2 + (p.y - point.y) ** 2;
      if (d < bd) { bd = d; best = x; }
    }
    return best;
  };
  const readingPopup = (f, lngLat) => {
    const v = Number(f.properties.v);
    pop.setLngLat(lngLat).setHTML(`<b>${fmtValue(v)} µSv/h</b><br><code>${String(f.properties.id).replace(/[<&>]/g, '')}</code>`).addTo(map);
  };

  map.on('click', (e) => {
    if (Date.now() - markerClick < 300) return;
    if (mode !== 'select') { handlers.onPlace?.({ lat: e.lngLat.lat, lon: e.lngLat.lng }); return; }
    const f = readingAt(e.point);
    handlers.onPick?.(f ? { type: 'reading', id: String(f.properties.id) } : null);
  });
  map.on('mousemove', (e) => {
    if (drag) return;
    const f = mode === 'select' ? readingAt(e.point) : null;
    const id = f ? String(f.properties.id) : null;
    map.getCanvas().style.cursor = mode !== 'select' ? 'crosshair' : id ? (editable && id === selected ? 'move' : 'pointer') : '';
    if (id !== hover) {
      setFs(hover, { hover: false });
      hover = id;
      setFs(hover, { hover: true });
      handlers.onHover?.(id);
    }
    if (f) readingPopup(f, f.geometry.coordinates); else pop.remove();
  });
  map.getCanvas().addEventListener('mouseleave', () => { pop.remove(); if (hover) { setFs(hover, { hover: false }); hover = null; handlers.onHover?.(null); } });

  // dragging the selected reading
  let drag = null;
  map.on('mousedown', (e) => {
    if (!editable || mode !== 'select' || e.originalEvent.button !== 0 || !selected) return;
    const f = readingAt(e.point, 6);
    if (!f || String(f.properties.id) !== selected) return;
    e.preventDefault(); // no pan for this gesture
    drag = { id: selected, moved: false, start: e.point };
    pop.remove();
  });
  map.on('mousemove', (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.point.x - drag.start.x, e.point.y - drag.start.y) < 3) return;
    if (!drag.moved) { drag.moved = true; setFs(drag.id, { hidden: true }); }
    drag.ll = e.lngLat;
    map.getSource('drag').setData({ type: 'Point', coordinates: [e.lngLat.lng, e.lngLat.lat] });
  });
  const endDrag = () => {
    if (!drag) return;
    const d = drag; drag = null;
    map.getSource('drag').setData(EMPTY);
    if (!d.moved) return;
    markerClick = Date.now(); // the mouseup's click must not deselect
    handlers.onMove?.({ type: 'reading', id: d.id }, { lat: d.ll.lat, lon: d.ll.lng });
    setTimeout(() => setFs(d.id, { hidden: false }), 50);
  };
  map.on('mouseup', endDrag);
  window.addEventListener('mouseup', endDrag);

  // spots (HTML markers)
  function spotMarker(p) {
    const el = document.createElement('div');
    el.className = 'spot-mk';
    el.innerHTML = '<i></i><span></span>';
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.addEventListener('click', (ev) => {
      ev.stopPropagation(); markerClick = Date.now();
      if (mode !== 'select') { const ll = markers.get(el.dataset.id)?.marker.getLngLat(); if (ll) handlers.onPlace?.({ lat: ll.lat, lon: ll.lng }); return; }
      handlers.onPick?.({ type: 'spot', id: el.dataset.id });
    });
    el.addEventListener('mouseenter', () => handlers.onHover?.(el.dataset.id));
    el.addEventListener('mouseleave', () => handlers.onHover?.(null));
    const marker = new ml.Marker({ element: el, draggable: false, anchor: 'center' }).setLngLat([p.lon, p.lat]).addTo(map);
    marker.on('dragstart', () => { markerClick = Date.now(); });
    marker.on('dragend', () => { markerClick = Date.now(); const ll = marker.getLngLat(); handlers.onMove?.({ type: 'spot', id: el.dataset.id }, { lat: ll.lat, lon: ll.lng }); });
    return { marker, el };
  }
  function renderSpots() {
    const keep = new Set();
    for (const p of spots) {
      const id = String(p.id);
      keep.add(id);
      let m = markers.get(id);
      if (!m) { m = spotMarker(p); markers.set(id, m); }
      m.el.dataset.id = id;
      m.el.style.setProperty('--c', SPOT_COLORS[p.kind] || SPOT_COLORS.pit);
      const text = p.label || { source: t('Source'), pit: t('Pit'), note: t('Note') }[p.kind] || t('Spot');
      m.el.lastChild.textContent = Number.isFinite(p.uSv_h) ? `${text} · ${fmtValue(p.uSv_h)}` : text;
      m.el.setAttribute('aria-label', t('Spot {name}', { name: text }));
      m.el.classList.toggle('sel', id === selected);
      m.marker.setLngLat([p.lon, p.lat]);
      m.marker.setDraggable(editable && mode === 'select');
    }
    for (const [id, m] of markers) if (!keep.has(id)) { m.marker.remove(); markers.delete(id); }
    map.getSource('rings').setData({
      type: 'FeatureCollection',
      features: spots.filter((p) => Number(p.radius_m) > 0).map((p) => ({ type: 'Feature', properties: { c: SPOT_COLORS[p.kind] || SPOT_COLORS.pit },
        geometry: { type: 'LineString', coordinates: circleRing(p.lat, p.lon, Number(p.radius_m)) } })),
    });
  }

  // analysis overlays
  let analysis = null;
  const overlays = { dose: false, iso: false, hotspots: false, landmarks: false };
  let landmarks = [], planIds = [];
  function applyOverlays() {
    if (analysis?.corners && !map.getSource('dose-img') && overlays.dose) {
      const [sw, se, ne, nw] = analysis.corners;
      map.addSource('dose-img', { type: 'image', url: analysis.doseUrl, coordinates: [nw, ne, se, sw] });
      map.addLayer({ id: 'dose-img', type: 'raster', source: 'dose-img', paint: { 'raster-opacity': 0.7, 'raster-fade-duration': 0 } }, 'rings');
    }
    if (analysis?.isoUrl && !map.getSource('iso') && overlays.iso) {
      map.addSource('iso', { type: 'geojson', data: analysis.isoData || analysis.isoUrl });
      map.addLayer({ id: 'iso', type: 'line', source: 'iso',
        paint: { 'line-color': ['match', ['to-string', ['get', 'level_uSv_h']], ...Object.entries(ISO_COLORS).flat(), '#ffffff'], 'line-width': 2 } }, 'rings');
    }
    if (map.getLayer('dose-img')) map.setLayoutProperty('dose-img', 'visibility', overlays.dose ? 'visible' : 'none');
    if (map.getLayer('iso')) map.setLayoutProperty('iso', 'visibility', overlays.iso ? 'visible' : 'none');
    renderHotspots();
    renderLandmarks();
  }
  function renderHotspots() {
    const show = overlays.hotspots && analysis?.hotspots?.length;
    if (!show) { for (const m of hsMarkers.values()) m.marker.remove(); hsMarkers.clear(); return; }
    for (const h of analysis.hotspots) {
      let m = hsMarkers.get(h.id);
      if (!m) {
        const el = document.createElement('div');
        el.className = 'hs-mk';
        el.title = h.title;
        el.addEventListener('click', (ev) => { ev.stopPropagation(); markerClick = Date.now(); handlers.onHotspot?.(h.id); });
        m = { el, marker: new ml.Marker({ element: el, anchor: 'center' }).setLngLat([h.lon, h.lat]).addTo(map) };
        hsMarkers.set(h.id, m);
      }
      const i = planIds.indexOf(h.id);
      m.el.textContent = i >= 0 ? String(i + 1) : '';
      m.el.classList.toggle('on', i >= 0);
    }
  }
  function labelZoom() { // the selected site's label would cover its readings up close
    const z = map.getZoom();
    for (const m of siteMarkers) m.getElement().classList.toggle('hide', !!m.on && z >= 17.5);
  }
  function renderSites() {
    for (const m of siteMarkers) m.remove();
    siteMarkers.length = 0;
    const poly = (s) => s.footprint || circleRing(s.center.lat, s.center.lon, 12);
    map.getSource('sites').setData({ type: 'FeatureCollection', features: sites.filter((s) => s.footprint || s.center).map((s) => ({
      type: 'Feature', properties: { id: s.id, on: !!s.on, pending: !!s.pending }, geometry: { type: 'Polygon', coordinates: [poly(s)] } })) });
    map.getSource('sites-pts').setData({ type: 'FeatureCollection', features: sites.flatMap((s) => (s.points || []).map((p) => ({
      type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }))) });
    for (const s of sites) {
      if (!s.center) continue;
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `site-mk${s.on ? ' on' : ''}${s.pending ? ' pending' : ''}`;
      el.textContent = s.name;
      el.title = s.pending ? t('Where the new site goes') : t('Show {name}', { name: s.name });
      el.addEventListener('click', (e) => { e.stopPropagation(); markerClick = Date.now(); if (!s.pending) onSite?.(s.id); });
      const m = new ml.Marker({ element: el, anchor: 'bottom', offset: [0, -4] }).setLngLat([s.center.lon, s.center.lat]).addTo(map);
      m.on = s.on;
      siteMarkers.push(m);
    }
    labelZoom();
  }
  function renderLandmarks() {
    for (const m of lmMarkers) m.remove();
    lmMarkers.length = 0;
    if (!overlays.landmarks) return;
    for (const l of landmarks) {
      const el = document.createElement('div');
      el.className = 'lm-mk';
      el.innerHTML = '<i></i><span></span>';
      el.lastChild.textContent = l.label || t('landmark');
      lmMarkers.push(new ml.Marker({ element: el, anchor: 'center' }).setLngLat([l.lon, l.lat]).addTo(map));
    }
  }

  const api = {
    map,
    /** {spots, measurements} of the open session (or empty). */
    setSession({ spots: sp = [], measurements = [] } = {}) {
      spots = sp;
      renderSpots();
      if (measurements !== lastMeasurements) {
        lastMeasurements = measurements;
        measIds = new Set(measurements.map((m) => String(m.id)));
        map.getSource('readings').setData(readingsFc(measurements));
        if (selected && measIds.has(selected)) setTimeout(() => setFs(selected, { sel: true }), 0);
      }
    },
    setSelected(id) {
      const next = id == null ? null : String(id);
      if (next === selected) return;
      setFs(selected, { sel: false });
      selected = next;
      setFs(selected, { sel: true });
      for (const [k, m] of markers) m.el.classList.toggle('sel', k === selected);
    },
    setHover(id) {
      const next = id == null ? null : String(id);
      for (const [k, m] of markers) m.el.classList.toggle('hover', k === next);
      if (next === hover) return;
      setFs(hover, { hover: false });
      hover = next;
      setFs(hover, { hover: true });
    },
    setEditable(v) { editable = !!v; renderSpots(); },
    setMode(m) {
      mode = m;
      map.getCanvas().style.cursor = mode === 'select' ? '' : 'crosshair';
      container.classList.toggle('placing', mode !== 'select');
      for (const mk of markers.values()) mk.marker.setDraggable(editable && mode === 'select');
      if (mode !== 'select') pop.remove();
    },
    setDomain(lo, hi) {
      domain = [lo, hi];
      map.setPaintProperty('readings', 'circle-color', doseColorExpr(lo, hi));
      map.setPaintProperty('preview', 'circle-color', doseColorExpr(lo, hi));
    },
    setMinDose(v) {
      minDose = Number(v) > 0 ? Number(v) : 0;
      map.setFilter('readings', minDose > 0 ? ['>=', ['to-number', ['get', 'v']], minDose] : null);
    },
    setBasemap(id) {
      const on = new Set((BASEMAPS[id] || BASEMAPS.osm).layers);
      for (const l of ['bm-osm', 'bm-sat', 'bm-ortho']) map.setLayoutProperty(l, 'visibility', on.has(l) ? 'visible' : 'none');
    },
    /** analysis: {corners: [[lon,lat] SW, SE, NE, NW], doseUrl, isoUrl | isoData (GeoJSON), hotspots: [{id, lat, lon, title}]} */
    setAnalysis(a) {
      if (a !== analysis) { // another site or placement: drop the old overlays, they are added again from a
        for (const id of ['dose-img', 'iso']) { if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); }
        for (const m of hsMarkers.values()) m.marker.remove();
        hsMarkers.clear();
      }
      analysis = a;
      applyOverlays();
    },
    setOverlays(o) { Object.assign(overlays, o); applyOverlays(); },
    setLandmarks(l) { landmarks = l || []; renderLandmarks(); },
    /** Overview: [{id, name, center: {lat, lon}, footprint: [[lon, lat]…] | null, on (selected), pending (the new
     *  site's placement), points: [{lat, lon}] (its landmarks)}] in real-world coordinates; pick(id) on a click. */
    setSites(list, pick) { sites = list || []; onSite = pick || null; renderSites(); },
    setPlan(ids) { planIds = (ids || []).map(String); renderHotspots(); },
    /** Import preview: readings [{lat, lon, uSv_h}] and their bounds, or null to clear. */
    setPreview(readings, bounds) {
      map.getSource('preview').setData(readings ? readingsFc(readings.map((r, i) => ({ ...r, id: i }))) : EMPTY);
      map.getSource('preview-box').setData(bounds ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [
        [bounds.west, bounds.south], [bounds.east, bounds.south], [bounds.east, bounds.north], [bounds.west, bounds.north], [bounds.west, bounds.south]] } } : EMPTY);
    },
    flyTo(lat, lon, { zoom = null, offset = [0, 0] } = {}) { // offset: px from the canvas centre (keep clear of a dialog)
      const z = zoom ?? Math.max(map.getZoom(), 19);
      const far = map.project([lon, lat]);
      const c = map.getCanvas();
      const onScreen = far.x > 0 && far.y > 0 && far.x < c.clientWidth && far.y < c.clientHeight;
      if (onScreen && Math.abs(map.getZoom() - z) < 0.5) map.easeTo({ center: [lon, lat], offset, duration: 350 });
      else map.flyTo({ center: [lon, lat], zoom: z, offset, speed: 1.6, curve: 1.42, essential: true });
    },
    fitBounds(b, { maxZoom = 19.5, duration = 700 } = {}) {
      if (!b) return;
      const pad = 0.00002;
      map.fitBounds([[b.west - pad, b.south - pad], [b.east + pad, b.north + pad]], { padding: 70, maxZoom, duration });
    },
    getView() { const c = map.getCenter(); return { lat: c.lat, lon: c.lng, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch(), heightPx: map.getCanvas().clientHeight }; },
    setView(v) { map.jumpTo({ center: [v.lon, v.lat], zoom: v.zoom, bearing: v.bearing, pitch: v.pitch }); },
    resize() { map.resize(); },
  };
  return api;
}
