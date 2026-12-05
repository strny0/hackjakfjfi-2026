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
 * line a cell away from it where there is room, position error is metres).
 * Returns {points: [{e, n}], lengthM, doseUSv, straightDoseUSv, zoneM} (straight = start -> goal rim in a line; zoneM =
 * metres of the route inside the zone outside the pit surroundings, > 0 when there is no way around), or null on bad
 * input. When the route is no better than the straight line and that line avoids the zone, the straight line is returned.
 */
export function alaraRoute(grid, corners, start, goal, opts = {}) {
  const { goalRadiusM = 0, offLimitsUSvH = Infinity, speedMps = 1, h0USvH = 0.5, zonePenalty = 1000, marginPenalty = 10 } = opts;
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
  const margin = new Uint8Array(N); // cells next to the zone (not near the goal)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = j * nx + i;
    if (inZone[c]) continue;
    const p = centre(i, j);
    if (Math.hypot(p.e - goal.e, p.n - goal.n) <= allow) continue;
    for (const [di, dj] of DIRS) {
      const a = i + di, b = j + dj;
      if (a >= 0 && b >= 0 && a < nx && b < ny && inZone[b * nx + a]) { margin[c] = 1; break; }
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
      const w = (stepLen[d] / speedMps) * (0.5 * (H[c] + H[q]) + h0USvH) * (inZone[q] ? zonePenalty : margin[q] ? marginPenalty : 1);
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
  const zoneAt = (p) => { const [fi, fj] = frac(p); return fi >= 0 && fi < nx && fj >= 0 && fj < ny && inZone[Math.floor(fj) * nx + Math.floor(fi)] === 1; };
  const crossesZone = (a, b) => { // simplified chord must not clip a zone cell
    const steps = Math.ceil(Math.hypot(b.e - a.e, b.n - a.n) / (cellM / 2));
    for (let s = 1; s < steps; s++) if (zoneAt({ e: a.e + ((b.e - a.e) * s) / steps, n: a.n + ((b.n - a.n) * s) / steps })) return true;
    return false;
  };
  const zoneLen = (pts) => { // metres of a polyline inside zone cells
    let z = 0;
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k], b = pts[k + 1], len = Math.hypot(b.e - a.e, b.n - a.n), steps = Math.max(1, Math.ceil(len / (cellM / 4)));
      for (let s = 0; s < steps; s++) if (zoneAt({ e: a.e + ((b.e - a.e) * (s + 0.5)) / steps, n: a.n + ((b.n - a.n) * (s + 0.5)) / steps })) z += len / steps;
    }
    return z;
  };
  let points = simplify(route, cellM * 0.5, crossesZone), doseUSv = integrate(points);
  if (doseUSv >= straightDoseUSv && zoneLen(straight) === 0) { points = straight; doseUSv = straightDoseUSv; }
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
