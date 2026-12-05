// Pure sensor fusion (Node-importable, no DOM / THREE): GPS + compass -> smoothed ENU pose,
// plus the device-orientation quaternion maths used by camera AR.
// Frames: ENU metres (e east, n north); three.js world x = e, y = up, z = -n; camera looks along -z.
// Times are milliseconds (Geolocation timestamps / performance.now()).

const D2R = Math.PI / 180;
const MAX_EXTRAPOLATE_S = 2;   // pose(t) never runs ahead of the last fix by more than this
const RESET_AFTER_S = 30;      // a fix after a longer gap re-initialises the filter
const INIT_VEL_VAR = 4;        // (m/s)^2: walking speed unknown at start
// Adaptive process noise: q = processNoise * scale. While innovations are consistent with the GPS
// accuracy the scale decays (standing still / straight walk -> long averaging, steady overlay). A
// manoeuvre (start, stop, turn) is detected either as one large innovation (NIS, chi-square 2 dof) or as a
// persistent bias (EWMA of normalised innovations, lambda) and raises the scale again.
const ADAPT = { qScaleMin: 1e-4, decay: 0.85, gate: 13.8, biasGate: 9.21, lambda: 0.3, bump: 10 };

// Compass-minus-gyro offset gating (est., tune on logs). Samples beyond innovationDeg of the offset are rejected;
// continuous rejection longer than reseedS (reseedDisturbedS while flagged disturbed) re-seeds the offset.
// Disturbed = fast (fastTauS) vs slow (slowTauS) average of the raw offset differ by > rateDeg; clears below clearDeg.
const COMPASS_GATE = { innovationDeg: 20, reseedS: 5, reseedDisturbedS: 30, fastTauS: 1, slowTauS: 20, rateDeg: 8, clearDeg: 4, acceptS: 1 };

export const wrap360 = (d) => ((d % 360) + 360) % 360;
export const wrap180 = (d) => { const x = wrap360(d); return x > 180 ? x - 360 : x; };

/** One axis of a constant-velocity Kalman filter: state [p, v], covariance [[a, b], [b, c]]. */
class Axis {
  constructor(p, r) { this.p = p; this.v = 0; this.a = r; this.b = 0; this.c = INIT_VEL_VAR; }
  predict(dt, q) {
    const { a, b, c } = this;
    this.p += this.v * dt;
    // P = F P F' + Q, F = [[1, dt], [0, 1]], Q = q [[dt^3/3, dt^2/2], [dt^2/2, dt]] (white acceleration)
    this.a = a + 2 * dt * b + dt * dt * c + q * dt * dt * dt / 3;
    this.b = b + dt * c + q * dt * dt / 2;
    this.c = c + q * dt;
  }
  /** Returns the normalised innovation y / sqrt(S) (before the update). */
  update(z, r) {
    const s = this.a + r;
    const k0 = this.a / s, k1 = this.b / s;
    const y = z - this.p;
    const u = y / Math.sqrt(s);
    this.p += k0 * y; this.v += k1 * y;
    const { a, b, c } = this;
    this.a = (1 - k0) * a; this.b = (1 - k0) * b; this.c = c - k1 * b;
    return u;
  }
}

/**
 * 2D constant-velocity Kalman filter on (e, n, ve, vn), measurement noise = accuracy^2;
 * heading by circular low-pass (alpha per sample, 359 -> 0 wrap safe); manual offset applied last.
 * addHeading(deg, t, refYawDeg): when a smooth gyro-based yaw of the same quantity (arbitrary zero) is
 * given, the low-pass runs on the compass-minus-gyro offset instead (complementary filter: no lag when
 * turning, no drift).
 */
export class GpsCompassFusion {
  constructor({ processNoise = 0.5, headingAlpha = 0.15, adapt = {} } = {}) {
    this.q = processNoise;
    this.adapt = { ...ADAPT, ...adapt };
    this.alpha = headingAlpha;
    this.x = null; this.y = null; this.t = null; this.qScale = 1; this.bias = [0, 0];
    this.heading = null; this.offset = null; this.refYaw = null;
    this.disturbed = false; this.offFast = null; this.offSlow = null; this.offT = null; this.rejectSince = null; this.acceptSince = null;
    this.manual = { de: 0, dn: 0, dyawDeg: 0 };
  }

  addGps({ e, n, accuracyM, t }) {
    if (![e, n, t].every(Number.isFinite)) return;
    const r = Math.max(Number.isFinite(accuracyM) && accuracyM > 0 ? accuracyM : 10, 0.5) ** 2;
    if (!this.x || (t - this.t) / 1000 > RESET_AFTER_S) {
      this.x = new Axis(e, r); this.y = new Axis(n, r); this.t = t; this.qScale = 1; this.bias = [0, 0];
      return;
    }
    const dt = Math.max(0, (t - this.t) / 1000);
    const q = this.q * this.qScale;
    this.x.predict(dt, q); this.y.predict(dt, q);
    const ux = this.x.update(e, r), uy = this.y.update(n, r);
    const A = this.adapt;
    const b = this.bias;
    b[0] += A.lambda * (ux - b[0]); b[1] += A.lambda * (uy - b[1]);
    const biasStat = (b[0] * b[0] + b[1] * b[1]) * (2 - A.lambda) / A.lambda;
    const manoeuvre = ux * ux + uy * uy > A.gate || biasStat > A.biasGate;
    this.qScale = manoeuvre ? Math.min(1, this.qScale * A.bump) : Math.max(A.qScaleMin, this.qScale * A.decay);
    this.t = Math.max(this.t, t);
  }

  addHeading(deg, t, refYawDeg) {
    if (!Number.isFinite(deg)) return;
    if (Number.isFinite(refYawDeg)) {
      const off = wrap180(deg - refYawDeg);
      if (this.offset == null) this._seedOffset(off, t);
      else if (this._gateOffset(off, t)) this.offset = wrap180(this.offset + this.alpha * wrap180(off - this.offset));
      this.refYaw = refYawDeg;
      this.heading = wrap360(refYawDeg + this.offset);
      return;
    }
    // Absolute-only path: no gyro reference, so a real turn and a magnetic disturbance look alike; no gating here.
    this.offset = null; this.disturbed = false;
    this.heading = this.heading == null ? wrap360(deg) : wrap360(this.heading + this.alpha * wrap180(deg - this.heading));
  }

  _seedOffset(off, t) {
    this.offset = off; this.offFast = off; this.offSlow = off; this.offT = t;
    this.disturbed = false; this.rejectSince = null; this.acceptSince = null;
  }

  /** Magnetic-disturbance gating of the compass-minus-gyro offset sample. True = accept it into the offset filter. */
  _gateOffset(off, t) {
    const G = COMPASS_GATE;
    const dt = Number.isFinite(t) && Number.isFinite(this.offT) ? Math.max(0, (t - this.offT) / 1000) : 0;
    this.offT = Number.isFinite(t) ? t : this.offT;
    this.offFast = wrap180(this.offFast + (1 - Math.exp(-dt / G.fastTauS)) * wrap180(off - this.offFast));
    // Static fields cannot change compass-minus-gyro, so a fast move away from the slow average is a disturbance.
    const rate = Math.abs(wrap180(this.offFast - this.offSlow));
    if (rate > G.rateDeg) this.disturbed = true; else if (rate < G.clearDeg) this.disturbed = false;

    const rejected = Math.abs(wrap180(off - this.offset)) > G.innovationDeg;
    if (rejected) {
      this.rejectSince ??= t; this.acceptSince = null;
      const limit = this.disturbed ? G.reseedDisturbedS : G.reseedS;
      if ((t - this.rejectSince) / 1000 > limit) { this._seedOffset(off, t); return false; }
    } else {
      // A lone in-gate outlier of noise inside a disturbance must not restart the rejection clock.
      this.acceptSince ??= t;
      if ((t - this.acceptSince) / 1000 > G.acceptS) this.rejectSince = null;
    }
    // The slow reference only ingests trusted samples, so it does not chase a disturbance.
    if (!rejected && !this.disturbed) this.offSlow = wrap180(this.offSlow + (1 - Math.exp(-dt / G.slowTauS)) * wrap180(off - this.offSlow));
    return !rejected && !this.disturbed;
  }

  /** True while the compass looks magnetically disturbed (offset frozen at its last good value). */
  compassDisturbed() { return this.disturbed; }

  /** Filtered compass-minus-gyro offset (deg), or null when no gyro reference was given. */
  headingOffsetDeg() { return this.offset; }

  setManualOffset({ de = 0, dn = 0, dyawDeg = 0 } = {}) { this.manual = { de, dn, dyawDeg }; }
  manualOffset() { return { ...this.manual }; }

  /** pose(t?) -> {e, n, headingDeg, accuracyM}; with t, position is extrapolated (<= 2 s) to time t. */
  pose(t) {
    const m = this.manual;
    const heading = this.heading == null ? null : wrap360(this.heading + m.dyawDeg);
    if (!this.x) return { e: null, n: null, headingDeg: heading, accuracyM: null };
    const dt = Number.isFinite(t) ? Math.min(MAX_EXTRAPOLATE_S, Math.max(0, (t - this.t) / 1000)) : 0;
    return {
      e: this.x.p + this.x.v * dt + m.de,
      n: this.y.p + this.y.v * dt + m.dn,
      headingDeg: heading,
      accuracyM: Math.sqrt(Math.max(this.x.a, this.y.a)),
    };
  }
}

// ---- One-tap anchor on known points (camera AR manual offset {de, dn, dyawDeg}) ------------------------

/** Bearing (deg, 0 = north, clockwise) from ENU point a {e, n} to b. */
export const enBearingDeg = (a, b) => wrap360(Math.atan2(b.e - a.e, b.n - a.n) / D2R);

/** "I'm standing at pt": the manual offset that moves the shown position cur {e, n} (offset included) onto
 *  pt {e, n}. The heading correction is kept. */
export function standAtOffset(off, cur, pt) {
  return { de: (off.de || 0) + pt.e - cur.e, dn: (off.dn || 0) + pt.n - cur.n, dyawDeg: off.dyawDeg || 0 };
}

/** Standing at a, the view centre aimed at b: the manual offset whose yaw turns the shown heading (offset
 *  included) into the a-to-b bearing; the yaw is wrapped to +-180. Position is kept. */
export function aimAtOffset(off, shownHeadingDeg, a, b) {
  return { de: off.de || 0, dn: off.dn || 0, dyawDeg: wrap180((off.dyawDeg || 0) + enBearingDeg(a, b) - shownHeadingDeg) };
}

// ---- Orientation quaternions ([x, y, z, w], three.js world frame) ------------------------------------

export function quatMul(a, b) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [
    ax * bw + aw * bx + ay * bz - az * by,
    ay * bw + aw * by + az * bx - ax * bz,
    az * bw + aw * bz + ax * by - ay * bx,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function eulerYXZ(x, y, z) {
  const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2);
  const s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
  return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 - s1 * s2 * c3, c1 * c2 * c3 + s1 * s2 * s3];
}

const axisAngle = (ax, ay, az, rad) => { const s = Math.sin(rad / 2); return [ax * s, ay * s, az * s, Math.cos(rad / 2)]; };
const Q_DEVICE_TO_CAMERA = axisAngle(1, 0, 0, -Math.PI / 2); // camera looks out of the back of the device

/** W3C DeviceOrientation (alpha, beta, gamma in deg; alpha 0 = north if absolute) + screen angle -> camera quaternion.
 *  Same convention as three.js' former DeviceOrientationControls. */
export function orientationQuaternion(alpha, beta, gamma, screenAngleDeg = 0) {
  const q = quatMul(eulerYXZ(beta * D2R, alpha * D2R, -gamma * D2R), Q_DEVICE_TO_CAMERA);
  return quatMul(q, axisAngle(0, 0, 1, -screenAngleDeg * D2R));
}

/** Rotation about world up that turns the view clockwise (seen from above) by deg, i.e. adds deg to heading. */
export function yawQuaternion(deg) { return axisAngle(0, 1, 0, -deg * D2R); }

/** Camera with given heading (0 = north, clockwise) and pitch (negative = looking down), no roll. */
export function poseQuaternion(headingDeg, pitchDeg = 0) { return eulerYXZ(pitchDeg * D2R, -headingDeg * D2R, 0); }

/** Compass heading of the camera's viewing direction (-z rotated by q), deg in [0, 360). */
export function quatHeadingDeg(q) {
  const [x, y, z, w] = q;
  // v = q * (0, 0, -1)
  const fx = -2 * (x * z + w * y);
  const fz = -(1 - 2 * (x * x + y * y));
  return wrap360(Math.atan2(fx, -fz) / D2R);
}

/** Pitch of the viewing direction in degrees (negative = looking down). */
export function quatPitchDeg(q) {
  const [x, y, z, w] = q;
  const fy = -2 * (y * z - w * x);
  return Math.asin(Math.max(-1, Math.min(1, fy))) / D2R;
}
