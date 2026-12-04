// HUD shared by simulator and AR: layer toggles, legend, hotspot list, guidance arrow, status, off-limits.

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) el.append(k);
  return el;
};

export function fmtDist(m) { return m < 10 ? `${m.toFixed(1)} m` : `${Math.round(m)} m`; }
export function fmtValue(v) { return v == null || !Number.isFinite(v) ? '?' : v >= 10 ? `${Math.round(v)}` : v >= 1 ? v.toFixed(1) : v.toPrecision(2); }

export function hotspotLabel(hs) {
  const parts = [`#${hs.id}`];
  if (hs.nuclide) parts.push(hs.nuclide === 'unknown' ? 'unknown nuclide' : hs.nuclide);
  if (hs.peak_uSv_h != null) parts.push(`${fmtValue(hs.peak_uSv_h)} µSv/h`);
  if (hs.distanceM != null) parts.push(fmtDist(hs.distanceM));
  return parts.join(' · ');
}

function legendEl(layer) {
  const lg = layer.legend;
  if (!lg?.stops?.length) return h('div', { class: 'legend-title' }, `${layer.title ?? layer.id}${layer.unit ? ` (${layer.unit})` : ''}`);
  const vals = lg.stops.map((s) => s[0]);
  const min = lg.min ?? Math.min(...vals), max = lg.max ?? Math.max(...vals);
  const log = lg.scale === 'log' && min > 0;
  const pos = (v) => {
    const t = log ? (Math.log(v) - Math.log(min)) / (Math.log(max) - Math.log(min)) : (v - min) / (max - min);
    return Math.max(0, Math.min(1, t)) * 100;
  };
  const grad = lg.stops.map(([v, c]) => `${c} ${pos(v).toFixed(1)}%`).join(', ');
  const ticks = h('div', { class: 'legend-ticks' }, lg.stops.map(([v]) => h('span', { style: `left:${pos(v)}%` }, fmtValue(v))));
  return h('div', {},
    h('div', { class: 'legend-title' }, `${layer.title ?? layer.id} (${layer.unit ?? ''})`),
    h('div', { class: 'legend-bar', style: `background:linear-gradient(to right, ${grad})` }),
    ticks);
}

/** createHud(root, results, {onLayerToggle(id, on), onTargetSelect(hotspot)}) */
export function createHud(root, results, { onLayerToggle = () => {}, onTargetSelect = () => {} } = {}) {
  const layers = results.manifest.layers || [];
  const visible = new Map(layers.map((l) => [l.id, l.visible !== false]));
  visible.set('hotspots', true);
  let activeRaster = layers.find((l) => l.kind === 'raster' && visible.get(l.id) && l.legend)?.id
    ?? layers.find((l) => l.kind === 'raster' && visible.get(l.id))?.id;

  const status = h('div', { class: 'hud-status' });
  const legend = h('div', { class: 'hud-legend' });
  const list = h('ol', { class: 'hud-hotspots' });
  const controls = h('div', { class: 'hud-controls' });
  const arrow = h('div', { class: 'guide-arrow', 'aria-hidden': 'true' });
  arrow.innerHTML = '<svg viewBox="0 0 100 100"><path d="M50 6 L86 80 L50 62 L14 80 Z"/></svg>';
  const gDist = h('div', { class: 'guide-dist' });
  const gName = h('div', { class: 'guide-name' });
  const guide = h('div', { class: 'hud-guide', hidden: true }, arrow, h('div', {}, gDist, gName));
  const offl = h('div', { class: 'hud-offlimits', hidden: true },
    h('span', {}, `Inside off-limits zone (≥ ${results.manifest.off_limits_uSv_h ?? '?'} µSv/h) — step back`));

  const toggle = (layer, absent) => {
    const id = `lt-${layer.id}`;
    const cb = h('input', { type: 'checkbox', id, checked: visible.get(layer.id) });
    cb.addEventListener('change', () => {
      visible.set(layer.id, cb.checked);
      if (layer.kind === 'raster' && cb.checked) activeRaster = layer.id;
      if (layer.kind === 'raster' && !cb.checked && activeRaster === layer.id) {
        activeRaster = layers.find((l) => l.kind === 'raster' && visible.get(l.id))?.id;
      }
      renderLegend();
      onLayerToggle(layer.id, cb.checked);
    });
    return h('label', { class: absent ? 'absent' : '', for: id }, cb, ` ${layer.title ?? layer.id}`);
  };
  const main = layers.filter((l) => l.present !== false);
  const absent = layers.filter((l) => l.present === false);
  const layersBox = h('details', { class: 'hud-layers', open: true },
    h('summary', {}, 'Layers'),
    main.map((l) => toggle(l, false)),
    toggle({ id: 'hotspots', title: 'Hotspots', kind: 'points' }, false),
    absent.length ? h('div', { class: 'absent-head' }, 'Not detected') : null,
    absent.map((l) => toggle(l, true)));

  function renderLegend() {
    legend.replaceChildren();
    const l = layers.find((x) => x.id === activeRaster);
    if (l) legend.append(legendEl(l));
    legend.hidden = !l;
  }
  renderLegend();

  const panel = h('div', { class: 'hud-panel' }, layersBox, legend,
    h('details', { class: 'hud-list', open: true }, h('summary', {}, 'Hotspots'), list), controls);
  const hud = h('div', { class: 'hud' }, status, panel, guide, offl);
  root.append(hud);

  let selectedId = null;
  // Hotspot rows are kept and updated in place (keyed by id) so clicks are not lost to re-renders.
  const rows = new Map();
  const emptyLi = h('li', { class: 'empty', hidden: true }, 'No hotspots above threshold');
  let listBusy = false; // pointer over / pressed on the list -> no reordering
  list.addEventListener('pointerenter', () => { listBusy = true; });
  list.addEventListener('pointerleave', () => { listBusy = false; });
  list.addEventListener('pointerdown', () => { listBusy = true; });
  globalThis.addEventListener?.('pointerup', (e) => { if (!list.contains?.(e.target)) listBusy = false; });
  return {
    el: hud,
    controls,
    setStatus({ gpsAccuracyM, tracking, confidence, message, error } = {}) {
      const bits = [];
      if (gpsAccuracyM != null) bits.push(h('span', {}, gpsAccuracyM > 0 ? `GPS ±${fmtValue(gpsAccuracyM)} m` : 'GPS exact'));
      if (tracking) bits.push(h('span', {}, `Tracking: ${tracking}`));
      if (confidence != null) bits.push(h('span', {}, `Confidence ${Math.round(confidence * 100)}%`));
      if (message) bits.push(h('span', { class: error ? 'err' : '' }, message));
      status.replaceChildren(...bits);
      status.classList.toggle('error', !!error);
    },
    /** list: hotspots with distanceM (nearest first); selected: id or null */
    setHotspots(hotspots, selected = selectedId) {
      selectedId = selected;
      const ids = hotspots.map((hs) => hs.id);
      for (const hs of hotspots) {
        let row = rows.get(hs.id);
        if (!row) {
          const li = h('li', { tabindex: '0' });
          const pick = () => { const cur = rows.get(hs.id)?.hs; if (cur) onTargetSelect(cur); };
          li.addEventListener('click', pick);
          li.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); });
          row = { li, hs, text: '' };
          rows.set(hs.id, row);
        }
        row.hs = hs;
        const text = hotspotLabel(hs);
        if (text !== row.text) { row.li.textContent = text; row.text = text; }
        row.li.classList.toggle('sel', hs.id === selectedId);
      }
      let removed = false;
      for (const id of [...rows.keys()]) if (!ids.includes(id)) { rows.delete(id); removed = true; }
      emptyLi.hidden = hotspots.length > 0;
      // Reorder (nearest first) only when the order changed and never under the user's pointer/finger.
      const current = [...list.children].filter((li) => li !== emptyLi);
      const changed = removed || current.length !== ids.length || current.some((li, i) => li !== rows.get(ids[i]).li);
      // replaceChildren with the same nodes moves them: listeners and focus targets survive.
      if (changed && (!listBusy || removed || current.length !== ids.length)) list.replaceChildren(...ids.map((id) => rows.get(id).li), emptyLi);
    },
    /** g: guidance() result plus {target} or null */
    setGuidance(g) {
      guide.hidden = !g;
      if (!g) return;
      guide.classList.toggle('arrived', !!g.arrived);
      arrow.style.transform = `rotate(${g.relativeDeg}deg)`;
      gDist.textContent = g.arrived ? 'Arrived' : fmtDist(g.distanceM);
      gName.textContent = g.target ? hotspotLabel({ ...g.target, distanceM: undefined }) : '';
    },
    setOffLimits(on) { offl.hidden = !on; hud.classList.toggle('off-limits', !!on); },
  };
}
