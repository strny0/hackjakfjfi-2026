// 3D site view: map -> splat. From far away a Cesium map (OSM / ČÚZK orthophoto or Google 3D tiles) with the
// survey layers and a pin per captured scene; as the camera comes close to a scene its Gaussian splat
// (3D Tiles + KHR_gaussian_splatting, made by realmap/scripts/splat_to_3dtiles.py) fades in and the dose is
// painted onto it by a Cesium custom shader. Needs CesiumJS >= 1.148 (custom shaders on splat tilesets).
//
// Frames: the survey grid (ENU about manifest.grid.center_wgs84) is placed at `placement` {lat, lon, rot}:
// scene ENU = R(-rot) · grid ENU + offset, the same convention as geo.siteMapper and splat.html, and the
// placement is shared with splat.html through localStorage.

import { createViewer, addDataLayers, groundHeight } from './cesium-scene.js';
import { loadResults, resultsUrlFromLocation } from './data.js';
import { llToEnu, siteMapper } from './geo.js';
import { hotspotsFromGeojson } from './guidance.js';
import { DOSE_ALPHA_MAX, decodeDoseGrid, doseAlpha, doseT, makeDoseSampler, rampColor, fmtDose } from './overlay-math.js';

const Cs = globalThis.Cesium;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const on = (id) => document.getElementById(id)?.checked !== false;   // missing toggle (stale cached HTML) = on
const say = (t) => { $('status').textContent = t; };
const D2R = Math.PI / 180;
const store = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

// Splat fade: fully shown below NEAR m from the scene, hidden beyond FAR m (camera distance).
const NEAR = 90, FAR = 260;

// ------------------------------------------------------------------ results + placement
const results = await loadResults(resultsUrlFromLocation(location));
const m = results.manifest;
const [gcLon, gcLat] = m.grid.center_wgs84;
const gridC = { lat: gcLat, lon: gcLon };
const cornersG = m.grid.corners_wgs84.map(([lo, la]) => llToEnu(la, lo, gridC));
const sceneIds = (params.get('scenes') || params.get('scene') || 'ntk-walk-difix').split(',').filter(Boolean);

const sites = m.sites || {};
function placementFor(sceneId) {
  try {
    const p = JSON.parse(store(`splatview-place:${sceneId}:${m.name}`) || 'null');
    if (p && Number.isFinite(p.lat)) return { ...p, from: 'splat.html placement' };
  } catch { /* ignore */ }
  const id = params.get('site') || (sites.ntk ? 'ntk' : m.default_site);
  const s = sites[id];
  return { lat: s.center_lat, lon: s.center_lon, rot: s.rotation_deg || 0, from: `site ${id}` };
}
const placement = placementFor(sceneIds[0]);
const mapper = siteMapper({ ...m, sites: { __p: { center_lat: placement.lat, center_lon: placement.lon, rotation_deg: placement.rot, scale: 1 } } }, '__p');

// ------------------------------------------------------------------ viewer + data layers
let googleKey = params.get('gkey') || store('googleKey');
const ionToken = store('ionToken');
if (!googleKey && params.get('google') !== '0') {
  const c = await fetch('/api/config').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  googleKey = c?.googleMapsApiKey || null;
}
if (params.get('google') === '0') googleKey = null;
const viewer = await createViewer($('view'), { googleKey, ionToken });
globalThis.CESIUM_VIEWER = viewer;
viewer.scene.globe.depthTestAgainstTerrain = false;   // splats write no depth; let them draw over the globe

let hotspots = [];
if (m.hotspots) hotspots = hotspotsFromGeojson(await results.json(m.hotspots), mapper);
const layers = await addDataLayers(viewer, results, mapper, { hotspots, lineWidth: 3 });
const rasterIds = m.layers.filter((l) => l.kind === 'raster').map((l) => l.id);

// ------------------------------------------------------------------ dose texture (grid ENU) for the shader
const doseL = m.layers.find((l) => l.id === 'dose' && l.kind === 'raster');
let doseAt = () => null;
if (doseL?.data?.file) doseAt = makeDoseSampler(decodeDoseGrid(await results.json(doseL.data.file)), cornersG.map((p) => [p.e, p.n]));
const ext = {
  e0: Math.min(...cornersG.map((p) => p.e)), e1: Math.max(...cornersG.map((p) => p.e)),
  n0: Math.min(...cornersG.map((p) => p.n)), n1: Math.max(...cornersG.map((p) => p.n)),
};
const TW = 512, TH = Math.max(16, Math.round(TW * (ext.n1 - ext.n0) / (ext.e1 - ext.e0)));
const tex = new Uint8Array(TW * TH * 4);
for (let j = 0; j < TH; j++) {
  for (let i = 0; i < TW; i++) {
    const v = doseAt(ext.e0 + (i + 0.5) / TW * (ext.e1 - ext.e0), ext.n0 + (j + 0.5) / TH * (ext.n1 - ext.n0));
    if (v == null) continue;
    const t = doseT(v, doseL.legend?.min ?? 0.1, doseL.legend?.max ?? 100);
    const [r, g, b] = rampColor(t), a = doseAlpha(t) / DOSE_ALPHA_MAX, k = 4 * (j * TW + i);
    tex[k] = r * 255; tex[k + 1] = g * 255; tex[k + 2] = b * 255; tex[k + 3] = a * 255;
  }
}

// ENU frame at the placement (ground height filled in later); the shader goes WC -> placement ENU -> grid ENU.
let wcToPlace = Cs.Matrix4.inverseTransformation(Cs.Transforms.eastNorthUpToFixedFrame(Cs.Cartesian3.fromDegrees(placement.lon, placement.lat, 0)), new Cs.Matrix4());
const paint = { strength: 0.85, height: 2.0 };
const shader = new Cs.CustomShader({
  uniforms: {
    u_dose: { type: Cs.UniformType.SAMPLER_2D, value: new Cs.TextureUniform({ typedArray: tex, width: TW, height: TH, minificationFilter: Cs.TextureMinificationFilter.LINEAR, magnificationFilter: Cs.TextureMagnificationFilter.LINEAR }) },
    u_wcToPlace: { type: Cs.UniformType.MAT4, value: wcToPlace },
    u_ext: { type: Cs.UniformType.VEC4, value: new Cs.Cartesian4(ext.e0, ext.n0, ext.e1 - ext.e0, ext.n1 - ext.n0) },
    u_rot: { type: Cs.UniformType.VEC2, value: new Cs.Cartesian2(Math.cos(placement.rot * D2R), Math.sin(placement.rot * D2R)) },
    u_paint: { type: Cs.UniformType.VEC2, value: new Cs.Cartesian2(paint.strength, paint.height) },
    u_fade: { type: Cs.UniformType.FLOAT, value: 0 },
  },
  fragmentShaderText: `
    void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
      vec3 p = (u_wcToPlace * vec4(fsInput.attributes.positionWC, 1.0)).xyz;   // placement ENU, z = up
      vec2 g = vec2(p.x * u_rot.x - p.y * u_rot.y, p.x * u_rot.y + p.y * u_rot.x); // -> grid ENU
      vec2 uv = (g - u_ext.xy) / u_ext.zw;
      if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThan(uv, vec2(1.0)))) {
        vec4 d = texture(u_dose, uv);
        float h = clamp(1.0 - (p.z - 0.5) / max(u_paint.y - 0.5, 0.01), 0.0, 1.0);   // paint the ground, not the trees
        material.diffuse = mix(material.diffuse, d.rgb, d.a * u_paint.x * h);
      }
      material.alpha *= u_fade;
    }`,
});

// ------------------------------------------------------------------ scenes (pins + splat tilesets)
const scenes = [];
for (const id of sceneIds) {
  try {
    const base = new URL(`../realmap/${id}/`, location.href);
    const sc = await fetch(new URL('scene.json', base)).then((r) => r.json());
    const ts = await Cs.Cesium3DTileset.fromUrl(new URL('tiles/tileset.json', base).href, { maximumScreenSpaceError: 16 });
    ts.customShader = shader;
    ts.show = false;
    viewer.scene.primitives.add(ts);
    const o = sc.origin;
    const pin = viewer.entities.add({
      position: Cs.Cartesian3.fromDegrees(o.lon, o.lat, 0),
      billboard: { image: pinSvg(), verticalOrigin: Cs.VerticalOrigin.BOTTOM, distanceDisplayCondition: new Cs.DistanceDisplayCondition(FAR * 0.6, 2e7), heightReference: Cs.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY, scale: 0.9 },
      label: { text: sc.name, font: '600 14px system-ui, sans-serif', pixelOffset: new Cs.Cartesian2(0, -48), fillColor: Cs.Color.WHITE, outlineColor: Cs.Color.BLACK, outlineWidth: 3, style: Cs.LabelStyle.FILL_AND_OUTLINE, heightReference: Cs.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY, distanceDisplayCondition: new Cs.DistanceDisplayCondition(FAR * 0.6, 2e6) },
    });
    const s = { id, sc, ts, pin, ground: 0, centre: Cs.Cartesian3.fromDegrees(o.lon, o.lat, 0), hull: hullOf(sc) };
    pin.sceneRef = s;
    scenes.push(s);
    const b = Object.assign(document.createElement('button'), { textContent: `📍 ${sc.name}` });
    b.onclick = () => flyToScene(s);
    $('scenes').append(b);
  } catch (e) {
    console.warn(`scene ${id}`, e);
    $('scenes').append(Object.assign(document.createElement('div'), { className: 'mut', textContent: `${id}: ${e.message || e}` }));
  }
}

function pinSvg() {
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="46" viewBox="0 0 36 46"><path d="M18 45C18 45 3 27 3 17a15 15 0 0 1 30 0c0 10-15 28-15 28z" fill="#0a84ff" stroke="white" stroke-width="2.5"/>' +
    '<path d="M11 21l4-7h6l4 7z M13 22h10v5H13z" fill="white"/></svg>');
}

/** Convex hull (ENU metres) of the capture route, padded: where the splat replaces the Google mesh. */
function hullOf(sc) {
  const pts = (sc.route || []).map(([e, n]) => [e, n]);
  if (pts.length < 3) return null;
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cross(lo.at(-2), lo.at(-1), p) <= 0) lo.pop(); lo.push(p); }
  for (const p of pts.reverse()) { while (up.length >= 2 && cross(up.at(-2), up.at(-1), p) <= 0) up.pop(); up.push(p); }
  const h = lo.slice(0, -1).concat(up.slice(0, -1));
  const cx = h.reduce((s, p) => s + p[0], 0) / h.length, cy = h.reduce((s, p) => s + p[1], 0) / h.length;
  return h.map(([e, n]) => { const d = Math.hypot(e - cx, n - cy) || 1, k = (d + 6) / d; return [cx + (e - cx) * k, cy + (n - cy) * k]; });
}

// ------------------------------------------------------------------ ground heights (Google mode: splat at 0 m otherwise)
async function settleHeights() {
  for (const s of scenes) {
    const o = s.sc.origin;
    const h = await groundHeight(viewer, o.lat, o.lon, scenes.map((x) => x.ts)).catch(() => null);
    s.ground = Number.isFinite(h) ? h : 0;
    const up = Cs.Ellipsoid.WGS84.geodeticSurfaceNormal(Cs.Cartesian3.fromDegrees(o.lon, o.lat, 0), new Cs.Cartesian3());
    s.ts.modelMatrix = Cs.Matrix4.fromTranslation(Cs.Cartesian3.multiplyByScalar(up, s.ground + Number(params.get('dz') || 0), up));
    s.centre = Cs.Cartesian3.fromDegrees(o.lon, o.lat, s.ground);
  }
  const g = scenes[0]?.ground || 0;
  wcToPlace = Cs.Matrix4.inverseTransformation(Cs.Transforms.eastNorthUpToFixedFrame(Cs.Cartesian3.fromDegrees(placement.lon, placement.lat, g)), new Cs.Matrix4());
  shader.setUniform('u_wcToPlace', wcToPlace);
}

// ------------------------------------------------------------------ map <-> splat transition
let clipped = null;
function updateFade() {
  const cam = viewer.camera.positionWC;
  let best = null, fadeBest = 0;
  for (const s of scenes) {
    const d = Cs.Cartesian3.distance(cam, s.centre);
    const f = Math.min(1, Math.max(0, (FAR - d) / (FAR - NEAR)));
    s.ts.show = f > 0.01 && on('showSplat');
    if (f > fadeBest) { fadeBest = f; best = s; }
  }
  shader.setUniform('u_fade', fadeBest);
  // Close in: the painted splat carries the dose, so the draped raster steps back (it would double up).
  for (const id of rasterIds) {
    const ds = layers.sources.get(id);
    // ...unless the splat is switched off, then the map keeps it
    if (ds && $(`lyr-${id}`)?.checked !== false) ds.show = on('showData') && (fadeBest < 0.6 || !on('showSplat'));
  }
  // Google mode: cut the photogrammetry mesh out under the splat so the two don't fight.
  const g = viewer.hsInfo?.tileset;
  const want = g && best && fadeBest > 0.3 && best.hull && on('showSplat') ? best : null;
  if (g && want !== clipped) {
    clipped = want;
    g.clippingPolygons = want ? new Cs.ClippingPolygonCollection({
      polygons: [new Cs.ClippingPolygon({ positions: want.hull.map(([e, n]) => Cs.Matrix4.multiplyByPoint(Cs.Transforms.eastNorthUpToFixedFrame(want.centre), new Cs.Cartesian3(e, n, 0), new Cs.Cartesian3())) })],
    }) : undefined;
  }
  $('mode').textContent = fadeBest > 0.95 ? `3D scene · ${best.sc.name}` : fadeBest > 0.01 ? `transition ${(fadeBest * 100).toFixed(0)} %` : 'map';
}
viewer.scene.preRender.addEventListener(updateFade);

function flyToScene(s, duration = 2.5) {
  const hs = new Cs.HeadingPitchRange(Cs.Math.toRadians(Number(params.get('heading') || 200)), Cs.Math.toRadians(-28), 38);
  viewer.camera.flyToBoundingSphere(new Cs.BoundingSphere(s.centre, 12), { offset: hs, duration });
}
function flyToMap(duration = 2.5) {
  const c = Cs.Cartesian3.fromDegrees(placement.lon, placement.lat, scenes[0]?.ground || 0);
  viewer.camera.flyToBoundingSphere(new Cs.BoundingSphere(c, 120), { offset: new Cs.HeadingPitchRange(0, Cs.Math.toRadians(-60), 900), duration });
}

// ------------------------------------------------------------------ UI
$('back').onclick = () => flyToMap();
$('strength').oninput = (e) => { paint.strength = Number(e.target.value); shader.setUniform('u_paint', new Cs.Cartesian2(on('showData') ? paint.strength : 0, paint.height)); };
$('height').oninput = (e) => { paint.height = Number(e.target.value); $('heightV').textContent = paint.height.toFixed(1); shader.setUniform('u_paint', new Cs.Cartesian2(on('showData') ? paint.strength : 0, paint.height)); };
for (const l of m.layers.filter((x) => layers.sources.has(x.id))) {
  const lab = document.createElement('label');
  lab.innerHTML = `<input type="checkbox" id="lyr-${l.id}" ${l.visible !== false ? 'checked' : ''}> ${l.title || l.id}`;
  lab.querySelector('input').onchange = (e) => layers.setVisible(l.id, e.target.checked);
  $('layers').append(lab);
}
for (const h of [...hotspots].sort((a, b) => (b.peak_uSv_h ?? 0) - (a.peak_uSv_h ?? 0))) {
  const b = Object.assign(document.createElement('button'), { textContent: `#${h.id} ${h.nuclide ?? '?'} · ${fmtDose(h.peak_uSv_h)}` });
  b.onclick = () => viewer.camera.flyToBoundingSphere(new Cs.BoundingSphere(Cs.Cartesian3.fromDegrees(h.lon, h.lat, scenes[0]?.ground || 0), 4), { offset: new Cs.HeadingPitchRange(Cs.Math.toRadians(200), Cs.Math.toRadians(-35), 18), duration: 2 });
  $('hotspots').append(b);
}
$('placeInfo').textContent = `data placed at ${placement.lat.toFixed(6)}, ${placement.lon.toFixed(6)}, ${placement.rot.toFixed(1)}° (${placement.from}) — move it in the splat editor`;
$('editLink').href = `splat.html?scene=${encodeURIComponent(sceneIds[0])}${params.get('results') ? `&results=${encodeURIComponent(params.get('results'))}` : ''}`;

// Click: pin -> fly in; ground -> dose readout.
const handler = new Cs.ScreenSpaceEventHandler(viewer.scene.canvas);
handler.setInputAction((ev) => {
  const picked = viewer.scene.pick(ev.position);
  if (picked?.id?.sceneRef) { flyToScene(picked.id.sceneRef); return; }
  const p = viewer.scene.pickPosition(ev.position) || viewer.camera.pickEllipsoid(ev.position);
  if (!p) return;
  const c = Cs.Cartographic.fromCartesian(p);
  const lat = Cs.Math.toDegrees(c.latitude), lon = Cs.Math.toDegrees(c.longitude);
  const pe = llToEnu(lat, lon, placement), th = placement.rot * D2R;
  const ge = pe.e * Math.cos(th) - pe.n * Math.sin(th), gn = pe.e * Math.sin(th) + pe.n * Math.cos(th);
  const v = doseAt(ge, gn);
  $('readout').innerHTML = v == null ? `${lat.toFixed(6)}, ${lon.toFixed(6)} · outside survey` :
    `<b>${fmtDose(v)}</b><br><span class="mut">${lat.toFixed(6)}, ${lon.toFixed(6)}</span>`;
}, Cs.ScreenSpaceEventType.LEFT_CLICK);

// Layer separation toggles: base map / splat / survey overlays.
function applyShow() {
  const map = on('showMap'), data = on('showData');
  const info = viewer.hsInfo;
  if (info.tileset) info.tileset.show = map;
  viewer.scene.globe.show = info.mode === 'google' ? false : true;
  for (let i = 0; i < viewer.imageryLayers.length; i++) viewer.imageryLayers.get(i).show = map;
  viewer.scene.globe.baseColor = map ? Cs.Color.BLUE.withAlpha(1) : Cs.Color.fromCssColorString('#1b1f24');
  viewer.scene.skyAtmosphere.show = map;
  for (const [id, ds] of layers.sources) {
    if (rasterIds.includes(id)) continue;                       // rasters follow updateFade
    ds.show = data && $(`lyr-${id}`)?.checked !== false;
  }
  shader.setUniform('u_paint', new Cs.Cartesian2(data ? paint.strength : 0, paint.height));
  viewer.scene.requestRender();
}
for (const id of ['showMap', 'showSplat', 'showData']) if ($(id)) $(id).onchange = applyShow;

$('panelToggle').onclick = () => $('panel').classList.toggle('collapsed');

// ------------------------------------------------------------------ start
say(`${viewer.hsInfo.notes.join(' · ')} · ${scenes.length} scene${scenes.length === 1 ? '' : 's'}`);
await settleHeights();
if (params.get('start') === 'scene' && scenes[0]) flyToScene(scenes[0], 0); else flyToMap(0);
if (params.get('start') !== 'scene' && params.get('tour') !== '0' && scenes[0]) setTimeout(() => flyToScene(scenes[0], 5), 1800);
globalThis.site3d = { viewer, scenes, shader, placement, flyToScene, flyToMap, settleHeights, hotspots, layers };
