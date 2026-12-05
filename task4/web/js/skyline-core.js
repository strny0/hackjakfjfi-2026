// Skyline heading calibration, pure part (no DOM, no WebGL; node tests in test/skyline-core.test.mjs).
// Design: docs/plans/2026-12-05-skyline-calibration.md.
//
// Profile: Float32Array(NBINS), elevation angle (deg) of the skyline per azimuth bin of BIN_DEG, NaN = no data.
// Bin i covers [i * BIN_DEG, (i + 1) * BIN_DEG). Model profiles are indexed by ENU azimuth (deg clockwise from
// north), observed ones by the frame yaw (XR yaw, or the believed camera heading in basic AR); a model point at
// azimuth a is seen at frame yaw a + theta (calib.js: heading_enu = yaw_xr - theta).
// Images are RGBA Uint8 arrays with row 0 at the top; a frame whose image is not upright (gravity not pointing
// down in it) is turned by quarter turns first (uprightFrame), so the skyline is always scanned from the sky side.
// Projection matrices are column-major 4x4 arrays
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

// Scratch buffers for segmentSky (one frame size at a time; also used inside the match worker, single-threaded).
let segB = null;
function segBufs(n) {
  if (!segB || segB.n !== n) segB = { n, Y: new Float32Array(n), T: new Float32Array(n), ok: new Uint8Array(n), S: new Int32Array(n) };
  return segB;
}
/** k-th smallest of a[0..n) (quickselect, reorders a): the same value as sorting and taking index k, in O(n). */
function selectK(a, n, k) {
  let lo = 0, hi = n - 1;
  while (hi > lo) {
    const piv = a[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) {
      while (a[i] < piv) i++;
      while (a[j] > piv) j--;
      if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; }
    }
    if (k <= j) hi = j; else if (k >= i) lo = i; else return a[k];
  }
  return a[k];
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
  const n = w * h, b = segBufs(n), Y = b.Y;
  for (let i = 0, j = 0; i < n; i++, j += 4) Y[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  b.T.set(Y);
  const yRef = selectK(b.T, n, Math.floor(0.95 * (n - 1)));
  const g2Max = 4 * gradMax * gradMax;
  // skyish: bright (relative to the frame), smooth (0.5 * |central gradient| <= gradMax), not vegetation green
  const ok = b.ok;
  for (let y = 0; y < h; y++) {
    const r0 = y * w, ru = (y > 0 ? y - 1 : 0) * w, rd = (y < h - 1 ? y + 1 : y) * w;
    for (let x = 0; x < w; x++) {
      const i = r0 + x, yi = Y[i];
      if (!(yi >= relBright * yRef && yi > 40)) { ok[i] = 0; continue; }
      const gx = Y[r0 + (x < w - 1 ? x + 1 : x)] - Y[r0 + (x > 0 ? x - 1 : 0)], gy = Y[rd + x] - Y[ru + x];
      const j = 4 * i, rr = rgba[j], gg = rgba[j + 1], bb = rgba[j + 2];
      ok[i] = gx * gx + gy * gy <= g2Max && !(gg > bb + 12 && gg > rr + 4) ? 1 : 0;
    }
  }
  const sky = new Uint8Array(n), stack = b.S;
  let sp = 0, seeds = 0;
  for (let x = 0; x < w; x++) if (ok[x]) { sky[x] = 1; stack[sp++] = x; seeds++; }
  const near = (a, c) => Math.abs(rgba[4 * a] - rgba[4 * c]) <= stepMax && Math.abs(rgba[4 * a + 1] - rgba[4 * c + 1]) <= stepMax
    && Math.abs(rgba[4 * a + 2] - rgba[4 * c + 2]) <= stepMax;
  while (sp) {
    const i = stack[--sp], x = i % w;
    if (x > 0) { const j = i - 1; if (!sky[j] && ok[j] && near(i, j)) { sky[j] = 1; stack[sp++] = j; } }
    if (x < w - 1) { const j = i + 1; if (!sky[j] && ok[j] && near(i, j)) { sky[j] = 1; stack[sp++] = j; } }
    if (i >= w) { const j = i - w; if (!sky[j] && ok[j] && near(i, j)) { sky[j] = 1; stack[sp++] = j; } }
    if (i < n - w) { const j = i + w; if (!sky[j] && ok[j] && near(i, j)) { sky[j] = 1; stack[sp++] = j; } }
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

/**
 * Gravity "up" in the image plane of a camera with orientation q: unit [x right, y up] (camera axes, which are the
 * screen's in WebXR and camera AR), or null when the view is within ~12° of straight up / down.
 */
export function imageUp(q) {
  const u = rotate([-q[0], -q[1], -q[2], q[3]], [0, 1, 0]); // world up in camera coordinates
  const n = Math.hypot(u[0], u[1]);
  return n < 0.2 ? null : [u[0] / n, u[1] / n];
}

/**
 * Quarter turns (0..3) to rotate an image clockwise so that gravity points down in it: 0 upright, 1 when up is at
 * the image's left (landscape with the screen rotation locked to portrait), 2 upside down, 3 when up is at the right.
 */
export function uprightTurns(q) {
  const u = imageUp(q);
  if (!u) return 0;
  // After k clockwise turns the image's up axis is the old axis (-sin(k 90°), cos(k 90°)).
  return ((Math.round(Math.atan2(-u[0], u[1]) / (Math.PI / 2)) % 4) + 4) % 4;
}

const Q_TURN = [0, 0, Math.SQRT1_2, Math.SQRT1_2]; // +90° about the view axis
/** Orientation of the camera after uprightTurns(q) image turns (same view direction, roll within ±45°). */
export function uprightQuat(q) {
  let r = q;
  for (let k = uprightTurns(q); k > 0; k--) r = quatMul(r, Q_TURN);
  return r;
}

/**
 * A frame {rgba, w, h, P, q} turned 90° clockwise: the image (row 0 at the top) and the camera that sees it, so
 * that rayDir / frameSamples give the same direction for the same scene point. new (x, y) = old (y, h - 1 - x).
 */
export function rotateFrameCW({ rgba, w, h, P, q }) {
  const W = h, H = w, out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const s = 4 * ((h - 1 - x) * w + y), d = 4 * (y * W + x);
      out[d] = rgba[s]; out[d + 1] = rgba[s + 1]; out[d + 2] = rgba[s + 2]; out[d + 3] = rgba[s + 3];
    }
  }
  // new ndc = (old ndcY, -old ndcX), new camera ray (x, y) = (old y, -old x) = old ray turned by -90° about z
  const P2 = Array.from(P);
  P2[0] = P[5]; P2[5] = P[0]; P2[8] = P[9]; P2[9] = -P[8];
  return { rgba: out, w: W, h: H, P: P2, q: quatMul(q, Q_TURN) };
}

/**
 * The frame turned so that gravity points down in its image (segmentSky scans columns from the top): a sideways
 * held device (landscape with the screen rotation locked, or a pose whose screen rotation is not applied) gives
 * the same skyline as an upright one. turns = quarter turns applied (0 = unchanged, the same object).
 */
export function uprightFrame(fr) {
  const k = uprightTurns(fr.q);
  let r = fr;
  for (let i = 0; i < k; i++) r = rotateFrameCW(r);
  return k ? { ...fr, ...r, turns: k } : fr;
}

/**
 * Screen directions (CSS px, y down) of world-horizontal "right" and of "up" for a camera with orientation q, so a
 * drag sideways in the world turns the line whatever the device orientation; the screen axes when q is missing or
 * the view is near vertical.
 */
export function screenAxes(q) {
  const u = q ? imageUp(q) : null;
  if (!u) return { right: [1, 0], up: [0, -1] };
  return { right: [u[1], u[0]], up: [u[0], -u[1]] };
}

/**
 * Vertical FOV (deg) of a cw x ch canvas showing a vw x vh camera video with object-fit: cover, for a camera with
 * fovLongDeg across the video's long side (fixed by the lens, while the vertical FOV of the canvas changes with the
 * orientation and the crop). Without a video size: fovLongDeg itself.
 */
export function coverFovDeg(fovLongDeg, vw, vh, cw, ch) {
  if (!(vw > 0 && vh > 0 && cw > 0 && ch > 0)) return fovLongDeg;
  const s = Math.max(cw / vw, ch / vh); // video px -> canvas px
  const f = (s * Math.max(vw, vh)) / 2 / Math.tan((fovLongDeg * D2R) / 2); // focal length, canvas px
  return 2 * Math.atan(ch / 2 / f) * R2D;
}

/**
 * Frames looking at the ground / sky or tilted are skipped. The roll counts from the nearest quarter turn
 * (uprightFrame turns the image), so portrait, landscape and a sideways held device are all usable.
 */
export function frameUsable(q, { minEl = -25, maxEl = 50, maxRoll = 35 } = {}) {
  const a = viewAngles(uprightQuat(q));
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
    minStructureDeg = 1.5, maxScoreDeg = 2, sepDeg = 5, corrBins = 8, coarseDeg = 1,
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
  // Coarse to fine: scan the range every coarseDeg, then every stepDeg within ±(coarseDeg + 1.5°) of the coarse
  // minimum and of the best coarse point >= sepDeg away (the second peak); ~4x fewer evaluations than a fine scan.
  const coarse = Math.max(stepDeg, coarseDeg);
  const ratio = Math.round(coarse / stepDeg);
  const nSteps = Math.round(rangeDeg / stepDeg);
  const at = new Map(); // fine step index k -> evaluation
  const ev = (k) => {
    if (k < -nSteps || k > nSteps) return null;
    let s = at.get(k);
    if (!s) { const th = theta0Deg + k * stepDeg; s = { th, k, ...evalAt(th) }; at.set(k, s); }
    return s;
  };
  const argmin = (list) => { let b = null; for (const s of list) if (s && (!b || s.score < b.score)) b = s; return b; };
  const coarseScan = [];
  for (let k = -Math.floor(nSteps / ratio) * ratio; k <= nSteps; k += ratio) coarseScan.push(ev(k));
  const refine = (c) => { const out = []; const R = ratio + Math.ceil(1.5 / stepDeg); for (let k = c.k - R; k <= c.k + R; k++) out.push(ev(k)); return out; };
  const c1 = argmin(coarseScan);
  refine(c1);
  let best = argmin([...at.values()]);
  if (Math.abs(best.k - c1.k) > ratio) { refine(best); best = argmin([...at.values()]); }
  const c2 = argmin(coarseScan.filter((s) => Math.abs(s.th - best.th) >= sepDeg));
  if (c2) refine(c2);
  best = argmin([...at.values()]);
  const scan = [...at.values()];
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
  // ray through NDC (nx, ny) = rotate(q, [(nx + P8) / P0, (ny + P9) / P5, -1]) = cx * ex + cy * ey + ez
  const ex = rotate(q, [1, 0, 0]), ey = rotate(q, [0, 1, 0]), ez = rotate(q, [0, 0, -1]);
  for (let y = 0; y < h; y++) {
    const cy = (1 - ((y + 0.5) / h) * 2 + P[9]) / P[5];
    const by0 = cy * ey[0] + ez[0], by1 = cy * ey[1] + ez[1], by2 = cy * ey[2] + ez[2];
    for (let x = 0; x < w; x++) {
      const cx = (((x + 0.5) / w) * 2 - 1 + P[8]) / P[0];
      const d0 = cx * ex[0] + by0, d1 = cx * ex[1] + by1, d2 = cx * ex[2] + by2, nrm = Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2);
      const yaw = Math.atan2(d0, -d2) * R2D, el = Math.asin(Math.max(-1, Math.min(1, d1 / nrm))) * R2D;
      const s = profileAt(profile, yaw - thetaDeg);
      const i = 4 * (y * w + x);
      if (!Number.isFinite(s) || el > s) {
        const k = Math.max(0, Math.min(1, el / 60));
        out[i] = 150 - 60 * k; out[i + 1] = 190 - 40 * k; out[i + 2] = 240 - 10 * k;
      } else {
        const v = 70 + ((x * 7 + y * 13) % 23); // facade texture
        out[i] = v; out[i + 1] = v - 4; out[i + 2] = v - 10;
      }
      out[i + 3] = 255;
    }
  }
  return out;
}
