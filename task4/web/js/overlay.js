// Builds the ground overlay as a THREE.Group. Frame: x = east, y = up, z = -north, origin = site centre.
//
// HD mode (manifest dose layer has a "data" grid): the dose is ONE shader quad — log10 dose in a half-float
// texture, bicubic B-spline sampling, the DOSE_RAMP colour/alpha LUT, anti-aliased contour lines at the
// isoline levels, feathered data edge and a mild distance fade. Each hotspot is a dig pit: a hole below the
// ground (merged mesh, one draw call), a rim collar that also writes depth so the ground "occludes" the pit
// interior outside its opening, a stem and a billboard label. Without a data grid the dose falls back to the
// pre-coloured PNG quad and the isolines to world-width lines.
//
// Draw order (all transparent, sorted by renderOrder): dose 1 -> lines 10+ -> collar 20 -> pit 21 ->
// stems 22 -> contour labels 30 -> pit labels 31. Calibration rings / reticle from the AR modes use
// depthTest:false and are unaffected by the collar's depth.
//
// API: buildOverlay, setLayer(root, 'dose'|'contours'|'pits'|'labels'|'pegs'|'route'|'buffer', on), setOpacity(root, 0..1),
// focus(root, hotspotId|null), setLayerVisible(root, manifestLayerId|'hotspots', on), setLineResolution,
// setDetail(root, 'low'|'normal').
//
// Lazy: layers hidden at build time cost nothing until first shown - a hidden raster loads its PNG, a hidden lines
// layer fetches and builds its geometry, and the stake-out pegs (posts + a label canvas each) are built then.
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { siteMapper } from './geo.js';
import { alaraRoute, bufferSegments } from './alara.js';
import { DOSE_RAMP, SIGMA_RING_MAX_M, decodeDoseGrid, doseT, makeDoseSampler, fmtLen, labelHeight, pitSpec, quantRingM, rampColor, rampCss, rampLut, stakeoutPegs } from './overlay-math.js';
import { measKeys, nearestWithin } from './meas-select.js';

export { DOSE_RAMP, rampCss };

const LINE_Y = 0.02;        // 2 cm above ground
const ROUTE_Y = 0.03;       // 3 cm above ground
const ROUTE_STEP_M = 0.5;   // route line piece length (see setRoute)
const BUFFER_Y = 0.025;     // off-limits + position uncertainty line (setZoneBuffer)
const LINE_WIDTH_M = 0.12;  // world-unit line width
const LAYER_DY = 0.002;     // raster stacking (2 mm per layer) on top of polygonOffset
const PIT_K = 2.6;          // pitProfile rim sharpness (keep in sync with the vertex shader)
const DEFAULT_LEVELS = { 1: '#ffd400', 10: '#ff7f00', 100: '#d7191c' };
const LABEL_FONT = '"SF Pro Display", "SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI Variable Display", "Segoe UI", "Helvetica Neue", sans-serif';

const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const toV3 = (enu, y) => new THREE.Vector3(enu.e, y, -enu.n);
function LAYER_Y(i) { return i * LAYER_DY; }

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

function lineParts(geometry) {
  if (!geometry) return [];
  const t = geometry.type;
  if (t === 'LineString') return [geometry.coordinates];
  if (t === 'MultiLineString') return geometry.coordinates;
  if (t === 'Polygon') return geometry.coordinates;
  if (t === 'MultiPolygon') return geometry.coordinates.flat();
  return [];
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

// ---------------------------------------------------------------- shared shader bits
const GLSL_LUT = /* glsl */`
uniform sampler2D uLut;
vec4 lut(float t) { return texture2D(uLut, vec2(clamp(t, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, 0.5)); }`;

function lutTexture() {
  const t = new THREE.DataTexture(rampLut(256), 256, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------- HD dose quad
const DOSE_VERT = /* glsl */`
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const DOSE_FRAG = /* glsl */`
uniform sampler2D uField;   // R = log10 uSv/h, G = data mask (half float, linear)
uniform vec2 uSize;         // grid cells
uniform float uLmin, uLmax; // log10 legend range
uniform float uOpacity, uShowDose, uShowContours, uPx;
uniform vec4 uLevels;       // log10 contour levels
uniform int uNLevels;
uniform vec3 uLevelCol[4];
varying vec2 vUv;
varying vec3 vWorld;
${GLSL_LUT}

// Cubic B-spline weights; bicubic from 4 bilinear taps (GPU Gems 2, ch. 20).
vec4 cubicW(float v) {
  vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v;
  vec4 s = n * n * n;
  float x = s.x, y = s.y - 4.0 * s.x, z = s.z - 4.0 * s.y + 6.0 * s.x;
  return vec4(x, y, z, 6.0 - x - y - z) * (1.0 / 6.0);
}
vec2 field(vec2 uv) {
  uv = uv * uSize - 0.5;
  vec2 f = fract(uv);
  uv -= f;
  vec4 xc = cubicW(f.x), yc = cubicW(f.y);
  vec4 c = uv.xxyy + vec2(-0.5, 1.5).xyxy;
  vec4 s = vec4(xc.xz + xc.yw, yc.xz + yc.yw);
  vec4 o = (c + vec4(xc.yw, yc.yw) / s) / uSize.xxyy;
  vec2 s0 = texture2D(uField, o.xz).rg, s1 = texture2D(uField, o.yz).rg;
  vec2 s2 = texture2D(uField, o.xw).rg, s3 = texture2D(uField, o.yw).rg;
  float sx = s.x / (s.x + s.y), sy = s.z / (s.z + s.w);
  return mix(mix(s3, s2, sx), mix(s1, s0, sx), sy);
}

void main() {
  vec2 fv = field(vUv);
  float L = fv.r;
  vec2 cells = min(vUv, 1.0 - vUv) * uSize;
  float edge = smoothstep(0.0, 3.0, min(cells.x, cells.y)) * smoothstep(0.4, 0.95, fv.g);
  float t = (L - uLmin) / (uLmax - uLmin);
  vec4 c = lut(t);
  // premultiplied accumulation: colour field, then each contour (dark halo + coloured core)
  float a = c.a * uShowDose;
  vec3 pm = c.rgb * a;
  pm += c.rgb * smoothstep(0.86, 1.0, t) * 0.25 * a; // hot core glow
  float fw = max(fwidth(L), 1e-5);
  float lineFade = uShowContours * (1.0 - smoothstep(0.12, 0.35, fw)); // drop lines once they alias
  for (int k = 0; k < 4; k++) {
    if (k >= uNLevels) break;
    float d = abs(L - uLevels[k]) / fw;
    float halo = clamp(uPx * 2.4 + 0.5 - d, 0.0, 1.0) * 0.28 * lineFade;
    pm = pm * (1.0 - halo); a = a * (1.0 - halo) + halo;
    float core = clamp(uPx * 0.85 + 0.5 - d, 0.0, 1.0) * 0.95 * lineFade;
    pm = pm * (1.0 - core) + uLevelCol[k] * core; a = a * (1.0 - core) + core;
  }
  float dist = distance(vWorld, cameraPosition);
  float fade = mix(1.0, 0.5, smoothstep(12.0, 45.0, dist)) * mix(0.45, 1.0, smoothstep(0.3, 2.2, dist));
  float k = edge * fade * uOpacity;
  if (a * k < 0.002) discard;
  gl_FragColor = vec4(pm / max(a, 1e-4), a * k);
}`;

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

// ---------------------------------------------------------------- dig pits
const PIT_VERT = /* glsl */`
attribute vec4 aPit;   // rho, pit index, depth (m), radius (m)
attribute vec2 aDir;   // radial direction in (x, z)
attribute vec2 aInfo;  // depth known (0/1), peak t
uniform float uTime, uPulse;
varying float vF, vDepth, vIdx;
varying vec2 vInfo;
varying vec3 vN;
varying vec3 vLocal;  // overlay-local position
varying vec3 vRim;    // pit centre (x, z) and opening radius, overlay-local
const float K = ${PIT_K.toFixed(2)};
void main() {
  float rho = aPit.x, D = aPit.z, R = aPit.w;
  float breathe = abs(aPit.y - uPulse) < 0.5 ? 1.0 + 0.06 * sin(uTime * 2.2) : 1.0;
  float e = exp(-K), g = exp(-K * rho * rho);
  float f = rho < 1.0 ? (g - e) / (1.0 - e) : 0.0;
  float dh = D * breathe * 2.0 * K * rho * g / (1.0 - e) / R; // slope of the wall, rising outwards
  vec3 p = position;
  p.y = -D * breathe * f;
  vN = normalize(mat3(modelMatrix) * vec3(-dh * aDir.x, 1.0, -dh * aDir.y));
  vF = f; vDepth = -p.y; vIdx = aPit.y; vInfo = aInfo;
  vLocal = p; vRim = vec3(position.xz - rho * R * aDir, R);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const PIT_FRAG = /* glsl */`
uniform float uTime, uPulse, uFocus, uRingStep, uPitOpacity;
uniform vec3 uCamLocal; // camera in overlay-local space
varying float vF, vDepth, vIdx;
varying vec2 vInfo;
varying vec3 vN;
varying vec3 vLocal;
varying vec3 vRim;
${GLSL_LUT}
void main() {
  // Exact ground occlusion: the wall is only visible through the opening, i.e. when the camera ray
  // crosses ground level (y = 0) inside the rim. Matters at grazing angles beyond the collar.
  if (uCamLocal.y > 0.0 && vLocal.y < 0.0) {
    vec2 g = mix(uCamLocal.xz, vLocal.xz, uCamLocal.y / (uCamLocal.y - vLocal.y));
    if (distance(g, vRim.xy) > vRim.z * 1.002) discard;
  }
  bool known = vInfo.x > 0.5;
  vec3 n = normalize(vN);
  float lam = 0.38 + 0.62 * max(dot(n, normalize(vec3(-0.4, 1.0, 0.3))), 0.0);
  vec3 col = mix(vec3(0.25, 0.25, 0.27), vec3(0.02, 0.02, 0.026), pow(vF, 0.7)) * lam;
  float q = vDepth / uRingStep, fw = max(fwidth(q), 1e-4);
  float ring = clamp(1.1 - abs(fract(q + 0.5) - 0.5) / fw, 0.0, 1.0) * step(0.5, q);
  if (!known) ring *= 1.0 - smoothstep(0.3, 0.75, vF); // rings sink into darkness: bottom unknown
  col = mix(col, vec3(0.93), ring * 0.3);
  if (!known) col *= mix(1.0, 0.25, smoothstep(0.45, 1.0, vF));
  bool pulse = abs(vIdx - uPulse) < 0.5;
  float glow = pow(vF, known ? 10.0 : 5.0) * (known ? 0.95 : 0.6) * (pulse ? 0.8 + 0.2 * sin(uTime * 2.2) : 1.0);
  if (uFocus >= 0.0 && abs(vIdx - uFocus) > 0.5) glow *= 0.35; // not the target: the hole stays, its glow dims
  col += lut(min(vInfo.y, 0.9)).rgb * glow;
  float a = mix(0.92, 0.98, vF) * (known ? 1.0 : 0.45) * uPitOpacity; // unknown depth: flat, see-through footprint
  gl_FragColor = vec4(col, a);
}`;

const COLLAR_FRAG = /* glsl */`
uniform float uTime, uPulse, uFocus, uPx, uPitOpacity;
varying float vRho, vIdx, vT, vOut;
${GLSL_LUT}
void main() {
  float fw = max(fwidth(vRho), 1e-5);
  bool focused = uFocus >= 0.0 && abs(vIdx - uFocus) < 0.5;
  bool dimmed = uFocus >= 0.0 && !focused;
  vec3 hot = lut(vT).rgb;
  float w = uPx * (focused ? 1.6 : 1.0);
  float line = clamp(w + 0.5 - abs(vRho - 1.0) / fw, 0.0, 1.0);
  bool pulse = abs(vIdx - uPulse) < 0.5;
  float glow = (1.0 - smoothstep(1.0, 1.25, vRho)) * 0.34 * (pulse ? 0.75 + 0.25 * sin(uTime * 2.2) : 1.0);
  vec3 pm = hot * glow; float a = glow;
  if (pulse) { // sonar ping from the rim of the strongest pit
    float ph = fract(uTime * 0.33);
    float rr = 1.0 + ph * min(0.7, vOut - 1.05);
    float ping = clamp(uPx * 0.9 + 0.5 - abs(vRho - rr) / fw, 0.0, 1.0) * (1.0 - ph) * 0.65;
    pm = pm * (1.0 - ping) + hot * ping; a = a * (1.0 - ping) + ping;
  }
  vec3 lc = mix(vec3(1.0), hot, 0.2);
  float la = line * (focused ? 1.0 : 0.85);
  pm = pm * (1.0 - la) + lc * la; a = a * (1.0 - la) + la;
  if (dimmed) a *= 0.5;
  a *= uPitOpacity;
  gl_FragColor = vec4(pm / max(a, 1e-4), a); // alpha 0 still writes depth: the ground occludes the pit
}`;

const COLLAR_VERT = /* glsl */`
attribute vec4 aRim; // rho, pit index, peak t, outer rho
varying float vRho, vIdx, vT, vOut;
void main() {
  vRho = aRim.x; vIdx = aRim.y; vT = aRim.z; vOut = aRim.w;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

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

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const css = (rgb, a = 1) => `rgba(${rgb.map((v) => Math.round(v * 255)).join(',')},${a})`;

/** Frosted-glass pill label on a canvas. lines: [{text, size, weight, color, track}]; dot: optional colour. */
function labelTexture(lines, opts) {
  const cv = document.createElement('canvas');
  const aspect = drawLabel(cv, lines, opts);
  return { tex: canvasTexture(cv), aspect };
}

function canvasTexture(cv) {
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Draw a label pill into canvas cv (resized to fit); returns its aspect ratio. */
function drawLabel(cv, lines, { dot = null, padX = 34, padY = 22, gap = 6 } = {}) {
  const ctx = cv.getContext('2d');
  const font = (l) => `${l.weight ?? 600} ${l.size}px ${LABEL_FONT}`;
  const widths = lines.map((l) => {
    ctx.font = font(l);
    return ctx.measureText(l.text).width + (l.track ?? 0) * l.text.length;
  });
  const dotW = dot ? lines[0].size * 0.62 + 14 : 0;
  const w = Math.ceil(Math.max(...widths) + dotW + 2 * padX);
  const h = Math.ceil(lines.reduce((s, l) => s + l.size * 1.18, 0) + gap * (lines.length - 1) + 2 * padY);
  cv.width = w + 8; cv.height = h + 8;
  ctx.translate(4, 4);
  roundRect(ctx, 0, 0, w, h, Math.min(h / 2, 34));
  ctx.fillStyle = 'rgba(20,20,23,0.80)';
  ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.stroke();
  let y = padY;
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => {
    ctx.font = font(l);
    ctx.fillStyle = l.color ?? '#fff';
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${l.track ?? 0}px`;
    const x = padX + (i === 0 ? dotW : 0);
    ctx.fillText(l.text, x, y + l.size * 0.06);
    if (i === 0 && dot) {
      const r = l.size * 0.31;
      ctx.beginPath(); ctx.arc(padX + r, y + l.size * 0.58, r, 0, 2 * Math.PI);
      ctx.fillStyle = dot; ctx.fill();
    }
    y += l.size * 1.18 + gap;
  });
  return cv.width / cv.height;
}

const _cam = new THREE.Vector3(), _pos = new THREE.Vector3(), _inv = new THREE.Matrix4();

/** Billboard sprite, anchored at its bottom centre, sized each frame to a ~constant on-screen height. */
function labelSprite(lines, opts, sizeOpts) {
  const { tex, aspect } = labelTexture(lines, opts);
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, sizeAttenuation: true });
  const s = new THREE.Sprite(mat);
  s.center.set(0.5, 0);
  s.userData.size = { ...sizeOpts };
  s.userData.aspect = aspect;
  s.frustumCulled = false;
  s.onBeforeRender = (renderer, scene, camera) => {
    _cam.setFromMatrixPosition(camera.matrixWorld);
    _pos.setFromMatrixPosition(s.matrixWorld);
    const h = labelHeight(_pos.distanceTo(_cam), s.userData.size);
    s.scale.set(h * s.userData.aspect, h, 1);
    s.updateMatrix();
    if (s.parent) s.matrixWorld.multiplyMatrices(s.parent.matrixWorld, s.matrix);
    else s.matrixWorld.copy(s.matrix);
  };
  return s;
}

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
  // Collar out to 3 R but short of any neighbouring pit's opening.
  for (const p of pits) {
    let out = 3;
    for (const q of pits) if (q !== p) out = Math.min(out, (Math.hypot(q.x - p.x, q.z - p.z) - q.radius) / p.radius);
    p.out = Math.max(1.08, out);
  }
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

/** Small pills on the isolines ("10 µSv/h"): on the 2 longest parts per level, at the vertex farthest
 *  from any pit so they never sit on a dig zone. */
function contourLabels(gj, layer, mapper, pits) {
  const g = new THREE.Group();
  g.name = 'contour-labels';
  const byLevel = new Map();
  for (const f of gj.features || []) {
    const lvl = Number(f.properties?.[layer.property]);
    if (!Number.isFinite(lvl)) continue;
    for (const part of lineParts(f.geometry)) {
      const pts = part.map(([lon, lat]) => mapper.toEnu(lat, lon));
      let len = 0;
      for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].e - pts[i - 1].e, pts[i].n - pts[i - 1].n);
      if (!byLevel.has(lvl)) byLevel.set(lvl, []);
      byLevel.get(lvl).push({ pts, len });
    }
  }
  for (const [lvl, parts] of byLevel) {
    const color = layer.colors?.[String(lvl)] ?? layer.color ?? '#ffffff';
    parts.sort((a, b) => b.len - a.len);
    for (const { pts, len } of parts.slice(0, 2)) {
      if (len < 3 * mapper.scale) continue;
      let best = pts[0], bestD = -1;
      for (const p of pts) {
        const d = pits.length ? Math.min(...pits.map((q) => Math.hypot(p.e - q.x, -p.n - q.z) - q.radius * 1.5)) : 0;
        if (d > bestD) { bestD = d; best = p; }
      }
      if (bestD < 0) continue; // contour hugs a pit: the pit label already says it
      const s = labelSprite([{ text: `${Number(lvl.toPrecision(3))} µSv/h`, size: 30, weight: 600, color: '#fff' }], { dot: color, padX: 20, padY: 12 },
        { k: 0.032, min: 0.025, max: 0.7 });
      s.position.set(best.e, 0.02 * mapper.markScale, -best.n);
      s.renderOrder = 30;
      g.add(s);
    }
  }
  return g;
}

/** Stake-out pegs on the off-limits contour (raw, not smoothed): orange posts with number labels, added to g (built
 *  on the first setLayer(root, 'pegs', true)). Nothing when the contour is missing. Spacing and size follow the site scale. */
function pegsLayer(gj, level, mapper, g) {
  const rings = [];
  for (const f of gj?.features || []) {
    if (f.properties?.smoothed !== false || Number(f.properties.level_uSv_h) !== level) continue;
    for (const part of lineParts(f.geometry)) rings.push(part.map(([lon, lat]) => { const p = mapper.toEnu(lat, lon); return { x: p.e, z: -p.n }; }));
  }
  const pegs = stakeoutPegs(rings, 3 * mapper.scale);
  if (!pegs.length) return g;
  const h = mapper.markScale, w = 0.04 * h;
  const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(w, h, w), new THREE.MeshBasicMaterial({ color: 0xff6a00 }), pegs.length);
  posts.frustumCulled = false;
  pegs.forEach((p, i) => {
    posts.setMatrixAt(i, new THREE.Matrix4().makeTranslation(p.x, h / 2, p.z));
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
 *  hd: false skips the HD dose shader (PNG dose + line contours instead), e.g. for realmap.js, whose corridor
 *  mask only covers textured meshes and line materials.
 *  lazy (default = hd): hidden rasters / lines layers are loaded on their first setLayerVisible(on) - off for realmap,
 *  which clips the geometry once after the build. */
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
  const offLevel = Number(m.off_limits_uSv_h); // off-limits rings in site ENU [[e, n], ...] for setZoneBuffer
  hd.offRings = (isoGj?.features || []).filter((f) => Number(f.properties?.level_uSv_h ?? f.properties?.level) === offLevel)
    .flatMap((f) => lineParts(f.geometry)).map((ring) => ring.map(([lon, lat]) => { const p = mapper.toEnu(lat, lon); return [p.e, p.n]; }));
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
    // ALARA walking route start -> goal rim ({e, n} site ENU); see alara.js. null when already there (< 2 m). On a
    // shrunk site (scale k) ENU metres are k x real: walk at k m/s and report real metres. bufferM: position
    // uncertainty (ENU = ground metres), the zone grows by it.
    root.userData.route = (start, goal, goalRadiusM, bufferM = 0) => {
      const k = mapper.scale || 1;
      const r = alaraRoute(grid, corners, start, goal, { goalRadiusM, offLimitsUSvH: Number(m.off_limits_uSv_h) || Infinity, speedMps: k, bufferM });
      return r && r.lengthM >= 2 * k ? { ...r, lengthM: r.lengthM / k, zoneM: r.zoneM / k } : null;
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
  // Split into <= ROUTE_STEP_M pieces. A world-units LineMaterial quad gets its depth from its (near-plane trimmed)
  // end points while its corners stick out by half the width, so a segment starting at the user's feet (at or behind
  // the camera plane when looking ahead) is clipped along much of its length: one long straight segment vanished.
  const pos = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1], k = Math.max(1, Math.ceil(Math.hypot(b.e - a.e, b.n - a.n) / ROUTE_STEP_M));
    for (let j = 0; j < k; j++) {
      const t0 = j / k, t1 = (j + 1) / k;
      pos.push(a.e + (b.e - a.e) * t0, ROUTE_Y, -(a.n + (b.n - a.n) * t0), a.e + (b.e - a.e) * t1, ROUTE_Y, -(a.n + (b.n - a.n) * t1));
    }
  }
  const geo = new LineSegmentsGeometry();
  geo.setPositions(pos);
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
  const segs = rM > 0 ? bufferSegments(hd.offRings, rM) : [];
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

/** Flat dashed annulus (radius r, width w) on the ground, merged into one geometry, facing +y. */
function dashedRingGeometry(r, w, dashes = 24, fill = 0.6, seg = 4) {
  const pos = [], idx = [];
  for (let k = 0; k < dashes; k++) {
    const a0 = (k / dashes) * 2 * Math.PI, da = (fill / dashes) * 2 * Math.PI;
    const base = pos.length / 3;
    for (let j = 0; j <= seg; j++) {
      const a = a0 + (j / seg) * da, c = Math.cos(a), sn = Math.sin(a);
      pos.push((r - w / 2) * c, 0, (r - w / 2) * sn, (r + w / 2) * c, 0, (r + w / 2) * sn);
    }
    for (let j = 0; j < seg; j++) {
      const i = base + 2 * j;
      idx.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

/**
 * Dashed dig-gate ring on the ground around the target's dig marker, with a "±2σ 4.0 m" label at its edge.
 * root: the overlay group (three-ENU); target {e, n} or null; radiusM: guidance.js digSigmaEff (2-sigma
 * position error, or the fit RMS when larger; site metres); ok: radius < pit radius, the same test as the
 * "Dig here" cue (green) or not (amber). Hidden for no target, a non-finite radius or one above
 * SIGMA_RING_MAX_M (the HUD shows it as text). Geometry is rebuilt only when the radius changes by > 5 %;
 * the label value is quantised and redrawn into the same canvas.
 */
export function setSigmaRing(root, target, radiusM, ok) {
  if (!root) return;
  let g = root.userData.sigmaRing;
  const show = !!target && Number.isFinite(target.e) && Number.isFinite(target.n) && radiusM > 0 && radiusM <= SIGMA_RING_MAX_M;
  if (!g) {
    if (!show) return;
    g = new THREE.Group();
    g.name = 'sigma-ring';
    const mat = new THREE.MeshBasicMaterial({ color: 0xffb020, side: THREE.DoubleSide, transparent: true, opacity: 0.75, depthTest: false, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.BufferGeometry(), mat);
    ring.renderOrder = 25; ring.frustumCulled = false;
    g.add(ring);
    g.userData = { ring, r: 0, text: '', label: null, ok: null };
    root.add(g);
    root.userData.sigmaRing = g;
  }
  g.visible = show;
  if (!show) return;
  const st = g.userData;
  g.position.set(target.e, 0.025, -target.n);
  if (!(Math.abs(radiusM - st.r) <= 0.05 * st.r)) {
    st.ring.geometry.dispose();
    st.ring.geometry = dashedRingGeometry(radiusM, Math.min(0.12, Math.max(0.006, 0.035 * radiusM)));
    st.r = radiusM;
    if (st.label) st.label.position.set(radiusM, 0, 0);
  }
  if (ok !== st.ok) { st.ring.material.color.set(ok ? 0x30d158 : 0xffb020); st.ok = ok; }
  const text = `±2σ ${fmtLen(quantRingM(radiusM))}`;
  if (text === st.text) return;
  st.text = text;
  const lines = [{ text, size: 30, weight: 600, color: '#fff' }], pad = { padX: 20, padY: 12 };
  if (!st.label) {
    st.label = labelSprite(lines, pad, { k: 0.04, min: 0.03, max: 0.8 });
    st.label.renderOrder = 26;
    st.label.name = 'sigma-ring-label';
    st.label.position.set(st.r, 0, 0);
    g.add(st.label);
    return;
  }
  // Reuse the sprite and its canvas; a new texture only when the canvas size changed.
  const mat = st.label.material, cv = mat.map.image, w = cv.width, h = cv.height;
  st.label.userData.aspect = drawLabel(cv, lines, pad);
  if (cv.width === w && cv.height === h) mat.map.needsUpdate = true;
  else { mat.map.dispose(); mat.map = canvasTexture(cv); mat.needsUpdate = true; }
}

const SPOT_HEX = { source: '#ff375f', pit: '#bf5af2', note: '#e5e5ea' }; // = desk-map.js SPOT_COLORS
const MEAS_DOMAIN = [0.1, 100]; // µSv/h, log scale = manage-core.js DEFAULT_DOMAIN (the manager's colours)
const MEAS_LABELS = 30, MEAS_LABEL_M = 8, MEAS_LABEL_MS = 500; // value labels: nearest 30 within 8 m, 2 Hz
const SPOT_KIND_TEXT = { source: 'SUSPECTED SOURCE', pit: 'PIT', note: 'NOTE' };
const fmtDose = (v) => (v >= 10 ? `${Math.round(v)}` : v >= 1 ? v.toFixed(1) : v.toPrecision(2));
const measHex = (v) => `#${rampColor(doseT(v, ...MEAS_DOMAIN)).map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')}`;

/**
 * Manager-added dig-session items (session.spots / session.measurements, survey-data lat/lon). Spots: a floating
 * diamond on a stem with a label (coloured by kind, dashed ring at radius_m). Measurements (up to ~20k imported
 * readings): one THREE.Points of dots coloured on the manager's log dose scale, value labels only on the nearest
 * MEAS_LABELS within MEAS_LABEL_M of the camera (pooled sprites, refreshed at 2 Hz while drawn). Called on every
 * live plan update: spots are rebuilt only when they changed, the dots only when ids / positions changed (values
 * alone are recoloured in place). null / empty session clears.
 */
export function setSessionMarks(root, session) {
  const mapper = root?.userData?.mapper;
  if (!mapper) return null;
  let g = root.getObjectByName('session-marks');
  if (!g) {
    g = new THREE.Group();
    g.name = 'session-marks';
    g.userData.st = { spots: null, meas: null, rev: null, geo: null, val: null };
    root.add(g);
  }
  const st = g.userData.st, k = mapper.markScale || 1;
  const spots = session?.spots || [], meas = session?.measurements || [];
  const spotsKey = JSON.stringify(spots);
  if (spotsKey !== st.spots) { st.spots = spotsKey; buildSpots(g, spots, mapper, k); }
  // Same array, or the same session + plan revision + count: unchanged, skip even the hash (~1 ms per 10k).
  const rev = session?.plan_rev != null ? `${session.id}|${session.plan_rev}|${meas.length}` : null;
  if (meas === st.meas || (rev && rev === st.rev)) return g;
  st.meas = meas; st.rev = rev;
  const keys = measKeys(meas);
  if (keys.geo !== st.geo) { st.geo = keys.geo; st.val = keys.val; placeMeas(g, meas, mapper, k); }
  else if (keys.val !== st.val) { st.val = keys.val; colorMeas(g, meas); }
  return g;
}

function disposeTree(o) {
  o.traverse((c) => { c.geometry?.dispose(); if (c.material) { c.material.map?.dispose(); c.material.dispose(); } });
}

function buildSpots(g, spots, mapper, k) {
  let sg = g.getObjectByName('session-spots');
  if (sg) { disposeTree(sg); sg.clear(); } else { sg = new THREE.Group(); sg.name = 'session-spots'; g.add(sg); }
  const dia = new THREE.OctahedronGeometry(0.22 * k, 0);
  for (const p of spots) {
    const enu = mapper.toEnu(p.lat, p.lon);
    if (!Number.isFinite(enu.e) || !Number.isFinite(enu.n)) continue;
    const color = SPOT_HEX[p.kind] || SPOT_HEX.pit, h = 1.0 * k;
    const s = new THREE.Group();
    s.name = `spot-${p.id}`;
    s.userData = { id: p.id, kind: p.kind, custom: true };
    s.position.set(enu.e, 0, -enu.n);
    const d = new THREE.Mesh(dia, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false }));
    d.scale.set(1, 1.5, 1);
    d.position.y = h;
    d.renderOrder = 27;
    const stem = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.02, 0), new THREE.Vector3(0, h, 0)]),
      new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.8, depthWrite: false }));
    stem.renderOrder = 26;
    const r = Number(p.radius_m) > 0 ? Number(p.radius_m) : 1;
    const ring = new THREE.Mesh(dashedRingGeometry(r * k, Math.min(0.1, 0.04 * r * k)), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false }));
    ring.position.y = 0.03;
    ring.renderOrder = 26;
    const lines = [{ text: SPOT_KIND_TEXT[p.kind] || 'SPOT', size: 22, weight: 700, color, track: 2.5 },
      { text: p.label || `Spot ${p.id}`, size: 40, weight: 600, color: '#ffffff' }];
    if (Number.isFinite(p.uSv_h)) lines.push({ text: `${fmtDose(p.uSv_h)} µSv/h`, size: 28, weight: 500, color: 'rgba(235,235,245,0.62)' });
    const label = labelSprite(lines, {}, { k: 0.05, min: 0.04, max: 1.2 });
    label.position.y = h + 0.3 * k;
    label.renderOrder = 33;
    s.add(stem, ring, d, label);
    for (const o of [d, stem, ring]) o.frustumCulled = false;
    sg.add(s);
  }
}

const _mCol = new THREE.Color(), _mCam = new THREE.Vector3(), _mInv = new THREE.Matrix4();
let _measLut = null, _dotTex = null;

/** Linear-RGB 256-step table of the dose ramp (vertex colours are linear), index = round(doseT * 255). */
function measLut() {
  if (_measLut) return _measLut;
  const lut = rampLut(256);
  _measLut = new Float32Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    _mCol.setRGB(lut[4 * i] / 255, lut[4 * i + 1] / 255, lut[4 * i + 2] / 255, THREE.SRGBColorSpace);
    _measLut[3 * i] = _mCol.r; _measLut[3 * i + 1] = _mCol.g; _measLut[3 * i + 2] = _mCol.b;
  }
  return _measLut;
}

/** Round dot sprite with a dark rim (shared by all sessions; the dot colour multiplies the white centre). */
function dotTexture() {
  if (_dotTex) return _dotTex;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#1c1c1e';
  ctx.beginPath(); ctx.arc(32, 32, 31, 0, 2 * Math.PI); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(32, 32, 25, 0, 2 * Math.PI); ctx.fill();
  return (_dotTex = canvasTexture(cv));
}

/** (Re)place the measurement dots: one THREE.Points (a vertex per reading), its geometry replaced on change. */
function placeMeas(g, meas, mapper, k) {
  const ms = g.userData.meas ??= { pts: null, labels: [], t: -Infinity };
  // xy: dot positions in the overlay plane (e, -n); src: index into session.measurements (unplaceable ones skipped)
  const xy = new Float32Array(2 * meas.length), vals = new Float32Array(meas.length), src = new Int32Array(meas.length);
  let n = 0;
  meas.forEach((m, j) => {
    const enu = mapper.toEnu(m.lat, m.lon);
    if (!Number.isFinite(enu.e) || !Number.isFinite(enu.n)) return;
    xy[2 * n] = enu.e; xy[2 * n + 1] = -enu.n; vals[n] = Number(m.uSv_h); src[n] = j;
    n++;
  });
  Object.assign(ms, { xy, vals, src, n });
  if (!ms.pts && n) {
    // Points, not meshes: in the sim 10k instanced icosahedra ran at ~9 fps, 10k points at ~50 (4x throttle).
    const mat = new THREE.PointsMaterial({ size: 0.14 * k, sizeAttenuation: true, vertexColors: true, map: dotTexture(),
      alphaTest: 0.5, transparent: true, depthTest: false, depthWrite: false });
    ms.pts = new THREE.Points(new THREE.BufferGeometry(), mat);
    ms.pts.name = 'session-meas';
    ms.pts.renderOrder = 27;
    ms.pts.onBeforeRender = (renderer, scene, camera) => {
      const now = performance.now();
      if (now - ms.t < MEAS_LABEL_MS) return;
      ms.t = now;
      measLabels(g, ms, camera, k);
    };
    g.add(ms.pts);
  }
  if (!ms.pts) return hideMeasLabels(ms);
  const pos = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) { pos[3 * i] = xy[2 * i]; pos[3 * i + 1] = 0.08 * k; pos[3 * i + 2] = xy[2 * i + 1]; }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(3 * n), 3));
  geo.computeBoundingSphere();
  ms.pts.geometry.dispose();
  ms.pts.geometry = geo;
  ms.pts.material.size = 0.14 * k;
  ms.pts.visible = n > 0;
  colorMeas(g);
}

/** Dot colours (and label texts) from the values; with meas given, the values are re-read first (same order). */
function colorMeas(g, meas = null) {
  const ms = g.userData.meas;
  if (!ms?.pts || !ms.n) return;
  if (meas) for (let i = 0; i < ms.n; i++) ms.vals[i] = Number(meas[ms.src[i]].uSv_h);
  const lut = measLut(), col = ms.pts.geometry.getAttribute('color'), a = col.array;
  for (let i = 0; i < ms.n; i++) {
    const j = 3 * Math.round(255 * doseT(ms.vals[i], ...MEAS_DOMAIN));
    a[3 * i] = lut[j]; a[3 * i + 1] = lut[j + 1]; a[3 * i + 2] = lut[j + 2];
  }
  col.needsUpdate = true;
  hideMeasLabels(ms);
}

function hideMeasLabels(ms) {
  for (const s of ms.labels) { s.visible = false; s.userData.idx = -1; }
  ms.t = -Infinity; // relabel on the next drawn frame
}

/** Value labels on the nearest dots: pooled sprites, a sprite keeps its dot while it stays in the set, canvases
 *  are redrawn only when the text / colour changes. */
function measLabels(g, ms, camera, k) {
  _mInv.copy(g.matrixWorld).invert();
  _mCam.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(_mInv);
  const worldPerUnit = g.matrixWorld.getMaxScaleOnAxis() || 1;
  const want = new Set(nearestWithin(ms.xy, ms.n, _mCam.x, _mCam.z, MEAS_LABEL_M / worldPerUnit, MEAS_LABELS));
  const free = [];
  for (const s of ms.labels) {
    if (s.visible && want.has(s.userData.idx)) want.delete(s.userData.idx);
    else free.push(s);
  }
  for (const i of want) {
    const v = ms.vals[i], text = `${fmtDose(v)} µSv/h`, dot = measHex(v), key = `${text}|${dot}`;
    const lines = [{ text, size: 30, weight: 600, color: '#ffffff' }], pad = { padX: 18, padY: 10, dot };
    let s = free.pop();
    if (!s) {
      if (ms.labels.length >= MEAS_LABELS) break;
      s = labelSprite(lines, pad, { k: 0.032, min: 0.025, max: 0.6 });
      s.name = 'session-meas-label';
      s.renderOrder = 33;
      s.userData.key = key;
      ms.labels.push(s);
      g.add(s);
    } else if (s.userData.key !== key) {
      const mat = s.material, cv = mat.map.image, w = cv.width, h = cv.height;
      s.userData.aspect = drawLabel(cv, lines, pad);
      s.userData.key = key;
      if (cv.width === w && cv.height === h) mat.map.needsUpdate = true;
      else { mat.map.dispose(); mat.map = canvasTexture(cv); mat.needsUpdate = true; }
    }
    s.userData.idx = i;
    s.position.set(ms.xy[2 * i], 0.18 * k, ms.xy[2 * i + 1]);
    s.visible = true;
  }
  for (const s of free) { s.visible = false; s.userData.idx = -1; }
}
