// ALARA walking route over the decoded dose grid (decodeDoseGrid): Dijkstra on the 8-connected cell graph,
// edge cost = walking time x (mean dose rate of the two cells + H0). Pure module (no DOM, no three.js).
// Cells in the off-limits zone are x1000 (avoided unless there is no other way), except around the goal pit.
// No-data cells are walkable at the grid minimum (unknown, assumed background).

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/** Binary min-heap of (key, id) pairs (lazy deletion). */
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, id) {
    const { k, v } = this;
    let i = k.length;
    k.push(key); v.push(id);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = id;
  }
  pop() {
    const { k, v } = this;
    const id = v[0], lk = k.pop(), lv = v.pop(), n = k.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    return id;
  }
}

/** Douglas-Peucker on [{e, n}] (iterative), tolerance in metres; a chord for which bad(a, b) is true is never accepted. */
function simplify(pts, tol, bad) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const dx = pts[b].e - pts[a].e, dy = pts[b].n - pts[a].n, L = Math.hypot(dx, dy);
    let worst = -1, wd = 0;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i].e - pts[a].e, py = pts[i].n - pts[a].n;
      const d = L > 0 ? Math.abs(px * dy - py * dx) / L : Math.hypot(px, py);
      if (d > wd) { wd = d; worst = i; }
    }
    if (worst >= 0 && (wd > tol || bad(pts[a], pts[b]))) { keep[worst] = 1; stack.push([a, worst], [worst, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/**
 * Lowest-dose walking route start -> goal rim.
 * grid: decodeDoseGrid() result {nx, ny, value (log10 uSv/h, row 0 = south), mask}; corners: grid corners in site ENU
 * [[e, n] x4] (order SW SE NE NW, as makeDoseSampler); start / goal: {e, n}.
 * opts: goalRadiusM (route ends at the pit rim), offLimitsUSvH (zone level; omit = no zone), speedMps = 1, h0USvH = 0.5
 * (time penalty so detours stay sane), zonePenalty = 1000, marginPenalty = 10 (one-cell band around the zone: keeps the
 * line a cell away from it where there is room, position error is metres), bufferM = 0 (the user's position
 * uncertainty: cells within bufferM of the zone count as zone for the search; zoneM still measures the zone itself).
 * Returns {points: [{e, n}], lengthM, doseUSv, straightDoseUSv, zoneM} (straight = start -> goal rim in a line; zoneM =
 * metres of the route inside the zone outside the pit surroundings, > 0 when there is no way around), or null on bad
 * input. When the route is no better than the straight line and that line avoids the zone, the straight line is returned.
 */
export function alaraRoute(grid, corners, start, goal, opts = {}) {
  const { goalRadiusM = 0, offLimitsUSvH = Infinity, speedMps = 1, h0USvH = 0.5, zonePenalty = 1000, marginPenalty = 10, bufferM = 0 } = opts;
  const { nx, ny, value, mask } = grid;
  const [sw, se, , nw] = corners;
  const ux = se[0] - sw[0], uy = se[1] - sw[1], vx = nw[0] - sw[0], vy = nw[1] - sw[1];
  const det = ux * vy - uy * vx;
  if (!det || ![start.e, start.n, goal.e, goal.n].every(Number.isFinite)) return null;
  const cux = ux / nx, cuy = uy / nx, cvx = vx / ny, cvy = vy / ny; // one cell step along i / j, metres
  const cellM = Math.min(Math.hypot(cux, cuy), Math.hypot(cvx, cvy));
  const frac = (p) => { // ENU -> fractional cell coords (i, j)
    const dx = p.e - sw[0], dy = p.n - sw[1];
    return [((dx * vy - dy * vx) / det) * nx, ((ux * dy - uy * dx) / det) * ny];
  };
  const cellAt = (p) => {
    const [fi, fj] = frac(p);
    return [Math.min(nx - 1, Math.max(0, Math.floor(fi))), Math.min(ny - 1, Math.max(0, Math.floor(fj)))];
  };
  const centre = (i, j) => ({ e: sw[0] + (i + 0.5) * cux + (j + 0.5) * cvx, n: sw[1] + (i + 0.5) * cuy + (j + 0.5) * cvy });

  const N = nx * ny, H = new Float32Array(N);
  let lo = Infinity;
  for (let c = 0; c < N; c++) if (mask[c] && value[c] < lo) lo = value[c];
  const hMin = Number.isFinite(lo) ? 10 ** lo : 0;
  for (let c = 0; c < N; c++) H[c] = mask[c] ? 10 ** value[c] : hMin;
  const doseAt = (p) => { // uSv/h at a point; outside the grid = background
    const [fi, fj] = frac(p);
    return fi >= 0 && fi < nx && fj >= 0 && fj < ny ? H[Math.floor(fj) * nx + Math.floor(fi)] : hMin;
  };
  const integrate = (pts) => { // uSv along a polyline at walking speed
    let sum = 0;
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k], b = pts[k + 1], len = Math.hypot(b.e - a.e, b.n - a.n), steps = Math.max(1, Math.ceil(len / (cellM / 2)));
      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        sum += doseAt({ e: a.e + (b.e - a.e) * t, n: a.n + (b.n - a.n) * t }) * (len / steps / speedMps);
      }
    }
    return sum / 3600;
  };

  const R = Math.max(0, goalRadiusM);
  const rimPoint = (p) => { // point on the goal rim towards p (p itself when inside the rim)
    const d = Math.hypot(p.e - goal.e, p.n - goal.n);
    return d <= R || d === 0 ? p : { e: goal.e + ((p.e - goal.e) * R) / d, n: goal.n + ((p.n - goal.n) * R) / d };
  };
  const straight = [start, rimPoint(start)];
  const straightDoseUSv = integrate(straight);

  const [si, sj] = cellAt(start), [gi, gj] = cellAt(goal);
  const rimCell = Math.max(R, cellM * 0.75); // cells this close to the goal end the search
  const allow = R + cellM * 1.5; // the pit itself may lie inside the zone: no penalty near the goal
  const inZone = new Uint8Array(N);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = j * nx + i;
    if (H[c] >= offLimitsUSvH) { const p = centre(i, j); if (Math.hypot(p.e - goal.e, p.n - goal.n) > allow) inZone[c] = 1; }
  }
  // Zone grown by the position uncertainty: centres within bufferM + half a cell of a zone centre (the zone edge lies
  // about half a cell out from its centres), not near the goal.
  let inBuf = inZone;
  if (bufferM > 0) {
    inBuf = dilateMask(inZone, nx, ny, bufferM + cellM / 2, Math.hypot(cux, cuy), Math.hypot(cvx, cvy));
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const p = centre(i, j);
      if (Math.hypot(p.e - goal.e, p.n - goal.n) <= allow) inBuf[j * nx + i] = 0;
    }
  }
  const margin = new Uint8Array(N); // cells next to the (buffered) zone (not near the goal)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = j * nx + i;
    if (inBuf[c]) continue;
    const p = centre(i, j);
    if (Math.hypot(p.e - goal.e, p.n - goal.n) <= allow) continue;
    for (const [di, dj] of DIRS) {
      const a = i + di, b = j + dj;
      if (a >= 0 && b >= 0 && a < nx && b < ny && inBuf[b * nx + a]) { margin[c] = 1; break; }
    }
  }
  const stepLen = DIRS.map(([di, dj]) => Math.hypot(di * cux + dj * cvx, di * cuy + dj * cvy));

  const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  const heap = new Heap();
  const s0 = sj * nx + si;
  dist[s0] = 0;
  heap.push(0, s0);
  let endCell = -1;
  while (heap.size) {
    const c = heap.pop();
    if (done[c]) continue;
    done[c] = 1;
    const ci = c % nx, cj = (c - ci) / nx;
    const cp = centre(ci, cj);
    if ((ci === gi && cj === gj) || Math.hypot(cp.e - goal.e, cp.n - goal.n) <= rimCell) { endCell = c; break; }
    for (let d = 0; d < 8; d++) {
      const i = ci + DIRS[d][0], j = cj + DIRS[d][1];
      if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
      const q = j * nx + i;
      if (done[q]) continue;
      const w = (stepLen[d] / speedMps) * (0.5 * (H[c] + H[q]) + h0USvH) * (inBuf[q] ? zonePenalty : margin[q] ? marginPenalty : 1);
      if (dist[c] + w < dist[q]) { dist[q] = dist[c] + w; prev[q] = c; heap.push(dist[q], q); }
    }
  }
  if (endCell < 0) return null;

  const cells = [];
  for (let c = endCell; c >= 0; c = prev[c]) cells.push(centre(c % nx, (c - (c % nx)) / nx));
  cells.reverse();
  const last = cells[cells.length - 1];
  const [fi0, fj0] = frac(start), inside = fi0 >= 0 && fi0 < nx && fj0 >= 0 && fj0 < ny;
  const route = [start, ...cells.slice(inside ? 1 : 0), ...(Math.hypot(last.e - goal.e, last.n - goal.n) > R ? [rimPoint(last)] : [])];
  const zoneAt = (p, z = inZone) => { const [fi, fj] = frac(p); return fi >= 0 && fi < nx && fj >= 0 && fj < ny && z[Math.floor(fj) * nx + Math.floor(fi)] === 1; };
  const crossesZone = (a, b) => { // simplified chord must not clip a (buffered) zone cell
    const steps = Math.ceil(Math.hypot(b.e - a.e, b.n - a.n) / (cellM / 2));
    for (let s = 1; s < steps; s++) if (zoneAt({ e: a.e + ((b.e - a.e) * s) / steps, n: a.n + ((b.n - a.n) * s) / steps }, inBuf)) return true;
    return false;
  };
  const zoneLen = (pts, z = inZone) => { // metres of a polyline inside zone cells
    let m = 0;
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k], b = pts[k + 1], len = Math.hypot(b.e - a.e, b.n - a.n), steps = Math.max(1, Math.ceil(len / (cellM / 4)));
      for (let s = 0; s < steps; s++) if (zoneAt({ e: a.e + ((b.e - a.e) * (s + 0.5)) / steps, n: a.n + ((b.n - a.n) * (s + 0.5)) / steps }, z)) m += len / steps;
    }
    return m;
  };
  let points = simplify(route, cellM * 0.5, crossesZone), doseUSv = integrate(points);
  if (doseUSv >= straightDoseUSv && zoneLen(straight, inBuf) === 0) { points = straight; doseUSv = straightDoseUSv; }
  let lengthM = 0;
  for (let k = 0; k + 1 < points.length; k++) lengthM += Math.hypot(points[k + 1].e - points[k].e, points[k + 1].n - points[k].n);
  return { points, lengthM, doseUSv, straightDoseUSv, zoneM: zoneLen(points) };
}

const fmtU = (x) => (x < 0.01 ? '<0.01' : x < 1 ? x.toFixed(2) : x < 10 ? x.toFixed(1) : x.toFixed(0));

/** "Low-dose route 48 m · ≈0.31 µSv (straight 0.92 µSv)", plus "· ⚠ crosses the off-limits zone for 6 m" when it must. */
export function fmtRoute(r) {
  const z = r.zoneM >= 0.5 ? ` · ⚠ crosses the off-limits zone for ${Math.round(r.zoneM)} m` : '';
  return `Low-dose route ${Math.round(r.lengthM)} m · ≈${fmtU(r.doseUSv)} µSv (straight ${fmtU(r.straightDoseUSv)} µSv)${z}`;
}

/** Recompute throttle for the AR loops: due(pose, target, nowMs) is true when the target changed or the user moved
 *  > moveM since the last compute, at most once per minMs. reset() forces the next call (layer switched on). */
export function routeTracker(minMs = 1000, moveM = 3) {
  let at = -Infinity, tgt = null, e = 0, n = 0;
  return {
    reset() { at = -Infinity; tgt = null; },
    due(pose, target, now) {
      if (!pose || !target || now - at < minMs) return false;
      if (target === tgt && Math.hypot(pose.e - e, pose.n - n) <= moveM) return false;
      at = now; tgt = target; e = pose.e; n = pose.n;
      return true;
    },
  };
}

/** 1-D squared distance transform (Felzenszwalb & Huttenlocher, lower envelope of parabolas) of src[off + q * stride]
 *  (0 on features, Infinity elsewhere, or squared distances from a previous pass), samples s apart, into dst. */
function edt1(src, n, off, stride, s, dst, v, z) {
  let k = -1;
  for (let q = 0; q < n; q++) {
    const fq = src[off + q * stride];
    if (fq === Infinity) continue;
    const xq = q * s;
    while (k >= 0) {
      const p = v[k], xp = p * s, x = (fq + xq * xq - src[off + p * stride] - xp * xp) / (2 * (xq - xp));
      if (x > z[k]) { v[++k] = q; z[k] = x; break; }
      k--;
    }
    if (k < 0) { k = 0; v[0] = q; z[0] = -Infinity; }
  }
  if (k < 0) { for (let q = 0; q < n; q++) dst[off + q * stride] = Infinity; return; }
  z[k + 1] = Infinity;
  for (let q = 0, j = 0; q < n; q++) {
    const xq = q * s;
    while (z[j + 1] < xq) j++;
    const p = v[j], dx = xq - p * s;
    dst[off + q * stride] = dx * dx + src[off + p * stride];
  }
}

/** Euclidean distance (m) from every cell centre of an nx x ny grid (cells sx x sy m) to the nearest centre of a cell
 *  with mask[c] truthy; 0 on those cells, Infinity everywhere when there are none. Exact, O(nx * ny). */
export function maskDistance(mask, nx, ny, sx = 1, sy = 1) {
  const f = new Float64Array(nx * ny), g = new Float64Array(nx * ny);
  for (let c = 0; c < nx * ny; c++) f[c] = mask[c] ? 0 : Infinity;
  const m = Math.max(nx, ny), v = new Int32Array(m), z = new Float64Array(m + 1);
  for (let i = 0; i < nx; i++) edt1(f, ny, i, nx, sy, g, v, z); // columns
  for (let j = 0; j < ny; j++) edt1(g, nx, j * nx, 1, sx, f, v, z); // rows
  for (let c = 0; c < nx * ny; c++) f[c] = Math.sqrt(f[c]);
  return f;
}

/** Binary dilation of mask by a disc of radius rM (metres; cells sx x sy m): 1 where a mask cell centre lies within rM
 *  of the cell centre. The same as a max filter with a disc kernel, done through maskDistance (exact disc, cost
 *  independent of rM). */
export function dilateMask(mask, nx, ny, rM, sx = 1, sy = 1) {
  const d = maskDistance(mask, nx, ny, sx, sy), out = new Uint8Array(nx * ny);
  for (let c = 0; c < nx * ny; c++) out[c] = d[c] <= rM + 1e-9 ? 1 : 0;
  return out;
}

// Marching squares edge pairs per corner code (bit 0 = (i, j), 1 = (i+1, j), 2 = (i+1, j+1), 3 = (i, j+1)); edges:
// 0 bottom, 1 right, 2 top, 3 left. Saddles 5 / 10 are resolved by the cell-centre value (SADDLE).
const MS_EDGES = [[], [3, 0], [0, 1], [3, 1], [1, 2], null, [0, 2], [3, 2], [2, 3], [0, 2], null, [1, 2], [1, 3], [0, 1], [3, 0], []];
const SADDLE = { 5: [[[3, 0], [1, 2]], [[0, 1], [2, 3]]], 10: [[[0, 1], [2, 3]], [[3, 0], [1, 2]]] }; // [centre low, centre high]

/** Line segments where the node field f (nx x ny nodes, row-major, row 0 = south) crosses t, linearly interpolated.
 *  Returns [x0, y0, x1, y1, ...] in node units (node (i, j) = (i, j)). */
export function isoSegments(f, nx, ny, t) {
  const out = [];
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
    const a = f[j * nx + i], b = f[j * nx + i + 1], c = f[(j + 1) * nx + i + 1], d = f[(j + 1) * nx + i];
    const code = (a >= t) | ((b >= t) << 1) | ((c >= t) << 2) | ((d >= t) << 3);
    if (code === 0 || code === 15) continue;
    const pt = (e) => (e === 0 ? [i + (t - a) / (b - a), j] : e === 1 ? [i + 1, j + (t - b) / (c - b)]
      : e === 2 ? [i + (t - d) / (c - d), j + 1] : [i, j + (t - a) / (d - a)]);
    const pairs = MS_EDGES[code] ? [MS_EDGES[code]] : SADDLE[code][(a + b + c + d) / 4 >= t ? 1 : 0];
    for (const [e0, e1] of pairs) out.push(...pt(e0), ...pt(e1));
  }
  return out;
}

/**
 * Buffer line around a zone: the curve rM metres outside the polygon rings (planar [[x, y], ...], even-odd inside, open
 * rings closed implicitly) - the zone dilated by a disc of radius rM. Signed distance sampled on a node grid (stepM,
 * default rM / 8 within 0.25..1.5 m) over the rings' bounds + rM, contoured by isoSegments.
 * Returns [x0, y0, x1, y1, ...] (same units as the rings), ordered and oriented along each curve (chainSegments: a
 * dashed line keeps its rhythm); [] for rM <= 0 or no rings.
 */
export function bufferSegments(ringsXY, rM, stepM = Math.min(1.5, Math.max(0.25, rM / 8))) {
  const segs = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const ring of ringsXY) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[j], [bx, by] = ring[i];
      segs.push(ax, ay, bx, by);
      x0 = Math.min(x0, bx); y0 = Math.min(y0, by); x1 = Math.max(x1, bx); y1 = Math.max(y1, by);
    }
  }
  if (!(rM > 0) || !segs.length) return [];
  const pad = rM + 2 * stepM;
  x0 -= pad; y0 -= pad;
  const nx = Math.ceil((x1 + pad - x0) / stepM) + 1, ny = Math.ceil((y1 + pad - y0) / stepM) + 1;
  const f = new Float64Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const px = x0 + i * stepM, py = y0 + j * stepM;
    let best = Infinity, inside = false;
    for (let s = 0; s < segs.length; s += 4) {
      const ax = segs[s], ay = segs[s + 1], bx = segs[s + 2], by = segs[s + 3];
      if ((by > py) !== (ay > py) && px < ((ax - bx) * (py - by)) / (ay - by) + bx) inside = !inside;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      const u = L2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
      best = Math.min(best, Math.hypot(ax + u * dx - px, ay + u * dy - py));
    }
    f[j * nx + i] = inside ? -best : best;
  }
  const iso = isoSegments(f, nx, ny, rM);
  for (let k = 0; k < iso.length; k += 2) { iso[k] = x0 + iso[k] * stepM; iso[k + 1] = y0 + iso[k + 1] * stepM; }
  return chainSegments(iso);
}

/** Chained segments [x0, y0, x1, y1, ...] (chainSegments / bufferSegments) -> polylines [[x, y, x, y, ...], ...]:
 *  a new polyline starts wherever a segment does not begin (within eps) where the previous one ended. */
export function segmentPolylines(segs, eps = 1e-6) {
  const out = [];
  let cur = null;
  for (let k = 0; k + 3 < segs.length; k += 4) {
    const ax = segs[k], ay = segs[k + 1];
    if (cur && Math.abs(cur[cur.length - 2] - ax) <= eps && Math.abs(cur[cur.length - 1] - ay) <= eps) cur.push(segs[k + 2], segs[k + 3]);
    else { cur = [ax, ay, segs[k + 2], segs[k + 3]]; out.push(cur); }
  }
  return out;
}

/** Reorders / flips segments [x0, y0, x1, y1, ...] so that each one starts where the previous ended, as far as they
 *  connect (isoSegments output shares exact end points between neighbouring cells). Same segments, new order. */
export function chainSegments(segs) {
  const n = segs.length / 4, at = new Map(), used = new Uint8Array(n), out = [];
  const key = (x, y) => `${x},${y}`;
  for (let s = 0; s < n; s++) for (const o of [0, 2]) {
    const k = key(segs[4 * s + o], segs[4 * s + o + 1]);
    at.has(k) ? at.get(k).push(s) : at.set(k, [s]);
  }
  for (let s0 = 0; s0 < n; s0++) {
    if (used[s0]) continue;
    let s = s0, fx = segs[4 * s], fy = segs[4 * s + 1];
    while (s >= 0) {
      used[s] = 1;
      const flip = segs[4 * s] !== fx || segs[4 * s + 1] !== fy;
      const tx = segs[4 * s + (flip ? 0 : 2)], ty = segs[4 * s + (flip ? 1 : 3)];
      out.push(fx, fy, tx, ty);
      fx = tx; fy = ty;
      s = (at.get(key(fx, fy)) ?? []).find((q) => !used[q]) ?? -1;
    }
  }
  return out;
}
