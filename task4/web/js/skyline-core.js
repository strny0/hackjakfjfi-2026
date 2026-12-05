// Skyline heading calibration, pure part (no DOM, no WebGL; node tests in test/skyline-core.test.mjs).
// Design: docs/plans/2026-12-05-skyline-calibration.md.
//
// Profile: Float32Array(NBINS), elevation angle (deg) of the skyline per azimuth bin of BIN_DEG, NaN = no data.
// Bin i covers [i * BIN_DEG, (i + 1) * BIN_DEG). Model profiles are indexed by ENU azimuth (deg clockwise from
// north), observed ones by the frame yaw (XR yaw, or the believed camera heading in basic AR); a model point at
// azimuth a is seen at frame yaw a + theta (calib.js: heading_enu = yaw_xr - theta).
// Images are RGBA Uint8 arrays with row 0 at the top. Projection matrices are column-major 4x4 arrays
// (WebGL / three.js / XRView.projectionMatrix); quaternions [x, y, z, w] in a y-up frame, camera looking along -z.

export const BIN_DEG = 0.5;
export const NBINS = Math.round(360 / BIN_DEG);
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const wrap360 = (d) => d - 360 * Math.floor(d / 360);
const wrap180 = (d) => d - 360 * Math.floor((d + 180) / 360);

export const emptyProfile = () => new Float32Array(NBINS).fill(NaN);
export const binOf = (azDeg) => Math.min(NBINS - 1, Math.floor(wrap360(azDeg) / BIN_DEG));
export const binCenterDeg = (i) => (i + 0.5) * BIN_DEG;

/** Profile value at azimuth (deg), linear between bin centres (wrapping at 0/360); next to a gap the nearer bin. */
export function profileAt(P, azDeg) {
  const x = wrap360(azDeg) / BIN_DEG - 0.5;
  const i0 = Math.floor(x), f = x - i0;
  const a = P[(i0 + NBINS) % NBINS], b = P[(i0 + 1) % NBINS];
  if (Number.isFinite(a) && Number.isFinite(b)) return a + f * (b - a);
  return f < 0.5 ? a : b; // next to a gap: the nearer bin (may be NaN)
}

/** Degrees of azimuth with data. */
export const coverageDeg = (P) => { let n = 0; for (const v of P) if (Number.isFinite(v)) n++; return n * BIN_DEG; };

/** Symmetric perspective projection (column-major), vertical FOV in degrees. */
export function perspective(fovyDeg, aspect, near = 0.1, far = 1000) {
  const f = 1 / Math.tan((fovyDeg * D2R) / 2);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
}

/** Rotate vector v by quaternion q. */
export function rotate(q, v) {
  const [x, y, z, w] = q, [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx];
}

/** Unit ray (frame coordinates) through NDC (x, y) of a camera with projection P and orientation q. */
export function rayDir(P, q, ndcX, ndcY) {
  const c = [(ndcX + P[8]) / P[0], (ndcY + P[9]) / P[5], -1];
  const d = rotate(q, c), n = Math.hypot(d[0], d[1], d[2]);
  return [d[0] / n, d[1] / n, d[2] / n];
}

/** {yaw (deg, [0, 360), clockwise like quatHeadingDeg), el (deg)} of a unit direction. */
export const yawEl = (d) => ({ yaw: wrap360(Math.atan2(d[0], -d[2]) * R2D), el: Math.asin(Math.max(-1, Math.min(1, d[1]))) * R2D });

/** Elevation of the viewing direction and roll (deg; roll = tilt of the image's x axis above the horizon). */
export function viewAngles(q) {
  const f = rotate(q, [0, 0, -1]), r = rotate(q, [1, 0, 0]);
  return { el: Math.asin(Math.max(-1, Math.min(1, f[1]))) * R2D, roll: Math.asin(Math.max(-1, Math.min(1, r[1]))) * R2D };
}

/**
 * Per-bin sample accumulator; profile() is the per-bin median. Keeps up to cap samples per bin (the latest).
 */
export class ProfileAcc {
  constructor(cap = 24) { this.cap = cap; this.bins = Array.from({ length: NBINS }, () => []); }
  add(yawDeg, elDeg) {
    if (!Number.isFinite(yawDeg) || !Number.isFinite(elDeg)) return;
    const b = this.bins[binOf(yawDeg)];
    b.push(elDeg);
    if (b.length > this.cap) b.shift();
  }
  addAll(samples) { for (const s of samples) this.add(s.yaw, s.el); }
  coverageDeg() { let n = 0; for (const b of this.bins) if (b.length) n++; return n * BIN_DEG; }
  profile(minN = 1) {
    const P = emptyProfile();
    this.bins.forEach((b, i) => { if (b.length >= minN) P[i] = median(b); });
    return P;
  }
}

export function median(xs) {
  if (!xs.length) return NaN;
  const s = Float64Array.from(xs).sort(), k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}

/**
 * Model render -> skyline samples: per column the topmost pixel that is not the key (background) colour.
 * Columns with no geometry, or geometry touching the top row (skyline above the image), give no sample.
 * @returns {{yaw, el}[]}
 */
export function modelColumns(rgba, w, h, P, q, key = [255, 0, 255], tol = 60, stats = null) {
  const out = [];
  for (let x = 0; x < w; x++) {
    let r = -1;
    for (let y = 0; y < h; y++) {
      const i = 4 * (y * w + x);
      if (Math.abs(rgba[i] - key[0]) + Math.abs(rgba[i + 1] - key[1]) + Math.abs(rgba[i + 2] - key[2]) > tol) { r = y; break; }
    }
    if (stats) stats[r < 0 ? 'sky' : r === 0 ? 'blocked' : 'found']++;
    if (r <= 0) continue;
    out.push(yawEl(rayDir(P, q, ((x + 0.5) / w) * 2 - 1, 1 - (2 * r) / h)));
  }
  return out;
}

/**
 * Sky segmentation of a small camera frame (~160 px wide). Sky = the region connected to the top edge of bright,
 * smooth, not vegetation-green pixels with small colour steps between neighbours (works for blue and overcast
 * skies: the brightness test is relative to the frame). rows[x] = first non-sky row from the top of column x
 * (the skyline, in pixels), NaN when the column's top pixel is not sky or the sky reaches the bottom.
 * @returns {{ok, reason, rows: Float32Array, skyFrac, topSkyFrac, validFrac}}
 */
export function segmentSky(rgba, w, h, o = {}) {
  const { gradMax = 14, stepMax = 12, relBright = 0.55, minTopSky = 0.25, minValid = 0.3 } = o;
  const n = w * h, Y = new Float32Array(n);
  for (let i = 0; i < n; i++) Y[i] = 0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2];
  const ySorted = Float32Array.from(Y).sort();
  const yRef = ySorted[Math.floor(0.95 * (n - 1))];
  const G = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const gx = Y[y * w + Math.min(w - 1, x + 1)] - Y[y * w + Math.max(0, x - 1)];
    const gy = Y[Math.min(h - 1, y + 1) * w + x] - Y[Math.max(0, y - 1) * w + x];
    G[i] = 0.5 * Math.hypot(gx, gy);
  }
  const skyish = (i) => {
    const r = rgba[4 * i], g = rgba[4 * i + 1], b = rgba[4 * i + 2];
    const green = g > b + 12 && g > r + 4; // foliage, grass
    return Y[i] >= relBright * yRef && Y[i] > 40 && G[i] <= gradMax && !green;
  };
  const sky = new Uint8Array(n), stack = [];
  let seeds = 0;
  for (let x = 0; x < w; x++) if (skyish(x)) { sky[x] = 1; stack.push(x); seeds++; }
  const step = (a, b) => Math.max(Math.abs(rgba[4 * a] - rgba[4 * b]), Math.abs(rgba[4 * a + 1] - rgba[4 * b + 1]), Math.abs(rgba[4 * a + 2] - rgba[4 * b + 2]));
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i - x) / w;
    const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
    for (const j of nb) if (j >= 0 && !sky[j] && skyish(j) && step(i, j) <= stepMax) { sky[j] = 1; stack.push(j); }
  }
  let skyN = 0, valid = 0;
  for (let i = 0; i < n; i++) skyN += sky[i];
  const rows = new Float32Array(w).fill(NaN);
  for (let x = 0; x < w; x++) {
    if (!sky[x]) continue;
    let y = 0;
    while (y < h && sky[y * w + x]) y++;
    if (y >= h || y < 2) continue;
    rows[x] = y; valid++;
  }
  const topSkyFrac = seeds / w, validFrac = valid / w;
  const res = { rows, skyFrac: skyN / n, topSkyFrac, validFrac, ok: true, reason: '' };
  if (topSkyFrac < minTopSky) Object.assign(res, { ok: false, reason: 'no sky at the top' });
  else if (validFrac < minValid) Object.assign(res, { ok: false, reason: 'no skyline in view' });
  return res;
}

/** Skyline rows of one frame -> {yaw, el} samples, with the frame's projection P and orientation q. */
export function frameSamples(rows, w, h, P, q) {
  const out = [];
  for (let x = 0; x < w; x++) {
    const r = rows[x];
    if (!Number.isFinite(r)) continue;
    out.push(yawEl(rayDir(P, q, ((x + 0.5) / w) * 2 - 1, 1 - (2 * r) / h)));
  }
  return out;
}

/** Frames looking at the ground / sky or tilted sideways are skipped. */
export function frameUsable(q, { minEl = -25, maxEl = 50, maxRoll = 35 } = {}) {
  const a = viewAngles(q);
  return a.el >= minEl && a.el <= maxEl && Math.abs(a.roll) <= maxRoll;
}

/**
 * Yaw offset between an observed profile (frame yaw) and the model (ENU azimuth): theta such that
 * obs(y) ~ model(y - theta) + bias. Scans theta0 ± rangeDeg. See the design note for the score and confidence.
 * @returns {{ok, autoLock, thetaDeg, sigmaDeg, score, second, overlapDeg, structureDeg, biasDeg, reason}}
 */
export function matchProfiles(obs, model, o = {}) {
  const {
    theta0Deg = 0, rangeDeg = 45, stepDeg = 0.25, clipDeg = 4, biasDeg0 = 0, maxBiasDeg = 4, minOverlapDeg = 90,
    minStructureDeg = 1.5, maxScoreDeg = 2, sepDeg = 5, corrBins = 8,
  } = o;
  const obsIdx = [];
  for (let i = 0; i < NBINS; i++) if (Number.isFinite(obs[i])) obsIdx.push(i);
  const evalAt = (th) => {
    const d = [], m = [];
    for (const i of obsIdx) {
      const mv = profileAt(model, binCenterDeg(i) - th);
      if (Number.isFinite(mv)) { d.push(obs[i] - mv); m.push(mv); }
    }
    if (d.length * BIN_DEG < minOverlapDeg) return { score: Infinity, E: Infinity, n: d.length };
    // Vertical offset (model eye height error, pitch bias): the median difference, within maxBiasDeg of biasDeg0.
    const b = Math.max(biasDeg0 - maxBiasDeg, Math.min(biasDeg0 + maxBiasDeg, median(d)));
    let s = 0, s2 = 0;
    for (const v of d) { const e = Math.min(clipDeg, Math.abs(v - b)); s += e; s2 += e * e; }
    let mm = 0, mq = 0;
    for (const v of m) { mm += v; mq += v * v; }
    mm /= m.length;
    const k = d.length;
    return { score: s / k, E: s2 / k, n: k, bias: b, structure: Math.sqrt(Math.max(0, mq / k - mm * mm)) };
  };
  const nSteps = Math.round(rangeDeg / stepDeg);
  const scan = [];
  for (let k = -nSteps; k <= nSteps; k++) scan.push({ th: theta0Deg + k * stepDeg, ...evalAt(theta0Deg + k * stepDeg) });
  let best = scan[0];
  for (const s of scan) if (s.score < best.score) best = s;
  const fail = (reason, extra = {}) => ({ ok: false, autoLock: false, thetaDeg: null, sigmaDeg: null, reason, ...extra });
  if (!Number.isFinite(best.score)) return fail(`too little overlap (need ${minOverlapDeg}°)`, { overlapDeg: 0 });
  const overlapDeg = best.n * BIN_DEG;
  let second = Infinity;
  for (const s of scan) if (Math.abs(s.th - best.th) >= sepDeg && s.score < second) second = s.score;
  const info = { score: best.score, second, overlapDeg, structureDeg: best.structure, biasDeg: best.bias };
  if (best.structure < minStructureDeg) return fail('flat skyline: nothing to match', info);
  if (best.score > maxScoreDeg) return fail('skyline does not match the model', info);
  if (!(second >= 1.4 * best.score && second - best.score >= 0.4)) return fail('ambiguous: several directions match', info);
  // Sigma from the curvature of E(theta) near the minimum: E ~ a + c x^2 (least squares over ±1.5°).
  const near = scan.filter((s) => Math.abs(s.th - best.th) <= 1.5 + 1e-9 && Number.isFinite(s.E));
  let mx = 0, me = 0;
  for (const s of near) { mx += (s.th - best.th) ** 2; me += s.E; }
  mx /= near.length; me /= near.length;
  let num = 0, den = 0;
  for (const s of near) { const u = (s.th - best.th) ** 2 - mx; num += u * (s.E - me); den += u * u; }
  const c = den > 0 ? num / den : 0;
  const nEff = Math.max(1, best.n / corrBins);
  const sigmaRaw = c > 0 ? Math.sqrt(Math.max(best.E, 0.05) / (nEff * c)) : Infinity;
  const sigmaDeg = Math.max(0.5, Math.min(5, sigmaRaw));
  const thetaDeg = wrap180(best.th);
  const autoLock = overlapDeg >= 120 && second >= 2 * best.score && sigmaDeg <= 1.5;
  return { ok: true, autoLock, thetaDeg, sigmaDeg, reason: '', ...info };
}

/** Quaternion product a * b ([x, y, z, w]; b is applied first). */
export function quatMul(a, b) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}

/** Orientation of a camera with the given heading (deg clockwise from the frame's -z) and pitch (deg, up +). */
export function headingPitchQuat(headingDeg, pitchDeg) {
  const h = (-headingDeg * D2R) / 2, p = (pitchDeg * D2R) / 2;
  return quatMul([0, Math.sin(h), 0, Math.cos(h)], [Math.sin(p), 0, 0, Math.cos(p)]);
}

/**
 * Synthetic camera frame (RGBA, row 0 at the top) of a skyline profile (ENU azimuth) seen from a frame whose yaw
 * is azimuth + thetaDeg: sky above the profile, a grey facade below. For the desktop simulator and tests.
 */
export function synthFrame(profile, P, q, w, h, thetaDeg = 0) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const r = yawEl(rayDir(P, q, ((x + 0.5) / w) * 2 - 1, 1 - ((y + 0.5) / h) * 2));
    const s = profileAt(profile, r.yaw - thetaDeg);
    const i = 4 * (y * w + x);
    if (!Number.isFinite(s) || r.el > s) {
      const k = Math.max(0, Math.min(1, r.el / 60));
      out[i] = 150 - 60 * k; out[i + 1] = 190 - 40 * k; out[i + 2] = 240 - 10 * k;
    } else {
      const v = 70 + ((x * 7 + y * 13) % 23); // facade texture
      out[i] = v; out[i + 1] = v - 4; out[i + 2] = v - 10;
    }
    out[i + 3] = 255;
  }
  return out;
}
