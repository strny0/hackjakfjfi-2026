// Synthetic session log with known truth (same format as Recorder.toJSON()), for replaying the calibrator.
//
// A walker follows ENU waypoints at constant speed. The XR frame is consistent with calib.js:
//   XR uv = invApplyT(truthT, enu) * (1 + scaleErr), x = u, z = -v;   XR yaw = enu heading + theta (deg) + drift.
// GPS: truth position (lagged by latencyS) + AR(1) noise per axis (sigmaM, time constant tauS) at 1 Hz.
// Compass: true heading + biasDeg + white noise sigmaDeg at rateHz.
// Landmarks: XR point = truth inverse of the map point + 0.15 m noise, event at atS.

import { invApplyT, R2D, wrap360 } from '../core/calib.js';
import { enuToLl } from '../core/geo.js';
import { yawQuaternion } from '../core/fusion.js';

/** Seeded N(0,1) generator (mulberry32 + Box-Muller). */
export function gaussRng(seed) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
}

/**
 * @param {object} o
 * @param {number} o.seed
 * @param {{theta:number, te:number, tn:number}} o.truthT  theta in rad
 * @param {number[][]} o.path  ENU waypoints [e, n]; a single point = standing still
 * @param {number} [o.speed=1.2]  m/s
 * @param {number} [o.durationS]  default path time + 5 s
 * @param {number} [o.facingDeg=0]  heading while standing still
 * @param {{sigmaM?, tauS?, acc?, dropouts?: number[][], latencyS?}} [o.gps]  null = no GPS
 * @param {{biasDeg?, sigmaDeg?, rateHz?}} [o.compass]  null = no compass
 * @param {{yawDriftDegPerMin?, scaleErr?, poseHz?}} [o.xr]
 * @param {{e:number, n:number, atS:number}[]} [o.landmarks]
 * @param {{lat:number, lon:number}|null} [o.origin]  geo origin for lat/lon (null = omit)
 */
export function synthWalk(o) {
  const g = gaussRng(o.seed ?? 1);
  const T = o.truthT;
  const speed = o.speed ?? 1.2;
  const path = o.path?.length ? o.path : [[0, 0]];
  const origin = o.origin === undefined ? { lat: 50, lon: 14 } : o.origin;
  const gpsO = o.gps === null ? null : { sigmaM: 3, tauS: 20, dropouts: [], latencyS: 0.5, ...o.gps };
  const cmpO = o.compass === null ? null : { biasDeg: 0, sigmaDeg: 5, rateHz: 5, ...o.compass };
  const xr = { yawDriftDegPerMin: 0, scaleErr: 0, poseHz: 10, ...o.xr };

  // Polyline with cumulative length.
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  const total = cum[cum.length - 1];
  const durationS = o.durationS ?? total / speed + 5;

  const walker = (tS) => {
    const s = Math.min(total, speed * tS);
    if (path.length < 2) return { e: path[0][0], n: path[0][1], hdg: o.facingDeg ?? 0 };
    let i = 1;
    while (i < path.length - 1 && cum[i] < s) i++;
    const [a, b] = [path[i - 1], path[i]];
    const f = cum[i] > cum[i - 1] ? Math.min(1, (s - cum[i - 1]) / (cum[i] - cum[i - 1])) : 0;
    const hdg = wrap360(Math.atan2(b[0] - a[0], b[1] - a[1]) * R2D);
    return { e: a[0] + f * (b[0] - a[0]), n: a[1] + f * (b[1] - a[1]), hdg };
  };
  const toXrUv = (en) => { const uv = invApplyT(T, en); const k = 1 + xr.scaleErr; return [uv[0] * k, uv[1] * k]; };
  const yawAt = (tS, hdg) => hdg + T.theta * R2D + (xr.yawDriftDegPerMin * tS) / 60;
  const ll = (e, n) => (origin ? enuToLl(e, n, origin) : {});

  const events = [];
  const add = (tS, evt) => events.push({ t: Math.round(tS * 1000), ...evt });

  // XR poses.
  const dtPose = 1 / xr.poseHz;
  for (let tS = 0; tS <= durationS + 1e-9; tS += dtPose) {
    const w = walker(tS);
    const [u, v] = toXrUv([w.e, w.n]);
    const yaw = wrap360(yawAt(tS, w.hdg));
    add(tS, { k: 'pose', p: [u, 1.5, -v], q: Array.from(yawQuaternion(yaw)), yaw });
  }

  // GPS at 1 Hz with AR(1) correlated noise.
  if (gpsO) {
    const phi = Math.exp(-1 / gpsO.tauS), inn = Math.sqrt(1 - phi * phi) * gpsO.sigmaM;
    let ne = gpsO.sigmaM * g(), nn = gpsO.sigmaM * g();
    for (let tS = 1; tS <= durationS + 1e-9; tS += 1) {
      ne = phi * ne + inn * g(); nn = phi * nn + inn * g();
      if (gpsO.dropouts.some(([a, b]) => tS >= a && tS <= b)) continue;
      const w = walker(Math.max(0, tS - gpsO.latencyS));
      const e = w.e + ne, n = w.n + nn;
      add(tS, { k: 'gps', ...ll(e, n), acc: gpsO.acc ?? gpsO.sigmaM, e, n });
    }
  }

  // Compass.
  if (cmpO) {
    for (let tS = 0; tS <= durationS + 1e-9; tS += 1 / cmpO.rateHz) {
      const w = walker(tS);
      const deg = wrap360(w.hdg + cmpO.biasDeg + cmpO.sigmaDeg * g());
      add(tS, { k: 'heading', deg, yaw: wrap360(yawAt(tS, w.hdg)), src: 'synth' });
    }
  }

  // Landmarks.
  (o.landmarks ?? []).forEach((lm, i) => {
    const [u, v] = toXrUv([lm.e, lm.n]);
    add(lm.atS, { k: 'landmark', id: `L${i}`, p: [u + 0.15 * g(), 0, -(v + 0.15 * g())], e: lm.e, n: lm.n, ...ll(lm.e, lm.n), sigma: 0.3, label: `synthetic ${i}` });
  });

  events.sort((a, b) => a.t - b.t);
  return {
    v: 1,
    meta: { site: 'synth', mode: 'synth', ua: 'synth-walk', startedAt: 0, truth: { ...T }, seed: o.seed },
    events,
  };
}
