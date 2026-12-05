// "Room test (indoor)" site: the data area shrunk to a few metres for debugging WebXR AR and the
// calibration at night, without GPS or compass. DOM-free.
//
// Layout: two tape marks on the floor (or a table), A and then B at abM metres from A. The site origin
// (data-area centre) is the midpoint of A-B and grid east points from A to B, so the area spans sizeM
// metres around the marks. Only local metres matter; lat/lon are about the grid centre.
import { enuToLl, llToEnu } from '../core/geo.js';
import { t } from '../i18n/i18n.js';

const num = (v, d) => (Number(v) > 0 ? Number(v) : d);

/** Manifest site object. params: URLSearchParams with ?roomsize= (data-area width, m, default 3) and
 *  ?roomab= (A-B distance, m, default 2). */
export function roomSite(manifest, params = new URLSearchParams()) {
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

/** Guided calibration steps for calib-ui (opts.steps): the site's two points (A, then B) with the instruction
 *  shown for each. points: [{id, en, sigma, label}] (A first); abM: A-B distance in metres. */
export function roomSteps(points, abM) {
  const d = `${Number((Number(abM) || 2).toFixed(2))} m`;
  const text = [
    t('Stand at your first spot (a tape mark on the floor), aim the cross at it and tap Mark.'),
    t('Walk to a second spot {d} away (use a tape measure), aim the cross at it and tap Mark.', { d }),
  ];
  return points.slice(0, 2).map((p, i) => ({ ...p, text: text[i] }));
}
