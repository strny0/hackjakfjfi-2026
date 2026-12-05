// XR -> site calibration. Pure (no DOM, no three.js): runs in the browser and in node for tests/replay.
//
// Frames
//   XR (local-floor): x right, y up, z back; arbitrary yaw and origin, fixed for the session.
//   uv:  2D ground plane of XR, uv = (x, -z). If XR happened to face north, u = east and v = north.
//   ENU: metres east/north of the site origin (the relocated grid centre), as in geo.js siteMapper.
//   three-ENU (overlay.js): X = e, Y = up, Z = -n.
//
// Calibration T = {theta, te, tn} maps uv -> ENU:  ENU = R(theta) * uv + t,  R = [[c, -s], [s, c]].
// Headings (clockwise from north): heading_enu = yaw_xr - theta, where yaw_xr = atan2(fx, -fz) of the
// camera's forward vector (same convention as fusion.js quatHeadingDeg). Hence theta = yaw_xr - compass.
//
// Solver: minimise  sum_i w_i |R p_i + t - q_i|^2 + w_c (theta - theta_c)^2.
// With weighted centroids p̄, q̄ and centred p~, q~:  t = q̄ - R p̄,  and with A = sum w p~.q~,
// B = sum w (p~ x q~), C = hypot(A, B), phi = atan2(B, A) the cost in theta is
// -2 C cos(theta - phi) + w_c (theta - theta_c)^2 + const, solved by Newton from phi.
// Weights are 1/sigma^2, so sigma_theta^2 = 1 / (C cos(theta - phi) + w_c).
//
// Time: every t (poses, GPS, headings, estimate) is in ms on one clock, the XR frame clock
// (performance.now() / XRFrame time). GPS and compass callbacks must be stamped on that clock on arrival.

export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;
const TAU = 2 * Math.PI;

/** Wrap an angle in radians to [-pi, pi). */
export const wrapPi = (a) => a - TAU * Math.floor((a + Math.PI) / TAU);
/** Wrap degrees to [-180, 180). */
export const wrap180 = (d) => d - 360 * Math.floor((d + 180) / 360);
/** Wrap degrees to [0, 360). */
export const wrap360 = (d) => d - 360 * Math.floor(d / 360);

/** XR position [x, y, z] -> uv [u, v]. */
export const xrToUv = (p) => [p[0], -p[2]];

/** Apply T to uv -> [e, n]. */
export function applyT(T, uv) {
  const c = Math.cos(T.theta), s = Math.sin(T.theta);
  return [c * uv[0] - s * uv[1] + T.te, s * uv[0] + c * uv[1] + T.tn];
}

/** Inverse: ENU [e, n] -> uv. */
export function invApplyT(T, en) {
  const c = Math.cos(T.theta), s = Math.sin(T.theta);
  const de = en[0] - T.te, dn = en[1] - T.tn;
  return [c * de + s * dn, -s * de + c * dn];
}

/** Heading in ENU (deg, clockwise from north) of an XR yaw (deg). */
export const enuHeadingDeg = (T, xrYawDeg) => wrap360(xrYawDeg - T.theta * R2D);

/**
 * Matrix taking three-ENU coordinates (X = e, Y = up, Z = -n) into XR coordinates, with the ground at
 * XR height groundY. Column-major, ready for THREE.Matrix4.fromArray().
 */
export function enuToXrMatrix(T, groundY = 0) {
  const c = Math.cos(T.theta), s = Math.sin(T.theta);
  // rows: [c, 0, -s, -(c te + s tn)], [0, 1, 0, groundY], [s, 0, c, -s te + c tn], [0, 0, 0, 1]
  return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, -(c * T.te + s * T.tn), groundY, -s * T.te + c * T.tn, 1];
}

/**
 * Weighted 2D rigid fit with an optional rotation prior.
 * @param {{p: number[], q: number[], w?: number}[]} pairs  p in uv, q in ENU, w = 1/sigma^2 (default 1)
 * @param {{theta: number, w: number}} [prior]  rotation prior (rad) with weight 1/sigma_theta^2 (rad^-2)
 * @returns {{theta, te, tn, sigmaTheta, sumW, rms, n} | null}  null when neither pairs nor prior fix theta
 */
export function solveRigid2D(pairs, prior = null) {
  let sw = 0, pe = 0, pn = 0, qe = 0, qn = 0;
  for (const { p, q, w = 1 } of pairs) {
    sw += w; pe += w * p[0]; pn += w * p[1]; qe += w * q[0]; qn += w * q[1];
  }
  if (sw <= 0) return null;
  pe /= sw; pn /= sw; qe /= sw; qn /= sw;
  let A = 0, B = 0;
  for (const { p, q, w = 1 } of pairs) {
    const px = p[0] - pe, py = p[1] - pn, qx = q[0] - qe, qy = q[1] - qn;
    A += w * (px * qx + py * qy);
    B += w * (px * qy - py * qx);
  }
  const C = Math.hypot(A, B);
  const wc = prior ? prior.w : 0;
  if (C < 1e-9 && wc <= 0) return null;
  const phi = C > 1e-9 ? Math.atan2(B, A) : prior.theta;
  // Work in delta = theta - phi; the prior centre unwrapped to within pi of phi.
  const dc = prior ? wrapPi(prior.theta - phi) : 0;
  // Root of f(d) = C sin(d) + wc (d - dc). The minimum lies between the two terms' optima 0 and dc,
  // where f(min(0, dc)) <= 0 <= f(max(0, dc)): Newton from the stronger term's optimum, bisection
  // whenever a Newton step leaves the bracket.
  let lo = Math.min(0, dc), hi = Math.max(0, dc);
  let d = wc > C ? dc : 0;
  for (let i = 0; i < 100 && hi - lo > 1e-12; i++) {
    const f = C * Math.sin(d) + wc * (d - dc);
    if (f === 0) break;
    if (f < 0) lo = d; else hi = d;
    const fp = C * Math.cos(d) + wc;
    const nd = fp > 0 ? d - f / fp : NaN;
    if (Math.abs(nd - d) < 1e-12) { d = nd; break; }
    d = nd > lo && nd < hi ? nd : 0.5 * (lo + hi);
  }
  const theta = wrapPi(phi + d);
  const c = Math.cos(theta), s = Math.sin(theta);
  const te = qe - (c * pe - s * pn), tn = qn - (s * pe + c * pn);
  const curv = C * Math.cos(d) + wc;
  let r2 = 0;
  for (const { p, q, w = 1 } of pairs) {
    const e = c * p[0] - s * p[1] + te - q[0], n = s * p[0] + c * p[1] + tn - q[1];
    r2 += w * (e * e + n * n);
  }
  return {
    theta, te, tn,
    sigmaTheta: curv > 0 ? 1 / Math.sqrt(curv) : Infinity,
    sumW: sw, centroidUv: [pe, pn],
    rms: Math.sqrt(r2 / sw), n: pairs.length,
  };
}

/** Residual vectors [de, dn] of each pair under T. */
export const residuals = (T, pairs) => pairs.map(({ p, q }) => {
  const en = applyT(T, p);
  return [en[0] - q[0], en[1] - q[1]];
});

/**
 * Robust fit: iteratively reweighted (Huber) solveRigid2D. A pair's Huber threshold is k sigma on the
 * 2D residual length, with sigma = 1/sqrt(w) per axis; k = 2.45 is the 95 % point of that length
 * (Rayleigh). Pairs beyond `reject` sigma after the first pass are dropped.
 */
export function solveRobust(pairs, prior = null, { k = 2.45, reject = 4, iters = 5 } = {}) {
  let sol = solveRigid2D(pairs, prior);
  if (!sol) return null;
  let cur = pairs;
  for (let it = 0; it < iters; it++) {
    const res = residuals(sol, pairs);
    const next = [];
    pairs.forEach((pr, i) => {
      const w0 = pr.w ?? 1, sig = 1 / Math.sqrt(w0);
      const r = Math.hypot(res[i][0], res[i][1]) / sig;
      if (it > 0 && r > reject) return;
      next.push({ ...pr, w: r <= k ? w0 : w0 * k / r });
    });
    if (!next.length) break;
    cur = next;
    const s2 = solveRigid2D(cur, prior);
    if (!s2) break;
    const moved = Math.abs(wrapPi(s2.theta - sol.theta)) + Math.hypot(s2.te - sol.te, s2.tn - sol.tn);
    sol = s2;
    if (moved < 1e-6) break;
  }
  sol.rejected = pairs.length - cur.length;
  return sol;
}

/** 1-sigma position uncertainty (m) of T at a uv point: centroid term plus rotation lever arm. */
export function positionSigmaAt(sol, uv) {
  if (!sol) return Infinity;
  // Radial RMS: two axes of the translation error plus the rotation lever arm.
  const base = sol.sumW > 0 ? Math.sqrt(2 / sol.sumW) : Infinity;
  const c = sol.centroidUv || [0, 0];
  const lever = Math.hypot(uv[0] - c[0], uv[1] - c[1]) * sol.sigmaTheta;
  return Math.hypot(base, lever);
}

/** 1-sigma position uncertainty (m) of an estimate() result at an ENU point [e, n] (e.g. a hotspot):
 *  the rotation sigma times the lever arm from the fit centroid, plus the centroid term. Infinity without a fit. */
export function estimateSigmaAt(est, en) {
  if (!est?.fit || !est.T || !en) return Infinity;
  return positionSigmaAt(est.fit, invApplyT(est.T, en));
}

/**
 * Compass prior from samples {yawXrDeg, headingDeg, t}: theta_i = yaw_xr - heading. Circular mean and
 * spread; sigma = max(floorDeg, spread / sqrt(effective n)), where samples within corrS seconds count as one.
 */
export function compassPrior(samples, { floorDeg = 8, corrS = 2 } = {}) {
  if (!samples.length) return null;
  let sx = 0, sy = 0;
  for (const s of samples) {
    const a = (s.yawXrDeg - s.headingDeg) * D2R;
    sx += Math.cos(a); sy += Math.sin(a);
  }
  const n = samples.length;
  const Rbar = Math.hypot(sx, sy) / n;
  const theta = Math.atan2(sy, sx);
  const spreadDeg = Math.sqrt(Math.max(0, -2 * Math.log(Math.max(Rbar, 1e-9)))) * R2D;
  const t0 = samples[0].t ?? 0, t1 = samples[n - 1].t ?? 0;
  const nEff = Math.max(1, Math.min(n, (t1 - t0) / 1000 / corrS + 1));
  const sigmaDeg = Math.max(floorDeg, spreadDeg / Math.sqrt(nEff));
  return { theta, sigmaDeg, spreadDeg, n, w: 1 / (sigmaDeg * D2R) ** 2 };
}

/**
 * Rate-limited step from the shown transform towards the target, measured at the user's position
 * (pivot, uv) so rotating about a far-away origin cannot sweep the overlay under the user.
 * maxM / maxRad are the largest moves allowed in this step.
 */
export function stepToward(cur, target, pivotUv, maxM, maxRad) {
  const dth = wrapPi(target.theta - cur.theta);
  const th = cur.theta + Math.max(-maxRad, Math.min(maxRad, dth));
  const a = applyT(cur, pivotUv), b = applyT(target, pivotUv);
  let de = b[0] - a[0], dn = b[1] - a[1];
  const d = Math.hypot(de, dn);
  if (d > maxM) { de *= maxM / d; dn *= maxM / d; }
  const c = Math.cos(th), s = Math.sin(th);
  const pe = a[0] + de, pn = a[1] + dn;
  return { theta: wrapPi(th), te: pe - (c * pivotUv[0] - s * pivotUv[1]), tn: pn - (s * pivotUv[0] + c * pivotUv[1]) };
}

/** Difference of two transforms at the XR point uv: {dM: position (m), dDeg: rotation (deg, absolute)}. */
export function diffAt(A, B, uv) {
  const a = applyT(A, uv), b = applyT(B, uv);
  return { dM: Math.hypot(b[0] - a[0], b[1] - a[1]), dDeg: Math.abs(wrapPi(B.theta - A.theta)) * R2D };
}

/** XR position [x, y, z] at time t, linearly interpolated from poses [{t, p}] (clamped to the ends). */
function positionAt(poses, t) {
  if (!poses.length) return null;
  if (t <= poses[0].t) return poses[0].p;
  const last = poses[poses.length - 1];
  if (t >= last.t) return last.p;
  let lo = 0, hi = poses.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (poses[mid].t <= t) lo = mid; else hi = mid; }
  const a = poses[lo], b = poses[hi], f = (t - a.t) / (b.t - a.t || 1);
  return a.p.map((v, i) => v + f * (b.p[i] - v));
}

export const DEFAULTS = {
  gpsInflate: 4,        // minimum inflation: each kept fix counts as at most 1/gpsInflate of a sample
  gpsCorrS: 20,         // GPS error correlation time; the walk holds ~span/gpsCorrS independent fixes
  conflictGateDeg: 8,   // the compass is checked against walk/landmark fits with sigmaTheta below this
  gpsMinMoveM: 1.5,     // keep a GPS pair when the XR path moved this far ...
  gpsMinDtS: 5,         // ... or this much time passed since the last kept pair
  gpsMaxAccM: 25,       // ignore fixes worse than this
  gpsLatencyS: 0.5,     // GPS position lags the XR pose by about this much
  gpsMaxAgeS: 600,      // forget GPS pairs older than this (XR drift)
  poseKeepS: 2,         // XR pose history kept beyond gpsLatencyS, for pairing GPS fixes
  declinationDeg: 0,    // magnetic declination (east positive): true heading = compass heading + this
  compassFloorDeg: 8,
  compassWindow: 60,    // compass samples kept for the prior
  landmarkSigmaM: 0.3,
  lockSpanM: 5,         // landmarks spanning at least this lock the transform (GPS only monitors)
  monitorWindowS: 30,
  rateM: 0.5,           // max shown-transform movement per second at the user, m/s
  rateDeg: 2,           // ... and in rotation, deg/s
  // Deadband: the drawn transform only retargets when the estimate leaves the shown one by more than its own
  // 1-sigma (clamped to these), or when the estimate got clearly better. Without it the overlay swims with
  // every compass wobble and GPS fix, even when nothing new was learnt.
  holdMinM: 0.3, holdMaxM: 2,      // position at the user, m
  holdMinDeg: 0.75, holdMaxDeg: 3, // rotation, deg
  holdK: 1,                        // deadband = holdK * sigma, clamped
  holdBetter: 0.7,                 // retarget when sigma (pos or rotation) fell below this fraction of the target's
  headingObsDriftDegPerMin: 0.5, // a heading observation's sigma grows by this per minute (XR yaw drift)
};

/**
 * Layered calibration state. Feed it XR poses, GPS fixes, compass headings and landmark marks; call
 * estimate() for the current best transform and its uncertainty, and step() for the smoothed transform
 * to draw.
 *
 * Sources and how they combine (each only tightens the estimate):
 *   compass   -> rotation prior (Calibrator.compass), always present once a heading arrived
 *   skyline   -> direct heading observation (addHeadingObservation), a rotation prior combined with the
 *                compass; kept when landmarks lock the fit; dropped when a confident fit disagrees
 *   walk      -> (XR position, GPS) pairs, weight 1 / (acc^2 * gpsInflate)
 *   landmarks -> (XR hit point, map point) pairs, weight 1 / sigma^2 (sigma ~ 0.3 m)
 *   lock      -> landmarks spanning >= lockSpanM: GPS is left out of the fit and only monitored
 *
 * All t are ms on the XR frame clock (see the file header). Options: DEFAULTS; declinationDeg turns
 * magnetic compass headings into true (grid-north) headings.
 */
export class Calibrator {
  constructor(opts = {}) {
    this.o = { ...DEFAULTS, ...opts };
    this.poses = [];      // {t, p: [x, y, z]}, the last gpsLatencyS + poseKeepS seconds
    this.gps = [];        // {t, p: uv, q: [e, n], acc}
    this.latestGps = null; // latest accepted fix {t, p: uv, q: [e, n], acc}, kept as a pair or not
    this.headings = [];   // {t, yawXrDeg, headingDeg (true)}
    this.landmarks = new Map(); // id -> {p: uv, y: XR height of the marked point, q: [e, n], sigma, label}
    this.compassIgnored = false; // last estimate() dropped the compass as conflicting
    this.headingObs = null; // latest direct heading observation {theta (rad), sigmaDeg, source, t}
    this.shown = null;    // smoothed transform currently drawn
    this.last = null;     // last estimate()
    this.target = null;   // committed target of step(): {T, sigmaPosM, sigmaThetaDeg}
    this.held = false;    // setHold(true): step() keeps the shown transform
  }

  /** XR viewer position p [x, y, z] at t ms. */
  addPose(t, p) {
    this.poses.push({ t, p });
    // Keep one pose older than the cutoff so a fix at the cutoff still interpolates.
    const cutoff = t - (this.o.gpsLatencyS + this.o.poseKeepS) * 1000;
    while (this.poses.length > 1 && this.poses[1].t <= cutoff) this.poses.shift();
  }

  /** Magnetic compass heading (deg) with the XR yaw at the same instant; declinationDeg is added here. */
  addHeading(t, headingDeg, yawXrDeg) {
    if (!Number.isFinite(headingDeg) || !Number.isFinite(yawXrDeg)) return;
    this.headings.push({ t, headingDeg: headingDeg + this.o.declinationDeg, yawXrDeg });
    if (this.headings.length > this.o.compassWindow) this.headings.shift();
  }

  /**
   * Direct observation of the rotation (e.g. skyline match): deg = theta in degrees, i.e. XR yaw minus
   * true heading. Replaces the previous one. t (ms, XR clock) dates it; its sigma grows with age.
   */
  addHeadingObservation({ deg, sigmaDeg, source = 'skyline', t } = {}) {
    if (!Number.isFinite(deg) || !(sigmaDeg > 0)) return false;
    const tt = Number.isFinite(t) ? t : this.poses[this.poses.length - 1]?.t ?? 0;
    this.headingObs = { theta: wrapPi(deg * D2R), sigmaDeg, source, t: tt };
    return true;
  }
  clearHeadingObservation() { this.headingObs = null; }

  /**
   * GPS fix in site ENU with accuracy (m). Returns true when kept as a pair. Rejected (false) when the
   * fix's pose time t - gpsLatencyS lies more than 1 s outside the pose history (stale or future fix).
   */
  addGps(t, e, n, accuracyM) {
    if (!(accuracyM > 0) || accuracyM > this.o.gpsMaxAccM) return false;
    const tp = t - this.o.gpsLatencyS * 1000;
    if (!this.poses.length || tp < this.poses[0].t - 1000 || tp > this.poses[this.poses.length - 1].t + 1000) return false;
    const uv = xrToUv(positionAt(this.poses, tp));
    const prev = this.gps[this.gps.length - 1];
    if (prev && Math.hypot(uv[0] - prev.p[0], uv[1] - prev.p[1]) < this.o.gpsMinMoveM
        && t - prev.t < this.o.gpsMinDtS * 1000) {
      // Too close to the last kept pair: keep whichever fix is more accurate.
      if (accuracyM < prev.acc) this.gps[this.gps.length - 1] = { t, p: uv, q: [e, n], acc: accuracyM };
      this.latestGps = { t, q: [e, n], acc: accuracyM, p: uv };
      return false;
    }
    this.gps.push({ t, p: uv, q: [e, n], acc: accuracyM });
    const cutoff = t - this.o.gpsMaxAgeS * 1000;
    while (this.gps.length && this.gps[0].t < cutoff) this.gps.shift();
    this.latestGps = { t, q: [e, n], acc: accuracyM, p: uv };
    return true;
  }

  /** Landmark: XR ground point [x, y, z] (hit-test/anchor) matched to a site ENU point [e, n]. */
  setLandmark(id, xrPoint, en, { sigma = this.o.landmarkSigmaM, label = '' } = {}) {
    this.landmarks.set(id, { p: xrToUv(xrPoint), y: xrPoint[1], q: en, sigma, label });
  }
  removeLandmark(id) { this.landmarks.delete(id); }
  clearLandmarks() { this.landmarks.clear(); }
  /** Forget everything except the XR pose history (the "Recalibrate" button). */
  reset() {
    this.gps = []; this.latestGps = null; this.headings = []; this.landmarks.clear();
    this.compassIgnored = false; this.shown = null; this.last = null; this.headingObs = null;
    this.target = null; this.held = false;
  }

  /**
   * The XR reference space was reset (XRReferenceSpace 'reset' event): every stored XR coordinate is
   * void. Clears everything, pose history included.
   * @returns {{id, label, q: [e, n]}[]}  the dropped landmarks, so the UI can ask to re-mark them
   */
  onFrameReset() {
    const dropped = [...this.landmarks].map(([id, l]) => ({ id, label: l.label, q: l.q }));
    this.reset();
    this.poses = [];
    return dropped;
  }

  compass() {
    return compassPrior(this.headings, { floorDeg: this.o.compassFloorDeg });
  }

  landmarkSpanM() {
    const pts = [...this.landmarks.values()].map((l) => l.q);
    let best = 0;
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++)
      best = Math.max(best, Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]));
    return best;
  }

  /**
   * Current best transform.
   * @returns {null | {T, sigmaThetaDeg, sigmaPosM, source, locked, quality, rms, nGps, nLandmarks,
   *   compass, compassConflictDeg, skyline}}
   */
  estimate(t) {
    const o = this.o;
    const comp = this.compass();
    const lms = [...this.landmarks.values()].map((l) => ({ p: l.p, q: l.q, w: 1 / l.sigma ** 2 }));
    const locked = lms.length >= 2 && this.landmarkSpanM() >= o.lockSpanM;
    const inflate = this.gpsInflation();
    const gpsPairs = locked ? [] : this.gps.map((g) => ({ p: g.p, q: g.q, w: 1 / (g.acc ** 2 * inflate) }));
    const pairs = [...lms, ...gpsPairs];
    // Compass prior: unused once landmarks lock the fit, dropped when it conflicts with a confident
    // compass-free fit. Re-evaluated on every call; not ignored when the check cannot be made.
    // With a compass, fewer than 2 pairs always keep the prior, so the free fit is not needed.
    // Heading observation (skyline): sigma grown with age; dropped when a confident free fit disagrees.
    const ho = this.headingObs;
    const obs = ho ? { ...ho, ageS: Number.isFinite(t) ? Math.max(0, (t - ho.t) / 1000) : 0 } : null;
    if (obs) {
      obs.sigmaDeg = Math.hypot(ho.sigmaDeg, (o.headingObsDriftDegPerMin * obs.ageS) / 60);
      obs.w = 1 / (obs.sigmaDeg * D2R) ** 2;
    }
    const free = pairs.length >= (comp || obs ? 2 : 1) ? solveRobust(pairs, null) : null;
    const confident = free && pairs.length >= 2 && free.sigmaTheta < o.conflictGateDeg * D2R;
    let obsConflictDeg = null, obsIgnored = false;
    if (obs && confident) {
      obsConflictDeg = wrapPi(obs.theta - free.theta) * R2D;
      obsIgnored = Math.abs(obsConflictDeg) > 3 * Math.hypot(obs.sigmaDeg, free.sigmaTheta * R2D);
    }
    const obsUsed = obs && !obsIgnored;
    let compassConflictDeg = null;
    this.compassIgnored = false;
    if (comp && confident) {
      compassConflictDeg = wrapPi(comp.theta - free.theta) * R2D;
      const sig = Math.hypot(comp.sigmaDeg, free.sigmaTheta * R2D);
      this.compassIgnored = Math.abs(compassConflictDeg) > 3 * sig;
    }
    if (comp && obsUsed && !this.compassIgnored) {
      // The compass must also agree with the heading observation.
      const d = wrapPi(comp.theta - obs.theta) * R2D;
      if (Math.abs(d) > 3 * Math.hypot(comp.sigmaDeg, obs.sigmaDeg)) {
        this.compassIgnored = true;
        compassConflictDeg ??= d;
      }
    }
    // Rotation prior: compass and/or heading observation, combined as a product of Gaussians.
    let prior = comp && !locked && !this.compassIgnored ? { theta: comp.theta, w: comp.w } : null;
    if (obsUsed) {
      prior = prior
        ? { theta: wrapPi(obs.theta + (wrapPi(prior.theta - obs.theta) * prior.w) / (prior.w + obs.w)), w: prior.w + obs.w }
        : { theta: obs.theta, w: obs.w };
    }
    let sol = prior ? (pairs.length ? solveRobust(pairs, prior) : null) : free;
    if (!sol && prior && this.latestGps && this.poses.length) {
      // Instant start: prior rotation (compass / heading observation), translation from the latest fix.
      // (compassIgnored by a free fit cannot happen here: that fit would have been used instead.)
      const T = { theta: prior.theta, te: 0, tn: 0 };
      const en = applyT(T, this.latestGps.p);
      T.te = this.latestGps.q[0] - en[0]; T.tn = this.latestGps.q[1] - en[1];
      sol = { ...T, sigmaTheta: 1 / Math.sqrt(prior.w), sumW: 1 / this.latestGps.acc ** 2,
              centroidUv: this.latestGps.p, rms: 0, n: 1 };
    }
    if (!sol) return (this.last = null);
    const user = this.poses.length ? xrToUv(this.poses[this.poses.length - 1].p) : sol.centroidUv;
    const sigmaPosM = positionSigmaAt(sol, user);
    const sigmaThetaDeg = sol.sigmaTheta * R2D;
    const source = lms.length ? 'landmarks' : obsUsed ? obs.source : this.gps.length >= 2 ? 'walk' : 'compass';
    const quality = sigmaPosM < 0.5 && sigmaThetaDeg < 1.5 ? 'precise'
      : sigmaPosM < 2.5 && sigmaThetaDeg < 5 ? 'good' : 'rough';
    const est = {
      T: { theta: sol.theta, te: sol.te, tn: sol.tn },
      sigmaThetaDeg, sigmaPosM, source, locked, quality, rms: sol.rms,
      nGps: this.gps.length, nLandmarks: lms.length,
      compass: comp, compassIgnored: this.compassIgnored, compassConflictDeg,
      skyline: obs ? { deg: obs.theta * R2D, sigmaDeg: obs.sigmaDeg, ageS: obs.ageS, source: obs.source,
                       ignored: obsIgnored, conflictDeg: obsConflictDeg } : null,
      monitor: locked ? this.monitor(sol, t) : null,
      // Fit terms for positionSigmaAt at other points (estimateSigmaAt: sigma at a target hotspot).
      fit: { sumW: sol.sumW, centroidUv: sol.centroidUv, sigmaTheta: sol.sigmaTheta },
      t,
    };
    return (this.last = est);
  }

  /** Weight divisor for GPS pairs: n kept fixes over a span of s seconds carry ~1 + s/gpsCorrS samples. */
  gpsInflation() {
    const g = this.gps;
    if (g.length < 2) return this.o.gpsInflate;
    const spanS = (g[g.length - 1].t - g[0].t) / 1000;
    return Math.max(this.o.gpsInflate, g.length / (1 + spanS / this.o.gpsCorrS));
  }

  /** In lock mode: mean GPS residual over the monitorWindowS before t (ms, required) and whether it is significant. */
  monitor(T, t) {
    if (!Number.isFinite(t)) throw new TypeError('Calibrator.monitor: t (ms) is required');
    const from = t - this.o.monitorWindowS * 1000;
    const recent = this.gps.filter((g) => g.t >= from);
    if (recent.length < 3) return { n: recent.length, offsetM: null, suspicious: false };
    let de = 0, dn = 0, w = 0;
    for (const g of recent) {
      const en = applyT(T, g.p); const wi = 1 / g.acc ** 2;
      de += wi * (g.q[0] - en[0]); dn += wi * (g.q[1] - en[1]); w += wi;
    }
    const offsetM = Math.hypot(de / w, dn / w);
    // Correlated GPS: the window holds only ~1 + windowS / gpsCorrS independent fixes, so the
    // weighted mean's variance 1/w (n independent fixes) grows by n / nEff.
    const nEff = Math.min(recent.length, 1 + this.o.monitorWindowS / this.o.gpsCorrS);
    const sigma = Math.sqrt(recent.length / (w * nEff));
    return { n: recent.length, offsetM, suspicious: offsetM > 3 * Math.max(sigma, 2) };
  }

  /**
   * Smoothed transform to draw. It moves towards a committed target at most rateM / rateDeg per second at the
   * user; the target follows the latest estimate only past the deadband (holdMinM.. / holdMinDeg..) or when
   * the estimate got clearly better (holdBetter). snap = true jumps to the estimate immediately (landmark
   * confirm, skyline lock, recalibrate), also while held. Held (setHold): the shown transform stays where it
   * is, so only the XR tracking moves the overlay; drift() reports how far the estimate has gone.
   */
  step(dtS, { snap = false } = {}) {
    const est = this.last;
    if (!est) return this.shown;
    if (!this.shown || snap) {
      this.target = { T: { ...est.T }, sigmaPosM: est.sigmaPosM, sigmaThetaDeg: est.sigmaThetaDeg };
      return (this.shown = { ...est.T });
    }
    if (this.held) return this.shown;
    const o = this.o;
    const user = this.userUv();
    const tg = this.target;
    const d = tg ? diffAt(tg.T, est.T, user) : null;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    if (!tg || d.dM > clamp(o.holdK * est.sigmaPosM, o.holdMinM, o.holdMaxM)
        || d.dDeg > clamp(o.holdK * est.sigmaThetaDeg, o.holdMinDeg, o.holdMaxDeg)
        || est.sigmaPosM < o.holdBetter * tg.sigmaPosM || est.sigmaThetaDeg < o.holdBetter * tg.sigmaThetaDeg) {
      this.target = { T: { ...est.T }, sigmaPosM: est.sigmaPosM, sigmaThetaDeg: est.sigmaThetaDeg };
    }
    this.shown = stepToward(this.shown, this.target.T, user, o.rateM * dtS, o.rateDeg * D2R * dtS);
    return this.shown;
  }

  /** Hold the drawn transform (true) or let it follow the estimate again (false; it glides, no jump). */
  setHold(on) {
    this.held = !!on;
    if (!on && this.last) this.target = { T: { ...this.last.T }, sigmaPosM: this.last.sigmaPosM, sigmaThetaDeg: this.last.sigmaThetaDeg };
  }

  /** How far the latest estimate is from the drawn transform: {dM at the user, dDeg} or null. */
  drift() {
    return this.shown && this.last ? diffAt(this.shown, this.last.T, this.userUv()) : null;
  }

  userUv() { return this.poses.length ? xrToUv(this.poses[this.poses.length - 1].p) : [0, 0]; }

  /** Serializable state (localStorage per site). XR frames differ between sessions, so only the
   *  landmarks' ENU points and labels are worth keeping; the transform itself is per session. */
  toJSON() {
    return { landmarks: [...this.landmarks].map(([id, l]) => ({ id, q: l.q, label: l.label, sigma: l.sigma })) };
  }
}
