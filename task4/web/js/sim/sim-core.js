// Pure helpers of the simulator (ground lattice, dose texture, labels, start spot). No DOM / Cesium: node-tested.
import { DOSE_RAMP, doseAlpha, doseT, rampColor } from '../core/overlay-math.js';

export const GROUND_N = 25;   // first ground lattice per side: quick, so the walker can start
const MARGIN = 0.25;          // lattice margin, fraction of the grid size, so the walker's start (south of the grid) is on it
const D2R = Math.PI / 180;

/** Point (u, v) in [0, 1]^2 of the survey grid in site ENU. cornersEnu: [{e, n}] x4, order SW SE NE NW. */
export function gridPoint(cornersEnu, u, v) {
  const [sw, se, , nw] = cornersEnu;
  return { e: sw.e + u * (se.e - sw.e) + v * (nw.e - sw.e), n: sw.n + u * (se.n - sw.n) + v * (nw.n - sw.n) };
}

/** Inverse of gridPoint: site ENU (e, n) -> {u, v} (outside the grid: < 0 or > 1). */
export function gridUv(cornersEnu, e, n) {
  const [sw, se, , nw] = cornersEnu;
  const ux = se.e - sw.e, uy = se.n - sw.n, vx = nw.e - sw.e, vy = nw.n - sw.n;
  const det = ux * vy - uy * vx;
  if (!det) return { u: NaN, v: NaN };
  const dx = e - sw.e, dy = n - sw.n;
  return { u: (dx * vy - dy * vx) / det, v: (ux * dy - uy * dx) / det };
}

/**
 * Ground heights sampled on an n x n lattice (row 0 = v 0 = south) -> ground only. Samples from photogrammetry hit
 * tree crowns, cars and roofs: anything more than `above` m over the low quantile `q` of all samples, and missing
 * samples, are filled from valid neighbours; then a grey-scale opening (min then max filter, radius r cells) removes
 * what is left that is narrower than the filter. Last, `maxRise` (m per cell, default none) caps the step between
 * neighbours by lowering the high side, so a wall or roof edge left in the lattice becomes a ramp, not a cliff.
 * Returns a new Float64Array (all finite; zeros when nothing is valid).
 */
export function cleanHeights(h, n, { above = 2.5, q = 0.2, r = 1, maxRise = Infinity } = {}) {
  const ok = [...h].filter(Number.isFinite).sort((a, b) => a - b);
  if (!ok.length) return new Float64Array(n * n);
  const ref = ok[Math.min(ok.length - 1, Math.floor(q * ok.length))];
  let g = Float64Array.from(h, (x) => (Number.isFinite(x) && x <= ref + above ? x : NaN));
  // Fill holes from finite neighbours (8-connected), a ring per pass.
  for (let pass = 0; pass < 2 * n && g.some(Number.isNaN); pass++) {
    const next = g.slice();
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (!Number.isNaN(g[y * n + x])) continue;
        let s = 0, c = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
          const v = g[yy * n + xx];
          if (!Number.isNaN(v)) { s += v; c++; }
        }
        if (c) next[y * n + x] = s / c;
      }
    }
    g = next;
  }
  g = g.map((x) => (Number.isNaN(x) ? ref : x));
  const filt = (src, pick) => {
    const out = new Float64Array(n * n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        let m = src[y * n + x];
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < n && yy < n) m = pick(m, src[yy * n + xx]);
        }
        out[y * n + x] = m;
      }
    }
    return out;
  };
  if (r > 0) g = filt(filt(g, Math.min), Math.max);
  if (Number.isFinite(maxRise)) {
    // Two raster sweeps of a chamfer pass: g <= neighbour + maxRise * (1 or sqrt 2) for all 8 neighbours.
    const d2 = maxRise * Math.SQRT2;
    for (let it = 0; it < 4; it++) {
      let changed = false;
      for (const dir of [1, -1]) {
        for (let k = 0; k < n * n; k++) {
          const idx = dir > 0 ? k : n * n - 1 - k, x = idx % n, y = (idx - x) / n;
          let m = g[idx];
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy;
            if ((dx || dy) && xx >= 0 && yy >= 0 && xx < n && yy < n) m = Math.min(m, g[yy * n + xx] + (dx && dy ? d2 : maxRise));
          }
          if (m < g[idx]) { g[idx] = m; changed = true; }
        }
      }
      if (!changed) break;
    }
  }
  return g;
}

/** Bilinear lookup in an n x n lattice over (u, v) in [0, 1]^2 (row 0 = v 0), clamped at the edges. */
export function heightAt(g, n, u, v) {
  const x = Math.min(n - 1, Math.max(0, u * (n - 1))), y = Math.min(n - 1, Math.max(0, v * (n - 1)));
  const x0 = Math.min(n - 2, Math.floor(x)), y0 = Math.min(n - 2, Math.floor(y));
  const fx = x - x0, fy = y - y0, i = y0 * n + x0;
  return (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + n] * (1 - fx) + g[i + n + 1] * fx) * fy;
}

/**
 * Dose texture as RGBA8 (row 0 = north, as images are), `up` pixels per grid cell, bilinear in log dose: colour
 * rampColor and alpha doseAlpha of the normalised log dose on [min, max] µSv/h (the AR overlay's ramp and fade:
 * background transparent, hot areas up to DOSE_ALPHA_MAX). No-data cells are transparent.
 * g: overlay-math decodeDoseGrid() result (rows 0 = south). -> {width, height, data: Uint8ClampedArray}
 */
export function doseRgba(g, min, max, up = 4) {
  const { nx, ny, value, mask } = g;
  const width = nx * up, height = ny * up, data = new Uint8ClampedArray(width * height * 4);
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255, c = rampColor(t);
    lut.set([...c.map((x) => Math.round(x * 255)), Math.round(doseAlpha(t) * 255)], i * 4);
  }
  for (let py = 0; py < height; py++) {
    // Cell centres sit at (i + 0.5) / n; image row 0 is the north edge = decoded row ny - 1.
    const gy = Math.min(ny - 1, Math.max(0, ny - (py + 0.5) / up - 0.5));
    const y0 = Math.min(ny - 2, Math.floor(gy)), fy = gy - y0;
    for (let px = 0; px < width; px++) {
      const gx = Math.min(nx - 1, Math.max(0, (px + 0.5) / up - 0.5));
      const x0 = Math.min(nx - 2, Math.floor(gx)), fx = gx - x0;
      const near = Math.round(gy) * nx + Math.round(gx);
      if (!mask[near]) continue;
      const i = y0 * nx + x0;
      const l = (value[i] * (1 - fx) + value[i + 1] * fx) * (1 - fy) + (value[i + nx] * (1 - fx) + value[i + nx + 1] * fx) * fy;
      const k = Math.round(255 * doseT(10 ** l, min, max)) * 4, o = (py * width + px) * 4;
      data[o] = lut[k]; data[o + 1] = lut[k + 1]; data[o + 2] = lut[k + 2]; data[o + 3] = lut[k + 3];
    }
  }
  return { width, height, data };
}

/** Legend stops [[value, css]] of DOSE_RAMP over [min, max] (log scale), for the HUD legend. */
export function rampStops(ramp, min, max) {
  const a = Math.log10(min), b = Math.log10(max);
  return ramp.map(([t, c]) => [10 ** (a + t * (b - a)), c]);
}

/** Grid side (m): the larger of its two edges. */
export const gridSize = (c) => Math.max(Math.hypot(c[1].e - c[0].e, c[1].n - c[0].n), Math.hypot(c[3].e - c[0].e, c[3].n - c[0].n));
export const clampN = (x, lo, hi) => Math.max(lo, Math.min(hi, Math.round(x)));

/** Grid u or v of lattice index i of n (the lattice covers the grid plus MARGIN on each side). */
export const latticeUv = (i, n) => -MARGIN + (1 + 2 * MARGIN) * i / (n - 1);

/** Ground lattice cells per side for a cell size (m), within [lo, hi]. */
export const latticeN = (cornersEnu, cellM, lo, hi) => clampN((1 + 2 * MARGIN) * gridSize(cornersEnu) / cellM + 1, lo, hi);

/** Ground over the site from n x n raw heights: {heights, n, at(e, n) -> m or null off the lattice, uv(u, v) -> m}.
 *  The clean-up works in metres whatever n is: an opening about 12 m wide, steps capped at a 30 degree slope.
 *  bare (ion terrain, bare earth already): holes filled only, so a slope is not flattened under the walker. */
export function makeGround(heights, cornersEnu, n = GROUND_N, bare = false) {
  const span = 1 + 2 * MARGIN, cell = (span * gridSize(cornersEnu)) / (n - 1);
  const g = bare ? cleanHeights(heights, n, { above: Infinity, r: 0 })
    : cleanHeights(heights, n, { r: Math.max(1, Math.round(6 / cell)), maxRise: 0.58 * cell });
  const lat = (u) => (u + MARGIN) / span;
  return {
    heights: g, n,
    uv: (u, v) => heightAt(g, n, lat(u), lat(v)),
    at(e, nn) {
      const { u, v } = gridUv(cornersEnu, e, nn);
      const a = lat(u), b = lat(v);
      return a >= 0 && a <= 1 && b >= 0 && b <= 1 ? heightAt(g, n, a, b) : null;
    },
  };
}

/** GeoJSON geometry -> list of [lon, lat] paths (polygon rings as lines). */
export function lineParts(geometry) {
  switch (geometry?.type) {
    case 'LineString': return [geometry.coordinates];
    case 'MultiLineString': case 'Polygon': return geometry.coordinates;
    case 'MultiPolygon': return geometry.coordinates.flat();
    default: return [];
  }
}

/** The HUD legend for the dose layer: the AR ramp the ground shows instead of the PNG's colours. */
export function simLegendResults(results) {
  const m = results.manifest;
  const layers = m.layers.map((l) => (l.kind === 'raster' && l.data?.file && l.legend?.min > 0 && l.legend?.max > l.legend.min
    ? { ...l, legend: { ...l.legend, scale: 'log', stops: rampStops(DOSE_RAMP, l.legend.min, l.legend.max) } } : l));
  return { noData: results.noData, manifest: { ...m, layers } }; // createHud reads only these
}

/** Label stacking: the label nearest the bottom of the screen keeps its spot (no higher than minY below its own
 *  height), the others move up past any label they would overlap. items [{ax, ay, w, h}] -> y per item. */
export function declutter(items, minY) {
  const order = items.map((_, i) => i).sort((a, b) => items[b].ay - items[a].ay);
  const ys = new Array(items.length), boxes = [];
  for (const i of order) {
    const it = items[i];
    let y = Math.max(it.ay, it.h + minY);
    for (let moved = true; moved;) {
      moved = false;
      for (const b of boxes) {
        if (Math.abs(it.ax - b.x) < (it.w + b.w) / 2 + 4 && y > b.top - 4 && y - it.h < b.y) { y = b.top - 4; moved = true; }
      }
    }
    boxes.push({ x: it.ax, y, w: it.w, top: y - it.h });
    ys[i] = y;
  }
  return ys;
}

/** Start spots 14 or 22 m from the hotspot at site ENU c, south first: {e, n, headingDeg (facing c), pts: 5 points on
 *  the way to c}. Only spots whose way lies on the ground lattice (groundAt(e, n) != null). */
export function startCandidates(c, groundAt) {
  const out = [];
  for (const r of [14, 22]) {
    for (const a of [180, 150, 210, 120, 240, 90, 270, 60, 300, 30, 330, 0]) {
      const e = c.e + r * Math.sin(a * D2R), n = c.n + r * Math.cos(a * D2R);
      const pts = [0, 0.2, 0.4, 0.6, 0.8].map((f) => ({ e: e + f * (c.e - e), n: n + f * (c.n - n) }));
      if (pts.every((p) => groundAt(p.e, p.n) != null)) out.push({ e, n, headingDeg: (a + 180) % 360, pts });
    }
  }
  return out;
}

/** True when the scene heights over the points (null: nothing hit) stay within 1 m of the ground: no wall, crown or roof. */
export const isClear = (pts, heights, groundAt) =>
  pts.every((p, j) => { const z = heights[j]; return !Number.isFinite(z) || z < groundAt(p.e, p.n) + 1; });
