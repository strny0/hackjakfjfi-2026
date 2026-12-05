// Pure helpers for WebXR AR (Node-importable, no DOM / three.js): AR mode choice, session init, ground
// height from hit tests, the simulated XR tracking used by ?xrsim=1, and the user's site pose from T.
// Frames as in calib.js: XR local-floor (y up), uv = (x, -z), ENU about the site origin.
import { R2D, applyT, enuHeadingDeg, invApplyT, xrToUv } from '../core/calib.js';
import { enuToLl } from '../core/geo.js';
import { orientationQuaternion, poseQuaternion, quatHeadingDeg, quatPitchDeg } from '../core/fusion.js';
import { t } from '../i18n/i18n.js';

export const XR_REQUIRED = ['local-floor'];
export const XR_OPTIONAL = ['hit-test', 'dom-overlay', 'camera-access']; // camera-access: skyline auto align (skyline.js)

/** Must be called synchronously inside a user gesture (click): immersive sessions need transient activation. */
export function requestArSession(overlayRoot) {
  return navigator.xr.requestSession('immersive-ar', {
    requiredFeatures: XR_REQUIRED, optionalFeatures: XR_OPTIONAL, domOverlay: { root: overlayRoot },
  });
}

/**
 * Which AR implementation to use, and why (shown on the start screen).
 * tryXr: request a WebXR session even though the support check said no (or did not answer). For iPhone / iPad,
 * where navigator.xr only exists inside an App Clip (Needle Go) whose check may answer late or wrongly, and for
 * ?xr=1. A failed request falls back to camera AR on the next Start (start.js).
 * @param {{params: URLSearchParams, hasXr: boolean, xrSupported: boolean|null, secure: boolean, ios: boolean, tryXr?: boolean}} env
 * @returns {{mode: 'webxr'|'xrsim'|'basic', reason: string}}
 */
export function chooseArMode({ params, hasXr, xrSupported, secure, ios, tryXr = false }) {
  if (params.get('mode') === 'basic') return { mode: 'basic', reason: t('camera AR forced by ?mode=basic') };
  const sim = params.get('xrsim');
  if (sim != null && sim !== '0') return { mode: 'xrsim', reason: t('WebXR flow with simulated tracking (?xrsim=1)') };
  if (!secure) return { mode: 'basic', reason: t('camera AR: not https, WebXR needs a secure context') };
  if (hasXr && !xrSupported && (tryXr || params.get('xr') === '1')) {
    return { mode: 'webxr', reason: t(xrSupported == null ? 'WebXR AR, trying it (the support check did not answer)' : 'WebXR AR, trying it (the support check said no)') };
  }
  if (ios) return { mode: 'basic', reason: t('camera AR: iOS Safari has no WebXR') };
  if (!hasXr) return { mode: 'basic', reason: t('camera AR: this browser has no WebXR') };
  if (!xrSupported) return { mode: 'basic', reason: t('camera AR: WebXR AR not supported here (no ARCore?)') };
  return { mode: 'webxr', reason: t('WebXR AR (ARCore tracking)') };
}

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}

/** Ground height (XR y) = median of the recent floor hits. */
export class GroundEstimator {
  constructor({ maxN = 60, maxAgeMs = 10000 } = {}) { this.maxN = maxN; this.maxAgeMs = maxAgeMs; this.hits = []; }
  add(t, y) {
    if (!Number.isFinite(y)) return;
    this.hits.push({ t, y });
    if (this.hits.length > this.maxN) this.hits.shift();
  }
  /** Median of hits younger than maxAgeMs; falls back to all kept hits (the ground does not move), else null. */
  value(t) {
    const recent = this.hits.filter((h) => t - h.t <= this.maxAgeMs);
    return median((recent.length ? recent : this.hits).map((h) => h.y));
  }
}

/**
 * Steadier aim point for the reticle and Mark: the per-axis median of the floor hits of the last windowMs that lie
 * within radius m of the newest one. Moving the aim further than radius drops the older hits at once, so the
 * point follows a deliberate move without lag but no longer jitters while held still. Keeps the newest hit's q.
 */
/**
 * Steadies the aim point (reticle and Mark): a One Euro filter on the hit position. Slow aim, strong smoothing
 * (cutoff minCutoff Hz); fast aim, cutoff rises by beta per m/s so the ring follows without lag. A jump farther
 * than jumpM (another surface) or a gap longer than gapMs starts over at the new hit.
 */
export class HitSmoother {
  constructor({ minCutoff = 0.3, beta = 3, dCutoff = 0.5, jumpM = 0.3, gapMs = 300 } = {}) {
    Object.assign(this, { minCutoff, beta, dCutoff, jumpM, gapMs });
    this.reset();
  }
  reset() { this.x = null; this.dx = [0, 0, 0]; this.t = 0; this.n = 0; }
  /** Add a hit {p:[x,y,z], q} at time t (ms); returns the smoothed hit, or null for no hit (and forgets the state). */
  add(t, hit) {
    if (!hit) { this.reset(); return null; }
    const z = hit.p;
    const dt = (t - this.t) / 1000;
    if (!this.x || dt <= 0 || dt * 1000 > this.gapMs || Math.hypot(z[0] - this.x[0], z[1] - this.x[1], z[2] - this.x[2]) > this.jumpM) {
      this.x = [...z]; this.dx = [0, 0, 0]; this.t = t; this.n = 1;
      return { ...hit, p: [...z], n: 1 };
    }
    const alpha = (fc) => { const r = 2 * Math.PI * fc * dt; return r / (r + 1); };
    const ad = alpha(this.dCutoff);
    this.dx = this.dx.map((d, i) => d + ad * ((z[i] - this.x[i]) / dt - d));
    const a = alpha(this.minCutoff + this.beta * Math.hypot(...this.dx));
    this.x = this.x.map((x, i) => x + a * (z[i] - x));
    this.t = t; this.n += 1;
    return { ...hit, p: [...this.x], n: this.n };
  }
}

/** Local +y axis of quaternion q [x, y, z, w] (a hit pose's surface normal). */
export function quatUp(q) {
  const [x, y, z, w] = q;
  return [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
}

/** A hit counts as ground when its surface faces up and lies clearly below the viewer. */
export function isFloorHit(hit, viewerY, { minUp = 0.85, minDropM = 0.4 } = {}) {
  return !!hit && quatUp(hit.q ?? [0, 0, 0, 1])[1] >= minUp && hit.p[1] < viewerY - minDropM;
}

/** Ray from the camera (position p, orientation q, looking along -z) to the plane y = floorY. */
export function floorHit(p, q, floorY = 0, maxM = 40) {
  const [x, y, z, w] = q;
  const fx = -2 * (x * z + w * y), fy = -2 * (y * z - w * x), fz = -(1 - 2 * (x * x + y * y));
  if (fy > -1e-6) return null;
  const s = (floorY - p[1]) / fy;
  if (s < 0 || s > maxM) return null;
  return [p[0] + s * fx, floorY, p[2] + s * fz];
}

/**
 * Simulated XR viewer pose for a walker at true site ENU (e, n), heading/pitch in deg, under the hidden
 * truth transform truthT (uv -> ENU). XR yaw = ENU heading + theta (calib.js convention).
 */
export function simXrPose({ e, n, headingDeg, pitchDeg = 0 }, truthT, eyeM = 1.6) {
  const [u, v] = invApplyT(truthT, [e, n]);
  return { p: [u, eyeM, -v], q: poseQuaternion(headingDeg + truthT.theta * R2D, pitchDeg) };
}

/** AR(1) (exponentially correlated) noise, one axis: sigma (m), time constant tauS; rng() ~ N(0, 1). */
export function makeAr1(sigma, tauS, rng) {
  let x = sigma * rng();
  return (dtS) => {
    const phi = Math.exp(-dtS / tauS);
    x = phi * x + Math.sqrt(1 - phi * phi) * sigma * rng();
    return x;
  };
}

export const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

/** Compass heading of the camera's view from an absolute DeviceOrientation sample; null when not absolute
 *  or when the camera points nearly straight up/down (heading undefined). */
export function cameraHeadingFromOrientation(o, maxPitchDeg = 75) {
  if (!o?.absolute) return null;
  const q = orientationQuaternion(o.alpha, o.beta, o.gamma, o.screenAngle ?? 0);
  if (Math.abs(quatPitchDeg(q)) > maxPitchDeg) return null;
  return quatHeadingDeg(q);
}

/** User pose on the site for XR position p and XR yaw under transform T. */
export function userPoseFromT(T, p, yawDeg, origin) {
  const [e, n] = applyT(T, xrToUv(p));
  return { e, n, headingDeg: enuHeadingDeg(T, yawDeg), ...enuToLl(e, n, origin) };
}

/** Nearest pin {en: [e, n], ...} within maxM of point en, else null. */
export function snapToPin(en, pins, maxM = 2.5) {
  let best = null, bd = maxM;
  for (const p of pins) {
    const d = Math.hypot(p.en[0] - en[0], p.en[1] - en[1]);
    if (d <= bd) { best = p; bd = d; }
  }
  return best;
}
