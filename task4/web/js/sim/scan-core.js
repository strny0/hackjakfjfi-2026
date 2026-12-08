// Pure helpers for the photo-scan pages (site3d.js, splat-view.js, sim-splat.js). No DOM / Cesium / three: node-tested.
const D2R = Math.PI / 180;

/** The scan's crop box (scene.json bounds_enu, scene ENU metres) as a polygon [[e, n]] x4, or null. */
export function scanArea(sc) {
  const b = sc?.bounds_enu;
  if (!Array.isArray(b?.min) || !Array.isArray(b?.max)) return null;
  const [e0, n0] = b.min, [e1, n1] = b.max;
  return [e0, n0, e1, n1].every(Number.isFinite) ? [[e0, n0], [e1, n0], [e1, n1], [e0, n1]] : null;
}

/** Walk start on the capture route [[e, n]]: the point nearest `near` {x, y} (else the first), heading (rad from
 *  north, clockwise) along the route about 6 points on. */
export function routeStartPose(route, near = null) {
  const r = route?.length ? route : [[0, 0], [0, 1]];
  let i = 0;
  if (near) { let best = Infinity; r.forEach(([e, n], k) => { const d = Math.hypot(e - near.x, n - near.y); if (d < best) { best = d; i = k; } }); }
  const j = Math.min(r.length - 1, i + 6), k0 = j === i ? Math.max(0, i - 6) : i, k1 = j === i ? i : j;
  return { e: r[i][0], n: r[i][1], heading: Math.atan2(r[k1][0] - r[k0][0], r[k1][1] - r[k0][1]) };
}

/** Scene ENU offset from the placement centre (de, dn) -> grid ENU [ge, gn]; rotDeg clockwise (manifest rotation_deg). */
export function sceneToGrid(de, dn, rotDeg) {
  const c = Math.cos(rotDeg * D2R), s = Math.sin(rotDeg * D2R);
  return [c * de - s * dn, s * de + c * dn];
}

/** Inverse of sceneToGrid. */
export function gridToScene(ge, gn, rotDeg) {
  const c = Math.cos(rotDeg * D2R), s = Math.sin(rotDeg * D2R);
  return [c * ge + s * gn, -s * ge + c * gn];
}
