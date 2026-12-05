// Dig session in the field views (simulator, camera AR, WebXR): follow the manager's live plan edits and, for a
// manager (?session=ID&edit=KEY), a glass toolbar "Mark spot here" / "Log measurement here" / "Editor" that
// PATCHes the session at the current pose (site frame -> survey-data frame, so the desk map and every site
// agree). Operators get the live plan only.
import { el, haptic } from '../glass.js';
import { siteToData, watchSession, KIND_TEXT } from '../share/session.js';
import { SPOT_KINDS, makeSpot, makeMeasurement, patchSession } from '../share/session-edit.js';
import { track } from './analytics.js';
import { t } from '../i18n/i18n.js';

/**
 * followSession({session, editKey, manifest, siteId, getPose(), parent, via: 'sim'|'ar', onSession(s), toast})
 *   -> {stop(), bar}
 * onSession(s): the plan changed (another manager, the editor, or this toolbar); rebuild marks and the dig list.
 */
export function followSession(o) {
  let session = o.session;
  const apply = (s) => { session = s; try { o.onSession?.(s); } catch (e) { console.error(e); } };
  const stopWatch = watchSession(session.id, apply, { planOnly: true, since: session.plan_rev ?? 1 });
  const bar = o.editKey ? managerBar({ ...o, current: () => session, apply }) : null;
  return { bar, stop() { stopWatch(); bar?.remove(); } };
}

function managerBar(o) {
  const via = o.via || 'sim';
  const msg = el('div', { className: 'mgr-toast glass', role: 'status', hidden: true });
  let msgTimer = null;
  const say = (text, err = false) => {
    if (o.toast && !err) { o.toast(text); return; }
    msg.textContent = text; msg.classList.toggle('err', err); msg.hidden = false;
    clearTimeout(msgTimer); msgTimer = setTimeout(() => { msg.hidden = true; }, 2600);
  };
  const here = () => {
    const p = o.getPose?.();
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return null;
    return siteToData(o.manifest, o.siteId, p.lat, p.lon);
  };

  const form = el('form', { className: 'mgr-form glass', hidden: true });
  const close = () => { form.hidden = true; form.replaceChildren(); markBtn.classList.remove('on'); measBtn.classList.remove('on'); };
  form.addEventListener('submit', (e) => e.preventDefault());

  async function save(patch, what, text) {
    try {
      const s = await patchSession(o.current().id, o.editKey, patch);
      track(what, { session: s.id, props: { via } });
      haptic([10, 40, 10]);
      o.apply(s);
      say(text);
      close();
    } catch (e) { say(t('Not saved: {msg}', { msg: e.message }), true); }
  }

  function markForm() {
    let kind = 'pit';
    const seg = el('div', { className: 'seg', role: 'radiogroup', 'aria-label': t('Spot kind') }, ...SPOT_KINDS.map((k) =>
      el('label', {}, el('input', { type: 'radio', name: 'mgr-kind', value: k, checked: k === kind, onchange: () => { kind = k; } }), el('span', { textContent: t(KIND_TEXT[k]) }))));
    const label = el('input', { type: 'text', maxLength: 80, placeholder: t('label (optional)'), 'aria-label': t('Spot label') });
    const val = el('input', { type: 'number', min: '0', step: 'any', inputMode: 'decimal', placeholder: 'µSv/h', 'aria-label': t('Dose rate, µSv/h (optional)') });
    const ok = el('button', { type: 'submit', className: 'btn btn-primary', textContent: t('Mark spot') });
    ok.addEventListener('click', () => {
      const ll = here();
      if (!ll) { say(t('No position yet'), true); return; }
      const p = makeSpot(o.current(), { ...ll, kind, label: label.value.trim(), uSv_h: val.value, via });
      save({ spots: [p] }, 'spot_add', t('{what} marked here', { what: `${t(KIND_TEXT[p.kind])} ${p.label || p.id}` }));
    });
    form.replaceChildren(el('div', { className: 'mgr-h', textContent: t('Mark a spot at your position') }), seg,
      el('div', { className: 'row' }, label, val), el('div', { className: 'btn-row' }, cancelBtn(), ok));
  }

  function measForm() {
    const val = el('input', { type: 'number', min: '0', step: 'any', inputMode: 'decimal', placeholder: 'µSv/h', required: true, 'aria-label': t('Dose rate, µSv/h') });
    const note = el('input', { type: 'text', maxLength: 200, placeholder: t('note (optional)'), 'aria-label': t('Measurement note') });
    const ok = el('button', { type: 'submit', className: 'btn btn-primary', textContent: t('Log') });
    ok.addEventListener('click', () => {
      const ll = here();
      if (!ll) { say(t('No position yet'), true); return; }
      const m = makeMeasurement(o.current(), { ...ll, uSv_h: val.value, note: note.value.trim(), via });
      if (!m) { val.focus(); say(t('Enter the dose rate in µSv/h'), true); return; }
      save({ measurements: [m] }, 'measurement_add', t('Logged {v} µSv/h here', { v: m.uSv_h }));
    });
    form.replaceChildren(el('div', { className: 'mgr-h', textContent: t('Log a measurement at your position') }),
      el('div', { className: 'row' }, val, note), el('div', { className: 'btn-row' }, cancelBtn(), ok));
    setTimeout(() => val.focus(), 50);
  }
  const cancelBtn = () => el('button', { type: 'button', className: 'btn btn-quiet', textContent: t('Cancel'), onclick: close });

  const toggle = (btn, build) => () => {
    const open = !form.hidden && btn.classList.contains('on');
    close();
    if (open) return;
    btn.classList.add('on');
    build();
    form.hidden = false;
  };
  const markBtn = el('button', { type: 'button', className: 'chip-btn', textContent: t('Mark spot here') });
  const measBtn = el('button', { type: 'button', className: 'chip-btn', textContent: t('Log measurement here') });
  markBtn.addEventListener('click', toggle(markBtn, markForm));
  measBtn.addEventListener('click', toggle(measBtn, measForm));
  const back = el('a', { className: 'chip-btn', href: `manage.html?session=${encodeURIComponent(o.current().id)}`, textContent: t('Back to editor') });
  // Keys typed into the forms must not walk the simulator (WASD) or trigger its shortcuts.
  for (const ev of ['keydown', 'keyup']) form.addEventListener(ev, (e) => e.stopPropagation());

  const wrap = el('div', { className: 'mgr-wrap' },
    el('div', { className: 'mgr-bar glass', role: 'toolbar', 'aria-label': t('Manager tools') },
      el('span', { className: 'mgr-cap', textContent: t('Manager') }), markBtn, measBtn, back),
    form, msg);
  o.parent.append(wrap);
  return wrap;
}
