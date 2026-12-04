// Pure guidance maths (Node-importable): distance/bearing to a target, hotspot ordering, off-limits test.
import { bearingDeg, distanceM } from './geo.js';

export const ARRIVED_M = 2;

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
