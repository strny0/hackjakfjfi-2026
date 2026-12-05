// WebXR AR HUD (ar-webxr.js): status notices under the pill, the layers button + popover (dose, contours,
// dig pits, labels, opacity, nuclide maps, dose legend), the hotspot guidance card (nuclide, dose, distance,
// direction arrow, "Dig here" inside the pit radius), off-limits warning and the hotspot list in the sheet.
// Same contract as ui.js createHud where ar-webxr.js uses it (setStatus, setHotspots, setGuidance, setOffLimits).
import { el, haptic, icon, pressable, createPopover, section, switchRow } from './glass.js';
import { fmtDist, fmtValue } from './ui.js';
import { rampCss } from './overlay-math.js';

const LAYER_KEY = 'hotspots.layers.v1';
export const VIEW_LAYERS = [
  { id: 'dose', title: 'Dose rate', sub: 'colour map on the ground' },
  { id: 'contours', title: 'Contours', sub: 'isolines, red = off-limits' },
  { id: 'pits', title: 'Dig pits', sub: 'where to dig' },
  { id: 'labels', title: 'Labels', sub: 'hotspot numbers' },
];

function loadPrefs() {
  try { return { dose: true, contours: true, pits: true, labels: true, opacity: 0.85, ...JSON.parse(globalThis.localStorage?.getItem(LAYER_KEY) || '{}') }; }
  catch { return { dose: true, contours: true, pits: true, labels: true, opacity: 0.85 }; }
}
const savePrefs = (p) => { try { globalThis.localStorage?.setItem(LAYER_KEY, JSON.stringify(p)); } catch { /* storage off */ } };

// hd: the dose layer is drawn by overlay.js with DOSE_RAMP over log10(min..max), not the PNG's own stops.
function legendBar(layer, hd = false) {
  const lg = layer?.legend;
  if (!lg?.stops?.length) return null;
  const vals = lg.stops.map((s) => s[0]);
  const min = lg.min ?? Math.min(...vals), max = lg.max ?? Math.max(...vals);
  const log = lg.scale === 'log' && min > 0;
  const pos = (v) => Math.max(0, Math.min(1, log ? (Math.log(v) - Math.log(min)) / (Math.log(max) - Math.log(min)) : (v - min) / (max - min))) * 100;
  const grad = lg.stops.map(([v, c]) => `${c} ${pos(v).toFixed(1)}%`).join(', ');
  return el('div', { className: 'legend' },
    el('div', { className: 'legend-bar', style: `background:${hd ? rampCss() : `linear-gradient(to right, ${grad})`}` }),
    el('div', { className: 'legend-ends' }, el('span', { textContent: fmtValue(min) }), el('span', { textContent: `${fmtValue(max)} ${layer.unit ?? 'µSv/h'}` })));
}

/**
 * createXrHud(app, results, ui, {onLayer(name, on), onOpacity(v), onManifestLayer(id, on), onTarget(hs),
 *   pitRadiusM(hs), hdDose (the overlay draws the HD dose ramp, so the legend uses it), order(list) (optional
 *   next-hotspot order)}) ->
 *   {setStatus, setHotspots, setGuidance, setOffLimits, nextHotspot(), hasHotspots(), destroy(), prefs}
 * ui: the calib-ui instance (its top-right slot and sheet are used).
 */
export function createXrHud(app, results, ui, opts) {
  const m = results.manifest;
  const prefs = loadPrefs();

  // --- Notices under the pill (errors and waits; details live in the sheet) ---
  const notice = el('button', { type: 'button', className: 'notice', hidden: true });
  notice.addEventListener('click', () => ui.sheet.open());

  // --- Layers popover ---
  const layersBtn = el('button', { type: 'button', className: 'round-btn glass layers-btn', 'aria-label': 'Layers', 'aria-expanded': 'false' }, icon('layers'));
  const rows = VIEW_LAYERS.map((l) => switchRow(l.title, prefs[l.id], (on) => {
    prefs[l.id] = on; savePrefs(prefs); opts.onLayer(l.id, on);
  }, { sub: l.sub }).el);
  const slider = el('input', { type: 'range', min: '0.2', max: '1', step: '0.05', value: String(prefs.opacity), className: 'slider', 'aria-label': 'Overlay opacity' });
  const setFill = () => slider.style.setProperty('--fill', `${((slider.value - 0.2) / 0.8) * 100}%`);
  slider.addEventListener('input', () => { prefs.opacity = Number(slider.value); setFill(); opts.onOpacity(prefs.opacity); });
  slider.addEventListener('change', () => savePrefs(prefs));
  setFill();
  const nuclides = (m.layers || []).filter((l) => l.kind === 'raster' && l.id !== 'dose' && l.present !== false);
  const nucRows = nuclides.map((l) => switchRow(l.title ?? l.id, l.visible === true, (on) => opts.onManifestLayer(l.id, on)).el);
  const doseLayer = (m.layers || []).find((l) => l.id === 'dose') ?? (m.layers || []).find((l) => l.kind === 'raster' && l.legend);
  const pop = createPopover(layersBtn, el('div', {},
    el('div', { className: 'pop-title', textContent: 'Layers' }),
    el('div', { className: 'group' }, rows),
    el('div', { className: 'pop-slider' }, el('span', { className: 'pop-cap', textContent: 'Opacity' }), slider),
    legendBar(doseLayer, !!opts.hdDose),
    nucRows.length ? el('details', { className: 'pop-more' }, el('summary', { textContent: 'Nuclide maps' }), el('div', { className: 'group' }, nucRows)) : null,
  ), 'layers-pop');
  layersBtn.addEventListener('click', () => { haptic(6); pop.toggle(); });
  ui.topRight.append(layersBtn, pop.el);

  // --- Hotspot guidance card ---
  const arrow = el('div', { className: 'hs-arrow', 'aria-hidden': 'true' }, icon('next'));
  const dist = el('div', { className: 'hs-dist' });
  const meta = el('div', { className: 'hs-meta' });
  const badge = el('div', { className: 'hs-badge' });
  const card = el('button', { type: 'button', className: 'hs-card glass', hidden: true, 'aria-label': 'Focused hotspot: tap for the list, hold for the next one' },
    arrow, el('div', { className: 'hs-body' }, dist, meta), badge);
  const offl = el('div', { className: 'offlimits', hidden: true, role: 'alert' }, icon('warn'),
    el('span', { textContent: `Off-limits (≥ ${m.off_limits_uSv_h ?? '?'} µSv/h) — step back` }));
  app.querySelector('.calib-ui')?.append(notice, card, offl);

  // --- Hotspot list section in the sheet ---
  const list = el('ol', { className: 'list hs-list' });
  ui.addSection(section('Hotspots', list));
  ui.addSection(section('Dose scale', legendBar(doseLayer, !!opts.hdDose) ?? el('div', { className: 'muted', textContent: 'No legend' })));
  const statusBox = el('div', { className: 'status-lines' });
  ui.addSection(section('Status', statusBox));

  let hotspots = [], selectedId = null, wasDig = false, shownGuide = {};
  // opts.order(list): dig-session order (session-ui.js); default by id.
  const byId = () => opts.order?.(hotspots) ?? [...hotspots].sort((a, b) => (a.id > b.id ? 1 : a.id < b.id ? -1 : 0));
  const pickTarget = (hs) => { selectedId = hs.id; opts.onTarget(hs); renderList(); };
  pressable(card, {
    onTap: () => { ui.sheet.open(); },
    onHold: () => api.nextHotspot(),
  });

  let listKey = '';
  function renderList() {
    const key = hotspots.map((h) => `${h.id}:${Math.round(h.distanceM ?? -1)}`).join('|') + `#${selectedId}`;
    if (key === listKey || !ui.sheet.isOpen()) return;
    listKey = key;
    list.replaceChildren(...(hotspots.length ? hotspots.map((hs) => {
      const li = el('li', { className: hs.id === selectedId ? 'sel' : '', tabIndex: 0 },
        el('span', { className: 'hs-num', textContent: String(hs.id) }),
        el('span', { className: 'li-main' }, `${hs.nuclide && hs.nuclide !== 'unknown' ? hs.nuclide : 'Unknown nuclide'}`,
          el('small', { textContent: ` · ${fmtValue(hs.peak_uSv_h)} µSv/h` })),
        el('small', { className: 'li-end', textContent: hs.distanceM != null ? fmtDist(hs.distanceM) : '' }));
      li.addEventListener('click', () => { pickTarget(hs); ui.sheet.close(); });
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') { pickTarget(hs); ui.sheet.close(); } });
      return li;
    }) : [el('li', { className: 'empty', textContent: 'No hotspots above threshold' })]));
  }
  ui.sheet.onChange((on) => { if (on) { listKey = ''; renderList(); } });

  const api = {
    prefs,
    /** Remove the popover's document listener (HUD teardown / session end). */
    destroy() { pop.destroy(); },
    /** notices: [{text, error}] shown under the pill; lines: extra detail strings for the sheet. */
    setStatus({ notices = [], lines = [] } = {}) {
      const top = notices.find((n) => n.error) ?? notices[0];
      notice.hidden = !top;
      if (top) {
        notice.textContent = top.text + (notices.length > 1 ? `  +${notices.length - 1}` : '');
        notice.classList.toggle('err', !!top.error);
      }
      statusBox.replaceChildren(...[...notices.map((n) => n.text), ...lines].map((t, i) =>
        el('div', { className: i < notices.length && notices[i].error ? 'err' : '', textContent: t })));
    },
    setHotspots(list_, selected) {
      hotspots = list_;
      selectedId = selected;
      renderList();
    },
    setGuidance(g) {
      card.hidden = !g;
      if (!g) return;
      const hs = g.target;
      const dig = g.distanceM <= (opts.pitRadiusM?.(hs) ?? 0); // not g.arrived (2 m): a 3 m room site would always say Dig here
      if (dig && !wasDig) haptic([20, 60, 20]);
      wasDig = dig;
      // Called every XR frame: touch the DOM only on change (each write re-rasterises the DOM overlay).
      const rot = `rotate(${Math.round(g.relativeDeg)}deg)`;
      const distText = dig ? 'Dig here' : fmtDist(g.distanceM);
      const metaText = `#${hs.id} · ${hs.nuclide && hs.nuclide !== 'unknown' ? hs.nuclide : 'unknown'} · ${fmtValue(hs.peak_uSv_h)} µSv/h`;
      const badgeKey = dig ? 'dig' : `${byId().findIndex((h) => h.id === hs.id) + 1 || '–'}/${hotspots.length}`;
      if (dig !== shownGuide.dig) card.classList.toggle('dig', dig);
      if (rot !== shownGuide.rot) arrow.style.transform = rot;
      if (distText !== shownGuide.dist) dist.textContent = distText;
      if (metaText !== shownGuide.meta) meta.textContent = metaText;
      if (badgeKey !== shownGuide.badge) badge.replaceChildren(dig ? icon('shovel') : el('span', { textContent: badgeKey }));
      shownGuide = { dig, rot, dist: distText, meta: metaText, badge: badgeKey };
    },
    setOffLimits(on) { offl.hidden = !on; app.classList.toggle('off-limits', !!on); },
    hasHotspots: () => hotspots.length > 0,
    /** Focus the next hotspot (by distance order, wrapping); false without hotspots. */
    nextHotspot() {
      if (!hotspots.length) return false;
      const order = byId();
      const i = order.findIndex((h) => h.id === selectedId);
      const hs = order[(i + 1) % order.length];
      pickTarget(hs);
      ui.toast(`Hotspot #${hs.id}`, 1500);
      return true;
    },
  };
  return api;
}
