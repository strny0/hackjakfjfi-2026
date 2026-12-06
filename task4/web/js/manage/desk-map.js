// 2D north-up map of the survey area for the desk pages (manage.html, ops.html, admin.html): the dose PNG on the grid,
// isolines (red at or above off-limits), hotspots coloured by dig state, phones with heading wedges and
// accuracy circles, field readings. Everything is drawn in the survey-data frame (metres east/north of the
// grid centre), so phones on relocated sites appear where they are in the data (they report data_pos). Walked paths
// (tracks, console.html) are drawn with start and end markers and are always kept in view.
import { llToEnu, enuToLl } from '../core/geo.js';

export const STATE_COLORS = { pending: '#8e8e93', arrived: '#64d2ff', digging: '#ff9f0a', done: '#30d158', skipped: '#48484a' };
const MARGIN_PX = 48; // keeps edge markers clear of the legend and the scale bar
/** Custom spot colours (diamonds) by kind; measurements are small teal dots. */
export const SPOT_COLORS = { source: '#ff375f', pit: '#bf5af2', note: '#e5e5ea' };
export const MEAS_COLOR = '#5ac8fa';
const RANK = { done: 4, digging: 3, arrived: 2, skipped: 1, pending: 0 };

/** One state per hotspot over all devices of a session (done > digging > arrived > skipped > pending). */
export function aggregateStates(session) {
  const out = Object.fromEntries([...(session.hotspots || []), ...(session.spots || []).filter((p) => p.kind !== 'note').map((p) => p.id)].map((id) => [id, 'pending']));
  for (const d of Object.values(session.devices || {})) {
    for (const [id, st] of Object.entries(d.hotspots || {})) if ((RANK[st] ?? -1) > (RANK[out[id]] ?? -1)) out[id] = st;
  }
  return out;
}

/** createDeskMap(canvas, results, features) -> {set(partial), onPick(fn), draw()}. features: hotspot GeoJSON features. */
export async function createDeskMap(canvas, results, features) {
  const m = results.manifest;
  const [clon, clat] = m.grid.center_wgs84;
  const origin = { lat: clat, lon: clon };
  const en = (lat, lon) => llToEnu(lat, lon, origin);
  const corners = m.grid.corners_wgs84.map(([lon, lat]) => en(lat, lon)); // SW SE NE NW
  const hotspots = features.map((f) => ({ id: String(f.properties.id), p: f.properties, ...en(f.geometry.coordinates[1], f.geometry.coordinates[0]) }));
  const off = Number(m.off_limits_uSv_h);
  const doseLayer = (m.layers || []).find((l) => l.id === 'dose');
  const isoLayer = (m.layers || []).find((l) => l.id === 'isolines');
  const img = doseLayer ? await new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = results.url(doseLayer.file); }) : null;
  let iso = [];
  try {
    const gj = isoLayer ? await results.json(isoLayer.file) : null;
    for (const f of gj?.features ?? []) {
      const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [];
      const level = Number(f.properties?.level_uSv_h);
      for (const l of lines) iso.push({ level, pts: l.map(([lon, lat]) => en(lat, lon)) });
    }
  } catch { iso = []; }

  const st = { states: {}, order: [], devices: [], readings: [], selected: null, spots: [], measurements: [], selectedItem: null, focus: false, tracks: [] };
  let view = null, pick = () => {}, click = null, move = null;

  function fit(w, h) {
    const es = corners.map((c) => c.e), ns = corners.map((c) => c.n);
    // Phones and readings near the grid stay in view; far-off ones (wrong site, no fix) do not shrink the map.
    const near = Math.max(...es.map(Math.abs), ...ns.map(Math.abs)) * 2;
    for (const p of [...st.devices, ...st.readings, ...(st.focus || drag?.moved ? [] : [...st.spots, ...st.measurements])]) if (Math.abs(p.e) < near && Math.abs(p.n) < near) { es.push(p.e); ns.push(p.n); }
    for (const tr of st.tracks) for (const p of tr.pts) { es.push(p.e); ns.push(p.n); }
    const pad = 8;
    const e0 = Math.min(...es) - pad, e1 = Math.max(...es) + pad, n0 = Math.min(...ns) - pad, n1 = Math.max(...ns) + pad;
    const s = Math.min((w - 2 * MARGIN_PX) / (e1 - e0), (h - 2 * MARGIN_PX) / (n1 - n0));
    const ce = (e0 + e1) / 2, cn = (n0 + n1) / 2;
    view = { s, x: (e) => w / 2 + (e - ce) * s, y: (n) => h / 2 - (n - cn) * s, e: (px) => ce + (px - w / 2) / s, n: (py) => cn - (py - h / 2) / s };
  }

  function draw() {
    const dpr = devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    fit(w, h);
    const { x, y, s } = view;
    // grid outline + dose PNG (row 0 = north edge NW->NE, column 0 = west edge)
    const [sw, se, ne, nw] = corners;
    g.save();
    g.beginPath(); for (const c of corners) g.lineTo(x(c.e), y(c.n)); g.closePath();
    g.fillStyle = 'rgba(255,255,255,0.04)'; g.fill();
    if (img) {
      g.globalAlpha = 0.85;
      g.setTransform(dpr * (x(ne.e) - x(nw.e)) / img.width, dpr * (y(ne.n) - y(nw.n)) / img.width,
        dpr * (x(sw.e) - x(nw.e)) / img.height, dpr * (y(sw.n) - y(nw.n)) / img.height, dpr * x(nw.e), dpr * y(nw.n));
      g.drawImage(img, 0, 0);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.globalAlpha = 1;
    }
    g.strokeStyle = 'rgba(255,255,255,0.25)'; g.lineWidth = 1; g.stroke();
    g.restore();
    // isolines
    for (const l of iso) {
      const hot = Number.isFinite(off) && l.level >= off;
      g.strokeStyle = hot ? 'rgba(255,69,58,0.95)' : 'rgba(255,255,255,0.35)';
      g.lineWidth = hot ? 2 : 1;
      g.beginPath(); for (const p of l.pts) g.lineTo(x(p.e), y(p.n)); g.stroke();
    }
    // walked paths: line, start (ring) and end (filled) markers
    for (const tr of st.tracks) {
      if (!tr.pts.length) continue;
      g.lineJoin = 'round'; g.lineCap = 'round';
      g.beginPath(); for (const p of tr.pts) g.lineTo(x(p.e), y(p.n));
      g.lineWidth = 5; g.strokeStyle = 'rgba(0,0,0,0.45)'; g.stroke();
      g.lineWidth = 3; g.strokeStyle = tr.color || '#ffd60a'; g.stroke();
      const a = tr.pts[0], b = tr.pts[tr.pts.length - 1];
      g.beginPath(); g.arc(x(a.e), y(a.n), 6, 0, Math.PI * 2); g.fillStyle = '#0b0d10'; g.fill();
      g.lineWidth = 3; g.strokeStyle = '#30d158'; g.stroke();
      g.beginPath(); g.arc(x(b.e), y(b.n), 6, 0, Math.PI * 2); g.fillStyle = '#ff453a'; g.fill();
      g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
    }
    // scale bar (10 m)
    g.fillStyle = 'rgba(255,255,255,0.7)'; g.font = '12px system-ui, sans-serif';
    g.fillRect(16, h - 22, 10 * s, 3); g.fillText('10 m', 16, h - 28);
    g.fillText('N ↑', w - 40, 24);
    // readings
    for (const r of st.readings) {
      const px = x(r.e), py = y(r.n);
      g.fillStyle = '#ffd60a';
      g.beginPath(); g.moveTo(px, py - 6); g.lineTo(px + 6, py); g.lineTo(px, py + 6); g.lineTo(px - 6, py); g.closePath(); g.fill();
      g.fillStyle = '#fff'; g.font = '600 12px system-ui, sans-serif';
      g.fillText(`${r.uSv_h}`, px + 8, py + 4);
    }
    // hotspots
    for (const hs of hotspots) {
      const state = st.states[hs.id];
      const idx = st.order.indexOf(hs.id);
      const inSession = !st.order.length || idx >= 0;
      const rpx = Math.max(9, (Number(hs.p.radius_m) || 1) * s);
      const col = STATE_COLORS[state] ?? (inSession ? '#ff453a' : '#636366');
      g.globalAlpha = inSession ? 1 : 0.45;
      g.beginPath(); g.arc(x(hs.e), y(hs.n), rpx, 0, Math.PI * 2);
      g.fillStyle = `${col}55`; g.fill();
      g.lineWidth = hs.id === st.selected ? 4 : 2; g.strokeStyle = hs.id === st.selected ? '#fff' : col; g.stroke();
      g.fillStyle = '#fff'; g.font = '700 13px system-ui, sans-serif'; g.textAlign = 'center';
      g.fillText(`#${hs.id}`, x(hs.e), y(hs.n) + 4);
      if (idx >= 0) {
        g.beginPath(); g.arc(x(hs.e) + rpx * 0.75, y(hs.n) - rpx * 0.75, 9, 0, Math.PI * 2);
        g.fillStyle = '#0a84ff'; g.fill(); g.fillStyle = '#fff'; g.font = '700 11px system-ui, sans-serif';
        g.fillText(String(idx + 1), x(hs.e) + rpx * 0.75, y(hs.n) - rpx * 0.75 + 4);
      }
      g.textAlign = 'start'; g.globalAlpha = 1;
    }
    // session measurements (small dots) and custom spots (diamonds, by kind)
    g.textAlign = 'start';
    for (const mm of st.measurements) {
      const px = x(mm.e), py = y(mm.n), sel = st.selectedItem === mm.id;
      g.beginPath(); g.arc(px, py, sel ? 6 : 4.5, 0, Math.PI * 2);
      g.fillStyle = MEAS_COLOR; g.fill();
      g.lineWidth = sel ? 2.5 : 1.2; g.strokeStyle = sel ? '#fff' : 'rgba(0,0,0,0.6)'; g.stroke();
      g.font = '600 11px system-ui, sans-serif'; g.fillStyle = '#fff';
      g.fillText(`${mm.uSv_h}`, px + 7, py + 4);
    }
    for (const sp of st.spots) {
      const px = x(sp.e), py = y(sp.n), col = SPOT_COLORS[sp.kind] || SPOT_COLORS.pit, sel = st.selectedItem === sp.id;
      const rr = Number(sp.radius_m) * s;
      if (rr > 10 && sp.kind !== 'note') { g.beginPath(); g.arc(px, py, rr, 0, Math.PI * 2); g.setLineDash([5, 4]); g.lineWidth = 1.5; g.strokeStyle = col; g.stroke(); g.setLineDash([]); }
      const d = sel ? 11 : 9;
      g.beginPath(); g.moveTo(px, py - d); g.lineTo(px + d, py); g.lineTo(px, py + d); g.lineTo(px - d, py); g.closePath();
      g.fillStyle = col; g.fill(); g.lineWidth = sel ? 3 : 1.5; g.strokeStyle = sel ? '#fff' : 'rgba(0,0,0,0.55)'; g.stroke();
      const state = st.states[sp.id];
      if (STATE_COLORS[state] && state !== 'pending') { g.beginPath(); g.arc(px, py, 3.5, 0, Math.PI * 2); g.fillStyle = STATE_COLORS[state]; g.fill(); }
      const text = sp.label || sp.id;
      g.font = '700 12px system-ui, sans-serif';
      g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.6)'; g.strokeText(text, px + d + 4, py + 4);
      g.fillStyle = '#fff'; g.fillText(text, px + d + 4, py + 4);
    }
    // phones
    for (const d of st.devices) {
      const px = x(d.e), py = y(d.n);
      g.globalAlpha = d.stale ? 0.45 : 1;
      if (d.acc_m > 0) { g.beginPath(); g.arc(px, py, Math.max(6, d.acc_m * s), 0, Math.PI * 2); g.fillStyle = 'rgba(10,132,255,0.15)'; g.fill(); }
      if (Number.isFinite(d.heading)) {
        const a = (d.heading - 90) * Math.PI / 180;
        g.beginPath(); g.moveTo(px, py); g.arc(px, py, 34, a - 0.45, a + 0.45); g.closePath();
        g.fillStyle = 'rgba(10,132,255,0.35)'; g.fill();
      }
      g.beginPath(); g.arc(px, py, 7, 0, Math.PI * 2); g.fillStyle = '#0a84ff'; g.fill();
      g.lineWidth = 2.5; g.strokeStyle = '#fff'; g.stroke();
      g.fillStyle = '#fff'; g.font = '600 13px system-ui, sans-serif';
      g.fillText(d.name, px + 12, py - 10);
      g.globalAlpha = 1;
    }
  }

  // Hit test at canvas pixel (cx, cy): the nearest spot / measurement within reach, else a hotspot.
  function hitAt(cx, cy) {
    let item = null, bd = 16;
    for (const it of [...st.measurements, ...st.spots]) {
      const d = Math.hypot(view.x(it.e) - cx, view.y(it.n) - cy);
      if (d <= bd) { bd = d; item = it; }
    }
    let best = null; bd = 22;
    if (!item) {
      for (const hs of hotspots) {
        const d = Math.hypot(view.x(hs.e) - cx, view.y(hs.n) - cy);
        if (d < Math.max(bd, (Number(hs.p.radius_m) || 1) * view.s)) { bd = d; best = hs; }
      }
    }
    return { item, hotspot: best };
  }
  const toLl = (cx, cy) => enuToLl(view.e(cx), view.n(cy), origin);
  let drag = null;
  const local = (ev) => { const r = canvas.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
  canvas.addEventListener('pointerdown', (ev) => {
    if (!view) return;
    const [cx, cy] = local(ev);
    const { item } = hitAt(cx, cy);
    drag = { x: cx, y: cy, item: move ? item : null, moved: false };
    if (drag.item) canvas.setPointerCapture?.(ev.pointerId);
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!drag?.item) return;
    const [cx, cy] = local(ev);
    if (!drag.moved && Math.hypot(cx - drag.x, cy - drag.y) < 6) return;
    drag.moved = true;
    Object.assign(drag.item, { e: view.e(cx), n: view.n(cy) });
    draw();
  });
  canvas.addEventListener('pointerup', (ev) => {
    if (!view || !drag) return;
    const [cx, cy] = local(ev);
    const d = drag;
    drag = null;
    if (d.item && d.moved) { move?.(d.item, toLl(cx, cy)); return; }
    const { item, hotspot } = hitAt(cx, cy);
    const ll = toLl(cx, cy);
    if (click) click({ ...ll, item: item ? item.src : null, hotspot: hotspot?.id ?? null });
    else if (hotspot) pick(hotspot.id);
  });
  canvas.addEventListener('pointercancel', () => { drag = null; });
  new ResizeObserver(() => draw()).observe(canvas);

  return {
    hotspots,
    /** partial: {states, order, selected, spots, measurements, selectedItem, focus (fit the grid only), devices: [{name, lat, lon, heading, acc_m, stale}], readings: [{lat, lon, uSv_h}], tracks: [{points: [{lat, lon}], color}]} */
    set(partial) {
      Object.assign(st, partial);
      if (partial.devices) st.devices = partial.devices.map((d) => ({ ...d, ...en(d.lat, d.lon) }));
      if (partial.tracks) st.tracks = partial.tracks.map((tr) => ({ ...tr, pts: (tr.points || []).map((p) => en(p.lat, p.lon)) }));
      if (partial.readings) st.readings = partial.readings.map((r) => ({ ...r, ...en(r.lat, r.lon) }));
      if (partial.spots) st.spots = partial.spots.map((p) => ({ ...p, src: p, ...en(p.lat, p.lon) }));
      if (partial.measurements) st.measurements = partial.measurements.map((p) => ({ ...p, src: p, ...en(p.lat, p.lon) }));
      draw();
    },
    onPick(fn) { pick = fn; },
    /** fn({lat, lon, item, hotspot}) on a tap: data-frame lat/lon, the spot / measurement or hotspot id under it. */
    onClick(fn) { click = fn; },
    /** fn(item, {lat, lon}) after a spot or measurement was dragged; enables dragging. */
    onMove(fn) { move = fn; },
    draw,
  };
}
