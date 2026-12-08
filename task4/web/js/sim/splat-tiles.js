// Photo scans as Cesium 3D Tiles (KHR_gaussian_splatting) with the dose painted on by a custom shader (CesiumJS >= 1.148),
// shared by site3d.js and sim-splat.js.

import { DOSE_ALPHA_MAX, decodeDoseGrid, doseAlpha, doseT, makeDoseSampler, rampColor } from '../core/overlay-math.js';
import { sceneBase } from '../ui/splat-source.js';

const D2R = Math.PI / 180;

/** Dose of the survey as an RGBA texture over the grid's ENU bounding box (about the grid centre).
 *  cornersG: grid corners in grid ENU [{e, n}]. Returns {doseAt(e, n), tex or url, TW, TH, ext}. */
export async function doseTexture(results, cornersG, TW = 512) {
  const m = results.manifest;
  const doseL = m.layers.find((l) => l.id === 'dose' && l.kind === 'raster');
  let doseAt = () => null;
  if (doseL?.data?.file) doseAt = makeDoseSampler(decodeDoseGrid(await results.json(doseL.data.file)), cornersG.map((p) => [p.e, p.n]));
  const ext = {
    e0: Math.min(...cornersG.map((p) => p.e)), e1: Math.max(...cornersG.map((p) => p.e)),
    n0: Math.min(...cornersG.map((p) => p.n)), n1: Math.max(...cornersG.map((p) => p.n)),
  };
  const TH = Math.max(16, Math.round(TW * (ext.n1 - ext.n0) / (ext.e1 - ext.e0)));
  // The pipeline's copy of the texture below (export_app.dose_textures, north-up PNG, the same bytes): ~15 ms to load
  // instead of ~0.8 s of JS at a 6x CPU throttle. Cesium fetches the URL again (cached).
  const png = doseL?.textures?.[`splat_${TW}`];
  if (png && results.url) {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous'; // as Cesium fetches it: no cached no-CORS copy for another-origin results
      img.src = results.url(png);
      await img.decode();
      if (img.width === TW && img.height === TH) return { doseAt, url: img.src, TW, TH, ext };
      console.warn(`${png} is ${img.width}x${img.height}, expected ${TW}x${TH}: computing the dose texture`);
    } catch (e) { console.warn(`${png}: ${e.message || e}: computing the dose texture`); }
  } else if (doseL?.data?.file) console.warn(`no splat_${TW} dose texture in the results: computing it`);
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
  return { doseAt, tex, TW, TH, ext };
}

/** Custom shader painting the dose onto splats. Frames: world -> placement ENU (u_wcToPlace, z up) -> grid ENU
 *  (rotate by the placement's clockwise rotation, divide by the site scale) -> texture. Set the placement
 *  (and its ground height) with setPlacement, the paint with setPaint(strength, heightM), the fade with setFade. */
export function doseShader(Cs, dose, { strength = 0.85, height = 2.0 } = {}) {
  const { tex, url, TW, TH, ext } = dose;
  const shader = new Cs.CustomShader({
    uniforms: {
      u_dose: { type: Cs.UniformType.SAMPLER_2D, value: new Cs.TextureUniform({ ...(url ? { url } : { typedArray: tex, width: TW, height: TH }), minificationFilter: Cs.TextureMinificationFilter.LINEAR, magnificationFilter: Cs.TextureMagnificationFilter.LINEAR }) },
      u_wcToPlace: { type: Cs.UniformType.MAT4, value: Cs.Matrix4.IDENTITY.clone() },
      u_ext: { type: Cs.UniformType.VEC4, value: new Cs.Cartesian4(ext.e0, ext.n0, ext.e1 - ext.e0, ext.n1 - ext.n0) },
      u_rot: { type: Cs.UniformType.VEC2, value: new Cs.Cartesian2(1, 0) },
      u_paint: { type: Cs.UniformType.VEC2, value: new Cs.Cartesian2(strength, height) },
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
  return {
    shader,
    /** placement {lat, lon, rot (deg clockwise), scale = 1}; groundM: its ellipsoid height. */
    setPlacement({ lat, lon, rot = 0, scale = 1 }, groundM = 0) {
      const f = Cs.Transforms.eastNorthUpToFixedFrame(Cs.Cartesian3.fromDegrees(lon, lat, groundM));
      shader.setUniform('u_wcToPlace', Cs.Matrix4.inverseTransformation(f, new Cs.Matrix4()));
      const k = scale > 0 ? scale : 1;
      shader.setUniform('u_rot', new Cs.Cartesian2(Math.cos(rot * D2R) / k, Math.sin(rot * D2R) / k));
    },
    setPaint(s, h) { shader.setUniform('u_paint', new Cs.Cartesian2(s, h)); },
    setFade(f) { shader.setUniform('u_fade', f); },
  };
}

/** Load a scan's splat tileset (and its optional haze tileset unless haze: false), hidden, with the shader.
 *  Returns {id, base, sc (scene.json), ts, haze, hull}. */
export async function loadScan(Cs, viewer, id, shader, { haze: wantHaze = true, maximumScreenSpaceError = 16 } = {}) {
  const base = new URL(await sceneBase(id));
  const sc = await fetch(new URL('scene.json', base)).then((r) => { if (!r.ok) throw new Error(`no scene (HTTP ${r.status})`); return r.json(); });
  const ts = await Cs.Cesium3DTileset.fromUrl(new URL('tiles/tileset.json', base).href, { maximumScreenSpaceError });
  if (shader) ts.customShader = shader;
  ts.show = false;
  viewer.scene.primitives.add(ts);
  let haze = null;
  if (wantHaze) {
    try {   // big faint gap-filling splats, split off by the exporter; older exports have none
      haze = await Cs.Cesium3DTileset.fromUrl(new URL('tiles/haze.json', base).href);
      if (shader) haze.customShader = shader;
      haze.show = false;
      viewer.scene.primitives.add(haze);
    } catch { /* no haze.json */ }
  }
  return { id, base, sc, ts, haze, hull: hullOf(sc) };
}

/** Convex hull (scene ENU metres) of the capture route, padded by padM: where the splat replaces the map mesh. */
export function hullOf(sc, padM = 6) {
  const pts = (sc?.route || []).map(([e, n]) => [e, n]);
  if (pts.length < 3) return null;
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cross(lo.at(-2), lo.at(-1), p) <= 0) lo.pop(); lo.push(p); }
  for (const p of pts.reverse()) { while (up.length >= 2 && cross(up.at(-2), up.at(-1), p) <= 0) up.pop(); up.push(p); }
  const h = lo.slice(0, -1).concat(up.slice(0, -1));
  const cx = h.reduce((s, p) => s + p[0], 0) / h.length, cy = h.reduce((s, p) => s + p[1], 0) / h.length;
  return h.map(([e, n]) => { const d = Math.hypot(e - cx, n - cy) || 1, k = (d + padM) / d; return [cx + (e - cx) * k, cy + (n - cy) * k]; });
}

const ORTHO_TILE = 'https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/tile/{z}/{y}/{x}';

/** ČÚZK orthophoto of a scan's hull (scene ENU metres about sc.origin) as a canvas masked to the hull, for a ground
 *  plate under the map cut-out. Returns {canvas, rect (Cesium.Rectangle, the canvas' lat/lon extent)} or null
 *  (outside Czechia, offline, no CORS). Web-Mercator pixels map almost linearly to lat/lon over ~100 m. */
export async function orthoPlate(Cs, sc, hull, { z = 19, padM = 2, tileUrl = ORTHO_TILE } = {}) {
  if (!hull?.length || !sc?.origin) return null;
  const f = Cs.Transforms.eastNorthUpToFixedFrame(Cs.Cartesian3.fromDegrees(sc.origin.lon, sc.origin.lat, 0));
  const ll = hull.map(([e, n]) => {
    const c = Cs.Cartographic.fromCartesian(Cs.Matrix4.multiplyByPoint(f, new Cs.Cartesian3(e, n, 0), new Cs.Cartesian3()));
    return [Cs.Math.toDegrees(c.longitude), Cs.Math.toDegrees(c.latitude)];
  });
  const dLat = padM / 111320, dLon = dLat / Math.cos(sc.origin.lat * D2R);
  const W = Math.min(...ll.map((p) => p[0])) - dLon, E = Math.max(...ll.map((p) => p[0])) + dLon;
  const S = Math.min(...ll.map((p) => p[1])) - dLat, N = Math.max(...ll.map((p) => p[1])) + dLat;
  const world = 256 * 2 ** z;
  const px = (lon) => (lon + 180) / 360 * world;
  const py = (lat) => (1 - Math.log(Math.tan(Math.PI / 4 + lat * D2R / 2)) / Math.PI) / 2 * world;
  const x0 = px(W), x1 = px(E), y0 = py(N), y1 = py(S);
  const w = Math.ceil(x1 - x0), h = Math.ceil(y1 - y0);
  if (w < 2 || h < 2 || w > 4096 || h > 4096) return null;
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d');
  const jobs = [];
  for (let ty = Math.floor(y0 / 256); ty <= Math.floor(y1 / 256); ty++) {
    for (let tx = Math.floor(x0 / 256); tx <= Math.floor(x1 / 256); tx++) {
      jobs.push(new Promise((ok, fail) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => { ctx.drawImage(img, tx * 256 - x0, ty * 256 - y0); ok(); };
        img.onerror = fail;
        img.src = tileUrl.replace('{z}', z).replace('{x}', tx).replace('{y}', ty);
      }));
    }
  }
  try { await Promise.all(jobs); } catch { return null; }
  ctx.globalCompositeOperation = 'destination-in';   // keep the hull only: outside it the map mesh stays
  ctx.beginPath();
  ll.forEach(([lon, lat], i) => ctx[i ? 'lineTo' : 'moveTo'](px(lon) - x0, py(lat) - y0));
  ctx.closePath();
  ctx.fill();
  return { canvas, rect: Cs.Rectangle.fromDegrees(W, S, E, N) };
}

/** The map's own 3D tilesets (Google photorealistic tiles, OSM buildings): every Cesium3DTileset in the scene
 *  that is not one of `ours`. */
export function mapTilesets(Cs, viewer, ours = []) {
  const out = [], p = viewer.scene.primitives;
  for (let i = 0; i < p.length; i++) {
    const x = p.get(i);
    if (x instanceof Cs.Cesium3DTileset && !ours.includes(x)) out.push(x);
  }
  return out;
}

/** Cut the map tilesets out under a scan (hull in scene ENU about frameWC's origin), or restore them (hull null).
 *  A clipping collection belongs to one tileset, so each gets its own. */
export function clipMap(Cs, tilesets, frameWC, hull) {
  for (const t of tilesets) {
    if (!hull) { t.clippingPolygons = undefined; continue; }
    const positions = hull.map(([e, n]) => Cs.Matrix4.multiplyByPoint(frameWC, new Cs.Cartesian3(e, n, 0), new Cs.Cartesian3()));
    t.clippingPolygons = new Cs.ClippingPolygonCollection({ polygons: [new Cs.ClippingPolygon({ positions })] });
  }
}
