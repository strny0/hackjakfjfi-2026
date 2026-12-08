// Home button of a running AR / simulator view: a second tap within 3 s reloads the start page with ?back=1.
import { el, haptic, icon } from './glass.js';
import { t } from '../i18n/i18n.js';

let newerBuild = null;
const buttons = new Set();

function leave(xrSession) {
  const go = () => { const u = new URL(location.href); u.searchParams.set('back', '1'); location.replace(u); };
  // Ending the session saves the run (the recorder's autosave covers a cut-off upload): give the upload a moment.
  if (xrSession) xrSession.then((s) => s.end()).catch(() => {}).finally(() => setTimeout(go, 800));
  else go();
}

function markNewer({ b, tip }) {
  b.classList.add('has-update');
  b.setAttribute('aria-label', t('Back to the start page. A new version is available'));
  tip.textContent = t('New version available · tap ⌂ twice to load it');
  tip.hidden = false;
  setTimeout(() => { if (!b.classList.contains('armed')) tip.hidden = true; }, 8000);
}

/** Adds the button to the view's top-right slot (WebXR overlay) or floating over `app`. */
export function addExitButton(app, xrSession = null) {
  if (!app) return;
  const b = el('button', { type: 'button', className: 'round-btn glass exit-btn', 'aria-label': t('Back to the start page') }, icon('home'));
  const tip = el('div', { className: 'exit-tip glass', hidden: true });
  let armed = 0;
  b.addEventListener('click', () => {
    if (Date.now() - armed < 3000) { haptic(15); tip.textContent = t('Leaving…'); leave(xrSession); return; }
    armed = Date.now();
    haptic(8);
    b.classList.add('armed');
    tip.textContent = t(newerBuild ? 'Tap again: leave and load the new version' : 'Tap again to leave AR');
    tip.hidden = false;
    setTimeout(() => { if (Date.now() - armed >= 2900) { b.classList.remove('armed'); tip.hidden = true; } }, 3000);
  });
  const slot = app.querySelector('.xr-top-right');
  (slot || app).append(el('div', { className: slot ? 'exit-box' : 'exit-box exit-float' }, tip, b));
  const entry = { b, tip };
  buttons.add(entry);
  if (newerBuild) markNewer(entry);
}

/** A newer build is deployed (app-version.js watchBuild): the home buttons offer to load it. */
export function setNewerBuild(build) {
  newerBuild = build;
  for (const x of buttons) markNewer(x);
}
