// WebXR AR HUD (ar-webxr.js): status notices under the pill, the layers button + popover (dose, contours,
// dig pits, labels, opacity, nuclide maps, dose legend), the hotspot guidance card (nuclide, dose, distance,
// direction arrow, one prioritised dig cue inside the pit radius: controlled area > position too uncertain >
// "Dig here"), off-limits warning, the hotspot list and the "Before digging" safety detail in the sheet.
// Same contract as ui.js createHud where ar-webxr.js uses it (setStatus, setHotspots, setGuidance, setOffLimits).
import { el, haptic, icon, pressable, createPopover, section, switchRow } from '../ui/glass.js';
import { fmtDist, fmtValue } from '../ui/hud.js';
import { SIGMA_RING_MAX_M, fmtLen, hotspotName, rampCss } from '../core/overlay-math.js';
import { SOUND_HINT, SOUND_LABEL, createMapClicks, loadSoundPref, saveSoundPref } from '../ui/sonify.js';
import { digCue, digSigmaEff, offLimitsAlarm, offLimitsNote, safetyLines } from '../core/guidance.js';
import { VOICE_HINT, VOICE_LABEL, createVoice, loadVoicePref, saveVoicePref } from '../ui/voice.js';
import { t } from '../i18n/i18n.js';

const LAYER_KEY = 'hotspots.layers.v1';
export const VIEW_LAYERS = [
  { id: 'dose', title: 'Dose rate', sub: 'colour map on the ground' },
  { id: 'contours', title: 'Contours', sub: 'isolines, red = off-limits' },
  { id: 'pits', title: 'Dig pits', sub: 'where to dig' },
  { id: 'labels', title: 'Labels', sub: 'hotspot numbers' },
  { id: 'pegs', title: 'Stake-out pegs', sub: 'orange posts on the off-limits line, mark them on the ground' },
  { id: 'route', title: 'Low-dose route', sub: 'ALARA path to the target, avoids the off-limits zone' },
  { id: 'buffer', title: 'Off-limits + GPS uncertainty', sub: 'dashed orange line: the zone grown by your position error' },
];

function loadPrefs() {
  try { return { dose: true, contours: true, pits: true, labels: true, pegs: false, route: false, buffer: true, opacity: 0.85, ...JSON.parse(globalThis.localStorage?.getItem(LAYER_KEY) || '{}') }; }
  catch { return { dose: true, contours: true, pits: true, labels: true, pegs: false, route: false, buffer: true, opacity: 0.85 }; }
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
  const noData = !!results.noData; // "No session - just AR" (site-picker.js): sandbox card, no hotspot list / safety

  // Notices under the pill (errors and waits; details live in the sheet)
  const notice = el('button', { type: 'button', className: 'notice', hidden: true });
  notice.addEventListener('click', () => ui.sheet.open());

  // Layers popover
  const layersBtn = el('button', { type: 'button', className: 'round-btn glass layers-btn', 'aria-label': t('Layers'), 'aria-expanded': 'false' }, icon('layers'));
  const rows = VIEW_LAYERS.map((l) => switchRow(t(l.title), prefs[l.id], (on) => {
    prefs[l.id] = on; savePrefs(prefs); opts.onLayer(l.id, on);
  }, { sub: t(l.sub) }).el);
  const bufferRow = rows[VIEW_LAYERS.findIndex((l) => l.id === 'buffer')];
  const slider = el('input', { type: 'range', min: '0.2', max: '1', step: '0.05', value: String(prefs.opacity), className: 'slider', 'aria-label': t('Overlay opacity') });
  const setFill = () => slider.style.setProperty('--fill', `${((slider.value - 0.2) / 0.8) * 100}%`);
  slider.addEventListener('input', () => { prefs.opacity = Number(slider.value); setFill(); opts.onOpacity(prefs.opacity); });
  slider.addEventListener('change', () => savePrefs(prefs));
  setFill();
  // Optional Geiger clicks synthesised from the MAPPED dose at the user's position (not a detector). Off by default.
  const snd = createMapClicks();
  const soundRow = switchRow(t(SOUND_LABEL), loadSoundPref(), (on) => {
    saveSoundPref(on);
    if (on) snd.start(); else snd.stop(); // start() runs inside this tap: the autoplay policy allows it
  }, { sub: t(SOUND_HINT) }).el;
  if (loadSoundPref()) snd.start();
  // Optional spoken guidance. Speech needs a prior user gesture; the AR start tap provides it.
  const voice = createVoice();
  const voiceRow = voice.supported ? switchRow(t(VOICE_LABEL), loadVoicePref(), (on) => {
    saveVoicePref(on);
    if (on) voice.start(); else voice.stop();
  }, { sub: t(VOICE_HINT) }).el : null;
  if (voiceRow && loadVoicePref()) voice.start();
  const nuclides = (m.layers || []).filter((l) => l.kind === 'raster' && l.id !== 'dose' && l.present !== false);
  const nucRows = nuclides.map((l) => switchRow(l.title ?? l.id, l.visible === true, (on) => opts.onManifestLayer(l.id, on)).el);
  const doseLayer = (m.layers || []).find((l) => l.id === 'dose') ?? (m.layers || []).find((l) => l.kind === 'raster' && l.legend);
  const pop = createPopover(layersBtn, el('div', {},
    el('div', { className: 'pop-title', textContent: t('Layers') }),
    el('div', { className: 'group' }, rows),
    el('div', { className: 'pop-slider' }, el('span', { className: 'pop-cap', textContent: t('Opacity') }), slider),
    el('div', { className: 'group' }, [soundRow, voiceRow]),
    legendBar(doseLayer, !!opts.hdDose),
    nucRows.length ? el('details', { className: 'pop-more' }, el('summary', { textContent: t('Nuclide maps') }), el('div', { className: 'group' }, nucRows)) : null,
  ), 'layers-pop');
  layersBtn.addEventListener('click', () => { haptic(6); pop.toggle(); });
  ui.topRight.append(layersBtn, pop.el);

  // Hotspot guidance card
  const arrow = el('div', { className: 'hs-arrow', 'aria-hidden': 'true' }, icon('next'));
  const dist = el('div', { className: 'hs-dist' });
  const meta = el('div', { className: 'hs-meta' });
  const badge = el('div', { className: 'hs-badge' });
  const card = el('button', { type: 'button', className: 'hs-card glass', hidden: true, 'aria-label': t('Focused hotspot: tap for the list, hold for the next one') },
    arrow, el('div', { className: 'hs-body' }, dist, meta), badge);
  const offText = el('span', { textContent: t('Off-limits (≥ {v} µSv/h, site plan). Step back', { v: m.off_limits_uSv_h ?? '?' }) });
  const offl = el('div', { className: 'offlimits', hidden: true, role: 'alert' }, icon('warn'), offText);
  app.querySelector('.calib-ui')?.append(notice, card, offl);

  // Hotspot list section in the sheet
  const list = el('ol', { className: 'list hs-list' });
  if (!noData) ui.addSection(section(t('Hotspots'), list));
  const safetyBox = el('div', { className: 'status-lines safety-lines' });
  const routeLine = el('div', { className: 'route-line', hidden: true });
  if (!noData) ui.addSection(section(t('Before digging'), el('div', {}, safetyBox, routeLine)));
  ui.addSection(section(t('Dose scale'), legendBar(doseLayer, !!opts.hdDose) ?? el('div', { className: 'muted', textContent: t('No legend') })));
  const statusBox = el('div', { className: 'status-lines' });
  ui.addSection(section(t('Status'), statusBox));

  let hotspots = [], selectedId = null, wasDig = false, shownGuide = {}, offOn = false, cueKind = null, safetyKey = '', statusKey = '';
  // Card text at most every TEXT_MS (the distance changes every frame while walking; each DOM write re-rasterises the
  // overlay layer); a new cue kind or target goes out at once. The arrow turns in ARROW_STEP_DEG steps.
  const TEXT_MS = 250, ARROW_STEP_DEG = 2;
  let lastText = -Infinity;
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
        el('span', { className: 'li-main' }, hotspotName(hs, t('Unknown nuclide')),
          el('small', { textContent: ` · ${fmtValue(hs.peak_uSv_h)} µSv/h` })),
        el('small', { className: 'li-end', textContent: hs.distanceM != null ? fmtDist(hs.distanceM) : '' }));
      li.addEventListener('click', () => { pickTarget(hs); ui.sheet.close(); });
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') { pickTarget(hs); ui.sheet.close(); } });
      return li;
    }) : [el('li', { className: 'empty', textContent: t('No hotspots above threshold') })]));
  }
  ui.sheet.onChange((on) => { if (on) { listKey = ''; renderList(); renderSafety(lastG); } });

  // Safety detail for the guided hotspot: stay time to the dose budget, stop rule, depth, position sigma.
  let lastG = null;
  function renderSafety(g) {
    lastG = g;
    if (!ui.sheet.isOpen() && safetyKey) return; // per-frame caller: only while the sheet shows it
    const hs = g?.target;
    const lines = hs ? [
      `#${hs.id} · ${hotspotName(hs)}`,
      ...safetyLines(hs),
      Number.isFinite(hs.depth_m) ? t('Depth ≈ {d}', { d: fmtLen(hs.depth_m) }) : t('Depth not estimated'),
      Number.isFinite(g.sigmaM) ? t('Position at the dig spot ±{d} (2σ)', { d: fmtLen(digSigmaEff(g.sigmaM, g.rmsM)) }) : t('Position at the dig spot: not calibrated yet'),
      g.controlled ? t('Controlled area: dig only with RP supervision + dosimeter')
        : g.controlled === null ? t('Off-limits zone unknown: check with RP before digging') : null,
      offLimitsNote(Number(m.off_limits_uSv_h)),
    ].filter(Boolean) : [t('Pick a hotspot to see its dose budget and stop rule.')];
    const key = lines.join('\n');
    if (key === safetyKey) return;
    safetyKey = key;
    safetyBox.replaceChildren(...lines.map((t) => el('div', { textContent: t })));
  }
  renderSafety(null);
  const syncOffl = () => {
    const on = offOn && cueKind !== 'controlled';
    if (offl.hidden === on) { offl.hidden = !on; app.classList.toggle('off-limits', on); }
  };

  const alarm = offLimitsAlarm();
  const api = {
    prefs,
    /** Remove the popover's document listener (HUD teardown / session end). */
    destroy() { pop.destroy(); snd.stop(); voice.stop(); },
    /** Mapped dose (uSv/h) at the user's position or null; drives the click rate (no-op while the sound is off). */
    setDose(uSvH) { if (snd.active) snd.setDose(uSvH); },
    /** notices: [{text, error}] shown under the pill; lines: extra detail strings for the sheet. */
    setStatus({ notices = [], lines = [] } = {}) {
      const key = JSON.stringify([notices, lines]);
      if (key === statusKey) return;
      statusKey = key;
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
    /** g: guidance() result plus {target, sigmaM (1-sigma position error at the target), rmsM (calibration fit
     *  RMS), controlled (true | false | null = unknown)} or null. */
    setGuidance(g) {
      if (card.hidden !== !(g || noData)) card.hidden = !(g || noData); // sandbox: the card stays (setSandbox)
      if (arrow.hidden !== !g) arrow.hidden = !g;
      renderSafety(g);
      // Pit radius, not g.arrived (2 m): a 3 m room site would always say Dig here.
      const cue = g ? digCue({ distanceM: g.distanceM, pitRadiusM: opts.pitRadiusM?.(g.target) ?? 0, sigmaM: g.sigmaM, rmsM: g.rmsM,
        controlled: g.controlled, inOffLimits: offOn }) : null;
      const kind = cue?.kind ?? null;
      if (kind !== cueKind) { cueKind = kind; syncOffl(); }
      voice.update(g, cue, performance.now());
      if (!g) return;
      const hs = g.target;
      const dig = cue?.kind === 'dig';
      if (dig && !wasDig) haptic([20, 60, 20]);
      wasDig = dig;
      // Called every XR frame: touch the DOM only on change (each write re-rasterises the DOM overlay).
      const rot = `rotate(${ARROW_STEP_DEG * Math.round(g.relativeDeg / ARROW_STEP_DEG)}deg)`;
      if (rot !== shownGuide.rot) arrow.style.transform = rot;
      shownGuide.rot = rot;
      const now = performance.now();
      if (kind === shownGuide.kind && hs.id === shownGuide.id && now - lastText < TEXT_MS) return;
      lastText = now;
      const distText = cue ? cue.title : fmtDist(g.distanceM);
      const ringM = digSigmaEff(g.sigmaM, g.rmsM); // above SIGMA_RING_MAX_M the ring is hidden: show it here
      const metaText = cue?.sub || `#${hs.id} · ${hotspotName(hs, t('unknown'))} · ${fmtValue(hs.peak_uSv_h)} µSv/h`
        + (Number.isFinite(ringM) && ringM > SIGMA_RING_MAX_M ? ` · ±${fmtLen(ringM)} (2σ)` : '');
      const badgeKey = cue ? cue.kind : `${byId().findIndex((h) => h.id === hs.id) + 1 || '–'}/${hotspots.length}`;
      if (kind !== shownGuide.kind) for (const k of ['dig', 'controlled', 'uncertain']) card.classList.toggle(k, k === kind);
      if (distText !== shownGuide.dist) dist.textContent = distText;
      if (metaText !== shownGuide.meta) meta.textContent = metaText;
      if (badgeKey !== shownGuide.badge) badge.replaceChildren(cue ? icon(dig ? 'shovel' : 'warn') : el('span', { textContent: badgeKey }));
      shownGuide = { kind, rot, id: hs.id, dist: distText, meta: metaText, badge: badgeKey };
    },
    /** Sandbox (results.noData) without a target: the card says so and shows the position error (1-sigma, m; not
     *  finite = no fix yet). DOM only on change. */
    setSandbox(accuracyM) {
      if (!noData) return;
      if (card.hidden) card.hidden = false;
      const metaText = !Number.isFinite(accuracyM) ? t('No site data · waiting for a position')
        : t('No site data · position {p}', { p: accuracyM < 1 ? t('within 1 m') : `±${Math.round(accuracyM)} m` }); // whole metres: few DOM writes
      if (shownGuide.kind === 'sandbox' && metaText === shownGuide.meta) return;
      if (shownGuide.kind !== 'sandbox') {
        for (const k of ['dig', 'controlled', 'uncertain']) card.classList.remove(k);
        dist.textContent = t('Sandbox');
        badge.replaceChildren();
      }
      meta.textContent = metaText;
      shownGuide = { kind: 'sandbox', meta: metaText };
    },
    /** Low-dose route text (alara.js fmtRoute) in the "Before digging" panel; null hides it. DOM only on change. */
    setRoute(text) { if (text !== (routeLine.hidden ? null : routeLine.textContent)) { routeLine.textContent = text ?? ''; routeLine.hidden = !text; } },
    /** Buffer radius r (m, guidance.js bufferRadiusM) into the layer list title; DOM only on change. */
    setZoneBuffer(r) {
      const node = bufferRow?.querySelector('.switch-text')?.firstChild;
      const text = `${t('Off-limits + GPS uncertainty')}${r > 0 ? ` (±${fmtLen(r)})` : ''}`;
      if (node && node.nodeValue !== text) node.nodeValue = text;
    },
    /** on: 'inside' (or true) the off-limits zone, 'buffer' = within bufferM (the position uncertainty) of it, or
     *  false; the banner yields to the card's "Controlled area" cue (one message). */
    setOffLimits(on, bufferM = 0) {
      const was = offOn;
      offOn = !!on;
      const text = on === 'buffer' ? t('Within GPS ±{d} of off-limits. Step back', { d: fmtLen(bufferM) })
        : t('Off-limits (≥ {v} µSv/h, site plan). Step back', { v: m.off_limits_uSv_h ?? '?' });
      if (offText.textContent !== text) offText.textContent = text;
      if (alarm(on, performance.now())) { haptic([200, 100, 200]); voice.say(on === 'buffer' ? t('Near the off-limits zone. Step back.') : t('Off-limits zone. Step back.')); }
      if (offOn !== was && lastG) api.setGuidance(lastG); // re-gate the cue now: never "Dig here" + "step back"
      syncOffl();
    },
    hasHotspots: () => hotspots.length > 0,
    /** Focus the next hotspot (by distance order, wrapping); false without hotspots. */
    nextHotspot() {
      if (!hotspots.length) return false;
      const order = byId();
      const i = order.findIndex((h) => h.id === selectedId);
      const hs = order[(i + 1) % order.length];
      pickTarget(hs);
      ui.toast(t('Hotspot #{id}', { id: hs.id }), 1500);
      return true;
    },
  };
  return api;
}
