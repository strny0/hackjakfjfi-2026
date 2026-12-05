// Pure helpers for the AR ground overlay (overlay.js): dose colour ramp + alpha, dose-grid decoding, dig-pit
// geometry and label text. No DOM / THREE, so node tests can import it.

/** Dose ramp in sRGB over t = normalised log-dose (0 = legend min, 1 = legend max). Deep blue fades in
 *  from the background, turns mint, sun, ember, then a near-white core at the peak. Also used for the UI legend. */
export const DOSE_RAMP = [
  [0.00, '#1d4e89'],
  [0.28, '#1fa2a6'],
  [0.50, '#7ed6a5'],
  [0.66, '#f5d76e'],
  [0.80, '#f6923a'],
  [0.92, '#ef3e5c'],
  [1.00, '#ffe4ec'],
];
export const DOSE_ALPHA_MAX = 0.8;

const clamp01 = (x) => Math.min(1, Math.max(0, x));
export const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

/** [r, g, b] in 0..1 (sRGB) for t in 0..1, piecewise linear between DOSE_RAMP stops. */
export function rampColor(t, ramp = DOSE_RAMP) {
  t = clamp01(t);
  let i = 1;
  while (i < ramp.length - 1 && t > ramp[i][0]) i++;
  const [t0, c0] = ramp[i - 1], [t1, c1] = ramp[i];
  const f = t1 > t0 ? clamp01((t - t0) / (t1 - t0)) : 0;
  const a = hexRgb(c0), b = hexRgb(c1);
  return a.map((v, k) => v + (b[k] - v) * f);
}

/** RGBA8 lookup table (n x 1) of rampColor, alpha = doseAlpha, for a GPU texture. */
export function rampLut(n = 256, ramp = DOSE_RAMP) {
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), c = rampColor(t, ramp);
    out.set([...c.map((v) => Math.round(v * 255)), Math.round(doseAlpha(t) * 255)], i * 4);
  }
  return out;
}

/** CSS linear-gradient of the ramp (for a legend matching the AR colours). */
export const rampCss = (dir = 'to right', ramp = DOSE_RAMP) =>
  `linear-gradient(${dir}, ${ramp.map(([t, c]) => `${c} ${(t * 100).toFixed(0)}%`).join(', ')})`;

/** Normalised log-dose: legend min -> 0, legend max -> 1 (clamped). */
export function doseT(uSv_h, min, max) {
  if (!(uSv_h > 0) || !(max > min) || !(min > 0)) return 0;
  return clamp01((Math.log10(uSv_h) - Math.log10(min)) / (Math.log10(max) - Math.log10(min)));
}

/** Overlay alpha for normalised log-dose t: background (t < 0.15) invisible, rising to DOSE_ALPHA_MAX
 *  from t ~ 0.85. Mirrored in the fragment shader through the LUT alpha channel. */
export const doseAlpha = (t) => DOSE_ALPHA_MAX * smoothstep(0.15, 0.85, t);

/** Decode the manifest dose "data" grid (encoding log10-json, row 0 = north) to texture-ready arrays with
 *  row 0 = south: value = log10 uSv/h (no-data filled with the minimum, so it reads as background) and
 *  mask = 1 data / 0 no-data. */
export function decodeDoseGrid(grid) {
  const { nx, ny, values } = grid;
  if (!(nx > 1 && ny > 1) || values?.length !== nx * ny) throw new Error('bad dose grid');
  let lo = Infinity, hi = -Infinity;
  for (const v of values) if (v != null && Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  if (!Number.isFinite(lo)) lo = hi = -3;
  const value = new Float32Array(nx * ny), mask = new Float32Array(nx * ny);
  for (let r = 0; r < ny; r++) {
    for (let c = 0; c < nx; c++) {
      const v = values[(ny - 1 - r) * nx + c], ok = v != null && Number.isFinite(v);
      value[r * nx + c] = ok ? v : lo;
      mask[r * nx + c] = ok ? 1 : 0;
    }
  }
  return { nx, ny, value, mask, min: lo, max: hi };
}

/** Dose sampler over a decodeDoseGrid() grid: (e, n) in site ENU -> uSv/h (nearest cell), or null outside the
 *  grid / on a no-data cell. corners = grid.corners_wgs84 as site ENU [[e, n] x4], order SW SE NE NW. */
export function makeDoseSampler(g, corners) {
  const [sw, se, , nw] = corners;
  const ux = se[0] - sw[0], uy = se[1] - sw[1], vx = nw[0] - sw[0], vy = nw[1] - sw[1];
  const uu = ux * ux + uy * uy, vv = vx * vx + vy * vy;
  return (e, n) => {
    if (!(uu > 0 && vv > 0) || !Number.isFinite(e) || !Number.isFinite(n)) return null;
    const u = ((e - sw[0]) * ux + (n - sw[1]) * uy) / uu, v = ((e - sw[0]) * vx + (n - sw[1]) * vy) / vv;
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null;
    const i = Math.floor(v * g.ny) * g.nx + Math.floor(u * g.nx); // decoded rows: 0 = south
    return g.mask[i] ? 10 ** g.value[i] : null;
  };
}

/** Dig-pit depth profile: an upside-down gaussian truncated at the rim. rho = r / R; returns the depth
 *  fraction (1 at the centre, 0 at and beyond the rim), monotone decreasing. k sets the rim sharpness. */
export function pitProfile(rho, k = 2.6) {
  if (!(rho < 1)) return 0;
  const e = Math.exp(-k);
  return (Math.exp(-k * rho * rho) - e) / (1 - e);
}

const RADIUS_MIN_M = 0.5, RADIUS_MAX_M = 3;

/** Drawn dig-pit radius in site metres: half-max zone radius clamped to 0.5..3 m, times the site scale.
 *  Shared by the overlay (pitSpec) and the HUD "Dig here" test so both agree. */
export function pitRadius(props, { scale = 1 } = {}) {
  const rData = Number.isFinite(props.radius_m) ? props.radius_m : 1;
  return Math.min(RADIUS_MAX_M, Math.max(RADIUS_MIN_M, rData)) * scale;
}

/** True when the pipeline flagged the hotspot as not confirmed by the spectrum (spectrum_consistent === false;
 *  a missing field, as in older geojson, is not a flag). */
export const spectrumUnconfirmed = (hs) => hs?.spectrum_consistent === false;

/** Display name of a hotspot: the pipeline's `label` when present, else the nuclide (old geojson), else
 *  `unknown`. A spectrum-unconfirmed hotspot gets a visible "⚠" and, unless the label already says so,
 *  "(not confirmed by spectrum)". */
export function hotspotName(hs, unknown = 'unknown nuclide') {
  const label = typeof hs?.label === 'string' ? hs.label.trim() : '';
  const base = label || (hs?.nuclide && hs.nuclide !== 'unknown' ? hs.nuclide : unknown);
  if (!spectrumUnconfirmed(hs)) return base;
  return `⚠ ${base}${/not confirmed/i.test(base) ? '' : ' (not confirmed by spectrum)'}`;
}

/** Pit dimensions and label for one hotspot feature's properties. mapper: siteMapper (scale, markScale).
 *  radius = the hotspot's half-max zone radius (radius_m, clamped to 0.5..3 m) on the site scale; depth =
 *  props.depth_m when the pipeline provides one, else 0 (a flat footprint, depthKnown = false): an
 *  unestimated depth is never drawn as a depth. */
export function pitSpec(props, { scale = 1, markScale = 1 } = {}) {
  const rData = Number.isFinite(props.radius_m) ? props.radius_m : 1;
  const rPhys = Math.min(RADIUS_MAX_M, Math.max(RADIUS_MIN_M, rData));
  const depthKnown = Number.isFinite(props.depth_m) && props.depth_m >= 0;
  const dPhys = depthKnown ? Math.max(0.05, props.depth_m) : 0;
  const dose = props.peak_uSv_h;
  const nuclide = hotspotName(props, 'Unidentified');
  const width = `Ø ${rData > RADIUS_MAX_M ? '≥' : ''}${fmtLen(2 * rPhys)}`;
  return {
    radius: pitRadius(props, { scale }),
    depth: dPhys * markScale,
    depthKnown,
    label: {
      kicker: `DIG ZONE ${props.id ?? ''}`.trim(),
      title: `${nuclide} · ${fmtDose(dose)}`,
      detail: `${width} · ${depthKnown ? `dig ≈ ${fmtLen(props.depth_m)}` : 'depth not estimated'}`,
    },
  };
}

/** "49.6 µSv/h", "9.50 µSv/h", "120 µSv/h", "—" */
export function fmtDose(v) {
  if (!Number.isFinite(v)) return '—';
  const s = v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toPrecision(2);
  return `${s} µSv/h`;
}

/** Lengths: < 1 m in cm ("35 cm"), else metres with one decimal ("4.5 m"). */
export function fmtLen(m) {
  return m < 1 ? `${Math.round(m * 100)} cm` : `${m.toFixed(1)} m`;
}

/** Above this radius (m) the 2-sigma ring is not drawn (it would swamp the site); the HUD shows the value as text. */
export const SIGMA_RING_MAX_M = 10;

/** Ring label value (m), quantised so it does not flicker: 1 cm below 0.2 m, 0.1 m below 2 m, else 0.5 m. */
export function quantRingM(r) {
  const step = r < 0.2 ? 0.01 : r < 2 ? 0.1 : 0.5;
  return Math.round(r / step) * step;
}

/** World height of a billboard label at distance d (m): ~constant on-screen size, clamped so it never
 *  dwarfs a room-scale site up close or vanishes at 30 m. */
export const labelHeight = (d, { k = 0.05, min = 0.035, max = 1.6 } = {}) => Math.min(max, Math.max(min, d * k));

/** Stake-out pegs along closed rings of {x, z} (overlay metric frame): evenly spaced about spacingM apart
 *  (the ring perimeter split into round(L / spacingM) equal steps, at least 3 per ring), the first on each
 *  ring's first vertex. A repeated closing vertex is ignored. Numbered 1..N across all rings in input order. */
export function stakeoutPegs(rings, spacingM = 3) {
  const out = [];
  for (const ring of rings || []) {
    const pts = ring.length > 1 && ring[0].x === ring.at(-1).x && ring[0].z === ring.at(-1).z ? ring.slice(0, -1) : ring;
    if (pts.length < 2) continue;
    const seg = pts.map((p, i) => Math.hypot(pts[(i + 1) % pts.length].x - p.x, pts[(i + 1) % pts.length].z - p.z));
    const len = seg.reduce((a, b) => a + b, 0);
    if (!(len > 0)) continue;
    const n = Math.max(3, Math.round(len / spacingM)), step = len / n;
    let i = 0, start = 0; // start: perimeter distance at pts[i]
    for (let k = 0; k < n; k++) {
      const s = k * step;
      while (i < seg.length - 1 && start + seg[i] <= s) start += seg[i++];
      const t = seg[i] > 0 ? (s - start) / seg[i] : 0, a = pts[i], b = pts[(i + 1) % pts.length];
      out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, n: out.length + 1 });
    }
  }
  return out;
}

/** Height (m above ground) of a bouncing hotspot arrow at time t (s): touches `base`, peaks at base + amp
 *  every half period — a ball-like |sin| bounce, never below the base. */
export function bounceHeight(t, { base = 2.5, amp = 1.0, period = 1.2 } = {}) {
  return base + amp * Math.abs(Math.sin((Math.PI * t) / period));
}

/** 3D hotspot arrow (metres): a cylinder shaft over a cone whose tip points down at the peak. */
export const ARROW = { shaftLength: 2.2, shaftRadius: 0.3, coneLength: 1.4, coneRadius: 0.7 };

/** Centre heights of the cone and shaft (and the top) for a tip at tipHeight m above ground. */
export function arrowParts(tipHeight) {
  const coneCenter = tipHeight + ARROW.coneLength / 2;
  const shaftCenter = tipHeight + ARROW.coneLength + ARROW.shaftLength / 2;
  return { coneCenter, shaftCenter, top: tipHeight + ARROW.coneLength + ARROW.shaftLength };
}

/** Ground cross over a hotspot centre: [N-S segment, E-W segment] as [[lon, lat], [lon, lat]], arms halfLen m. */
export function crossSegments(lat, lon, halfLen = 1.25) {
  const dLat = halfLen / 111132.92;                                     // m per degree of latitude (WGS 84, ~50° N)
  const dLon = halfLen / (111412.84 * Math.cos((lat * Math.PI) / 180)); // m per degree of longitude
  return [[[lon, lat - dLat], [lon, lat + dLat]], [[lon - dLon, lat], [lon + dLon, lat]]];
}
