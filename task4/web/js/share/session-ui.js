// Dig session on the phone (?session=ID): a glass chip (title, progress; tap = sheet, hold = current hotspot
// done) and a sheet section (current hotspot with its note, Done / Skip / Digging, "Log reading", the ordered
// list, sync state). Heartbeat every 5 s and right after each action; offline it queues (session.js).
import { el, haptic, pressable, section } from '../ui/glass.js';
import { fmtDist, fmtValue } from '../ui/hud.js';
import { hotspotName } from '../core/overlay-math.js';
import { t } from '../i18n/i18n.js';
import {
  initState, reduce, progress, orderHotspots, buildStatus, HeartbeatQueue, deviceLabel, loadState, saveState, statusSender, siteToData,
  KIND_TEXT, statusHeaders,
} from './session.js';

const HEARTBEAT_MS = 5000;
const STATE_TEXT = { pending: 'Pending', arrived: 'Arrived', digging: 'Digging', done: 'Done', skipped: 'Skipped' };

/**
 * attachSession({session, manifest, siteId, hotspots, addSection(node), chipParent, openSheet(), toast(text),
 *   getPose(), getCalib(), selectTarget(hs), pitRadiusM(hs), search, storage, fetch})
 *   -> {order(list), selected(hs), update(session, hotspots), destroy()}
 * hotspots: the session's hotspots (site frame, with e/n), already in dig order; custom spots (session.js
 * spotHotspots) follow the pipeline hotspots.
 */
export function attachSession(o) {
  const storage = o.storage ?? globalThis.localStorage;
  const sid = o.session.id;
  const device = deviceLabel(o.search ?? '', storage);
  let state = initState(o.session, loadState(storage, sid));
  let byId = new Map(o.hotspots.map((h) => [String(h.id), h]));
  const headers = statusHeaders(sid, o.search ?? '', storage); // the QR link's operator key (?op=), or a manager's
  const queue = new HeartbeatQueue({ send: statusSender(sid, { fetch: o.fetch, headers }), storage, key: `hotspots.sessionQueue.${sid}` });
  let notes = o.session.notes || {};
  const noteOf = (id) => notes[id] || byId.get(id)?.note || '';

  // chip
  const chipTitle = el('span', { className: 'sess-title', textContent: o.session.title || t('Session') });
  const chipProg = el('span', { className: 'sess-prog' });
  const chipDot = el('span', { className: 'sess-dot', 'aria-hidden': 'true' });
  const chip = el('button', { type: 'button', className: 'sess-chip glass', 'aria-label': t('Session: tap for the list, hold to mark the current hotspot done') },
    chipDot, chipTitle, chipProg);
  pressable(chip, { onTap: () => o.openSheet(), onHold: () => act('done'), canHold: () => !!state.current });
  o.chipParent?.append(chip);

  // sheet section
  const bar = el('div', { className: 'sess-bar' }, el('span'));
  const curName = el('div', { className: 'sess-cur-name' });
  const curNote = el('div', { className: 'sess-note' });
  const btnDone = el('button', { type: 'button', className: 'btn btn-primary', textContent: t('Done') });
  const btnDig = el('button', { type: 'button', className: 'btn', textContent: t('Digging') });
  const btnSkip = el('button', { type: 'button', className: 'btn btn-quiet', textContent: t('Skip') });
  btnDone.addEventListener('click', () => act('done'));
  btnDig.addEventListener('click', () => act('dig'));
  btnSkip.addEventListener('click', () => act('skip'));
  const val = el('input', { type: 'number', min: '0', step: 'any', inputMode: 'decimal', placeholder: 'µSv/h', className: 'sess-val', 'aria-label': t('Measured dose rate, µSv/h') });
  const rnote = el('input', { type: 'text', maxLength: 200, placeholder: t('note (optional)'), className: 'sess-rnote', 'aria-label': t('Reading note') });
  const btnRead = el('button', { type: 'button', className: 'btn', textContent: t('Log reading') });
  btnRead.addEventListener('click', logReading);
  val.addEventListener('keydown', (e) => { if (e.key === 'Enter') logReading(); });
  const list = el('ol', { className: 'list sess-list' });
  const sync = el('div', { className: 'sess-sync muted' });
  o.addSection(section(`${t('Session')} · ${o.session.title || t('Session')}`,
    bar, el('div', { className: 'sess-cur' }, curName, curNote),
    el('div', { className: 'btn-row' }, btnDone, btnDig, btnSkip),
    el('div', { className: 'row sess-read' }, val, rnote, btnRead),
    list, sync));

  function render() {
    const p = progress(state);
    chipProg.textContent = `${p.done + p.skipped}/${p.total}${state.current ? ` · #${state.current}` : ` · ${t('all done')}`}`;
    bar.firstChild.style.width = `${p.total ? ((p.done + p.skipped) / p.total) * 100 : 0}%`;
    const cur = state.current;
    const curHs = cur && byId.get(cur);
    curName.textContent = cur ? `${t('Now: {name}', { name: curHs?.custom ? curHs.label : `#${cur}` })} · ${t(STATE_TEXT[state.hs[cur]])}` : t('All hotspots done or skipped');
    curNote.textContent = cur ? noteOf(cur) : '';
    curNote.hidden = !curNote.textContent;
    btnDone.disabled = btnSkip.disabled = !cur;
    btnDig.disabled = !cur || state.hs[cur] === 'digging';
    list.replaceChildren(...state.order.map((id) => {
      const hs = byId.get(id);
      const custom = hs?.custom;
      const li = el('li', { className: `${id === cur ? 'sel' : ''}${custom ? ' sess-custom' : ''}`, tabIndex: 0 },
        el('span', { className: custom ? `hs-num sess-kind k-${hs.kind}` : 'hs-num', textContent: custom ? '◆' : id }),
        el('span', { className: 'li-main' }, hs ? (custom ? hs.label : hotspotName(hs, t('Unknown'))) : t('not in results'),
          el('small', { textContent: !hs ? '' : custom ? ` · ${t(KIND_TEXT[hs.kind] || 'Spot')}${Number.isFinite(hs.peak_uSv_h) ? ` · ${fmtValue(hs.peak_uSv_h)} µSv/h` : ''}` : ` · ${fmtValue(hs.peak_uSv_h)} µSv/h` }),
          noteOf(id) ? el('small', { className: 'sess-li-note', textContent: noteOf(id) }) : null),
        el('span', { className: `sess-state s-${state.hs[id]}`, textContent: t(STATE_TEXT[state.hs[id]]) }));
      const pick = () => (state.hs[id] === 'done' || state.hs[id] === 'skipped' ? act('reopen', id) : act('select', id));
      li.addEventListener('click', pick);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); });
      return li;
    }));
    renderSync();
  }
  function renderSync() {
    const n = queue.pending.length;
    const ok = queue.lastOk ? t('synced {s} s ago', { s: Math.max(0, Math.round((Date.now() - queue.lastOk) / 1000)) }) : t('not synced yet');
    sync.textContent = `${device} · ${queue.failures ? t('offline, {n} queued', { n }) : n ? t('{n} to send', { n }) : ok}`;
    chipDot.className = `sess-dot ${queue.failures ? 'off' : queue.lastOk ? 'on' : ''}`;
  }

  function act(type, id = state.current, extra = {}) {
    const next = reduce(state, { type, hotspot: id, ...extra });
    if (next === state) return false;
    const prevCur = state.current;
    state = next;
    saveState(storage, state);
    queue.push({ type, hotspot: id ?? undefined, ...(type === 'reading' ? { uSv_h: extra.uSv_h, note: extra.note } : {}) });
    if (type === 'done' || type === 'skip') { haptic([10, 50, 10]); o.toast?.(t(type === 'done' ? '{name} done' : '{name} skipped', { name: byId.get(id)?.custom ? byId.get(id).label : `#${id}` })); }
    if (state.current !== prevCur && type !== 'select' && state.current) {
      const hs = byId.get(state.current);
      if (hs) o.selectTarget(hs);
    }
    render();
    beat();
    return true;
  }

  function logReading() {
    const v = Number(val.value);
    if (!(val.value !== '' && v >= 0 && Number.isFinite(v))) { o.toast?.(t('Enter the dose rate in µSv/h')); return; }
    const pose = o.getPose();
    const d = pose && siteToData(o.manifest, o.siteId, pose.lat, pose.lon);
    const where = pose ? { lat: pose.lat, lon: pose.lon, dlat: d.lat, dlon: d.lon } : {};
    if (act('reading', state.current, { uSv_h: v, note: rnote.value.trim(), t: Date.now(), ...where })) {
      o.toast?.(`${t('Logged {v} µSv/h', { v: fmtValue(v) })}${pose?.accuracyM ? ` (±${fmtDist(pose.accuracyM)})` : ''}`);
      val.value = ''; rnote.value = '';
    }
  }

  let lastBeat = 0;
  function beat() {
    lastBeat = Date.now();
    const body = buildStatus({ device, state, pose: o.getPose(), calib: o.getCalib(), manifest: o.manifest, siteId: o.siteId });
    queue.flush(body).then(renderSync);
  }

  const timer = setInterval(() => {
    // Inside the pit radius of the current hotspot: arrived (once; the crew still taps Done).
    const pose = o.getPose(), hs = state.current && byId.get(state.current);
    if (pose && hs && state.hs[state.current] === 'pending' && Math.hypot(pose.e - hs.e, pose.n - hs.n) <= Math.max(1, o.pitRadiusM?.(hs) ?? 2)) {
      act('arrive');
    }
    if (Date.now() - lastBeat >= HEARTBEAT_MS) beat();
    else renderSync();
  }, 1000);
  const onOnline = () => beat();
  addEventListener('online', onOnline);

  render();
  const first = state.current && byId.get(state.current);
  if (first) o.selectTarget(first);
  beat();

  return {
    /** xr-hud.js "next hotspot" order: open session hotspots in dig order (all when none is open). */
    order(list) {
      const open = state.order.filter((id) => state.hs[id] !== 'done' && state.hs[id] !== 'skipped');
      const ids = open.length ? open : state.order;
      const cur = ids.indexOf(state.current);
      return orderHotspots(list, cur > 0 ? [...ids.slice(cur), ...ids.slice(0, cur)] : ids);
    },
    /** The user focused a hotspot (HUD list, next hotspot): it becomes the current one. */
    selected(hs) { if (hs) act('select', String(hs.id)); },
    /** The manager changed the plan (live): new dig list and notes; progress on unchanged hotspots stays. */
    update(session, hotspots) {
      byId = new Map(hotspots.map((h) => [String(h.id), h]));
      notes = session.notes || {};
      chipTitle.textContent = session.title || t('Session');
      const prevCur = state.current;
      state = initState(session, state);
      saveState(storage, state);
      render();
      if (state.current && state.current !== prevCur && byId.get(state.current)) o.selectTarget(byId.get(state.current));
    },
    destroy() { clearInterval(timer); removeEventListener('online', onOnline); beat(); chip.remove(); },
  };
}
