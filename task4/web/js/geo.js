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

/** Map original-site lon/lat to the relocated site (rotate clockwise about the grid centre, scale by
 *  site.scale (default 1), then translate). markScale: size factor for markers and line widths, the
 *  scale but not below 0.1 so they stay visible on a shrunk site. */
export function siteMapper(manifest, siteId) {
  const site = manifest.sites?.[siteId];
  if (!site) throw new Error(`unknown site "${siteId}"`);
  const [clon, clat] = manifest.grid.center_wgs84;
  const src = { lat: clat, lon: clon };
  const origin = { lat: site.center_lat, lon: site.center_lon };
  const th = (site.rotation_deg || 0) * D2R;
  const k = site.scale > 0 ? site.scale : 1;
  const c = k * Math.cos(th), s = k * Math.sin(th);
  const toEnu = (lat, lon) => {
    const { e, n } = llToEnu(lat, lon, src);
    return { e: e * c + n * s, n: -e * s + n * c };
  };
  const toSite = (lat, lon) => {
    const { e, n } = toEnu(lat, lon);
    return enuToLl(e, n, origin);
  };
  return { toSite, toEnu, origin, scale: k, markScale: Math.min(1, Math.max(0.1, k)) };
}

/** Placement of a grid-aligned raster as a north-up image over its lon/lat bounding box.
 *  CONTRACT (pipeline Task 5): cornersSite = the manifest's grid.corners_wgs84 relocated to the site, in
 *  order [SW, SE, NE, NW] as {lat, lon}; the PNG is grid-aligned with row 0 = north edge (NW→NE) and
 *  column 0 = west edge. Returns the bbox, a canvas size (px, aspect in metres, ≤ maxPx) and the canvas
 *  affine [a, b, c, d, e, f] (CanvasRenderingContext2D.setTransform order) mapping image pixel (u, v) to
 *  canvas pixel (x, y) = (a·u + c·v + e, b·u + d·v + f). Lon/lat are treated as linear over the site. */
export function rasterPlacement(cornersSite, imgW, imgH, { maxPx = 2048, pxPerCell = 8, minPpm = 4 } = {}) {
  const [sw, , ne, nw] = cornersSite;
  const lats = cornersSite.map((p) => p.lat), lons = cornersSite.map((p) => p.lon);
  const west = Math.min(...lons), east = Math.max(...lons), south = Math.min(...lats), north = Math.max(...lats);
  const r = radii((south + north) / 2);
  const wm = (east - west) * D2R * r.n * Math.cos(((south + north) / 2) * D2R);
  const hm = (north - south) * D2R * r.m;
  const big = Math.max(wm, hm);
  const ppm = Math.min(maxPx / big, Math.max(minPpm, (pxPerCell * Math.max(imgW, imgH)) / big));
  const width = Math.max(2, Math.min(maxPx, Math.round(wm * ppm)));
  const height = Math.max(2, Math.min(maxPx, Math.round(hm * ppm)));
  const px = (p) => ({ x: ((p.lon - west) / (east - west)) * width, y: ((north - p.lat) / (north - south)) * height });
  const P0 = px(nw), P1 = px(ne), P2 = px(sw);
  const transform = [(P1.x - P0.x) / imgW, (P1.y - P0.y) / imgW, (P2.x - P0.x) / imgH, (P2.y - P0.y) / imgH, P0.x, P0.y];
  return { west, south, east, north, width, height, transform };
}
