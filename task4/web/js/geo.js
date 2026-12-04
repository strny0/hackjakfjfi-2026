// Pure geo maths: no DOM / THREE. WGS84 local tangent plane (ENU).
const A = 6378137.0;
const E2 = 0.00669437999014;
const D2R = Math.PI / 180;

function radii(latDeg) {
  const s = Math.sin(latDeg * D2R);
  const w = Math.sqrt(1 - E2 * s * s);
  return { m: (A * (1 - E2)) / (w * w * w), n: A / w }; // meridional, prime vertical
}

export function llToEnu(lat, lon, origin) {
  const r = radii(origin.lat);
  return {
    e: (lon - origin.lon) * D2R * r.n * Math.cos(origin.lat * D2R),
    n: (lat - origin.lat) * D2R * r.m,
  };
}

export function enuToLl(e, n, origin) {
  const r = radii(origin.lat);
  return {
    lat: origin.lat + (n / r.m) / D2R,
    lon: origin.lon + (e / (r.n * Math.cos(origin.lat * D2R))) / D2R,
  };
}

export function bearingDeg(a, b) {
  const { e, n } = llToEnu(b.lat, b.lon, a);
  return (Math.atan2(e, n) / D2R + 360) % 360;
}

export function distanceM(a, b) {
  const { e, n } = llToEnu(b.lat, b.lon, a);
  return Math.hypot(e, n);
}

/** Map original-site lon/lat to the relocated site (rotate clockwise about the grid centre, then translate). */
export function siteMapper(manifest, siteId) {
  const site = manifest.sites?.[siteId];
  if (!site) throw new Error(`unknown site "${siteId}"`);
  const [clon, clat] = manifest.grid.center_wgs84;
  const src = { lat: clat, lon: clon };
  const origin = { lat: site.center_lat, lon: site.center_lon };
  const th = (site.rotation_deg || 0) * D2R;
  const c = Math.cos(th), s = Math.sin(th);
  const toEnu = (lat, lon) => {
    const { e, n } = llToEnu(lat, lon, src);
    return { e: e * c + n * s, n: -e * s + n * c };
  };
  const toSite = (lat, lon) => {
    const { e, n } = toEnu(lat, lon);
    return enuToLl(e, n, origin);
  };
  return { toSite, toEnu, origin };
}
