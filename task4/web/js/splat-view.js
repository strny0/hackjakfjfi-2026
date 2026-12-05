// 3D site viewer for the tabletop demo (Level 4): our own Gaussian-splat capture of the site with the survey
// results on it. The dose (or a nuclide map) is painted onto the splat itself, so it follows the real ground,
// kerbs and walls and is occluded correctly; isolines, hotspot markers and the survey outline float on top.
// The survey data can be moved / rotated on the scene (drag, slider, presets from manifest.sites) for
// experiments; the placement is kept per scene in localStorage and shown as a config.yaml snippet.
//
// Frames: scene ENU (x = east, y = north, z = up, metres about scene.json origin) inside `world`
// (three.js is y-up: world.rotation.x = -90°). Survey data are built in grid ENU (metres about the grid
// centre, manifest.grid.center_wgs84) inside `dataG`, whose transform is the placement:
//   scene = R(-rot) * grid + off      (rot = clockwise degrees, as manifest.sites[].rotation_deg)
// Modes: orbit (default), walk (WASD + drag), AR table (WebXR immersive-ar + hit-test, scaled miniature).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { SparkRenderer, SplatMesh, SplatFileType } from '@sparkjsdev/spark';
import { loadResults, resultsUrlFromLocation } from './data.js';
import { sceneBase } from './splat-source.js';
import { pickSiteId, savedFor } from './site3d-core.js';
import { llToEnu, enuToLl } from './geo.js';
import { DOSE_ALPHA_MAX, decodeDoseGrid, doseAlpha, doseT, makeDoseSampler, rampColor, rampCss, fmtDose } from './overlay-math.js';

const D2R = Math.PI / 180;
const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const say = (t) => { statusEl.textContent = t; };
const DEFAULT_SCENES = ['dlouhej-3-difix', 'dlouhej-3', 'ntk-walk-difix', 'ntk-walk'];

// ------------------------------------------------------------------ load scene + results
const sceneId = params.get('scene') || DEFAULT_SCENES[0];
const sceneUrl = sceneId.endsWith('.json') ? new URL(sceneId, location.href).href : `${await sceneBase(sceneId)}scene.json`;
const sc = await fetch(sceneUrl).then((r) => { if (!r.ok) throw new Error(`scene ${sceneUrl}: HTTP ${r.status}`); return r.json(); });
if (sc.frame && sc.frame !== 'ENU') throw new Error(`scene frame ${sc.frame} not supported`);
const results = await loadResults(resultsUrlFromLocation(location));
const m = results.manifest;
const ground = Number(sc.ground_z) || 0;
const [gcLon, gcLat] = m.grid.center_wgs84;
const gridC = { lat: gcLat, lon: gcLon };
const toGrid = (lat, lon) => llToEnu(lat, lon, gridC);
const cornersG = m.grid.corners_wgs84.map(([lo, la]) => toGrid(la, lo));      // SW SE NE NW, grid ENU

for (const s of [...new Set([sceneId, ...DEFAULT_SCENES])]) $('sceneSel').append(new Option(s, s, false, s === sceneId));
$('sceneSel').onchange = (e) => { params.set('scene', e.target.value); location.search = params.toString(); };
const gr = sc.georef || {};
$('sceneInfo').innerHTML = `${sc.name}<br>${(sc.splat_count || 0).toLocaleString()} splats · ${sc.source?.tool || ''}<br>` +
  `georef: ${gr.quality ?? '?'} (±${gr.rms_m ?? '?'} m RMS, ${gr.track_extent_m ?? '?'} m track) — use the placement tools to line data up`;

// ------------------------------------------------------------------ samplers for the paint layers
const doseL = m.layers.find((l) => l.id === 'dose' && l.kind === 'raster');
let doseAt = () => null;
if (doseL?.data?.file) {
  try { doseAt = makeDoseSampler(decodeDoseGrid(await results.json(doseL.data.file)), cornersG.map((p) => [p.e, p.n])); }
  catch (e) { console.warn('dose grid', e); }
}
const rasterLayers = m.layers.filter((l) => l.kind === 'raster' && !/-mdl$/.test(l.id) && (l.id === 'dose' || l.present !== false));
const images = new Map();
async function rasterSampler(layer) {
  if (!images.has(layer.id)) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = results.url(layer.file);
    await img.decode();
    const cv = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    images.set(layer.id, g.getImageData(0, 0, img.width, img.height));
  }
  const im = images.get(layer.id);
  const [sw, se, , nw] = cornersG;
  const ux = se.e - sw.e, uy = se.n - sw.n, vx = nw.e - sw.e, vy = nw.n - sw.n, uu = ux * ux + uy * uy, vv = vx * vx + vy * vy;
  return (ge, gn) => {
    const u = ((ge - sw.e) * ux + (gn - sw.n) * uy) / uu, v = ((ge - sw.e) * vx + (gn - sw.n) * vy) / vv;
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null;
    const i = (Math.floor((1 - v) * im.height) * im.width + Math.floor(u * im.width)) * 4;   // row 0 = north
    const a = im.data[i + 3] / 255;
    return a > 0.02 ? [im.data[i] / 255, im.data[i + 1] / 255, im.data[i + 2] / 255, a] : null;
  };
}
const doseColour = (ge, gn) => {
  const v = doseAt(ge, gn);
  if (v == null) return null;
  const t = doseT(v, doseL.legend?.min ?? 0.1, doseL.legend?.max ?? 100);
  const a = doseAlpha(t) / DOSE_ALPHA_MAX;
  return a > 0.01 ? [...rampColor(t), a] : null;
};

// ------------------------------------------------------------------ three.js + Spark
const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.xr.enabled = true;
$('view').append(renderer.domElement);
const scene = new THREE.Scene();
// light overcast sky behind the splat (transparent canvas over a CSS gradient); null in AR (camera passthrough)
const sky = null;
scene.background = null;
document.body.style.background = 'linear-gradient(#aebfd0 0%, #d7dee6 55%, #8f9aa3 100%)';
const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 3000);
scene.add(new SparkRenderer({ renderer }));
const table = new THREE.Group();          // AR: placed + scaled on the table; identity otherwise
const pivot = new THREE.Group();          // moves the scene centre to the origin
const world = new THREE.Group();          // ENU frame
world.rotation.x = -Math.PI / 2;
scene.add(table); table.add(pivot); pivot.add(world);

const route = sc.route || [[0, 0]];
const cE = route.reduce((a, p) => a + p[0], 0) / route.length, cN = route.reduce((a, p) => a + p[1], 0) / route.length;
pivot.position.set(-cE, -ground, cN);     // three coords of ENU (cE, cN, ground) are (cE, ground, -cN)
// AR table: an opaque base plate under the round diorama, so the scan reads against the camera image.
// AR table: the diorama follows the capture (a corridor of half-width w around the walked route), where the
// splat is actually good, instead of a circle full of empty plate and streaks. A grid mask (0.25 m cells)
// does the per-splat test; the same mask is the base plate's alpha.
const CELL = 0.25;
const corr = { w: 0, mask: null, x0: 0, y0: 0, nx: 0, ny: 0, size: 1 };
const discMat = new THREE.MeshBasicMaterial({ color: 0x2b3138, alphaTest: 0.5, side: THREE.DoubleSide });
const disc = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), discMat);
disc.visible = false; disc.renderOrder = -1;
world.add(disc);
function buildCorridor(w) {
  corr.w = w;
  if (!w) { corr.mask = null; return; }
  const xs = route.map((p) => p[0]), ys = route.map((p) => p[1]), m = w + 1;
  corr.x0 = Math.min(...xs) - m; corr.y0 = Math.min(...ys) - m;
  const W = Math.max(...xs) + m - corr.x0, H = Math.max(...ys) + m - corr.y0;
  corr.nx = Math.ceil(W / CELL); corr.ny = Math.ceil(H / CELL); corr.size = Math.max(W, H);
  const cv = Object.assign(document.createElement('canvas'), { width: corr.nx, height: corr.ny });
  const g = cv.getContext('2d');
  g.strokeStyle = '#fff'; g.lineWidth = (2 * w) / CELL; g.lineCap = g.lineJoin = 'round';
  g.beginPath();
  route.forEach(([e, n], i) => { const x = (e - corr.x0) / CELL, y = corr.ny - (n - corr.y0) / CELL; i ? g.lineTo(x, y) : g.moveTo(x, y); });
  if (route.length === 1) g.lineTo((route[0][0] - corr.x0) / CELL + 0.01, corr.ny - (route[0][1] - corr.y0) / CELL);
  g.stroke();
  const d = g.getImageData(0, 0, corr.nx, corr.ny).data;
  corr.mask = new Uint8Array(corr.nx * corr.ny);
  for (let j = 0; j < corr.ny; j++) for (let i = 0; i < corr.nx; i++) corr.mask[(corr.ny - 1 - j) * corr.nx + i] = d[4 * (j * corr.nx + i) + 3] > 127 ? 1 : 0;  // row 0 = south
  discMat.alphaMap?.dispose(); discMat.alphaMap = new THREE.CanvasTexture(cv); discMat.needsUpdate = true;
  disc.scale.set(W, H, 1); disc.position.set(corr.x0 + W / 2, corr.y0 + H / 2, ground - 0.15);
}
/** AR diorama: markers shrink (arrow, pole, label are sized for life-size viewing) and the base plate takes
 *  the scan's own ground colour instead of a flat dark grey. */
function dioramaStyle(on) {
  const k = on ? 0.55 : 1;
  for (const h of hotspots) {
    h.arrow.scale.setScalar(k); h.pole.scale.set(1, k, 1); h.pole.position.z = 3 * k;
    h.label.scale.set(7.2 * k, 2.25 * k, 1); h.label.position.z = 7.2 * k;
  }
  if (on && base && corr.mask) {
    const { n, pos, col } = base; let r = 0, g = 0, b = 0, c = 0;
    for (let i = 0; i < n; i += 7) {
      if (pos[3 * i + 2] - ground > 0.4 || !inCorridor(pos[3 * i], pos[3 * i + 1])) continue;
      r += col[3 * i]; g += col[3 * i + 1]; b += col[3 * i + 2]; c++;
    }
    if (c) discMat.color.setRGB(r / c / 255, g / c / 255, b / c / 255, THREE.SRGBColorSpace).multiplyScalar(0.85);
  }
}
function inCorridor(e, n) {
  const i = Math.floor((e - corr.x0) / CELL), j = Math.floor((n - corr.y0) / CELL);
  return i >= 0 && j >= 0 && i < corr.nx && j < corr.ny && corr.mask[j * corr.nx + i] === 1;
}
const ext = sc.bounds_enu ? Math.max(sc.bounds_enu.max[0] - sc.bounds_enu.min[0], sc.bounds_enu.max[1] - sc.bounds_enu.min[1]) : 60;

const splat = new SplatMesh({
  url: new URL(sc.splat, sceneUrl).href, fileType: sc.file_type === 'splat' ? SplatFileType.SPLAT : undefined,
  onProgress: (e) => { if (e.total) say(`loading splat ${Math.round((100 * e.loaded) / e.total)} %`); },
});
world.add(splat);

// ------------------------------------------------------------------ data group (placement transform)
const dataG = new THREE.Group();
world.add(dataG);
const lineMats = [];
function lines(posArr, color, width, z) {
  const geo = new LineSegmentsGeometry();
  geo.setPositions(posArr.map((v, i) => (i % 3 === 2 ? z : v)));
  const mat = new LineMaterial({ color: new THREE.Color(color), linewidth: width, worldUnits: true, transparent: true, depthWrite: false, depthTest: false });
  mat.userData.w = width;      // metres; worldUnits widths ignore object scale, so the loop rescales them (AR table)
  lineMats.push(mat);
  const l = new LineSegments2(geo, mat);
  l.renderOrder = 10;
  l.userData.src = posArr.map((v, i) => (i % 3 === 2 ? z : v));
  lineObjs.push(l);
  return l;
}
const lineObjs = [];
/** Crop the isolines / outline to the AR diorama circle (scene ENU radius r about the route centre; 0 = all). */
function clipLines(r) {
  scene.updateMatrixWorld(true);
  const M = new THREE.Matrix4().copy(world.matrixWorld).invert().multiply(dataG.matrixWorld), a = new THREE.Vector3(), b = new THREE.Vector3();
  const inside = (p) => inCorridor(p.x, p.y);
  for (const l of lineObjs) {
    const s = l.userData.src;
    let out = s;
    if (r > 0) {
      out = [];
      for (let i = 0; i < s.length; i += 6) {
        a.set(s[i], s[i + 1], s[i + 2]).applyMatrix4(M); b.set(s[i + 3], s[i + 4], s[i + 5]).applyMatrix4(M);
        if (inside(a) && inside(b)) out.push(s[i], s[i + 1], s[i + 2], s[i + 3], s[i + 4], s[i + 5]);
      }
    }
    l.visible = out.length > 0;
    if (out.length) { l.geometry.dispose(); l.geometry = new LineSegmentsGeometry().setPositions(out); }
  }
  // hotspot markers outside the scanned corridor would float in the air next to the diorama
  const hp = new THREE.Vector3();
  for (const h of hotspots) { hp.set(h.ge, h.gn, 0).applyMatrix4(M); h.g.visible = !(r > 0) || inCorridor(hp.x, hp.y); }
}
const segs = (pts) => pts.slice(1).flatMap((p, i) => [pts[i].e, pts[i].n, 0, p.e, p.n, 0]);

// survey outline
const outlineG = new THREE.Group();
outlineG.add(lines(segs([...cornersG, cornersG[0]]), '#ffffff', 0.12, 0.08));
dataG.add(outlineG);

// isolines
const isoG = new THREE.Group();
const isoL = m.layers.find((l) => l.id === 'isolines' && l.kind === 'lines');
if (isoL) {
  const gj = await results.json(isoL.file).catch(() => null);
  const byColour = new Map();
  for (const f of gj?.features || []) {
    const colour = isoL.colors?.[String(f.properties?.[isoL.property])] ?? '#ffffff';
    const g = f.geometry, parts = g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat()
      : g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const part of parts) {
      const pts = part.map(([lon, lat]) => toGrid(lat, lon));
      if (!byColour.has(colour)) byColour.set(colour, []);
      byColour.get(colour).push(...segs(pts));
    }
  }
  for (const [c, arr] of byColour) isoG.add(lines(arr, c, 0.25, 0.15));
}
dataG.add(isoG);

// hotspot markers: pole + bouncing down-arrow + label
const hsG = new THREE.Group();
const hotspots = [];
if (m.hotspots) {
  const gj = await results.json(m.hotspots).catch(() => null);
  for (const f of gj?.features || []) {
    const [lon, lat] = f.geometry.coordinates;
    const p = toGrid(lat, lon), pr = f.properties;
    const t = doseT(pr.peak_uSv_h, doseL?.legend?.min ?? 0.1, doseL?.legend?.max ?? 100);
    const col = new THREE.Color().setRGB(...rampColor(t), THREE.SRGBColorSpace);
    const g = new THREE.Group();
    g.position.set(p.e, p.n, 0);
    const mat = new THREE.MeshBasicMaterial({ color: col, depthTest: false, transparent: true, opacity: 0.95 });
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 6, 8), mat);
    pole.rotation.x = Math.PI / 2; pole.position.z = 3;
    const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.7, 1.6, 20), mat);
    arrow.rotation.x = -Math.PI / 2;
    const rr = Math.max(0.75, pr.radius_m || 1.5);
    const ring = new THREE.Mesh(new THREE.RingGeometry(rr - 0.18, rr, 64),      // thin outline: the zone, not a blob
      new THREE.MeshBasicMaterial({ color: col, depthTest: false, transparent: true, opacity: 0.8, side: THREE.DoubleSide }));
    ring.position.z = 0.12;
    const label = textSprite([`#${pr.id} ${pr.nuclide ?? '?'}`, fmtDose(pr.peak_uSv_h)], `#${col.getHexString()}`);
    label.position.z = 7.2;
    g.add(pole, arrow, ring, label);
    for (const o of [pole, arrow, ring, label]) o.renderOrder = 20;
    hsG.add(g);
    hotspots.push({ ...pr, ge: p.e, gn: p.n, arrow, col, g, pole, label });
  }
}
dataG.add(hsG);

function textSprite(linesTxt, colour) {
  const cv = Object.assign(document.createElement('canvas'), { width: 512, height: 160 });
  const g = cv.getContext('2d');
  g.fillStyle = 'rgba(12,16,22,0.82)';
  g.beginPath(); g.roundRect(4, 4, 504, 152, 28); g.fill();
  g.fillStyle = colour; g.fillRect(4, 30, 10, 100);
  g.font = '600 52px system-ui, sans-serif'; g.fillStyle = '#fff'; g.fillText(linesTxt[0], 34, 70);
  g.font = '500 44px system-ui, sans-serif'; g.fillStyle = colour; g.fillText(linesTxt[1], 34, 130);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set(7.2, 2.25, 1);
  return s;
}

// ------------------------------------------------------------------ placement
const lsKey = `splatview-place:${sceneId}:${m.name}`;
const sites = m.sites || {};
const placement = { lat: 0, lon: 0, rot: 0 };
function presetOf(id) {
  if (id === '__centre') { const ll = enuToLl(cE, cN, sc.origin); return { lat: ll.lat, lon: ll.lon, rot: placement.rot }; }
  const s = sites[id];
  return s ? { lat: s.center_lat, lon: s.center_lon, rot: s.rotation_deg || 0 } : null;
}
for (const id of Object.keys(sites)) $('siteSel').append(new Option(`site: ${id}`, id));
$('siteSel').append(new Option('custom (saved)', '__custom'));
let saved = null;
try { saved = JSON.parse(localStorage.getItem(lsKey) || 'null'); } catch (e) { /* ignore */ }
// A save counts for the results and site it was made for (site3d.html reads it under the same rule).
const ctxSite = pickSiteId(m, params.get('site'));
const initSite = saved && savedFor(saved, results.base.href, ctxSite) ? '__custom' : ctxSite;
Object.assign(placement, initSite === '__custom' && saved ? saved : presetOf(initSite) || presetOf('__centre'));
if (params.has('de') || params.has('dn') || params.has('rot')) {          // ?de=&dn= metres, ?rot= deg on top of the preset
  const off0 = llToEnu(placement.lat, placement.lon, sc.origin);
  Object.assign(placement, enuToLl(off0.e + Number(params.get('de') || 0), off0.n + Number(params.get('dn') || 0), sc.origin));
  placement.rot += Number(params.get('rot') || 0);
}
$('siteSel').value = sites[initSite] ? initSite : '__custom';

function offset() { return llToEnu(placement.lat, placement.lon, sc.origin); }
function gridOf(E, N) {          // scene ENU -> grid ENU
  const o = offset(), th = placement.rot * D2R, c = Math.cos(th), s = Math.sin(th), de = E - o.e, dn = N - o.n;
  return [c * de - s * dn, s * de + c * dn];
}
function applyPlacement({ save = true, retint = true } = {}) {
  const o = offset();
  dataG.position.set(o.e, o.n, ground);
  dataG.rotation.z = -placement.rot * D2R;
  $('rot').value = placement.rot; $('rotV').textContent = placement.rot.toFixed(1);
  $('offE').value = o.e.toFixed(1); $('offN').value = o.n.toFixed(1);
  $('placeInfo').textContent = `data centre ${placement.lat.toFixed(6)}, ${placement.lon.toFixed(6)} · ${Math.hypot(o.e - cE, o.n - cN).toFixed(0)} m from scene centre`;
  $('cfg').value = `sites:\n  splat_demo:   # survey data placed on the ${sc.name} capture\n    lat: ${placement.lat.toFixed(7)}\n    lon: ${placement.lon.toFixed(7)}\n    rotation_deg: ${placement.rot.toFixed(1)}`;
  if (save) { localStorage.setItem(lsKey, JSON.stringify({ lat: placement.lat, lon: placement.lon, rot: placement.rot, results: results.base.href, site: ctxSite })); if ($('siteSel').value !== '__custom' && !sites[$('siteSel').value]?.__) { /* keep */ } }
  if (retint) scheduleTint();
  if (tint.crop) clipLines(tint.crop);
}
$('siteSel').onchange = (e) => { const p = presetOf(e.target.value); if (p) { Object.assign(placement, p); applyPlacement(); } };
$('centre').onclick = () => { Object.assign(placement, presetOf('__centre')); $('siteSel').value = '__custom'; applyPlacement(); };
$('rot').oninput = (e) => { placement.rot = Number(e.target.value); $('siteSel').value = '__custom'; applyPlacement(); };
for (const id of ['offE', 'offN']) $(id).onchange = () => {
  Object.assign(placement, enuToLl(Number($('offE').value), Number($('offN').value), sc.origin));
  $('siteSel').value = '__custom'; applyPlacement();
};

// ------------------------------------------------------------------ painting the splat
let paint = { id: doseL ? 'dose' : 'none', fn: doseL ? doseColour : null };
const tint = { k: 0.85, h: 2.0, gain: 1.15, noHaze: true, crop: Number(params.get('crop') || 0), boost: Number(params.get('boost') || 1) };
const AR_BOOSTS = [1, 2.5, 5];
const AR_CROPS = [4, 7, 12];   // corridor half-width (m) around the walked route
let base = null;     // original colours etc.
for (const l of [{ id: 'none', title: 'Off (plain scene)' }, ...rasterLayers]) {
  const lab = document.createElement('label');
  const r = Object.assign(document.createElement('input'), { type: 'radio', name: 'paint', value: l.id, checked: l.id === paint.id });
  r.onchange = async () => {
    const layer = rasterLayers.find((x) => x.id === l.id);
    paint = { id: l.id, fn: l.id === 'none' ? null : l.id === 'dose' && doseAt ? doseColour : await rasterSampler(layer) };
    legend(layer); scheduleTint();
  };
  lab.append(r, ` ${l.title ?? l.id}${l.unit ? ` (${l.unit})` : ''}`);
  $('layers').append(lab);
}
function legend(layer) {
  const el = $('legend');
  if (!layer) { el.innerHTML = ''; return; }
  if (layer.id === 'dose') {
    const lg = layer.legend || {};
    el.innerHTML = `<div class="legend-bar" style="background:${rampCss()}"></div><div class="legend-ticks"><span>${fmtDose(lg.min)}</span><span>${fmtDose(Math.sqrt(lg.min * lg.max))}</span><span>${fmtDose(lg.max)}</span></div>`;
  } else {
    const st = layer.legend?.stops || [];
    el.innerHTML = st.length ? `<div class="legend-bar" style="background:linear-gradient(to right, ${st.map((s) => s[1]).join(',')})"></div><div class="legend-ticks"><span>${st[0][0]}</span><span>${Math.round(st[st.length - 1][0])} ${layer.unit ?? ''}</span></div>` : '';
  }
}
legend(doseL);
$('tintK').oninput = (e) => { tint.k = Number(e.target.value); scheduleTint(); };
$('haze').onchange = (e) => { tint.noHaze = e.target.checked; scheduleTint(); };
$('gain').oninput = (e) => { tint.gain = Number(e.target.value); $('gainV').textContent = tint.gain.toFixed(2); scheduleTint(); };
$('tintH').oninput = (e) => { tint.h = Number(e.target.value); $('tintHv').textContent = tint.h.toFixed(1); scheduleTint(); };
$('isoOn').onchange = (e) => { isoG.visible = e.target.checked; };
$('hsOn').onchange = (e) => { hsG.visible = e.target.checked; };
$('gridOn').onchange = (e) => { outlineG.visible = e.target.checked; };

async function readBase() {
  await splat.initialized;
  const ps = splat.packedSplats;
  const n = ps.numSplats, pos = new Float32Array(3 * n), col = new Uint8Array(3 * n), alpha = new Uint8Array(n);
  const haze = new Uint8Array(n);   // big faint splats: fill gaps at street level, but fog the view from above
  let nHaze = 0;
  ps.forEachSplat((i, c, s, q, o, colr) => {
    pos[3 * i] = c.x; pos[3 * i + 1] = c.y; pos[3 * i + 2] = c.z;
    const big = Math.max(s.x, s.y, s.z);
    if ((big > 0.6 && o < 0.35) || big > 2.5) { haze[i] = 1; nHaze++; }
    col[3 * i] = Math.round(colr.r * 255); col[3 * i + 1] = Math.round(colr.g * 255); col[3 * i + 2] = Math.round(colr.b * 255);
  });
  // Fast path: Spark's packed word 0 is RGBA8 (r = low byte). Verified on load against getSplat(); else setSplat().
  const arr = ps.packedArray, probe = ps.getSplat(Math.min(5, n - 1));
  const w0 = arr ? arr[4 * Math.min(5, n - 1)] : 0;
  const fast = !!arr && Math.abs((w0 & 0xff) / 255 - probe.color.r) < 0.01 && Math.abs(((w0 >>> 8) & 0xff) / 255 - probe.color.g) < 0.01
    && Math.abs(((w0 >>> 16) & 0xff) / 255 - probe.color.b) < 0.01;
  if (fast) for (let i = 0; i < n; i++) alpha[i] = arr[4 * i] >>> 24;
  base = { n, pos, col, fast, ps, haze, alpha, nHaze };
  if (tint.crop) dioramaStyle(true);
  console.log(`splat-view: ${n} splats, fast recolour ${fast}`);
}

let tintTimer = null, tintBusy = false, tintAgain = false;
function scheduleTint() {
  if (!base) return;
  clearTimeout(tintTimer);
  tintTimer = setTimeout(runTint, 30);
}
function runTint() {
  if (tintBusy) { tintAgain = true; return; }
  tintBusy = true;
  const t0 = performance.now();
  const { n, pos, col, fast, ps, haze, alpha } = base;
  const noHaze = tint.noHaze, crop = tint.crop, cropTop = 8, boost = tint.boost;
  // Opacity boost (AR): a' = 1 - (1 - a)^boost. Shrunk to table size, most splats are sub-pixel and the
  // renderer's anti-alias filter fades them, so the scan looks see-through over the camera image.
  const boostLut = new Uint8Array(256);
  for (let a = 0; a < 256; a++) boostLut[a] = Math.round(255 * (1 - Math.pow(1 - a / 255, boost)));
  const fn = paint.fn, k = tint.k, hTop = tint.h, hFull = Math.min(0.5, hTop), gain = tint.gain;
  const o = offset(), th = placement.rot * D2R, c = Math.cos(th), s = Math.sin(th);
  const arr = ps.packedArray;
  const tmp = new THREE.Color();
  let painted = 0;
  for (let i = 0; i < n; i++) {
    let r = Math.min(255, col[3 * i] * gain), g = Math.min(255, col[3 * i + 1] * gain), b = Math.min(255, col[3 * i + 2] * gain);
    if (fn && k > 0) {
      const h = pos[3 * i + 2] - ground;
      if (h < hTop) {
        const w = h <= hFull ? 1 : 1 - (h - hFull) / (hTop - hFull);
        const de = pos[3 * i] - o.e, dn = pos[3 * i + 1] - o.n;
        const q = fn(c * de - s * dn, s * de + c * dn);
        if (q) {
          const a = Math.min(1, q[3] * k * w);
          r = r + (q[0] * 255 - r) * a; g = g + (q[1] * 255 - g) * a; b = b + (q[2] * 255 - b) * a;
          painted++;
        }
      }
    }
    if (fast) {
      let al = noHaze && haze[i] ? 0 : (boost > 1 ? boostLut[alpha[i]] : alpha[i]);
      if (crop > 0 && (!inCorridor(pos[3 * i], pos[3 * i + 1]) || pos[3 * i + 2] - ground > cropTop)) al = 0;   // AR diorama
      arr[4 * i] = ((al << 24) | (Math.round(b) << 16) | (Math.round(g) << 8) | Math.round(r)) >>> 0;
    } else {
      const sp = ps.getSplat(i);
      tmp.setRGB(r / 255, g / 255, b / 255);
      ps.setSplat(i, sp.center, sp.scales, sp.quaternion, sp.opacity, tmp);
    }
  }
  ps.needsUpdate = true;
  splat.updateVersion?.();
  tintBusy = false;
  say(`${n.toLocaleString()} splats · ${painted.toLocaleString()} painted (${paint.id}) in ${Math.round(performance.now() - t0)} ms`);
  if (tintAgain) { tintAgain = false; scheduleTint(); }
}

// ------------------------------------------------------------------ hotspot list / fly-to
function flyTo(E, N, dist = 18) {
  const p = enuToThree(E, N, ground);
  const dir = camera.position.clone().sub(controls.target).setY(0).normalize();
  if (!dir.lengthSq()) dir.set(0, 0, 1);
  anim = { t0: performance.now(), from: [controls.target.clone(), camera.position.clone()],
    to: [p, p.clone().add(dir.multiplyScalar(dist)).add(new THREE.Vector3(0, dist * 0.7, 0))] };
}
function enuToThree(E, N, Z) { return new THREE.Vector3(E, Z, -N).add(pivot.position).multiply(table.scale).add(table.position); }
function hotspotScene(hs) {
  const o = offset(), th = placement.rot * D2R, c = Math.cos(th), s = Math.sin(th);
  return [c * hs.ge + s * hs.gn + o.e, -s * hs.ge + c * hs.gn + o.n];
}
function listHotspots() {
  const el = $('hsList'); el.innerHTML = '';
  if (!hotspots.length) { el.textContent = 'none in results'; return; }
  for (const hs of [...hotspots].sort((a, b) => b.peak_uSv_h - a.peak_uSv_h)) {
    const row = Object.assign(document.createElement('div'), { className: 'hs' });
    const dot = Object.assign(document.createElement('span'), { className: 'dot' });
    dot.style.background = `#${hs.col.getHexString()}`;
    const b = Object.assign(document.createElement('button'), { textContent: `#${hs.id} ${hs.nuclide ?? '?'} · ${fmtDose(hs.peak_uSv_h)}` });
    b.onclick = () => { setMode('orbit'); const [E, N] = hotspotScene(hs); flyTo(E, N); };
    row.append(dot, b); el.append(row);
  }
}
listHotspots();

// ------------------------------------------------------------------ camera, controls, modes
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.495;
controls.target.set(0, 0, 0);
camera.position.set(-ext * 0.3, ext * 0.38, ext * 0.38);
let anim = null, mode = 'orbit';
const walk = { yaw: 0, pitch: -0.1, keys: new Set() };

function setMode(mo) {
  if (mo === 'ar') { startAr(); return; }
  mode = mo;
  for (const [id, v] of [['mOrbit', 'orbit'], ['mWalk', 'walk']]) $(id).classList.toggle('on', mode === v);
  controls.enabled = mode === 'orbit';
  if (mode === 'walk') {
    const st = sc.start || { x: cE, y: cN, heading_deg: 0 };
    camera.position.copy(enuToThree(st.x, st.y, ground + (sc.eye_height_m || 1.6)));
    walk.yaw = -(st.heading_deg || 0) * D2R; walk.pitch = -0.1;
    $('hint').textContent = 'W A S D / arrows walk · Shift faster · drag to look · click = read dose';
  } else {
    $('hint').textContent = 'drag = orbit · right-drag / two fingers = pan · wheel / pinch = zoom · click = read dose';
  }
}
$('mOrbit').onclick = () => setMode('orbit');
$('mWalk').onclick = () => setMode('walk');
$('mAr').onclick = () => setMode('ar');
if (tint.crop) { buildCorridor(tint.crop); applyPlacement({ save: false }); disc.visible = true; dioramaStyle(true); }   // ?crop= preview of the AR diorama
if (params.get('ar') === '1') {            // from site3d: AR needs a tap (user gesture) to start
  const b = Object.assign(document.createElement('button'), { textContent: '📱 Start AR – put the scan on a table',
    style: 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:20;padding:14px 18px;font-size:16px;border-radius:12px;border:0;background:#0a84ff;color:#fff' });
  b.onclick = () => { b.remove(); setMode('ar'); };
  document.body.append(b);
}
$('collapse').onclick = () => $('panel').classList.toggle('collapsed');
addEventListener('keydown', (e) => { if (!/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) walk.keys.add(e.code); });
addEventListener('keyup', (e) => walk.keys.delete(e.code));

// pointer: click = read dose, drag mode = move data, walk = look
const ray = new THREE.Raycaster();
function groundHit(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
  const inv = world.matrixWorld.clone().invert();
  const o = ray.ray.origin.clone().applyMatrix4(inv), d = ray.ray.direction.clone().transformDirection(inv);
  if (Math.abs(d.z) < 1e-6) return null;
  const t = (ground - o.z) / d.z;
  return t > 0 ? o.add(d.multiplyScalar(t)) : null;           // scene ENU
}
let dragData = false, drag = null;
$('drag').onclick = () => { dragData = !dragData; $('drag').classList.toggle('on', dragData); controls.enabled = !dragData && mode === 'orbit'; };
const cv = renderer.domElement;
cv.addEventListener('pointerdown', (ev) => {
  drag = { x: ev.clientX, y: ev.clientY, moved: false, id: ev.pointerId };
  if (dragData) { const p = groundHit(ev); if (p) { drag.p0 = p; drag.off0 = offset(); cv.setPointerCapture(ev.pointerId); } }
});
cv.addEventListener('pointermove', (ev) => {
  if (!drag || ev.pointerId !== drag.id) return;
  const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
  if (Math.hypot(dx, dy) > 4) drag.moved = true;
  if (dragData && drag.p0) {
    const p = groundHit(ev);
    if (p) { Object.assign(placement, enuToLl(drag.off0.e + p.x - drag.p0.x, drag.off0.n + p.y - drag.p0.y, sc.origin)); $('siteSel').value = '__custom'; applyPlacement({ save: false }); }
  } else if (mode === 'walk') {
    walk.yaw -= dx * 0.004; walk.pitch = Math.max(-1.4, Math.min(1.2, walk.pitch - dy * 0.004));
    drag.x = ev.clientX; drag.y = ev.clientY;
  }
});
cv.addEventListener('pointerup', (ev) => {
  if (!drag) return;
  if (dragData && drag.p0) applyPlacement();
  else if (!drag.moved) readout(ev);
  drag = null;
});

const pick = new THREE.Mesh(new THREE.RingGeometry(0.35, 0.5, 32), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, side: THREE.DoubleSide }));
pick.renderOrder = 30; pick.visible = false; world.add(pick);
function readout(ev) {
  const p = groundHit(ev);
  const el = $('readout');
  if (!p) { el.style.display = 'none'; pick.visible = false; return; }
  pick.position.set(p.x, p.y, ground + 0.1); pick.visible = true;
  const [ge, gn] = gridOf(p.x, p.y);
  const v = doseAt(ge, gn);
  const near = hotspots.map((h) => { const [E, N] = hotspotScene(h); return { h, d: Math.hypot(E - p.x, N - p.y) }; }).sort((a, b) => a.d - b.d)[0];
  const ll = enuToLl(p.x, p.y, sc.origin);
  el.style.display = 'block';
  el.innerHTML = `<b>${v == null ? 'outside the survey' : fmtDose(v)}</b> H*(10)<br>` +
    (near ? `<span class="mut">${near.d.toFixed(1)} m to #${near.h.id} ${near.h.nuclide ?? ''}</span><br>` : '') +
    `<span class="mut">${ll.lat.toFixed(6)}, ${ll.lon.toFixed(6)}</span>`;
}

// ------------------------------------------------------------------ AR table (WebXR immersive-ar)
let xr = null;
async function startAr() {
  const noAr = 'AR needs a phone/tablet with WebXR AR (Android Chrome with ARCore, iPhone / iPad in the App Clip, Quest browser).';
  if (!navigator.xr) { alert(noAr); return; }
  // No isSessionSupported gate: the App Clip (Needle Go, xr-math.js chooseArMode) may answer it wrongly, and the
  // request must stay inside the tap's user activation. A refused request says so instead.
  let session;
  try {
    session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'], optionalFeatures: ['dom-overlay', 'local-floor'], domOverlay: { root: document.body },
    });
  } catch (e) { alert(`${noAr}\n(${e?.message || e})`); return; }
  renderer.xr.setReferenceSpaceType('local');
  await renderer.xr.setSession(session);
  const viewer = await session.requestReferenceSpace('viewer');
  tint.crop = tint.crop || 12; tint.boost = AR_BOOSTS[1]; buildCorridor(tint.crop); scheduleTint(); clipLines(tint.crop);
  disc.visible = true; dioramaStyle(true);
  xr = { session, src: await session.requestHitTestSource({ space: viewer }), placed: false, k: 0.9 / corr.size };   // ~90 cm across
  $('arCrop').textContent = `↔ ${2 * tint.crop} m`;
  scene.background = null;
  table.visible = false;
  $('panel').classList.add('collapsed'); $('arbar').style.display = 'flex'; $('hint').textContent = 'point at a table, tap Place here';
  session.addEventListener('end', () => {
    xr = null; tint.crop = Number(params.get('crop') || 0); buildCorridor(tint.crop); tint.boost = Number(params.get('boost') || 1); disc.visible = false; dioramaStyle(false); scheduleTint(); clipLines(tint.crop); scene.background = sky; table.visible = true; table.position.set(0, 0, 0); table.scale.setScalar(1);
    reticle.visible = false; $('arbar').style.display = 'none'; setMode('orbit');
  });
}
const reticle = new THREE.Mesh(new THREE.RingGeometry(0.06, 0.08, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x5aa9ff }));
reticle.matrixAutoUpdate = false; reticle.visible = false; scene.add(reticle);
$('arPlace').onclick = () => {
  if (!xr || !reticle.visible) return;
  table.position.setFromMatrixPosition(reticle.matrix);
  table.scale.setScalar(xr.k); table.visible = true; xr.placed = true;
};
$('arSmaller').onclick = () => { if (xr) { xr.k /= 1.4; table.scale.setScalar(xr.k); } };
$('arBigger').onclick = () => { if (xr) { xr.k *= 1.4; table.scale.setScalar(xr.k); } };
$('arExit').onclick = () => xr?.session.end();
$('arSolid').onclick = () => {      // cycle opacity boost
  tint.boost = AR_BOOSTS[(AR_BOOSTS.indexOf(tint.boost) + 1) % AR_BOOSTS.length];
  $('arSolid').textContent = `◐ ×${tint.boost}`; scheduleTint();
};
$('arCrop').onclick = () => {        // cycle the diorama radius, keep its size on the table
  if (!xr) return;
  const i = (AR_CROPS.indexOf(tint.crop) + 1) % AR_CROPS.length, k0 = xr.k * corr.size;
  tint.crop = AR_CROPS[i]; buildCorridor(tint.crop); dioramaStyle(true); xr.k = k0 / corr.size; table.scale.setScalar(xr.k);
  $('arCrop').textContent = `↔ ${2 * tint.crop} m`; scheduleTint(); clipLines(tint.crop);
};

// ------------------------------------------------------------------ loop
const resize = () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  for (const mt of lineMats) mt.resolution.set(innerWidth, innerHeight);
};
addEventListener('resize', resize); resize();
let last = performance.now();
renderer.setAnimationLoop((time, frame) => {
  const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  for (const h of hotspots) h.arrow.position.z = 1.2 + 0.5 * Math.abs(Math.sin(now / 400 + h.id));
  if (frame && xr) {
    const res = frame.getHitTestResults(xr.src);
    if (res.length) { reticle.visible = true; reticle.matrix.fromArray(res[0].getPose(renderer.xr.getReferenceSpace()).transform.matrix); }
    else reticle.visible = false;
  } else if (anim) {
    const f = Math.min(1, (now - anim.t0) / 900), e = f * f * (3 - 2 * f);
    controls.target.lerpVectors(anim.from[0], anim.to[0], e);
    camera.position.lerpVectors(anim.from[1], anim.to[1], e);
    if (f >= 1) anim = null;
    controls.update();
  } else if (mode === 'walk') {
    const sp = (walk.keys.has('ShiftLeft') || walk.keys.has('ShiftRight') ? 6 : 2) * dt;
    const fw = (walk.keys.has('KeyW') || walk.keys.has('ArrowUp') ? 1 : 0) - (walk.keys.has('KeyS') || walk.keys.has('ArrowDown') ? 1 : 0);
    const rt = (walk.keys.has('KeyD') || walk.keys.has('ArrowRight') ? 1 : 0) - (walk.keys.has('KeyA') || walk.keys.has('ArrowLeft') ? 1 : 0);
    camera.position.x += (-Math.sin(walk.yaw) * fw + Math.cos(walk.yaw) * rt) * sp;
    camera.position.z += (-Math.cos(walk.yaw) * fw - Math.sin(walk.yaw) * rt) * sp;
    camera.rotation.set(walk.pitch, walk.yaw, 0, 'YXZ');
  } else {
    controls.update();
  }
  const ls = table.scale.x;
  if (lineMats.length && lineMats[0].linewidth !== lineMats[0].userData.w * ls) for (const mt of lineMats) mt.linewidth = mt.userData.w * ls;
  renderer.render(scene, camera);
});

applyPlacement({ save: false, retint: false });
await readBase();
runTint();
globalThis.splatView = { scene, camera, controls, world, dataG, placement, applyPlacement, hotspots, flyTo, hotspotScene, setMode, base: () => base };
