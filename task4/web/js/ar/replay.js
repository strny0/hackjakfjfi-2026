// Replay a recorded / synthetic session log through the calib.js Calibrator and measure the result.
// Events are fed in time order; estimate() and step() run at tickHz (default 2 Hz) like the app does.

import { applyT, invApplyT, xrToUv, R2D, wrap180 } from '../core/calib.js';

const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[xs.length >> 1] : null);

/**
 * @param {{meta, events}} log
 * @param {new (o?) => import('../core/calib.js').Calibrator} CalibratorClass
 * @param {{tickHz?: number, calibOpts?: object}} [opts]
 * @returns metrics: {final, errUserM, errOriginM, headingErrDeg, timeToGoodS, timeToPreciseS, jitter, series, truth}
 *   errors are null when meta.truth is absent.
 */
export function replayLog(log, CalibratorClass, { tickHz = 2, calibOpts } = {}) {
  const cal = new CalibratorClass(calibOpts);
  const events = [...log.events].sort((a, b) => a.t - b.t);
  const truth = log.meta?.truth ?? null;
  const dtMs = 1000 / tickHz;
  const endT = events.length ? events[events.length - 1].t : 0;

  const series = [];
  const moves = []; // per tick: movement (m) at the user of the shown transform, snaps excluded
  let lastYaw = 0, lastUv = null, prevShown = null, snapNext = true;
  let timeToGoodS = null, timeToPreciseS = null, i = 0, lastEst = null;

  const errs = (T, uv) => {
    if (!truth || !T || !uv) return {};
    const d = [applyT(T, uv), applyT(truth, uv)];
    // Site origin in XR uv per truth; where the estimate puts it.
    const o = invApplyT(truth, [0, 0]), eo = applyT(T, o);
    return {
      errUserM: Math.hypot(d[0][0] - d[1][0], d[0][1] - d[1][1]),
      errOriginM: Math.hypot(eo[0], eo[1]),
      headingErrDeg: Math.abs(wrap180((T.theta - truth.theta) * R2D)),
    };
  };

  for (let tick = 0; tick <= endT + dtMs; tick += dtMs) {
    for (; i < events.length && events[i].t <= tick; i++) {
      const ev = events[i];
      switch (ev.k) {
        case 'pose': cal.addPose(ev.t, ev.p); lastYaw = ev.yaw; lastUv = xrToUv(ev.p); break;
        case 'heading': cal.addHeading(ev.t, ev.deg, ev.yaw ?? lastYaw); break;
        case 'gps': cal.addGps(ev.t, ev.e, ev.n, ev.acc); break;
        case 'landmark': cal.setLandmark(ev.id, ev.p, [ev.e, ev.n], { sigma: ev.sigma, label: ev.label }); snapNext = true; break;
        case 'landmark-remove': cal.removeLandmark(ev.id); break;
        case 'tracking': if (ev.reset) { cal.onFrameReset(); snapNext = true; } break;
        case 'event':
          if (ev.name === 'recalibrate') { cal.reset(); snapNext = true; }
          else if (ev.name === 'hold' || ev.name === 'release') cal.setHold?.(ev.name === 'hold');
          break;
        default: break;
      }
    }
    const est = cal.estimate(tick);
    if (est) lastEst = est;
    const snap = snapNext && !!est;
    if (est) snapNext = false;
    const shown = cal.step(dtMs / 1000, { snap });
    let moveM = null;
    if (shown && prevShown && lastUv && !snap) {
      const a = applyT(prevShown, lastUv), b = applyT(shown, lastUv);
      moveM = Math.hypot(b[0] - a[0], b[1] - a[1]);
      moves.push(moveM * tickHz); // m per second
    }
    prevShown = shown ? { ...shown } : null;
    if (est && timeToGoodS === null && (est.quality === 'good' || est.quality === 'precise')) timeToGoodS = tick / 1000;
    if (est && timeToPreciseS === null && est.quality === 'precise') timeToPreciseS = tick / 1000;
    series.push({
      tS: tick / 1000, quality: est?.quality ?? null, sigmaThetaDeg: est?.sigmaThetaDeg ?? null,
      sigmaPosM: est?.sigmaPosM ?? null, source: est?.source ?? null, locked: est?.locked ?? false,
      compassIgnored: est?.compassIgnored ?? false, snap, moveM, T: est?.T ?? null, shown,
      ...errs(est?.T, lastUv),
    });
  }

  const fin = lastEst ? errs(lastEst.T, lastUv) : {};
  return {
    truth,
    final: lastEst,
    errUserM: fin.errUserM ?? null,
    errOriginM: fin.errOriginM ?? null,
    headingErrDeg: fin.headingErrDeg ?? null,
    timeToGoodS, timeToPreciseS,
    jitter: { maxMPerS: moves.length ? Math.max(...moves) : null, medianMPerS: median(moves), n: moves.length },
    series,
  };
}
