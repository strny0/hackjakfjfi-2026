// GLSL for overlay.js: the HD dose quad and the dig pit (hole + rim collar). Pure strings, no three.js.

const PIT_K = 2.6; // rim sharpness of the pit profile

export const GLSL_LUT = /* glsl */`
uniform sampler2D uLut;
vec4 lut(float t) { return texture2D(uLut, vec2(clamp(t, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, 0.5)); }`;

// HD dose quad: log10 dose, bicubic B-spline sampling, LUT colour, anti-aliased contour lines, edge + distance fade.
export const DOSE_VERT = /* glsl */`
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

export const DOSE_FRAG = /* glsl */`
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

// Dig pit: a hole below the ground; the collar writes depth so the ground occludes the interior outside the opening.
export const PIT_VERT = /* glsl */`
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

export const PIT_FRAG = /* glsl */`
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

export const COLLAR_FRAG = /* glsl */`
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

export const COLLAR_VERT = /* glsl */`
attribute vec4 aRim; // rho, pit index, peak t, outer rho
varying float vRho, vIdx, vT, vOut;
void main() {
  vRho = aRim.x; vIdx = aRim.y; vT = aRim.z; vOut = aRim.w;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
