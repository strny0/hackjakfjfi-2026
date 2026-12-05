// The simulator's "3D photo scan" layer: the Gaussian-splat scan of the site (3D Tiles, splat-tiles.js) drawn
// natively in the simulator's Cesium scene, so it lines up with the map and the survey layers and the camera
// (first person and tabletop) needs no syncing. The dose is painted onto the splat by the shared custom shader.
//
// Which scan: the first one in the splat index (splat-source.js listScenes) whose capture lies within ~60 m of
// the site's data area (site3d-core.js scanNearSite). The splat sits where it was captured, lifted onto the map
// ground; when the splat editor saved a placement for these results and this site (site3d-core.js placementFor)
// the splat is moved so that the data sit on it as saved. While on, the map's own 3D tiles (OSM buildings) are
// hidden, or in Google mode (no globe underneath) the Google mesh is cut out under the walked route and an
// orthophoto ground plate fills the cut-out where the splat has no ground (as on site3d.html). The haze tileset
// (big faint gap-filling splats, already dropped from the street by the exporter) is drawn with the scan, so
// buildings and trees are solid from the tabletop too.
//
// sim = globalThis.hotspotsSim = { Cs, viewer, tiles, siteId, manifest, resultsBase, layersEl, requestRender,
//   results? }. The layer is on at start wherever the site has a scan (one tabletop for map and scan);
//   ?splat=0 starts it off.

import { groundHeight } from './cesium-scene.js';
import { llToEnu, siteMapper } from '../core/geo.js';
import { listScenes } from './splat-source.js';
import { cesiumAtLeast, placementFor, scanNearSite } from './site3d-core.js';
import { clipMap, doseShader, doseTexture, loadScan, mapTilesets, orthoPlate } from './splat-tiles.js';
import { t } from '../i18n/i18n.js';

const D2R = Math.PI / 180;
const store = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

export async function initSimSplat(sim) {
  if (!sim?.viewer || !sim.layersEl) return null;
  const { Cs, viewer, manifest: m, siteId } = sim;
  const render = () => { try { (sim.requestRender || (() => viewer.scene.requestRender()))(); } catch { /* ignore */ } };

  // the toggle (same markup as the HUD's layer rows)
  const cb = Object.assign(document.createElement('input'), { type: 'checkbox', id: 'lt-splat', disabled: true });
  const label = document.createElement('label');
  label.htmlFor = 'lt-splat';
  label.className = 'absent';
  const note = Object.assign(document.createElement('small'), { className: 'splat-note', textContent: ` (${t('looking for a scan…')})` });
  label.append(cb, ` ${t('3D photo scan')}`, note);
  sim.layersEl.append(label);
  const disable = (why) => { cb.disabled = true; cb.checked = false; label.className = 'absent'; note.textContent = ` (${why})`; return null; };

  if (!cesiumAtLeast(Cs?.VERSION, '1.135')) return disable(t('needs CesiumJS 1.135 or newer, this is {v}', { v: Cs?.VERSION ?? '?' }));
  const paintable = cesiumAtLeast(Cs.VERSION, '1.148');   // custom shaders on splat tilesets

  let mapper;
  try { mapper = sim.mapper || siteMapper(m, siteId); } catch { return disable(t('No 3D scan at this site')); }
  const site = m.sites?.[siteId] || {};
  const corners = m.grid.corners_wgs84.map(([lo, la]) => mapper.toSite(la, lo));
  let entry = null;
  try { entry = scanNearSite(await listScenes(), corners); } catch (e) { console.warn('splat index', e); }
  if (!entry) return disable(t('No 3D scan at this site'));

  cb.disabled = false;
  label.className = '';
  note.textContent = '';

  // sim.resultsBase: the results folder (null for a zip). The splat editor saves results.base.href (the manifest
  // URL or the folder): a save counts when it lives in the same folder.
  const resultsDir = sim.resultsBase ? String(sim.resultsBase) : null;
  const sameResults = (href) => { try { return !!resultsDir && new URL('./', href).href === resultsDir; } catch { return false; } };
  const results = sim.results || {
    manifest: m,
    json: (f) => fetch(new URL(f, resultsDir)).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }),
  };
  const sitePlace = { lat: mapper.origin.lat, lon: mapper.origin.lon, rot: Number(site.rotation_deg) || 0, scale: mapper.scale };

  const st = { entry, scan: null, paint: null, ground: null, on: false, loading: null, error: null, depth0: null, clipped: [], plate: null };

  async function load() {
    let paint = null;
    if (paintable) {
      try {
        const [gcLon, gcLat] = m.grid.center_wgs84;
        const cornersG = m.grid.corners_wgs84.map(([lo, la]) => llToEnu(la, lo, { lat: gcLat, lon: gcLon }));
        paint = doseShader(Cs, await doseTexture(results, cornersG, isPhone() ? 256 : 512));
        paint.setFade(1);
      } catch (e) { console.warn('splat dose paint', e); paint = null; }
    }
    const scan = await loadScan(Cs, viewer, entry.id, paint?.shader, { haze: true });
    // Ground under the capture origin, sampled before the map is clipped there (the splat's ground is ~0 m).
    const o = scan.sc.origin || entry;
    let g = await groundHeight(viewer, o.lat, o.lon, [scan.ts, scan.haze].filter(Boolean)).catch(() => null);
    if (!Number.isFinite(g)) g = 0;
    place(scan, paint, g);
    st.scan = scan; st.paint = paint; st.ground = g;
    // Orthophoto plate under the route cut-out (Google mode): without it the sky showed through as a dark /
    // white disc where neither the clipped Google mesh nor the splat has ground.
    if (scan.hull) orthoPlate(Cs, scan.sc, scan.hull).then((o) => { if (o) { st.ortho = o; syncPlate(); } }).catch(() => {});
    syncPaint();
  }

  /** The ground plate: the orthophoto of the hull, 8 cm under the splat's ground, in the splat's frame. */
  function syncPlate() {
    const want = st.on && !!st.scan && !!st.ortho && !viewer.scene.globe.show;
    if (st.plate && (!want || st.plateFor !== st.scan.ts.modelMatrix)) { viewer.scene.primitives.remove(st.plate); st.plate = null; }
    if (!want || st.plate) { render(); return; }
    // The orthophoto rectangle is in lat/lon at the capture spot; a saved placement moves the splat, and the
    // plate (a ground texture of the same spot) moves with it via the primitive's model matrix.
    const o = st.scan.sc.origin || entry;
    const lift = Cs.Matrix4.fromTranslation(Cs.Cartesian3.multiplyByScalar(
      Cs.Ellipsoid.WGS84.geodeticSurfaceNormal(Cs.Cartesian3.fromDegrees(o.lon, o.lat, 0), new Cs.Cartesian3()), -0.08, new Cs.Cartesian3()));
    st.plate = viewer.scene.primitives.add(new Cs.Primitive({
      geometryInstances: new Cs.GeometryInstance({ geometry: new Cs.RectangleGeometry({ rectangle: st.ortho.rect, height: 0 }) }),
      appearance: new Cs.MaterialAppearance({ flat: true, translucent: true, material: Cs.Material.fromType('Image', { image: st.ortho.canvas }) }),
      modelMatrix: Cs.Matrix4.multiply(st.scan.ts.modelMatrix, lift, new Cs.Matrix4()),
      asynchronous: false,
    }));
    st.plateFor = st.scan.ts.modelMatrix;
    render();
  }

  /** Splat model matrix: lift by the ground; with a saved placement also move it so the data sit as saved. */
  function place(scan, paint, g) {
    const o = scan.sc.origin || entry;
    const lift = Cs.Matrix4.fromTranslation(Cs.Cartesian3.multiplyByScalar(
      Cs.Ellipsoid.WGS84.geodeticSurfaceNormal(Cs.Cartesian3.fromDegrees(o.lon, o.lat, 0), new Cs.Cartesian3()), g, new Cs.Cartesian3()));
    let M = lift;
    let stored = null;
    try { stored = JSON.parse(store(`splatview-place:${entry.id}:${m.name}`) || 'null'); } catch { /* ignore */ }
    const resultsHref = stored?.results != null && sameResults(stored.results) ? stored.results : resultsDir;
    const saved = stored && placementFor({ manifest: m, siteId, resultsHref, stored });
    if (saved?.from === 'splat editor' && sitePlace.scale === 1) {
      const to = Cs.Transforms.eastNorthUpToFixedFrame(Cs.Cartesian3.fromDegrees(sitePlace.lon, sitePlace.lat, g));
      const from = Cs.Transforms.eastNorthUpToFixedFrame(Cs.Cartesian3.fromDegrees(saved.lon, saved.lat, g));
      const rot = Cs.Matrix4.fromRotation(Cs.Matrix3.fromRotationZ((saved.rot - sitePlace.rot) * D2R));
      M = Cs.Matrix4.multiply(Cs.Matrix4.multiply(to, rot, new Cs.Matrix4()), Cs.Matrix4.inverseTransformation(from, new Cs.Matrix4()), new Cs.Matrix4());
      M = Cs.Matrix4.multiply(M, lift, M);
      st.moved = saved;
    }
    scan.ts.modelMatrix = M;
    if (scan.haze) scan.haze.modelMatrix = M;
    scan.frame = Cs.Matrix4.multiply(M, Cs.Transforms.eastNorthUpToFixedFrame(Cs.Cartesian3.fromDegrees(o.lon, o.lat, 0)), new Cs.Matrix4());
    paint?.setPlacement(sitePlace, g);
  }

  async function setOn(want) {
    st.on = want;
    if (want && !st.scan) {
      note.textContent = ` (${t('loading…')})`;
      try { await (st.loading ||= load()); note.textContent = ''; } catch (e) {
        st.loading = null; st.error = e.message || String(e);
        console.warn('splat', e);
        note.textContent = ` (${t('could not load the scan')})`;
        cb.checked = false; st.on = false;
        return;
      }
    }
    if (!st.scan || st.on !== want) return;   // toggled again while loading
    st.scan.ts.show = want;
    const sc = viewer.scene;
    if (want) {
      st.depth0 ??= sc.globe.depthTestAgainstTerrain;
      sc.globe.depthTestAgainstTerrain = false;   // the splat sits on the sampled ground, terrain may poke through
      // The map's 3D tiles fight the splat (OSM boxes through the scanned trees, the Google mesh doubling it).
      // With the globe on (orthophoto + terrain) they are hidden; Google mode has no globe, so its mesh stays
      // around the scan and is only cut out under it.
      const map = mapTilesets(Cs, viewer, [st.scan.ts, st.scan.haze].filter(Boolean));
      if (sc.globe.show) {
        st.hidden = map.filter((t) => t.show);
        for (const t of st.hidden) t.show = false;
      } else {
        st.clipped = map;
        clipMap(Cs, map, st.scan.frame, st.scan.hull || scanArea(st.scan.sc));
      }
    } else {
      if (st.depth0 != null) sc.globe.depthTestAgainstTerrain = st.depth0;
      clipMap(Cs, st.clipped, null, null);
      for (const t of st.hidden || []) if (!t.isDestroyed?.()) t.show = true;
      st.clipped = []; st.hidden = [];
    }
    syncPlate();
    syncHaze();
    render();
  }
  cb.addEventListener('change', () => { setOn(cb.checked); });

  // The dose raster checkbox ("H*(10) rate", #lt-dose) switches the paint on the splat too. The ground
  // drape (sim-layers.js) stays under the splat and is hidden where the splat is opaque.
  const doseCb = sim.layersEl.querySelector('#lt-dose') || sim.layersEl.querySelector('input[type=checkbox]:not(#lt-splat)');
  const syncPaint = () => { st.paint?.setPaint(!doseCb || doseCb.checked ? 0.85 : 0, 2.0); render(); };
  doseCb?.addEventListener('change', syncPaint);

  // Haze (big faint gap-filling splats) fills buildings and trees at eye level but floats as white fog over the
  // scan from above: drawn in first person only.
  let tabletopView = !!sim.isTabletop?.();
  const syncHaze = () => { if (st.scan?.haze) { st.scan.haze.show = st.on && !tabletopView; render(); } };
  const api = { state: st, setOn: (v) => { cb.checked = !!v; return setOn(!!v); }, setView: (tt) => { tabletopView = !!tt; syncHaze(); } };
  globalThis.simSplat = api;
  sim.onScan?.(entry);   // the simulator offers the AR table for this scan
  if (new URLSearchParams(location.search).get('splat') !== '0') await api.setOn(true);
  return api;
}

/** The scan's crop box (scene.json bounds_enu, scene ENU metres) as a polygon, or null. */
function scanArea(sc) {
  const b = sc?.bounds_enu;
  if (!Array.isArray(b?.min) || !Array.isArray(b?.max)) return null;
  const [e0, n0] = b.min, [e1, n1] = b.max;
  return [e0, n0, e1, n1].every(Number.isFinite) ? [[e0, n0], [e1, n0], [e1, n1], [e0, n1]] : null;
}

function isPhone() {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}
