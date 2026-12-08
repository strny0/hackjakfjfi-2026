// Field-accuracy experiment for the calibration (target: < 2 m and < 5 deg at the user). Synthetic walks with known
// truth are replayed through the Calibrator, as the app runs it (2 Hz). From task4/: node web/js/core/experiment.mjs [seeds]
import { Calibrator } from './calib.js';
import { replayLog } from './replay.js';
import { synthWalk } from './synth-walk.js';

const TARGET_M = 2, TARGET_DEG = 5;
const nSeeds = Number(process.argv[2]) || 20;
const truthT = { theta: 0.9, te: 12, tn: -7 };
const L_WALK = [[10, 5], [40, 5], [40, 35]];
const LOOP = [[10, 5], [70, 5], [70, 65], [10, 65]];
const GPS = { sigmaM: 3, tauS: 20 }; // phone GPS: 3 m error, correlated over 20 s
const COMPASS = { biasDeg: 15, sigmaDeg: 5 };
const LANDMARKS = [{ e: 25, n: 5, atS: 20 }, { e: 40, n: 20, atS: 40 }];

const SCENARIOS = [
  ['standing, GPS + compass', { path: [[10, 5]], durationS: 30 }],
  ['60 m walk, GPS + compass', { path: L_WALK }],
  ['180 m loop, GPS + compass', { path: LOOP }],
  ['60 m walk, compass off by 40 deg', { path: L_WALK, compass: { biasDeg: 40, sigmaDeg: 5 } }],
  ['60 m walk + 2 landmarks', { path: L_WALK, landmarks: LANDMARKS }],
  ['standing + 2 landmarks', { path: [[25, 10]], durationS: 50, landmarks: LANDMARKS }],
];

const quantile = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const pad = (s, n) => String(s).padEnd(n);

console.log(`Calibration accuracy over ${nSeeds} seeds (GPS ${GPS.sigmaM} m / ${GPS.tauS} s, compass bias ${COMPASS.biasDeg} deg)`);
console.log(`target: median < ${TARGET_M} m and < ${TARGET_DEG} deg\n`);
console.log(`${pad('scenario', 36)}${pad('pos m (p50 / p90)', 20)}${pad('heading deg (p50 / p90)', 26)}${pad('quality', 10)}target`);
for (const [name, o] of SCENARIOS) {
  const rs = [];
  for (let seed = 1; seed <= nSeeds; seed++) {
    rs.push(replayLog(synthWalk({ truthT, seed, gps: GPS, compass: COMPASS, ...o }), Calibrator));
  }
  const pos = rs.map((r) => r.errUserM), head = rs.map((r) => r.headingErrDeg);
  const p50 = quantile(pos, 0.5), h50 = quantile(head, 0.5);
  const quality = quantile(rs.map((r) => ['rough', 'good', 'precise'].indexOf(r.final.quality)), 0.5);
  console.log(`${pad(name, 36)}${pad(`${p50.toFixed(2)} / ${quantile(pos, 0.9).toFixed(2)}`, 20)}`
    + `${pad(`${h50.toFixed(1)} / ${quantile(head, 0.9).toFixed(1)}`, 26)}${pad(['rough', 'good', 'precise'][quality], 10)}`
    + `${p50 < TARGET_M && h50 < TARGET_DEG ? 'met' : 'MISSED'}`);
}
