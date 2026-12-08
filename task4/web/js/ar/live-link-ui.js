// Live link controls shared by WebXR (ar-webxr.js) and camera AR (ar-basic.js): stream the run's recorder log to
// the server (recorder.js startLiveLink) so a developer can follow a field test as it happens.
// Server setting HOTSPOTS_LIVE (GET /api/config liveLink): off (default) hides it, optin waits for the button, auto
// starts it for every run. On a server that allows it, ?live=1 / ?live=0 override on this phone. No token needed to append.

import { el, haptic, section } from '../ui/glass.js';
import { t } from '../i18n/i18n.js';
import { startLiveLink } from '../share/recorder.js';

/** 'start' | 'optin' | 'hide' from ?live= (param) and the server's liveLink setting (undefined: no server config). */
export function liveStartMode(param, liveLink) {
  if (liveLink === 'off') return 'hide';   // the server refuses appends
  if (param === '1') return 'start';
  if (param === '0') return 'optin';
  return liveLink === 'auto' ? 'start' : 'optin';
}

/** Stream name: the run name plus 4 random characters, lower-case [a-z0-9-], at most 60 characters. */
export function liveStreamName(runName, rand = Math.random) {
  return `${runName}-${rand().toString(36).slice(2, 6)}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+/, '').slice(0, 60);
}

/**
 * The "Live link" section (Start / Stop, Flag this moment, status line), added with addSection.
 * @param {{rec, runName: () => string, params: URLSearchParams, addSection: (node) => void,
 *          toast?: (text) => void, isEnded?: () => boolean, fetch?, start?}} o
 *   start: startLiveLink (injectable for tests)
 * @returns {{section, stop(), readonly live}}
 */
export function createLiveLinkUi({ rec, runName, params, addSection, toast = null, isEnded = () => false,
                                   fetch = globalThis.fetch, start = startLiveLink }) {
  let live = null, liveText = '';
  const status = el('div', { className: 'skyline-status' });
  const liveBtn = el('button', { type: 'button', className: 'chip-btn' });
  const flagBtn = el('button', { type: 'button', className: 'chip-btn', hidden: true }, t('Flag this moment'));
  const render = () => {
    liveBtn.textContent = live ? t('Stop live link') : t('Start live link');
    liveBtn.classList.toggle('chip-primary', !!live);
    flagBtn.hidden = !live;
    status.textContent = live ? t('Live: {name} · {state}', { name: live.name, state: liveText || t('connecting…') }) : t('Live link: stream this run to the developer while you test.');
  };
  const startLive = () => {
    const name = liveStreamName(runName());
    // from: 0 sends the run so far too (start, device-tier, ... come before an auto start's config fetch).
    live = start(rec, { name, from: 0, onState: (st) => { liveText = st.ok ? t('{n} events sent', { n: st.sent }) : t('retrying ({err})', { err: st.error }); render(); } });
    rec.push({ k: 'event', name: 'live-start', stream: name });
    live.flush();
    render();
  };
  liveBtn.addEventListener('click', () => {
    haptic(8);
    if (live) { live.stop(); live = null; liveText = ''; } else startLive();
    render();
  });
  flagBtn.addEventListener('click', () => {
    haptic(20);
    rec.push({ k: 'flag', wall: Date.now() });
    live?.flush();
    if (toast) toast(t('Flagged: tell the developer what you saw'));
    else { liveText = t('flagged: tell the developer what you saw'); render(); }
  });
  const sec = section(t('Live link'), status, el('div', { className: 'btn-row' }, liveBtn, flagBtn));
  addSection(sec);
  render();
  const apply = (mode) => {
    if (mode === 'hide') sec.hidden = true;
    else if (mode === 'start' && !live && !isEnded()) startLive();
  };
  const param = params.get('live');
  if (param === '1' || param === '0') apply(liveStartMode(param));
  else {
    Promise.resolve().then(() => fetch('/api/config')).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((c) => apply(liveStartMode(param, c?.liveLink)))
      .catch(() => { /* no server config: stays opt-in */ });
  }
  return {
    section: sec,
    /** Last flush, then no more (the run ended). */
    stop() { const l = live; live = null; return l?.stop(); },
    get live() { return live; },
  };
}
