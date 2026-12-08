#!/usr/bin/env node
// Replays an AR session log (share/recorder.js or synth-walk format) through the calibrator and judges the error at the
// user against the spec target. Usage: node tools/replay.mjs <log.json> [--json] | --synth[=seed]
import fs from 'node:fs';
import { Calibrator } from '../web/js/core/calib.js';
import { replayLog } from '../web/js/core/replay.js';
import { synthWalk } from '../web/js/core/synth-walk.js';

const TARGET_M = 2, TARGET_DEG = 5;
const args = process.argv.slice(2);
const synth = args.find((a) => a.startsWith('--synth'));
const file = args.find((a) => !a.startsWith('--'));
if (!file && !synth) { console.error('usage: node tools/replay.mjs <log.json> [--json] | --synth[=seed]'); process.exit(2); }
// --synth: the 60 m L-walk of calib.replay.test.mjs (GPS 3 m / 20 s, compass bias 15 deg) with a known truth.
const log = synth
  ? synthWalk({ seed: Number(synth.split('=')[1]) || 1, truthT: { theta: 0.9, te: 12, tn: -7 }, path: [[10, 5], [40, 5], [40, 35]],
    gps: { sigmaM: 3, tauS: 20 }, compass: { biasDeg: 15, sigmaDeg: 5 } })
  : JSON.parse(fs.readFileSync(file, 'utf8'));
const name = file ?? synth;
const r = replayLog(log, Calibrator, { calibOpts: log.meta?.calib }); // the app's Calibrator options (e.g. room lockSpanM)
const met = r.truth ? r.errUserM < TARGET_M && r.headingErrDeg < TARGET_DEG : null;
const f = (x, d = 2, u = '') => (x == null ? 'n/a' : `${x.toFixed(d)}${u}`);
const summary = {
  file: name, site: log.meta?.site, mode: log.meta?.mode, events: log.events.length,
  durationS: r.series.length ? r.series[r.series.length - 1].tS : 0,
  hasTruth: !!r.truth,
  errUserM: r.errUserM, errOriginM: r.errOriginM, headingErrDeg: r.headingErrDeg,
  target: { posM: TARGET_M, headingDeg: TARGET_DEG }, met,
  timeToGoodS: r.timeToGoodS, timeToPreciseS: r.timeToPreciseS, jitter: r.jitter,
  final: r.final && { quality: r.final.quality, source: r.final.source, locked: r.final.locked,
    sigmaThetaDeg: r.final.sigmaThetaDeg, sigmaPosM: r.final.sigmaPosM, compassIgnored: r.final.compassIgnored, T: r.final.T },
};
if (args.includes('--json')) {
  console.log(JSON.stringify({ ...summary, series: r.series }, null, 1));
} else {
  console.log(`${name}: ${summary.events} events, ${f(summary.durationS, 0)} s${r.truth ? '' : ' (no truth)'}`);
  if (r.final) console.log(`final: ${r.final.quality} via ${r.final.source}, locked=${r.final.locked}, sigmaTheta ${f(r.final.sigmaThetaDeg, 1, ' deg')}, sigmaPos ${f(r.final.sigmaPosM, 2, ' m')}, compassIgnored=${r.final.compassIgnored}`);
  else console.log('final: no estimate');
  console.log(`time to good ${f(r.timeToGoodS, 1, ' s')}, precise ${f(r.timeToPreciseS, 1, ' s')}`);
  console.log(`jitter (shown transform at user): max ${f(r.jitter.maxMPerS, 2, ' m/s')}, median ${f(r.jitter.medianMPerS, 2, ' m/s')}`);
  if (r.truth) {
    console.log(`error at user ${f(r.errUserM, 2, ' m')} (target < ${TARGET_M} m), heading ${f(r.headingErrDeg, 1, ' deg')} (target < ${TARGET_DEG} deg), at origin ${f(r.errOriginM, 2, ' m')}`);
    console.log(`verdict: ${met ? 'MET' : 'MISSED'}${met ? '' : ` (${[r.errUserM >= TARGET_M && 'position', r.headingErrDeg >= TARGET_DEG && 'heading'].filter(Boolean).join(' and ')})`}`);
  } else console.log('verdict: none, the log has no truth (only xrsim and synthetic logs do); see the fit RMS above');
}
