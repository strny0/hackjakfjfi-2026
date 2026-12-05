// First-person walker shared by the Cesium simulator and the REALMAP splat viewer (Node-importable):
// WASD/arrow stepping, simulated GPS noise through the AR fusion path, and route corridor helpers.
import { enuToLl, llToEnu } from './geo.js';
import { GpsCompassFusion } from './fusion.js';

export const WALK_MPS = 1.4;
export const RUN_FACTOR = 3;
export const YAW_DPS = 70;      // arrow keys
export const PITCH_DPS = 45;
export const DRAG_DEG_PER_PX = 0.2;
export const GPS_SIGMA_M = 3;
export const WALK_KEYS = /^(Key[WASD]|Arrow(Up|Down|Left|Right)|ShiftLeft|ShiftRight|KeyQ|KeyE)$/;
const D2R = Math.PI / 180;

const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

export const STICK_DEAD = 0.12;  // touch stick dead zone (fraction of its radius)
export const STICK_RUN = 0.95;   // stick pushed to the rim = run

/** Advance walker state s {e, n, headingDeg, pitchDeg} by dt seconds for the pressed key codes.
 *  stick (optional, touch): {x: right, y: forward}, each in [-1, 1]; used when no WASD key is down. */
export function stepWalk(s, keys, dt, stick = null) {
  let fwd = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
  let side = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
  let speed = WALK_MPS * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? RUN_FACTOR : 1);
  const mag = stick ? Math.min(1, Math.hypot(stick.x, stick.y)) : 0;
  if (!fwd && !side && mag > STICK_DEAD) {
    fwd = stick.y; side = stick.x;
    speed = WALK_MPS * (mag >= STICK_RUN ? RUN_FACTOR : (mag - STICK_DEAD) / (STICK_RUN - STICK_DEAD));
  }
  if (fwd || side) {
    const v = speed * dt / Math.hypot(fwd, side);
    const h = s.headingDeg * D2R;
    s.e += v * (fwd * Math.sin(h) + side * Math.cos(h));
    s.n += v * (fwd * Math.cos(h) - side * Math.sin(h));
  }
  const yaw = (keys.has('ArrowRight') || keys.has('KeyE') ? 1 : 0) - (keys.has('ArrowLeft') || keys.has('KeyQ') ? 1 : 0);
  const pit = (keys.has('ArrowUp') ? 1 : 0) - (keys.has('ArrowDown') ? 1 : 0);
  s.headingDeg = (s.headingDeg + yaw * YAW_DPS * dt + 360) % 360;
  s.pitchDeg = Math.max(-89, Math.min(60, s.pitchDeg + pit * PITCH_DPS * dt));
}

// --- Simulated GPS noise hook ------------------------------------------------------------------------
// Same fusion path as camera AR (fusion.js): simulated GPS fixes (σ = 3 m, 1 Hz) and the exact simulated
// compass go into GpsCompassFusion; the fused pose (extrapolated to now) comes out. Off: exact pose.
export function makeGpsSimulator() {
  let fusion = null, origin = null, tFix = -Infinity;
  return {
    fusePose(truth, nowMs, noiseOn) {
      if (!noiseOn) { fusion = null; return { ...truth, accuracyM: 0 }; }
      if (!fusion) { fusion = new GpsCompassFusion(); origin = { lat: truth.lat, lon: truth.lon }; tFix = -Infinity; }
      fusion.addHeading(truth.headingDeg, nowMs);
      if (nowMs - tFix >= 1000) {
        const p = llToEnu(truth.lat, truth.lon, origin);
        fusion.addGps({ e: p.e + gauss() * GPS_SIGMA_M, n: p.n + gauss() * GPS_SIGMA_M, accuracyM: GPS_SIGMA_M, t: nowMs });
        tFix = nowMs;
      }
      const f = fusion.pose(nowMs);
      const ll = enuToLl(f.e, f.n, origin);
      return { ...truth, lat: ll.lat, lon: ll.lon, headingDeg: f.headingDeg, accuracyM: GPS_SIGMA_M, fusedAccuracyM: f.accuracyM, truth: { lat: truth.lat, lon: truth.lon } };
    },
  };
}

// --- Route corridor (REALMAP) --------------------------------------------------------------------------
/** Nearest point on the route polyline [[x, y, z], ...] to (x, y): {x, y, z (interpolated), dist, i, t}. */
export function routeProject(route, x, y) {
  let best = { x: route[0][0], y: route[0][1], z: route[0][2], dist: Infinity, i: 0, t: 0 };
  for (let i = 0; i + 1 < route.length; i++) {
    const [ax, ay, az] = route[i], [bx, by, bz] = route[i + 1];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    const px = ax + t * dx, py = ay + t * dy, d = Math.hypot(x - px, y - py);
    if (d < best.dist) best = { x: px, y: py, z: az + t * (bz - az), dist: d, i, t };
  }
  if (route.length === 1) best.dist = Math.hypot(x - best.x, y - best.y);
  return best;
}

/** (x, y) pulled back to within maxDist of the route; returns {x, y, z (route ground at the projection)}. */
export function clampToCorridor(route, x, y, maxDist) {
  const p = routeProject(route, x, y);
  if (p.dist <= maxDist) return { x, y, z: p.z };
  const k = maxDist / p.dist;
  return { x: p.x + (x - p.x) * k, y: p.y + (y - p.y) * k, z: p.z };
}
