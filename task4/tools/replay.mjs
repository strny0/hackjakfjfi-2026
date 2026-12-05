#!/usr/bin/env node
// Usage: node tools/replay.mjs <log.json> [--json]
// Replays a session log (Recorder / synth-walk format) through the calibrator and prints metrics.
import fs from 'node:fs';
import { Calibrator } from '../web/js/core/calib.js';
import { replayLog } from '../web/js/ar/replay.js';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) { console.error('usage: node tools/replay.mjs <log.json> [--json]'); process.exit(2); }
const log = JSON.parse(fs.readFileSync(file, 'utf8'));
const r = replayLog(log, Calibrator, { calibOpts: log.meta?.calib }); // the app's Calibrator options (e.g. room lockSpanM)
const f = (x, d = 2, u = '') => (x == null ? 'n/a' : `${x.toFixed(d)}${u}`);
const summary = {
  file, site: log.meta?.site, mode: log.meta?.mode, events: log.events.length,
  durationS: r.series.length ? r.series[r.series.length - 1].tS : 0,
  hasTruth: !!r.truth,
  errUserM: r.errUserM, errOriginM: r.errOriginM, headingErrDeg: r.headingErrDeg,
  timeToGoodS: r.timeToGoodS, timeToPreciseS: r.timeToPreciseS, jitter: r.jitter,
  final: r.final && { quality: r.final.quality, source: r.final.source, locked: r.final.locked,
    sigmaThetaDeg: r.final.sigmaThetaDeg, sigmaPosM: r.final.sigmaPosM, compassIgnored: r.final.compassIgnored, T: r.final.T },
};
if (args.includes('--json')) {
  console.log(JSON.stringify({ ...summary, series: r.series }, null, 1));
} else {
  console.log(`${file}: ${summary.events} events, ${f(summary.durationS, 0)} s${r.truth ? '' : ' (no truth)'}`);
  if (r.truth) console.log(`error at user ${f(r.errUserM, 2, ' m')}, at origin ${f(r.errOriginM, 2, ' m')}, heading ${f(r.headingErrDeg, 1, ' deg')}`);
  if (r.final) console.log(`final: ${r.final.quality} via ${r.final.source}, locked=${r.final.locked}, sigmaTheta ${f(r.final.sigmaThetaDeg, 1, ' deg')}, sigmaPos ${f(r.final.sigmaPosM, 2, ' m')}, compassIgnored=${r.final.compassIgnored}`);
  else console.log('final: no estimate');
  console.log(`time to good ${f(r.timeToGoodS, 1, ' s')}, precise ${f(r.timeToPreciseS, 1, ' s')}`);
  console.log(`jitter (shown transform at user): max ${f(r.jitter.maxMPerS, 2, ' m/s')}, median ${f(r.jitter.medianMPerS, 2, ' m/s')}`);
}
