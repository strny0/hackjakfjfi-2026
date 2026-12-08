// Pure geometry for overlay.js (no three.js): GeoJSON parts, pit collars, route pieces, contour label spots.

/** Line parts of a GeoJSON geometry: [[lon, lat], ...] each; polygon rings count as lines. */
export function lineParts(geometry) {
  if (!geometry) return [];
  const t = geometry.type;
  if (t === 'LineString') return [geometry.coordinates];
  if (t === 'MultiLineString' || t === 'Polygon') return geometry.coordinates;
  if (t === 'MultiPolygon') return geometry.coordinates.flat();
  return [];
}

/** Parts of the features passing keep(props), in site ENU [{e, n}, ...]. mapper: {toEnu(lat, lon)}. */
export function enuParts(gj, mapper, keep = () => true) {
  const out = [];
  for (const f of gj?.features || []) {
    if (!keep(f.properties ?? {})) continue;
    for (const part of lineParts(f.geometry)) out.push(part.map(([lon, lat]) => mapper.toEnu(lat, lon)));
  }
  return out;
}

/** Collar outer radius per pit, in pit radii: 3, but short of any neighbouring pit's opening, at least 1.08.
 *  pits: [{x, z, radius}]. */
export function collarExtents(pits) {
  return pits.map((p) => {
    let out = 3;
    for (const q of pits) if (q !== p) out = Math.min(out, (Math.hypot(q.x - p.x, q.z - p.z) - q.radius) / p.radius);
    return Math.max(1.08, out);
  });
}

/** Segment end points [x, y, z, x, y, z, ...] (three frame) of a site-ENU polyline split into pieces <= stepM.
 *  A world-units LineMaterial quad takes its depth from its (near-plane trimmed) end points, so one long segment
 *  starting at the user's feet was clipped along most of its length. */
export function routePositions(points, y, stepM) {
  const pos = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1], k = Math.max(1, Math.ceil(Math.hypot(b.e - a.e, b.n - a.n) / stepM));
    for (let j = 0; j < k; j++) {
      const t0 = j / k, t1 = (j + 1) / k;
      pos.push(a.e + (b.e - a.e) * t0, y, -(a.n + (b.n - a.n) * t0), a.e + (b.e - a.e) * t1, y, -(a.n + (b.n - a.n) * t1));
    }
  }
  return pos;
}

/** Contour label spots: on the 2 longest parts per level (>= minLen), the vertex farthest from any pit (beyond
 *  1.5 radii); none where the contour hugs a pit. parts: [{level, pts: [{e, n}]}], pits: [{x, z, radius}].
 *  Returns [{level, e, n}]. */
export function contourLabelSpots(parts, pits, minLen) {
  const byLevel = new Map();
  for (const { level, pts } of parts) {
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].e - pts[i - 1].e, pts[i].n - pts[i - 1].n);
    if (!byLevel.has(level)) byLevel.set(level, []);
    byLevel.get(level).push({ pts, len });
  }
  const spots = [];
  for (const [level, list] of byLevel) {
    list.sort((a, b) => b.len - a.len);
    for (const { pts, len } of list.slice(0, 2)) {
      if (len < minLen) continue;
      let best = pts[0], bestD = -1;
      for (const p of pts) {
        let d = pits.length ? Infinity : 0;
        for (const q of pits) d = Math.min(d, Math.hypot(p.e - q.x, -p.n - q.z) - q.radius * 1.5);
        if (d > bestD) { bestD = d; best = p; }
      }
      if (bestD >= 0) spots.push({ level, e: best.e, n: best.n });
    }
  }
  return spots;
}
