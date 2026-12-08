// Pure checks on a calibration fit for ar-webxr.js: landmark and GPS residuals, the landmark-vs-GPS conflict rule
// and the ?xrsim=1 error against the hidden truth.
import { R2D, applyT, residuals, wrap180 } from '../core/calib.js';

/**
 * Residuals under transform T: each landmark's (a mis-marked point stands out) and the mean of the recent GPS fixes
 * `gps` ([{p, q, acc}]). gps is null without fixes; accM is their median accuracy (5 m when none is given).
 */
export function landmarkFit(T, landmarks, gps) {
  const lmRes = [...landmarks].map(([id, l]) => {
    const [de, dn] = residuals(T, [{ p: l.p, q: l.q }])[0];
    return { id, r: Math.round(Math.hypot(de, dn) * 100) / 100 };
  });
  if (!gps.length) return { lmRes, gps: null };
  const m = residuals(T, gps).reduce((a, [de, dn]) => a + Math.hypot(de, dn), 0) / gps.length;
  const accs = gps.map((x) => x.acc).filter(Number.isFinite).sort((a, b) => a - b);
  return { lmRes, gps: { m, accM: accs.length ? accs[accs.length >> 1] : 5, n: gps.length } };
}

/** A new landmark puts the user far from where GPS does: beyond 12 m and 3x the fixes' accuracy, over 3+ fixes. */
export const gpsConflict = (g) => !!g && g.n >= 3 && g.m > Math.max(12, 3 * g.accM);

/** Error of the shown transform against the truth at XR position xrP: {m, deg}. */
export function simError(shownT, truthT, xrP) {
  const uv = [xrP[0], -xrP[2]];
  const a = applyT(shownT, uv), b = applyT(truthT, uv);
  return { m: Math.hypot(a[0] - b[0], a[1] - b[1]), deg: Math.abs(wrap180((shownT.theta - truthT.theta) * R2D)) };
}
