// HUD shared by simulator and AR: layer toggles, legend, hotspot list, guidance arrow, status, off-limits.
import { SIGMA_RING_MAX_M, fmtLen, hotspotName } from '../core/overlay-math.js';
import { SOUND_HINT, SOUND_LABEL, createMapClicks, loadSoundPref, saveSoundPref } from './sonify.js';
import { digCue, digSigmaEff, offLimitsAlarm, offLimitsNote, safetyLines } from '../core/guidance.js';
import { haptic } from './glass.js';
import { VOICE_HINT, VOICE_LABEL, createVoice, loadVoicePref, saveVoicePref } from './voice.js';
import { t } from '../i18n/i18n.js';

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
  parts.push(hotspotName(hs)); // always: spectrum_consistent === false must warn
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

/** createHud(root, results, {onLayerToggle(id, on), onTargetSelect(hotspot), pegs}). pegs: show the
 *  "Stake-out pegs" toggle (onLayerToggle('pegs', on)), for viewers whose overlay has the pegs layer. route: same for
 *  the "Low-dose route" toggle ('route'); the caller writes the route text via setRoute(text|null). */
export function createHud(root, results, { onLayerToggle = () => {}, onTargetSelect = () => {}, pegs = false, route = false } = {}) {
  const layers = results.manifest.layers || [];
  const noData = !!results.noData; // "No session - just AR" (site-picker.js): no hotspot list / safety panel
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
  const gRoute = h('div', { class: 'guide-name', hidden: true });
  const guide = h('div', { class: 'hud-guide', hidden: true }, arrow, h('div', {}, gDist, gName, gRoute));
  const offInside = t('Inside off-limits zone (≥ {v} µSv/h, site plan). Step back', { v: results.manifest.off_limits_uSv_h ?? '?' });
  const offText = h('span', {}, offInside);
  const offl = h('div', { class: 'hud-offlimits', hidden: true }, offText);
  const safety = h('div', { class: 'hud-safety-lines' });
  const safetyBox = h('details', { class: 'hud-safety' }, h('summary', {}, t('Before digging')), safety);
  safetyBox.hidden = noData;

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
  // Phones (portrait or landscape): start collapsed so the camera view stays visible (an iPhone always lands in this camera-AR HUD).
  const narrow = typeof matchMedia === 'function' && matchMedia('(max-width: 600px), (orientation: landscape) and (max-height: 500px)').matches;
  const layersBox = h('details', { class: 'hud-layers', open: !narrow },
    h('summary', {}, t('Layers')),
    main.map((l) => toggle(l, false)),
    noData ? null : toggle({ id: 'hotspots', title: t('Hotspots'), kind: 'points' }, false),
    pegs ? toggle({ id: 'pegs', title: t('Stake-out pegs (posts on the off-limits line)'), kind: 'pegs' }, false) : null,
    route ? toggle({ id: 'route', title: t('Low-dose route (ALARA path to the target)'), kind: 'route' }, false) : null,
    absent.length ? h('div', { class: 'absent-head' }, t('Not detected')) : null,
    absent.map((l) => toggle(l, true)));

  // Optional Geiger clicks synthesised from the MAPPED dose at the user's position (not a detector). Off by default.
  const snd = createMapClicks();
  const sndCb = h('input', { type: 'checkbox', id: 'lt-sound', checked: loadSoundPref() });
  sndCb.addEventListener('change', () => {
    saveSoundPref(sndCb.checked);
    if (sndCb.checked) snd.start(); else snd.stop(); // start() runs inside this tap: the autoplay policy allows it
  });
  layersBox.append(h('label', { for: 'lt-sound' }, sndCb, ` ${t(SOUND_LABEL)} (${t(SOUND_HINT)})`));
  if (sndCb.checked) snd.start();
  const voice = createVoice();
  if (voice.supported) {
    const vCb = h('input', { type: 'checkbox', id: 'lt-voice', checked: loadVoicePref() });
    vCb.addEventListener('change', () => {
      saveVoicePref(vCb.checked);
      if (vCb.checked) voice.start(); else voice.stop(); // inside the tap: iOS speech needs a gesture
    });
    layersBox.append(h('label', { for: 'lt-voice' }, vCb, ` ${t(VOICE_LABEL)} (${t(VOICE_HINT)})`));
    if (vCb.checked) voice.start();
  }

  function renderLegend() {
    legend.replaceChildren();
    const l = layers.find((x) => x.id === activeRaster);
    if (l) legend.append(legendEl(l));
    legend.hidden = !l;
  }
  renderLegend();

  const panel = h('div', { class: 'hud-panel' }, layersBox, legend,
    h('details', { class: 'hud-list', open: !narrow, hidden: noData }, h('summary', {}, t('Hotspots')), list),
    safetyBox, controls);
  // Status above the guidance card in one column on phones (no overlap); display: contents on desktop.
  const hud = h('div', { class: 'hud' }, h('div', { class: 'hud-bottom' }, status, guide), panel, offl);
  root.append(hud);

  let selectedId = null, offOn = false, cueKind = null, safetyKey = '', lastG = null, shown = {};
  const syncOffl = () => { const on = offOn && cueKind !== 'controlled'; offl.hidden = !on; hud.classList.toggle('off-limits', on); };
  // Stay time, stop rule, depth and (cue-aware callers) position sigma for the guided hotspot.
  function renderSafety(g) {
    lastG = g;
    if (!safetyBox.open && safetyKey) return; // per-frame caller: only while the panel is open
    const hs = g?.target;
    const lines = hs ? [
      `#${hs.id} · ${hotspotName(hs)}`,
      ...safetyLines(hs),
      Number.isFinite(hs.depth_m) ? t('Depth ≈ {d}', { d: fmtLen(hs.depth_m) }) : t('Depth not estimated'),
      'sigmaM' in g ? (Number.isFinite(g.sigmaM) ? t('Position at the dig spot ±{d} (2σ)', { d: fmtLen(digSigmaEff(g.sigmaM, g.rmsM)) }) : t('Position at the dig spot: unknown')) : null,
      g.controlled ? t('Controlled area: dig only with RP supervision + dosimeter')
        : g.controlled === null ? t('Off-limits zone unknown: check with RP before digging') : null,
      offLimitsNote(Number(results.manifest.off_limits_uSv_h)),
    ].filter(Boolean) : [t('Pick a hotspot to see its dose budget and stop rule.')];
    const key = lines.join('\n');
    if (key === safetyKey) return;
    safetyKey = key;
    safety.replaceChildren(...lines.map((t) => h('div', {}, t)));
  }
  renderSafety(null);
  safetyBox.addEventListener('toggle', () => { if (safetyBox.open) { safetyKey = ''; renderSafety(lastG); } });
  // Hotspot rows are kept and updated in place (keyed by id) so clicks are not lost to re-renders.
  const rows = new Map();
  const emptyLi = h('li', { class: 'empty', hidden: true }, t('No hotspots above threshold'));
  let listBusy = false; // pointer over / pressed on the list -> no reordering
  list.addEventListener('pointerenter', () => { listBusy = true; });
  list.addEventListener('pointerleave', () => { listBusy = false; });
  list.addEventListener('pointerdown', () => { listBusy = true; });
  globalThis.addEventListener?.('pointerup', (e) => { if (!list.contains?.(e.target)) listBusy = false; });
  const alarm = offLimitsAlarm();
  const api = {
    el: hud,
    controls,
    /** Mapped dose (uSv/h) at the user's position or null; drives the click rate (no-op while the sound is off). */
    setDose(uSvH) { if (snd.active) snd.setDose(uSvH); },
    destroy() { snd.stop(); voice.stop(); },
    /** notices: [{text, error}], each its own span (errors red, the rest amber); message/error: one plain line. */
    setStatus({ gpsAccuracyM, tracking, confidence, message, error, notices = [] } = {}) {
      const bits = [];
      if (gpsAccuracyM != null) bits.push(h('span', {}, gpsAccuracyM > 0 ? `GPS ±${fmtValue(gpsAccuracyM)} m` : t('GPS exact')));
      if (tracking) bits.push(h('span', {}, t('Tracking: {v}', { v: tracking })));
      if (confidence != null) bits.push(h('span', {}, t('Confidence {v}%', { v: Math.round(confidence * 100) })));
      for (const n of notices) bits.push(h('span', { class: n.error ? 'err' : 'warn' }, n.text));
      if (message) bits.push(h('span', { class: error ? 'err' : '' }, message));
      status.replaceChildren(...bits);
      status.classList.toggle('error', !!error || notices.some((n) => n.error));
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
    /** g: guidance() result plus {target} or null. Cue-aware callers (camera AR) also pass {pitRadiusM, sigmaM,
     *  rmsM, controlled (true | false | null = unknown)}: inside the pit radius the one prioritised dig cue
     *  (guidance.js digCue) replaces "Arrived". Any caller: arrived at a controlled target (or inside the
     *  off-limits zone) shows the controlled cue, never a green "Arrived". */
    setGuidance(g) {
      if (guide.hidden !== !g) guide.hidden = !g;
      renderSafety(g);
      const cue = g ? digCue({ distanceM: g.distanceM, pitRadiusM: g.pitRadiusM, sigmaM: g.sigmaM, rmsM: g.rmsM,
        controlled: g.controlled !== undefined ? g.controlled : g.target?.controlled, inOffLimits: offOn, arrived: !!g.arrived }) : null;
      if ((cue?.kind ?? null) !== cueKind) { cueKind = cue?.kind ?? null; syncOffl(); }
      voice.update(g, cue, performance.now());
      if (!g) return;
      // Called every frame: write the DOM only on change; the arrow turns in whole degrees.
      const arrived = cue ? cue.kind === 'dig' : !!g.arrived;
      const kind = `${arrived}|${cue?.kind}`;
      if (kind !== shown.kind) {
        guide.classList.toggle('arrived', arrived);
        guide.classList.toggle('controlled', cue?.kind === 'controlled');
        guide.classList.toggle('uncertain', cue?.kind === 'uncertain');
      }
      const rot = `rotate(${Math.round(g.relativeDeg)}deg)`;
      if (rot !== shown.rot) arrow.style.transform = rot;
      const dist = cue ? cue.title : g.arrived ? t('Arrived') : fmtDist(g.distanceM);
      if (dist !== shown.dist) gDist.textContent = dist;
      const name = g.target ? hotspotLabel({ ...g.target, distanceM: undefined }) : '';
      const ringM = digSigmaEff(g.sigmaM, g.rmsM); // above SIGMA_RING_MAX_M the ring is hidden: show it here
      const tail = Number.isFinite(ringM) && ringM > SIGMA_RING_MAX_M ? ` · ±${fmtLen(ringM)} (2σ)` : '';
      const nameText = (cue?.sub ? `${cue.sub}: ${name}` : name) + tail;
      if (nameText !== shown.name) gName.textContent = nameText;
      shown = { kind, rot, dist, name: nameText };
    },
    /** Low-dose route line under the guidance (alara.js fmtRoute text); null hides it. */
    setRoute(text) { if (text !== (gRoute.hidden ? null : gRoute.textContent)) { gRoute.textContent = text ?? ''; gRoute.hidden = !text; } },
    /** on: 'inside' (or true) the off-limits zone, 'buffer' = within bufferM (the position uncertainty) of it, or
     *  false; hidden while the guide shows the "Controlled area" cue (one message). */
    setOffLimits(on, bufferM = 0) {
      const was = offOn;
      offOn = !!on;
      const text = on === 'buffer' ? t('Within GPS ±{d} of the off-limits zone. Step back', { d: fmtLen(bufferM) }) : offInside;
      if (offText.textContent !== text) offText.textContent = text;
      if (alarm(on, performance.now())) { haptic([200, 100, 200]); voice.say(t(on === 'buffer' ? 'Near the off-limits zone. Step back.' : 'Off-limits zone. Step back.')); }
      if (offOn !== was && lastG) api.setGuidance(lastG); // re-gate the cue now: never "Dig here" + "step back"
      syncOffl();
    },
  };
  return api;
}
