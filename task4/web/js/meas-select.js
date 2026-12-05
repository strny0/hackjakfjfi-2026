/**
 * Session measurements in AR (thousands of imported readings): a cheap change key for live plan updates and the
 * nearest readings to label. Pure; used by overlay.js setSessionMarks.
 */

const mix = (h, x) => Math.imul(h ^ x, 16777619); // FNV-1a step on 32-bit words

/** { geo, val }: geo changes when ids / positions / the count change (rebuild the instances), val when only the
 *  values do (recolour in place). */
export function measKeys(meas) {
  let g = 0x811c9dc5, v = 0x811c9dc5;
  for (const m of meas) {
    const id = String(m.id);
    for (let i = 0; i < id.length; i++) g = mix(g, id.charCodeAt(i));
    g = mix(mix(g, Math.round(m.lat * 1e7) | 0), Math.round(m.lon * 1e7) | 0);
    v = mix(v, Math.round(Number(m.uSv_h) * 1e4) | 0);
  }
  return { geo: `${meas.length}:${g >>> 0}`, val: `${v >>> 0}` };
}

/** Indices of the k points nearest to (x, y) within maxD, nearest first; xy = [x0, y0, x1, y1, ...], n points.
 *  One pass with a sorted k-slot buffer, so 20k points cost well under a millisecond. */
export function nearestWithin(xy, n, x, y, maxD, k) {
  const idx = [], d2s = [];
  if (!(k > 0)) return idx;
  const max2 = maxD * maxD;
  for (let i = 0; i < n; i++) {
    const dx = xy[2 * i] - x, dy = xy[2 * i + 1] - y, d2 = dx * dx + dy * dy;
    if (!(d2 <= max2) || (idx.length === k && d2 >= d2s[k - 1])) continue;
    let j = idx.length === k ? k - 1 : idx.length;
    for (; j > 0 && d2s[j - 1] > d2; j--) { d2s[j] = d2s[j - 1]; idx[j] = idx[j - 1]; }
    d2s[j] = d2; idx[j] = i;
  }
  return idx;
}
