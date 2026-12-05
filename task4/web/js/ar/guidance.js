// Pure guidance maths (Node-importable): distance/bearing to a target, hotspot ordering, off-limits test.
import { bearingDeg, distanceM, llToEnu } from '../core/geo.js';
import { fmtDose, fmtLen } from './overlay-math.js';
import { t } from '../i18n/i18n.js';

export const ARRIVED_M = 2;
/** Default dose budget (mSv) for the stay-time hint in the hotspot detail. */
export const DOSE_BUDGET_MSV = 1;
/** Stop rule: a dosimeter reading above this multiple of the mapped value means stop and call the RPO. */
export const STOP_RULE_FACTOR = 2;
/** Camera AR (no calibrator): assumed 1-sigma compass heading error (deg) for the position sigma at a target. */
export const BASIC_HEADING_SIGMA_DEG = 8;

/** Normalise an angle to (-180, 180]. */
export function wrap180(deg) {
  const d = ((deg % 360) + 360) % 360;
  return d > 180 ? d - 360 : d;
}

/** pose {lat, lon, headingDeg}, target {lat, lon} -> {distanceM, bearingDeg, relativeDeg, arrived}.
 *  relativeDeg > 0 means "turn right". */
export function guidance(pose, target) {
  const d = distanceM(pose, target);
  const b = bearingDeg(pose, target);
  return { distanceM: d, bearingDeg: b, relativeDeg: wrap180(b - (pose.headingDeg || 0)), arrived: d < ARRIVED_M };
}

/** Copies of hotspots ({lat, lon, ...}) sorted by distance from pose, each with distanceM. */
export function nearestFirst(hotspots, pose) {
  return (hotspots || [])
    .map((h) => ({ ...h, distanceM: distanceM(pose, h) }))
    .sort((a, b) => a.distanceM - b.distanceM);
}

function rings(geometry) {
  if (!geometry) return [];
  switch (geometry.type) {
    case 'LineString': return [geometry.coordinates];
    case 'MultiLineString': return geometry.coordinates;
    case 'Polygon': return geometry.coordinates;
    case 'MultiPolygon': return geometry.coordinates.flat();
    default: return [];
  }
}

function featureLevel(f) {
  const p = f?.properties || {};
  return Number(p.level_uSv_h ?? p.level ?? NaN);
}

/** True when pose lies inside the region bounded by the contours of exactly `level`.
 *  Even-odd rule over all rings of that level (open rings are closed implicitly), so holes
 *  and "dip" contours inside a hot region are handled. isolineFeatures: Feature[] or FeatureCollection. */
export function insideOffLimits(pose, isolineFeatures, level) {
  const feats = Array.isArray(isolineFeatures) ? isolineFeatures : isolineFeatures?.features || [];
  const x = pose.lon, y = pose.lat;
  let inside = false;
  for (const f of feats) {
    if (Math.abs(featureLevel(f) - level) > 1e-9 * Math.max(1, Math.abs(level))) continue;
    for (const ring of rings(f.geometry)) {
      const n = ring.length;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
  }
  return inside;
}

/** Entry alarm for the off-limits zone: returns (state, tMs) => true when the phone should buzz. state: false,
 *  'buffer' (within the position uncertainty of the zone) or 'inside' (or true). Fires when the state escalates
 *  (outside -> buffer, buffer -> inside, outside -> inside), at most once per `quietMs` per level, so GPS jitter
 *  on either boundary does not buzz on every fix while stepping from the buffer into the zone always does. */
export function offLimitsAlarm(quietMs = 15000) {
  const lvl = (s) => (s === 'buffer' ? 1 : s ? 2 : 0);
  const last = [0, -Infinity, -Infinity];
  let was = 0;
  return (state, tMs) => {
    const l = lvl(state);
    const fire = l > was && tMs - last[l] >= quietMs;
    was = l;
    if (fire) last[l] = tMs;
    return fire;
  };
}

/** Off-limits buffer (m): the zone grows by the user's current position uncertainty. */
export const BUFFER_MIN_M = 0.5, BUFFER_MAX_M = 15, BUFFER_STEP_M = 0.5;

/** Buffer radius (m) for an effective 1-sigma position error sigmaM (calibrator sigmaPos, else GPS accuracy, ~68 %
 *  radius): clamped to BUFFER_MIN_M..BUFFER_MAX_M and rounded up to BUFFER_STEP_M steps (few geometry rebuilds).
 *  0 (no buffer) when sigmaM is not a finite positive number (?gpsacc=0: exact position). */
export function bufferRadiusM(sigmaM) {
  if (!(Number.isFinite(sigmaM) && sigmaM > 0)) return 0;
  const r = Math.min(BUFFER_MAX_M, Math.max(BUFFER_MIN_M, sigmaM));
  return Math.ceil(r / BUFFER_STEP_M - 1e-9) * BUFFER_STEP_M;
}

/** Distance (m) from pose {lat, lon} to the nearest edge of the `level` contours (open rings closed implicitly);
 *  Infinity without such contours. Local ENU metres around the pose (geo.js llToEnu). */
export function offLimitsEdgeM(pose, isolineFeatures, level) {
  const feats = Array.isArray(isolineFeatures) ? isolineFeatures : isolineFeatures?.features || [];
  const o = llToEnu(pose.lat + 1e-3, pose.lon + 1e-3, pose), kX = o.e / 1e-3, kY = o.n / 1e-3; // metres per degree
  let best = Infinity;
  for (const f of feats) {
    if (Math.abs(featureLevel(f) - level) > 1e-9 * Math.max(1, Math.abs(level))) continue;
    for (const ring of rings(f.geometry)) {
      const n = ring.length;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ax = (ring[j][0] - pose.lon) * kX, ay = (ring[j][1] - pose.lat) * kY;
        const bx = (ring[i][0] - pose.lon) * kX, by = (ring[i][1] - pose.lat) * kY;
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
        const t = L2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / L2)) : 0;
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
      }
    }
  }
  return best;
}

/** 'inside' (insideOffLimits), 'buffer' (outside but within bufferM metres of the zone edge) or false. */
export function offLimitsProximity(pose, isolineFeatures, level, bufferM = 0) {
  if (insideOffLimits(pose, isolineFeatures, level)) return 'inside';
  return bufferM > 0 && offLimitsEdgeM(pose, isolineFeatures, level) <= bufferM ? 'buffer' : false;
}

function mapCoords(c, f) {
  return typeof c[0] === 'number' ? f(c) : c.map((x) => mapCoords(x, f));
}

/** GeoJSON features (original lon/lat) -> copies relocated to the site via mapper.toSite. */
export function featuresToSite(geojson, mapper) {
  const feats = Array.isArray(geojson) ? geojson : geojson?.features || [];
  const f = ([lon, lat]) => { const p = mapper.toSite(lat, lon); return [p.lon, p.lat]; };
  return feats.map((ft) => ({
    ...ft,
    geometry: ft.geometry ? { ...ft.geometry, coordinates: mapCoords(ft.geometry.coordinates, f) } : ft.geometry,
  }));
}

/** hotspots.geojson -> [{id, lat, lon, ...properties}] at the site, sorted by id (1 = highest). */
export function hotspotsFromGeojson(geojson, mapper) {
  return (geojson?.features || [])
    .filter((ft) => ft.geometry?.type === 'Point')
    .map((ft) => {
      const [lon, lat] = ft.geometry.coordinates;
      return { ...ft.properties, ...mapper.toSite(lat, lon) };
    })
    .sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
}

/** Camera AR 1-sigma position error (m) at a target distanceM away: GPS accuracy plus the heading error's
 *  lever arm. Infinity without a GPS accuracy. */
export function basicSigmaAt(accuracyM, distanceM_, headingSigmaDeg = BASIC_HEADING_SIGMA_DEG) {
  if (!Number.isFinite(accuracyM)) return Infinity;
  return Math.hypot(Math.max(0, accuracyM), (distanceM_ || 0) * headingSigmaDeg * Math.PI / 180);
}

/** Is digging at hotspot hs ({lat, lon, peak_uSv_h}, site coordinates) inside the off-limits area?
 *  true: inside the `level` contour, or (conservative fallback when the contour misses the peak) its mapped
 *  peak is at or above the level. null (unknown, fails closed): no level in the site plan, the isolines did
 *  not load (offFeatures not an array) or the hotspot has no position. false only when the contour test ran. */
export function digSpotControlled(hs, offFeatures, level) {
  if (!hs) return false;
  if (!Number.isFinite(level)) return null;
  if (Number.isFinite(hs.peak_uSv_h) && hs.peak_uSv_h >= level) return true;
  if (!Array.isArray(offFeatures) || !Number.isFinite(hs.lat) || !Number.isFinite(hs.lon)) return null;
  return insideOffLimits(hs, offFeatures, level);
}

/** Dig-gate radius (m): twice the 1-sigma position error at the target, or the calibration fit's RMS residual
 *  when that is larger (a poor fit is not hidden by a small formal sigma). The sigma ring is drawn at it. */
export function digSigmaEff(sigmaM, rmsM) {
  const s = 2 * sigmaM;
  return Number.isFinite(rmsM) && rmsM > s ? rmsM : s;
}

/**
 * The one dig cue to show near a target, by priority: controlled area > off-limits unknown > uncertain
 * position > dig here.
 * {distanceM, pitRadiusM, sigmaM (1-sigma position error at the target), rmsM (fit RMS, optional),
 *  controlled (true | false | null = unknown), inOffLimits (user is inside the zone or within the GPS-uncertainty buffer around it), arrived (within
 *  ARRIVED_M; only callers without a pit-scale gate pass it)} ->
 *   null | {kind: 'controlled'|'uncertain'|'dig', title, sub}
 * Inside the pit radius a cue is always returned; only arrived (outside the pit) still gets the controlled /
 * unknown cues. "Dig here" needs digSigmaEff < pitRadiusM, not controlled and not inside the off-limits zone.
 */
export function digCue({ distanceM: d, pitRadiusM, sigmaM, rmsM, controlled = false, inOffLimits = false, arrived = false }) {
  const inPit = d <= pitRadiusM;
  if (!inPit && !arrived) return null;
  const s = digSigmaEff(sigmaM, rmsM);
  const uncertain = !(s < pitRadiusM);
  const pos = Number.isFinite(s) ? t('Position ±{d}', { d: fmtLen(s) }) : t('Position unknown');
  if (controlled === true || inOffLimits) {
    return { kind: 'controlled', title: t('Controlled area'),
      sub: `${t('Dig only with RP supervision + dosimeter')}${inPit && uncertain ? ` · ${pos}` : ''}` };
  }
  if (controlled === null) return { kind: 'uncertain', title: t('Off-limits zone unknown'), sub: t('check with RP before digging') };
  if (!inPit) return null;
  if (uncertain) return { kind: 'uncertain', title: pos, sub: t('add a landmark before digging') };
  return { kind: 'dig', title: t('Dig here'), sub: '' };
}

/** Hours to reach budgetMSv at uSv_h (Infinity for a non-positive rate). */
export function stayTimeH(uSv_h, budgetMSv = DOSE_BUDGET_MSV) {
  return uSv_h > 0 ? (budgetMSv * 1000) / uSv_h : Infinity;
}

/** "45 min", "20 h", "2.5 h", "42 d", "-" */
export function fmtStay(h) {
  if (!Number.isFinite(h)) return '-';
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h >= 1000) return `${Math.round(h / 24)} d`;
  return `${Number(h.toPrecision(2))} h`;
}

/** Safety lines for a hotspot's detail: stay time to the dose budget at the mapped peak, and the stop rule. */
export function safetyLines(hs, { budgetMSv = DOSE_BUDGET_MSV } = {}) {
  const v = hs?.peak_uSv_h;
  if (!(v > 0)) return [t('If your dosimeter reads > {f}× the mapped value, stop and call the RPO.', { f: STOP_RULE_FACTOR })];
  return [
    t('{b} mSv in ~{stay} at {dose} (mapped peak)', { b: budgetMSv, stay: fmtStay(stayTimeH(v, budgetMSv)), dose: fmtDose(v) }),
    t('If your dosimeter reads > {f}× the mapped value (> {dose}), stop and call the RPO.', { f: STOP_RULE_FACTOR, dose: fmtDose(STOP_RULE_FACTOR * v) }),
  ];
}

/** Explains the off-limits threshold: a site-plan parameter (manifest off_limits_uSv_h), not a legal limit. */
export function offLimitsNote(level) {
  return Number.isFinite(level)
    ? t('Off-limits ≥ {dose} is a site-plan parameter, not a legal limit.', { dose: fmtDose(level) })
    : t('Off-limits threshold: not set in the site plan.');
}
