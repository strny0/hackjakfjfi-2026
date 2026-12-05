// 3D site view: map -> splat. From far away a Cesium map (OSM / ČÚZK orthophoto or Google 3D tiles) with the
// survey layers and a pin per captured scene; as the camera comes close to a scene its Gaussian splat
// (3D Tiles + KHR_gaussian_splatting, made by realmap/scripts/splat_to_3dtiles.py) fades in and the dose is
// painted onto it by a Cesium custom shader. Needs CesiumJS >= 1.148 (custom shaders on splat tilesets).
//
// Frames: the survey grid (ENU about manifest.grid.center_wgs84) is placed at `placement` {lat, lon, rot}:
// scene ENU = R(-rot) · grid ENU + offset, the same convention as geo.siteMapper and splat.html, and the
// placement is shared with splat.html through localStorage.
//
// Any site: ?results=<results URL>&site=<id> (default: the manifest's default site). Scans come from ?scenes=
// or, without it, from the splat index (splat-source.js listScenes: ?splats= or the public Hugging Face
// dataset): those within ~1 km of the site, one per place. Each scan loads from splat-source.js sceneBase
// (?splats=, a local ../realmap/<id>/, else Hugging Face). With no scan the page is the map plus the survey
// layers, and "Walk on site" walks the map.

import { createViewer, addDataLayers, groundHeight } from './cesium-scene.js';
import { loadResults, resultsUrlFromLocation } from './data.js';
import { listScenes, sceneBase } from './splat-source.js';
import { llToEnu, siteMapper } from './geo.js';
import { hotspotsFromGeojson } from './guidance.js';
import { DOSE_ALPHA_MAX, decodeDoseGrid, doseAlpha, doseT, makeDoseSampler, rampColor, fmtDose } from './overlay-math.js';
import { backHref, parseAt, parsePlace, pickScenes, pickSiteId, placementFor, simBackHref } from './site3d-core.js';

const Cs = globalThis.Cesium;
if (!Cs) throw new Error('CesiumJS did not load (offline or CDN blocked)');
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const on = (id) => document.getElementById(id)?.checked !== false;   // missing toggle (stale cached HTML) = on
const say = (t) => { $('status').textContent = t; };
const D2R = Math.PI / 180;
const store = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

// Splat fade: fully shown below NEAR m from the scene, hidden beyond FAR m (camera distance).
const NEAR = 90, FAR = 260;

// Back: where the user came from (?back=, same server only), else the start page with these results.
$('backLink').href = backHref(params.get('back'), location.href,
  params.get('results') ? `index.html?${new URLSearchParams({ results: params.get('results') })}` : 'index.html');

// ------------------------------------------------------------------ results + site + scenes + placement
const results = await loadResults(resultsUrlFromLocation(location));
const m = results.manifest;
const resultsHref = results.base.href;
const [gcLon, gcLat] = m.grid.center_wgs84;
const gridC = { lat: gcLat, lon: gcLon };
const cornersG = m.grid.corners_wgs84.map(([lo, la]) => llToEnu(la, lo, gridC));

// A site the manifest lacks (the simulator's GPS site) comes with ?place=lat,lon,rot; otherwise an unknown
// ?site= falls back to the default site.
const wantedSite = params.get('site');
const place = wantedSite && !m.sites?.[wantedSite] ? parsePlace(params.get('place')) : null;
const siteId = place ? wantedSite : pickSiteId(m, wantedSite);
const siteNote = wantedSite && !place && siteId !== wantedSite ? `Site "${wantedSite}" is not in these results, showing ${siteId}.` : '';
const siteCentre = placementFor({ manifest: m, siteId, place });

let sceneIds = (params.get('scenes') || params.get('scene') || '').split(',').filter(Boolean);
if (!sceneIds.length) {
  sceneIds = pickScenes(await listScenes(), siteCentre).map((s) => s.id);
}

// The splat editor's placement (saved per scene) counts only when it was saved for these results and this site.
let stored = null;
try { stored = sceneIds[0] ? JSON.parse(store(`splatview-place:${sceneIds[0]}:${m.name}`) || 'null') : null; } catch { /* ignore */ }
const placement = placementFor({ manifest: m, siteId, place, stored, resultsHref });
const mapper = siteMapper({ ...m, sites: { __p: { center_lat: placement.lat, center_lon: placement.lon, rotation_deg: placement.rot, scale: 1 } } }, '__p');

// ------------------------------------------------------------------ viewer + data layers
// /api/config (absent on a static server): the Google key and the Cesium ion token. Without them: open data.
const cfg = await fetch('/api/config').then((r) => (r.ok ? r.json() : null)).catch(() => null);
const googleKey = params.get('google') === '0' ? null : params.get('gkey') || store('googleKey') || cfg?.googleMapsApiKey || null;
const ionToken = store('ionToken') || cfg?.cesiumIonToken || null;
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
    const base = new URL(await sceneBase(id));
    const sc = await fetch(new URL('scene.json', base)).then((r) => { if (!r.ok) throw new Error(`no scene (HTTP ${r.status})`); return r.json(); });
    const ts = await Cs.Cesium3DTileset.fromUrl(new URL('tiles/tileset.json', base).href, { maximumScreenSpaceError: 16 });
    ts.customShader = shader;
    ts.show = false;
    viewer.scene.primitives.add(ts);
    // Optional "haze" tileset: big faint gap-filling splats, split off by the exporter (toggle in the panel).
    let haze = null;
    try {
      haze = await Cs.Cesium3DTileset.fromUrl(new URL('tiles/haze.json', base).href);
      haze.customShader = shader; haze.show = false;
      viewer.scene.primitives.add(haze);
    } catch { /* older export without haze.json */ }
    const o = sc.origin;
    const pin = viewer.entities.add({
      position: Cs.Cartesian3.fromDegrees(o.lon, o.lat, 0),
      billboard: { image: pinSvg(), verticalOrigin: Cs.VerticalOrigin.BOTTOM, distanceDisplayCondition: new Cs.DistanceDisplayCondition(FAR * 0.6, 2e7), heightReference: Cs.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY, scale: 0.9 },
      label: { text: sc.name, font: '600 14px system-ui, sans-serif', pixelOffset: new Cs.Cartesian2(0, -48), fillColor: Cs.Color.WHITE, outlineColor: Cs.Color.BLACK, outlineWidth: 3, style: Cs.LabelStyle.FILL_AND_OUTLINE, heightReference: Cs.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY, distanceDisplayCondition: new Cs.DistanceDisplayCondition(FAR * 0.6, 2e6) },
    });
    const s = { id, sc, ts, haze, pin, ground: 0, centre: Cs.Cartesian3.fromDegrees(o.lon, o.lat, 0), hull: hullOf(sc) };
    pin.sceneRef = s;
    scenes.push(s);
    const b = Object.assign(document.createElement('button'), { textContent: `📍 ${sc.name}` });
    b.onclick = () => enterWalk(s, { from: 'button' });
    $('scenes').append(b);
  } catch (e) {
    console.warn(`scene ${id}`, e);
    $('scenes').append(Object.assign(document.createElement('div'), { className: 'mut', textContent: `${id}: ${e.message || e}` }));
  }
}
if (!scenes.length) $('scenes').append(Object.assign(document.createElement('div'), { className: 'mut', textContent: 'No 3D scan of this site yet. Walk on site walks the map.' }));
// The site centre as a walkable spot without a splat: "Walk on site" when there is no scan.
const siteSpot = { id: siteId, sc: { name: `site ${siteId}`, origin: { lat: placement.lat, lon: placement.lon } }, ground: 0, centre: Cs.Cartesian3.fromDegrees(placement.lon, placement.lat, 0) };
// Zooming in this close to the site centre (or anywhere over the data area) walks the map there.
const dataR = Math.max(45, ...m.grid.corners_wgs84.map(([lo, la]) => { const p = mapper.toEnu(la, lo); return Math.hypot(p.e, p.n); }));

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
// Google mode: the ground is the photogrammetry surface (~300 m ellipsoid height in Prague), sampled once its
// tiles have loaded; until then (or if sampling fails) the splat would sit at 0 m, i.e. far underground.
// Retries until it gets a height; the dz slider adds a manual offset on top.
let dz = Number(params.get('dz') || 0);
async function settleHeights() {
  let missing = 0;
  for (const s of [...scenes, siteSpot]) {
    const o = s.sc.origin;
    const excl = scenes.flatMap((x) => [x.ts, x.haze]).filter(Boolean);
    const h = await groundHeight(viewer, o.lat, o.lon, excl).catch(() => null);
    if (!Number.isFinite(h)) missing++;
    if (Number.isFinite(h)) s.groundSrc = viewer.hsInfo.mode;
    s.ground = Number.isFinite(h) ? h : (s.ground || 0);
    const up = Cs.Ellipsoid.WGS84.geodeticSurfaceNormal(Cs.Cartesian3.fromDegrees(o.lon, o.lat, 0), new Cs.Cartesian3());
    if (s.ts) s.ts.modelMatrix = Cs.Matrix4.fromTranslation(Cs.Cartesian3.multiplyByScalar(up, s.ground + dz, up));
    if (s.haze) s.haze.modelMatrix = s.ts.modelMatrix;
    s.centre = Cs.Cartesian3.fromDegrees(o.lon, o.lat, s.ground);
  }
  const g = scenes[0]?.ground || 0;
  wcToPlace = Cs.Matrix4.inverseTransformation(Cs.Transforms.eastNorthUpToFixedFrame(Cs.Cartesian3.fromDegrees(placement.lon, placement.lat, g)), new Cs.Matrix4());
  shader.setUniform('u_wcToPlace', wcToPlace);
  $('heightInfo').textContent = (scenes.length ? scenes : [siteSpot]).map((s) => `${s.sc.name}: ground ${s.ground.toFixed(1)} m${s.groundSrc ? ` (${s.groundSrc})` : ' (not sampled yet)'}`).join(' · ');
  return missing;
}
async function settleUntilKnown(tries = 30) {
  for (let i = 0; i < tries; i++) {
    if (!(await settleHeights()) ) return;
    await new Promise((r) => setTimeout(r, 2000));
  }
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
    if (s.haze) s.haze.show = s.ts.show && document.getElementById('showHaze')?.checked === true;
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
  const w = globalThis.__walk;   // declared further down (renders start while the module is still loading)
  if (w && (w.on || w.flying)) { $('mode').textContent = `🚶 walking · ${w.scene.sc.name}`; return; }
  $('mode').textContent = fadeBest > 0.95 ? `3D scene · ${best.sc.name}` : fadeBest > 0.01 ? `transition ${(fadeBest * 100).toFixed(0)} %` : 'map';
}
viewer.scene.preRender.addEventListener(updateFade);

// Near a scene, mouse drag orbits around the scene centre (Cesium lookAt mode) instead of spinning the globe
// about the picked point; zooming out past FAR releases it back to normal map controls.
let orbitLock = null;
function lockOrbit(s) { orbitLock = s; viewer.camera.lookAtTransform(Cs.Transforms.eastNorthUpToFixedFrame(s.centre)); }
function unlockOrbit() { if (orbitLock) { orbitLock = null; viewer.camera.lookAtTransform(Cs.Matrix4.IDENTITY); } }
viewer.scene.postRender.addEventListener(() => {
  if (orbitLock && Cs.Cartesian3.distance(viewer.camera.positionWC, orbitLock.centre) > FAR) unlockOrbit();
});
function flyToScene(s, duration = 2.5, offset = null) {
  unlockOrbit();
  const hs = offset || new Cs.HeadingPitchRange(Cs.Math.toRadians(Number(params.get('heading') || 200)), Cs.Math.toRadians(-28), 38);
  viewer.camera.flyToBoundingSphere(new Cs.BoundingSphere(s.centre, 12), { offset: hs, duration,
    easingFunction: Cs.EasingFunction.QUADRATIC_IN_OUT, complete: () => lockOrbit(s) });
}
function flyToMap(duration = 2.5) {
  unlockOrbit();
  const c = Cs.Cartesian3.fromDegrees(placement.lon, placement.lat, siteSpot.ground);
  viewer.camera.flyToBoundingSphere(new Cs.BoundingSphere(c, 120), { offset: new Cs.HeadingPitchRange(0, Cs.Math.toRadians(-60), 900), duration });
}


// ------------------------------------------------------------------ walk mode (first person at eye height)
// Splats only look right from where the phone was, so close in we walk the capture route instead of orbiting.
// Enter: "Walk" button, clicking a scene pin, or zooming below AUTO_WALK_H over a scene (auto-walk on).
// Drag = look, WASD / arrows = move (Shift = run), wheel = step, Q/E = up/down, Esc = back up to the map.
const EYE = 1.6, AUTO_WALK_H = 14, WALK_SPEED = 1.6, RUN = 3.5;
const WALK_LABEL = '🚶 Walk on site';
const walk = { on: false, scene: null, h: EYE, keys: new Set(), heading: 0, pitch: 0, flying: false, last: 0, drag: null };
const ssc = viewer.scene.screenSpaceCameraController;
globalThis.__walk = walk;

function enuFrame(s) { return Cs.Transforms.eastNorthUpToFixedFrame(s.centre); }
function toWC(s, e, n, u) { return Cs.Matrix4.multiplyByPoint(enuFrame(s), new Cs.Cartesian3(e, n, u), new Cs.Cartesian3()); }
function toENU(s, p) { return Cs.Matrix4.multiplyByPoint(Cs.Matrix4.inverseTransformation(enuFrame(s), new Cs.Matrix4()), p, new Cs.Cartesian3()); }

/** Start pose: the route point nearest to `near` (scene ENU) or the route start, looking along the route. */
function startPose(s, near = null) {
  if (!s.sc.route?.length && near) return { e: near.x, n: near.y, heading: 0 };   // no scan: right below the camera
  const r = s.sc.route?.length ? s.sc.route : [[0, 0], [0, 1]];
  let i = 0;
  if (near) { let best = Infinity; r.forEach(([e, n], k) => { const d = Math.hypot(e - near.x, n - near.y); if (d < best) { best = d; i = k; } }); }
  const j = Math.min(r.length - 1, i + 6), k0 = j === i ? Math.max(0, i - 6) : i, k1 = j === i ? i : j;
  const heading = Math.atan2(r[k1][0] - r[k0][0], r[k1][1] - r[k0][1]);   // from north, clockwise
  return { e: r[i][0], n: r[i][1], heading };
}

function enterWalk(s, { from = 'auto', at = null } = {}) {
  if (walk.on || walk.flying || !s) return;
  // Button / pin: the capture's own start pose (first camera, looking the way the phone looked) - the splat
  // is only sharp near the capture path. Auto (zoomed in): nearest route point, keep the current heading.
  // at {lat, lon, headingDeg}: exactly there (the simulator's walker).
  const near = from === 'auto' ? toENU(s, viewer.camera.positionWC) : null;
  const st = s.sc.start;
  const atP = at && toENU(s, Cs.Cartesian3.fromDegrees(at.lon, at.lat, 0));
  const p = atP ? { e: atP.x, n: atP.y, heading: Cs.Math.toRadians(at.headingDeg) }
    : from !== 'auto' && st ? { e: st.x, n: st.y, heading: Cs.Math.toRadians(st.heading_deg || 0) } : startPose(s, near);
  const heading = from === 'auto' ? viewer.camera.heading : p.heading;
  const EYE = s.sc.eye_height_m || 1.6;
  unlockOrbit();
  walk.flying = true; walk.scene = s; walk.h = EYE;
  walk.fov0 ??= viewer.camera.frustum.fov;
  viewer.camera.frustum.fov = Cs.Math.toRadians(80);     // phone-video-like field of view at eye level
  ssc.enableInputs = false;
  viewer.camera.flyTo({
    destination: toWC(s, p.e, p.n, EYE),
    orientation: { heading, pitch: Cs.Math.toRadians(-6), roll: 0 },
    duration: from === 'auto' ? 2.2 : 3.2,
    easingFunction: Cs.EasingFunction.QUADRATIC_IN_OUT,
    complete: () => { ssc.enableInputs = false; walk.flying = false; walk.on = true; walk.heading = heading; walk.pitch = Cs.Math.toRadians(-6); walk.last = performance.now(); $('walkBtn').textContent = '⬆ Leave walk mode (Esc)'; $('walkHelp').hidden = false; },
    cancel: () => { walk.flying = false; ssc.enableInputs = true; },
  });
}

function exitWalk() {
  if (!walk.on && !walk.flying) return;
  const s = walk.scene;
  walk.on = false; walk.flying = false; walk.keys.clear();
  $('walkBtn').textContent = WALK_LABEL; $('walkHelp').hidden = true;
  ssc.enableInputs = true;
  if (walk.fov0) viewer.camera.frustum.fov = walk.fov0;
  walk.cooldown = performance.now() + 4000;            // don't auto-enter again while flying out
  // Back up to a map view above the scene (splat still visible, map around it); zooming out further = map.
  if (s) flyToScene(s, 2.2, new Cs.HeadingPitchRange(viewer.camera.heading, Cs.Math.toRadians(-50), 140));
}

function walkTick() {
  if (!walk.on) return;
  if (ssc.enableInputs) ssc.enableInputs = false;   // Cesium's flyTo restores the controller on completion
  const now = performance.now(), dt = Math.min(0.1, (now - walk.last) / 1000);
  walk.last = now;
  const k = walk.keys, s = walk.scene;
  const f = (k.has('w') || k.has('arrowup') || k.has('fwd') ? 1 : 0) - (k.has('s') || k.has('arrowdown') || k.has('back') ? 1 : 0);
  const r = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0);
  const turn = (k.has('arrowright') ? 1 : 0) - (k.has('arrowleft') ? 1 : 0);
  walk.heading += turn * 1.4 * dt;
  walk.h = Math.max(0.4, Math.min(40, walk.h + ((k.has('e') ? 1 : 0) - (k.has('q') ? 1 : 0)) * 1.5 * dt));
  const v = (k.has('shift') ? RUN : WALK_SPEED) * dt;
  const p = toENU(s, viewer.camera.positionWC);
  const sh = Math.sin(walk.heading), ch = Math.cos(walk.heading);
  p.x += (f * sh + r * ch) * v; p.y += (f * ch - r * sh) * v;
  viewer.camera.setView({ destination: toWC(s, p.x, p.y, walk.h), orientation: { heading: walk.heading, pitch: walk.pitch, roll: 0 } });
}
viewer.scene.preRender.addEventListener(walkTick);

// Auto-enter: zooming down close over a scene switches from orbit to walking; elsewhere near the site (no
// scan there, or scans hidden) it walks the map (Google 3D tiles / terrain) right below the camera.
viewer.scene.postRender.addEventListener(() => {
  if (walk.on || walk.flying || !$('autoWalk')?.checked || (walk.cooldown && performance.now() < walk.cooldown)) return;
  if (!ssc.enableInputs) return;
  for (const s of on('showSplat') ? scenes : []) {
    const p = toENU(s, viewer.camera.positionWC);
    if (p.z < AUTO_WALK_H && Math.hypot(p.x, p.y) < 45) { enterWalk(s, { from: 'auto' }); return; }
  }
  const p = toENU(siteSpot, viewer.camera.positionWC);
  if (p.z < AUTO_WALK_H && Math.hypot(p.x, p.y) < dataR) enterWalk(siteSpot, { from: 'auto' });
});

const canvas = viewer.scene.canvas;
const touches = new Map();
let pinch0 = null;
canvas.addEventListener('pointerdown', (e) => { touches.set(e.pointerId, [e.clientX, e.clientY]); if (touches.size === 2) { const [a, b] = [...touches.values()]; pinch0 = Math.hypot(a[0] - b[0], a[1] - b[1]); walk.drag = null; } });
canvas.addEventListener('pointermove', (e) => {
  if (!touches.has(e.pointerId)) return;
  touches.set(e.pointerId, [e.clientX, e.clientY]);
  if (walk.on && touches.size === 2 && pinch0) {
    const [a, b] = [...touches.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (d < pinch0 * 0.7) { pinch0 = null; exitWalk(); }          // pinch in = zoom out = back to the map
  }
});
for (const ev of ['pointerup', 'pointercancel']) canvas.addEventListener(ev, (e) => { touches.delete(e.pointerId); if (touches.size < 2) pinch0 = null; });
canvas.addEventListener('pointerdown', (e) => { if (walk.on && touches.size === 1) { walk.drag = { x: e.clientX, y: e.clientY, h: walk.heading, p: walk.pitch }; canvas.setPointerCapture(e.pointerId); } });
canvas.addEventListener('pointermove', (e) => {
  if (!walk.on || !walk.drag || touches.size > 1) return;
  walk.heading = walk.drag.h - (e.clientX - walk.drag.x) * 0.004;   // drag the scene (like a phone panorama)
  walk.pitch = Math.max(-1.4, Math.min(1.2, walk.drag.p + (e.clientY - walk.drag.y) * 0.004));
});
canvas.addEventListener('pointerup', () => { walk.drag = null; });
// Zooming out while walking (wheel back / pinch in) returns to the map; wheel forward steps forward.
let zoomOut = { sum: 0, t: 0 };
canvas.addEventListener('wheel', (e) => {
  if (!walk.on) return;
  e.preventDefault();
  if (e.deltaY > 0) {
    const now = performance.now();
    zoomOut = { sum: (now - zoomOut.t < 400 ? zoomOut.sum : 0) + e.deltaY, t: now };
    if (zoomOut.sum > 120) { zoomOut.sum = 0; exitWalk(); }       // a deliberate scroll, not trackpad jitter
    return;
  }
  const s = walk.scene, p = toENU(s, viewer.camera.positionWC), d = 0.8;
  viewer.camera.setView({ destination: toWC(s, p.x + Math.sin(walk.heading) * d, p.y + Math.cos(walk.heading) * d, walk.h), orientation: { heading: walk.heading, pitch: walk.pitch, roll: 0 } });
}, { passive: false });
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  const key = e.key.toLowerCase();
  if (key === 'escape') { exitWalk(); return; }
  if (walk.on) { walk.keys.add(key); if (e.shiftKey) walk.keys.add('shift'); if (key.startsWith('arrow')) e.preventDefault(); }
});
addEventListener('keyup', (e) => { const key = e.key.toLowerCase(); walk.keys.delete(key); if (!e.shiftKey) walk.keys.delete('shift'); });
// Touch: hold ▲ / ▼ to walk (drag still looks around).
for (const [id, key] of [['wFwd', 'fwd'], ['wBack', 'back']]) {
  const b = $(id);
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); walk.keys.add(key); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => walk.keys.delete(key));
}
// Walk on site: the scan nearest to the site (scenes come nearest first), else the site centre on the map.
$('walkBtn').onclick = () => (walk.on || walk.flying ? exitWalk() : enterWalk(scenes[0] || siteSpot, { from: 'button' }));

// Simulator <-> 3D site: the simulator's Walk in 3D brings ?at=lat,lon,heading (start walking there); Open in
// simulator (and Back, when it goes to the simulator) starts the simulator's walker at the current walk position.
const atStart = parseAt(params.get('at'));
const backIsSim = (() => { try { return new URL($('backLink').href).searchParams.get('mode') === 'sim'; } catch { return false; } })();
function walkAt() {
  if (!walk.on) return null;
  const c = Cs.Cartographic.fromCartesian(viewer.camera.positionWC);
  return { lat: Cs.Math.toDegrees(c.latitude), lon: Cs.Math.toDegrees(c.longitude), headingDeg: Cs.Math.toDegrees(viewer.camera.heading) };
}
function simHref() {
  const base = backIsSim ? $('backLink').href : new URL('index.html', location.href).href;
  return simBackHref(base, { resultsHref, siteId, at: walkAt() });
}
if ($('simBtn')) $('simBtn').onclick = () => { location.href = simHref(); };
if (backIsSim) $('backLink').onclick = (e) => { e.preventDefault(); location.href = simHref(); };

// ------------------------------------------------------------------ UI
$('back').onclick = () => { if (walk.on || walk.flying) { if (walk.fov0) viewer.camera.frustum.fov = walk.fov0; walk.on = false; walk.flying = false; ssc.enableInputs = true; $('walkHelp').hidden = true; $('walkBtn').textContent = WALK_LABEL; walk.cooldown = performance.now() + 4000; } flyToMap(); };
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
  b.onclick = () => viewer.camera.flyToBoundingSphere(new Cs.BoundingSphere(Cs.Cartesian3.fromDegrees(h.lon, h.lat, siteSpot.ground), 4), { offset: new Cs.HeadingPitchRange(Cs.Math.toRadians(200), Cs.Math.toRadians(-35), 18), duration: 2 });
  $('hotspots').append(b);
}
$('placeInfo').textContent = `data placed at ${placement.lat.toFixed(6)}, ${placement.lon.toFixed(6)}, ${placement.rot.toFixed(1)}° (${placement.from})${scenes.length ? '. Move it in the splat editor.' : ''}`;
// The splat editor and the AR table need a scan; they save placements for these results and this site.
const editQ = scenes[0] ? new URLSearchParams({ scene: scenes[0].id, site: siteId, ...(params.get('results') ? { results: params.get('results') } : {}) }) : null;
for (const id of ['arLink', 'editLink']) $(id).hidden = !editQ;
for (const id of ['showSplat', 'showHaze']) $(id).parentElement.hidden = !scenes.length;
if (editQ) { $('editLink').href = `splat.html?${editQ}`; $('arLink').href = `splat.html?${editQ}&ar=1`; }

// Click: pin -> fly in; ground -> dose readout.
const handler = new Cs.ScreenSpaceEventHandler(viewer.scene.canvas);
handler.setInputAction((ev) => {
  const picked = viewer.scene.pick(ev.position);
  if (walk.on) return;
  if (picked?.id?.sceneRef) { enterWalk(picked.id.sceneRef, { from: 'button' }); return; }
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
say([`Site ${siteId}${m.name ? ` (${m.name})` : ''}`, siteNote, ...viewer.hsInfo.notes,
  scenes.length ? `${scenes.length} 3D scan${scenes.length === 1 ? '' : 's'}` : 'No 3D scan of this site yet'].filter(Boolean).join(' · '));
await settleHeights();
if (viewer.hsInfo.mode !== 'open') settleUntilKnown();
// Google tiles can also fail over to open data later: re-sample then.
const prevOnChange = viewer.hsInfo.onChange;
viewer.hsInfo.onChange = (info) => { prevOnChange?.(info); settleHeights(); };
$('dz').oninput = (e) => { dz = Number(e.target.value); $('dzV').textContent = dz.toFixed(1); settleHeights(); };
$('dz').value = dz; $('dzV').textContent = dz.toFixed(1);
if (params.get('start') === 'scene' && scenes[0]) flyToScene(scenes[0], 0); else flyToMap(0);
// ?at= (from the simulator): walk from there, on the scan it lies in, else on the map.
const atScene = atStart && [...(on('showSplat') ? scenes : []), siteSpot].find((s) => {
  const p = toENU(s, Cs.Cartesian3.fromDegrees(atStart.lon, atStart.lat, 0));
  return Math.hypot(p.x, p.y) < (s === siteSpot ? 5000 : 45);
});
if (atScene) enterWalk(atScene, { from: 'at', at: atStart });
else if (params.get('start') !== 'scene' && params.get('tour') !== '0' && scenes[0]) setTimeout(() => flyToScene(scenes[0], 5), 1800);
globalThis.site3d = { viewer, scenes, shader, placement, flyToScene, flyToMap, settleHeights, hotspots, layers, walk, enterWalk, exitWalk, simHref };
