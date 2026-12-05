// "Room test (indoor)" site: the data area shrunk to a few metres for debugging WebXR AR and the
// calibration at night, without GPS or compass. DOM-free.
//
// Layout: two tape marks on the floor (or a table), A and then B at abM metres from A. The site origin
// (data-area centre) is the midpoint of A-B and grid east points from A to B, so the area spans sizeM
// metres around the marks. Only local metres matter; lat/lon are about the grid centre.
//
// Tabletop (?table=<site id>, tableSite): the same two-mark flow, but the marks are two opposite corners of a table
// and the site's map (base map, dose, isolines, hotspots) is scaled to fit that rectangle and centred in it
// (tableLayout), then zoomed about its centre with the on-screen controls (tableZoom). No minimap.
import { enuToLl, llToEnu } from '../core/geo.js';
import { t } from '../i18n/i18n.js';

const num = (v, d) => (Number(v) > 0 ? Number(v) : d);

/** Manifest site object. params: URLSearchParams with ?roomsize= (data-area width, m, default 3) and
 *  ?roomab= (A-B distance, m, default 2); ?table= makes it the tabletop (tableSite). */
export function roomSite(manifest, params = new URLSearchParams()) {
  if (params.has('table')) return tableSite(manifest, params.get('table'));
  const sizeM = num(params.get('roomsize'), 3), abM = num(params.get('roomab'), 2);
  const [lon, lat] = manifest.grid.center_wgs84;
  const origin = { lat, lon };
  const en = manifest.grid.corners_wgs84.map(([lo, la]) => llToEnu(la, lo, origin));
  const spanE = Math.max(...en.map((p) => p.e)) - Math.min(...en.map((p) => p.e));
  const spanN = Math.max(...en.map((p) => p.n)) - Math.min(...en.map((p) => p.n));
  const point = (label, e) => ({ label, sigma: 0.03, ...enuToLl(e, 0, origin) });
  return {
    center_lat: lat, center_lon: lon, rotation_deg: 0,
    scale: sizeM / Math.max(spanE, spanN),
    lock_span_m: Math.min(1, abM / 2), // two marks abM apart lock the fit (default 5 m is outdoor-sized)
    room: true,
    room_ab_m: abM,
    calibration_points: [point(t('A (tape mark 1)'), -abM / 2), point(t('B (tape mark 2, {d} m from A)', { d: abM }), abM / 2)],
  };
}

/** Tabletop site: the data where site siteId puts them (its centre and rotation, else the manifest's default site),
 *  so the base map under them is the imagery of that place, shrunk until the grid's longer side is 1 m. The two
 *  marks then set the real size (tableLayout); their site positions only label the steps. */
export function tableSite(manifest, siteId) {
  const id = manifest.sites?.[siteId] && !manifest.sites[siteId].room ? siteId : manifest.default_site;
  const s = manifest.sites?.[id];
  const [lon, lat] = manifest.grid.center_wgs84;
  const g = gridFrame(manifest.grid.corners_wgs84.map(([lo, la]) => llToEnu(la, lo, { lat, lon })));
  const origin = s ? { lat: s.center_lat, lon: s.center_lon } : { lat, lon };
  const point = (label, e) => ({ label, sigma: 0.02, ...enuToLl(e, 0, origin) });
  return {
    center_lat: origin.lat, center_lon: origin.lon, rotation_deg: s?.rotation_deg || 0,
    scale: 1 / Math.max(g.w, g.h),
    lock_span_m: 0.25,
    room: true,
    table: true,
    table_site: s ? id : null,
    calibration_points: [point(t('Corner 1'), -0.5), point(t('Corner 2 (opposite)'), 0.5)],
  };
}

/** Guided calibration steps for calib-ui (opts.steps): the site's two points (A, then B) with the instruction
 *  shown for each. points: [{id, en, sigma, label}] (A first); abM: A-B distance in metres; table: tabletop texts. */
export function roomSteps(points, abM, table = false) {
  const d = `${Number((Number(abM) || 2).toFixed(2))} m`;
  const text = table ? [
    t('Aim the cross at one corner of the table (or of the area for the map) and tap Mark.'),
    t('Aim at the opposite corner and tap Mark. The map fills the rectangle between the two corners.'),
  ] : [
    t('Stand at your first spot (a tape mark on the floor), aim the cross at it and tap Mark.'),
    t('Walk to a second spot {d} away (use a tape measure), aim the cross at it and tap Mark.', { d }),
  ];
  return points.slice(0, 2).map((p, i) => ({ ...p, text: text[i] }));
}

/** The data grid's own frame from its corners [SW, SE, NE, NW] as {e, n}: {c: [e, n], w (SW-SE), h (SW-NW),
 *  angle (rad, SW-SE direction from east, counter-clockwise)}. */
export function gridFrame(corners) {
  const [sw, se, , nw] = corners;
  return {
    c: [corners.reduce((a, p) => a + p.e, 0) / corners.length, corners.reduce((a, p) => a + p.n, 0) / corners.length],
    w: Math.hypot(se.e - sw.e, se.n - sw.n),
    h: Math.hypot(nw.e - sw.e, nw.n - sw.n),
    angle: Math.atan2(se.n - sw.n, se.e - sw.e),
  };
}

/** Where a camera looks, flat on the floor, as XR floor-plane [u, v] = [x, -z] (not normalised): its forward
 *  direction plus its top edge, so a phone held level or pointed straight down at the table both give the way
 *  away from the user. q: [x, y, z, w]. */
export function faceFromQuat([x, y, z, w]) {
  const fx = -2 * (x * z + w * y), fz = -(1 - 2 * (x * x + y * y));  // camera -Z
  const ux = 2 * (x * y - w * z), uz = 2 * (y * z + w * x);           // camera +Y
  return [fx + ux, -(fz + uz)];
}

/**
 * Tabletop fit: the map of the data grid scaled to fit, centred, in the rectangle that two opposite corners mark.
 * a, b: the corners in the XR floor plane [u, v] (m); face: the viewing direction [u, v] (any length; the
 * rectangle's sides run along and across it; none: across A-B); grid: gridFrame() in site metres.
 * The grid's longer side lies along the rectangle's longer side, north (grid up) away from the viewer where that
 * keeps it so (else to the left). Returns {T, f, phi, rect: {c, w, d}, size: [along w, along d]}:
 * site [e, n] -> uv = rect.c + f R(phi) ([e, n] - grid.c); the overlay matrix is enuToXrMatrix(T, y) times a
 * uniform scale f (applyT(T, uv) / f gives back site metres).
 */
export function tableLayout(a, b, face, grid, margin = 0.95) {
  const du = b[0] - a[0], dv = b[1] - a[1];
  let [fu, fv] = face || [0, 0];
  if (!(Math.hypot(fu, fv) > 1e-9)) [fu, fv] = [-dv, du];
  const L = Math.hypot(fu, fv) || 1;
  fu /= L; fv /= L;
  const ru = fv, rv = -fu;   // to the viewer's right
  let w = Math.abs(du * ru + dv * rv), d = Math.abs(du * fu + dv * fv);
  if (Math.min(w, d) < 0.05) w = d = Math.hypot(du, dv) / Math.SQRT2; // corners in line with the view: a square
  const c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const same = (grid.w >= grid.h) === (w >= d);
  const beta = same ? Math.atan2(rv, ru) : Math.atan2(fv, fu);   // where the grid's east side (SW-SE) points
  const phi = beta - grid.angle;
  const [mw, md] = same ? [grid.w, grid.h] : [grid.h, grid.w];
  const f = margin * Math.min(w / mw, d / md);
  const cp = Math.cos(phi), sp = Math.sin(phi);
  const T = { theta: -phi, te: f * grid.c[0] - (cp * c[0] + sp * c[1]), tn: f * grid.c[1] - (-sp * c[0] + cp * c[1]) };
  return { T, f, phi, rect: { c, w, d }, size: [mw * f, md * f] };
}

/** Tabletop zoom: a factor on the fitted scale, 0.25x to 8x, in steps of √2 (buttons) or free (pinch). */
export const TABLE_ZOOM = { min: 0.25, max: 8 };
export const clampZoom = (k) => Math.min(TABLE_ZOOM.max, Math.max(TABLE_ZOOM.min, Number(k) > 0 ? Number(k) : 1));
/** The next √2 step from zoom k: dir +1 in, -1 out (snapped to the √2 ladder, clamped). */
export const zoomStep = (k, dir) => clampZoom(2 ** ((Math.round(Math.log2(clampZoom(k)) * 2) + Math.sign(dir)) / 2));

/** A tableLayout fit zoomed by k (clampZoom) about the grid centre, which stays on the rectangle's centre: same
 *  {T, f, phi, rect, size} shape with f and size times k, plus zoom. Zoomed in, the map runs past the rectangle. */
export function tableZoom(fit, grid, k) {
  const zoom = clampZoom(k), f = fit.f * zoom, d = f - fit.f;
  return { ...fit, f, zoom, T: { ...fit.T, te: fit.T.te + d * grid.c[0], tn: fit.T.tn + d * grid.c[1] }, size: fit.size.map((s) => s * zoom) };
}
