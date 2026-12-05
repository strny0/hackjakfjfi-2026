// Run the pure web/js/core maths under node: lat/lon to local metres around the FJFI site, then GPS + compass fusion.
// From task4/: node examples/core_geo.mjs
import { distanceM, enuToLl, llToEnu } from '../web/js/core/geo.js';
import { GpsCompassFusion, enBearingDeg } from '../web/js/core/fusion.js';

// Origin of the FJFI site: sites.fjfi.lat / lon in config.yaml (the statue).
const ORIGIN = { lat: 50.10287, lon: 14.4029233 };

const point = { lat: 50.10305, lon: 14.40330 };
const local = llToEnu(point.lat, point.lon, ORIGIN);
const back = enuToLl(local.e, local.n, ORIGIN);
console.log(`(${point.lat}, ${point.lon}) -> e ${local.e.toFixed(2)} m, n ${local.n.toFixed(2)} m from the origin`);
console.log(`distance ${distanceM(ORIGIN, point).toFixed(2)} m, back to lat/lon (${back.lat.toFixed(7)}, ${back.lon.toFixed(7)})`);

// Two GPS fixes one second apart walking north-east, with compass headings; the filter smooths them.
const fusion = new GpsCompassFusion();
fusion.addGps({ e: 0, n: 0, accuracyM: 5, t: 0 });
fusion.addHeading(44, 0);
fusion.addGps({ e: 1.0, n: 1.1, accuracyM: 5, t: 1000 });
fusion.addHeading(47, 1000);
const pose = fusion.pose(1500);
console.log(`fused pose at t = 1.5 s: e ${pose.e.toFixed(2)} m, n ${pose.n.toFixed(2)} m, heading ${pose.headingDeg.toFixed(1)} deg, ` +
  `accuracy ${pose.accuracyM.toFixed(2)} m`);
console.log(`bearing from the fused pose to the point: ${enBearingDeg(pose, local).toFixed(1)} deg`);
