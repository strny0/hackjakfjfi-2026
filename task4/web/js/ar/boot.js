// AR launch shared by the start page and ar.html: which AR flavour this browser gets, and the start that must run
// inside the user's tap (WebXR session request, iOS orientation permission).
import { chooseArMode } from '../core/xr-math.js';
import { isAppleMobile } from '../core/ios-xr.js';
import { requestArSession } from './permissions.js';
import { el } from '../ui/glass.js';
import { t } from '../i18n/i18n.js';

const isIosUa = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** {choice: chooseArMode's {mode, reason}, clipEligible: offer Needle's App Clip (iOS Safari, ?fakeios=1)}. */
export async function detectAr(params) {
  // An App Clip (Needle Go) may add navigator.xr after the page's scripts ran: wait for it a little on Apple devices.
  const apple = isAppleMobile();
  for (let ms = 0; !navigator.xr && apple && ms < 3000; ms += 250) await new Promise((r) => setTimeout(r, 250));
  let xrSupported = false; // null: the check did not answer in time
  if (navigator.xr?.isSessionSupported) {
    xrSupported = await Promise.race([
      navigator.xr.isSessionSupported('immersive-ar').catch(() => false),
      new Promise((r) => setTimeout(() => r(null), 4000)),
    ]);
  }
  return {
    choice: chooseArMode({ params, hasXr: !!navigator.xr, xrSupported, secure: globalThis.isSecureContext !== false,
      ios: isIosUa() && !xrSupported, tryXr: apple }),
    clipEligible: params.get('fakeios') === '1' || (apple && !navigator.xr), // inside the clip navigator.xr exists
  };
}

/** iOS Safari: offer Needle's App Clip (full AR) before camera AR. onSafari runs inside the tap; `room` (the indoor
 *  test) has no Safari fallback. */
export function showClipPrompt({ href, room, onSafari }) {
  const d = el('dialog', { className: 'clip-prompt' },
    el('h2', { textContent: t('Open in the App Clip') }),
    el('p', { textContent: t("On iPhone and iPad, full AR (the data stays put on the ground, like on Android) runs in Needle's free App Clip. Nothing to install.") }),
    el('a', { className: 'clip-btn', target: '_blank', rel: 'noopener', href, textContent: t('Open the App Clip'), onclick: () => d.close() }),
    room
      ? el('p', { className: 'clip-note', textContent: t('The indoor test needs it: camera AR in Safari cannot track your position.') })
      : el('button', { type: 'button', className: 'clip-alt', textContent: t('Camera AR in Safari instead'), onclick: () => { d.close(); onSafari(); } }),
    el('button', { type: 'button', className: 'clip-alt', textContent: t('Cancel'), onclick: () => d.close() }));
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
}

/** Ask for location now (from a tap), so the prompt cannot appear inside the AR session. */
export function primeLocation() {
  try { navigator.geolocation?.getCurrentPosition(() => {}, () => {}, { maximumAge: 60000, timeout: 30000 }); } catch { /* no gesture */ }
}

/**
 * Starts AR mode `ar` ('webxr' | 'xrsim' | 'basic') with the ar-webxr.js / ar-basic.js start() options. Call it
 * synchronously from the click: the WebXR session and iOS orientation permission need its user activation.
 * Resolves {overlayRoot, xrSession} once the view runs. Rejects with e.unavailable when the AR module does not load.
 */
export function bootAr(ar, opts) {
  opts = { ...opts };
  if (typeof globalThis.DeviceOrientationEvent?.requestPermission === 'function') {
    try { opts.orientationPermission = DeviceOrientationEvent.requestPermission(); opts.orientationPermission.catch(() => {}); } catch { /* no gesture */ }
  }
  let overlayRoot = null;
  if (ar === 'webxr') {
    // The DOM-overlay root becomes the AR app container (HUD, minimap, calibration UI).
    overlayRoot = document.createElement('div');
    overlayRoot.className = 'app ar xr';
    document.body.append(overlayRoot);
    try { opts.xrSession = requestArSession(overlayRoot); } catch (e) { opts.xrSession = Promise.reject(e); }
    opts.xrSession.catch(() => {});
    primeLocation(); // after the session request, which needs the click's activation first
    opts.overlayRoot = overlayRoot;
  } else if (ar === 'xrsim') opts.sim = true;
  return (async () => {
    let mod;
    try {
      mod = await import(ar === 'basic' ? './ar-basic.js' : './ar-webxr.js');
    } catch (e) {
      overlayRoot?.remove();
      opts.xrSession?.then((s) => s.end()).catch(() => {});
      throw Object.assign(e, { unavailable: true });
    }
    try {
      await mod.start(opts);
    } catch (e) {
      if (overlayRoot && !overlayRoot.childElementCount) overlayRoot.remove();
      throw e;
    }
    return { overlayRoot, xrSession: opts.xrSession ?? null };
  })();
}
