// AR permission walkthrough (start.js). Location, motion & orientation and camera are each asked for from
// their own tap, before AR starts: a browser prompt raised during the Start tap ends up under the WebXR
// session (Brave Android asks for motion sensors there and the prompt cannot be answered). Denied steps
// show how to undo the denial on this platform; returning from the settings re-checks.
import { el, haptic, icon } from '../ui/glass.js';
import { t } from '../i18n/i18n.js';

export const XR_REQUIRED = ['local-floor'];
export const XR_OPTIONAL = ['hit-test', 'dom-overlay', 'camera-access']; // camera-access: skyline auto align (skyline.js)

/** Must be called synchronously inside a user gesture (click): immersive sessions need transient activation. */
export function requestArSession(overlayRoot) {
  return navigator.xr.requestSession('immersive-ar', {
    requiredFeatures: XR_REQUIRED, optionalFeatures: XR_OPTIONAL, domOverlay: { root: overlayRoot },
  });
}

const MOTION_OK_KEY = 'hotspots.motionOk'; // Safari cannot query the motion permission: remember a grant

/** {ios, android, brave, standalone, browser} from the user agent. */
export function platform(nav = globalThis.navigator ?? {}, win = globalThis) {
  const ua = nav.userAgent ?? '';
  const ios = /iPad|iPhone|iPod/.test(ua) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
  const brave = !!nav.brave;
  const browser = brave ? 'Brave' : /EdgA?\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /CriOS|Chrome/.test(ua) ? 'Chrome' : ios ? 'Safari' : 'the browser';
  const standalone = !!(win.matchMedia?.('(display-mode: standalone)').matches || nav.standalone);
  return { ios, android: /Android/.test(ua), brave, standalone, browser };
}

export const STEPS = [
  { id: 'location', title: 'Location', why: 'GPS places the hotspots around you.', button: 'Allow location' },
  { id: 'motion', title: 'Motion & orientation', why: 'The compass turns the overlay with the phone.', button: 'Allow motion sensors' },
  { id: 'camera', title: 'Camera', why: 'The AR view draws over the camera picture.', button: 'Allow camera' },
];

/** How to undo a denied permission, for this platform: string[] of steps. */
export function deniedHelp(id, p) {
  const name = t({ location: 'Location', motion: 'Motion sensors', camera: 'Camera' }[id]);
  if (p.ios) {
    const app = p.browser === 'Safari' ? 'Safari' : p.browser;
    if (id === 'motion') {
      return [
        t('iOS remembers "Cancel" until the browser is closed: swipe it away in the app switcher, open this page again and tap Allow.'),
        p.browser === 'Safari' ? t('Still blocked: Settings → Apps → Safari → Advanced → Website Data → remove this site, then reload.') : null,
      ].filter(Boolean);
    }
    if (id === 'location') {
      return [
        p.browser === 'Safari' ? t('Tap aA in the address bar → Website Settings → Location → Allow.') : null,
        t('Settings → Privacy & Security → Location Services: on, and {app} → While Using the App, Precise Location on.', { app: p.browser === 'Safari' ? t('Safari Websites') : app }),
        t('Then reload this page.'),
      ].filter(Boolean);
    }
    return [
      p.browser === 'Safari' ? t('Tap aA in the address bar → Website Settings → Camera → Allow.') : t('Settings → Apps → {app} → Camera: on.', { app }),
      t('Then reload this page.'),
    ];
  }
  const where = p.standalone
    ? t('Installed app: open {browser} → ⋮ → Settings → Site settings → All sites → this site → {name} → Allow.', { browser: p.browser, name })
    : t('Tap the icon left of the address → Permissions (or Site settings) → {name} → Allow.', { name });
  const steps = [where];
  if (p.brave && id === 'motion') steps.push(t('Or: Brave ⋮ → Settings → Site settings → Motion sensors → Allow.'));
  if (p.android && id !== 'motion') {
    steps.push(t(id === 'location' ? 'Android Settings → Apps → {browser} → Permissions → {name} → Allow, "Use precise location" on, and Location itself on.'
      : 'Android Settings → Apps → {browser} → Permissions → {name} → Allow.', { browser: p.browser, name }));
  }
  steps.push(t('Then come back here (it re-checks) or reload.'));
  return steps;
}

async function query(name) {
  try { return (await navigator.permissions.query({ name })).state; } catch { return null; }
}

/** Current state per step: 'granted' | 'denied' | 'prompt' | 'unsupported'. Never prompts. */
export async function permissionStates() {
  const loc = !navigator.geolocation ? 'unsupported' : (await query('geolocation')) ?? 'prompt';
  let motion;
  if (typeof globalThis.DeviceOrientationEvent === 'undefined') motion = 'unsupported';
  else {
    const qs = await Promise.all(['accelerometer', 'gyroscope', 'magnetometer'].map(query));
    if (qs.includes('denied')) motion = 'denied';
    else if (qs.every((q) => q === 'granted')) motion = 'granted';
    else if (typeof DeviceOrientationEvent.requestPermission !== 'function') motion = 'granted'; // no prompt exists
    else motion = sessionOk() ? 'granted' : 'prompt';
  }
  const cam = !navigator.mediaDevices?.getUserMedia ? 'unsupported' : (await query('camera')) ?? 'prompt';
  return { location: loc, motion, camera: cam };
}
function sessionOk() { try { return sessionStorage.getItem(MOTION_OK_KEY) === '1'; } catch { return false; } }
function markMotionOk() { try { sessionStorage.setItem(MOTION_OK_KEY, '1'); } catch { /* private mode */ } }

/** True when nothing is left to ask (granted, or nothing to grant). */
export const allSettled = (st) => STEPS.every((s) => st[s.id] === 'granted' || st[s.id] === 'unsupported');

/** Ask for one permission. Call synchronously from a click (iOS needs the gesture). Resolves to the new state. */
export function askPermission(id) {
  if (id === 'location') {
    return new Promise((resolve) => navigator.geolocation.getCurrentPosition(
      () => resolve('granted'),
      (e) => resolve(e.code === 1 ? 'denied' : 'granted'), // no fix yet is not a refusal
      { enableHighAccuracy: true, maximumAge: 60000, timeout: 20000 },
    ));
  }
  if (id === 'motion') {
    const D = globalThis.DeviceOrientationEvent;
    if (typeof D?.requestPermission !== 'function') return Promise.resolve('granted');
    let p;
    try { p = D.requestPermission(); } catch { return Promise.resolve('prompt'); }
    return p.then((r) => { if (r === 'granted') markMotionOk(); return r === 'granted' ? 'granted' : 'denied'; }, () => 'prompt');
  }
  return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }).then((s) => {
    for (const t of s.getTracks()) t.stop();
    return 'granted';
  }, (e) => (e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'denied' : 'granted'));
}

/** Show the walkthrough over the start screen. onStart() is called from the final tap (a fresh user gesture,
 *  which the WebXR session request needs). states: from permissionStates(). Returns {close()}. */
export function showPermissionGuide({ states, onStart, onCancel = () => {} }) {
  const p = platform();
  const st = Object.fromEntries(STEPS.map((s) => [s.id, states?.[s.id] ?? 'prompt']));
  const rows = new Map();
  const startBtn = el('button', { type: 'button', className: 'btn btn-primary' });
  const cancel = el('button', { type: 'button', className: 'btn btn-quiet', textContent: t('Cancel') });
  const list = el('ol', { className: 'perm-steps' });
  const box = el('div', { className: 'perm-guide glass', role: 'dialog', 'aria-label': t('Permissions for AR') },
    el('h2', { textContent: t('Before AR starts') }),
    el('p', { className: 'muted', textContent: t('Allow each one here. Answer every browser prompt: once AR starts, a new prompt can end up hidden behind the camera view.') }),
    list,
    p.ios ? el('p', { className: 'muted', textContent: t('iPhone / iPad: AR uses the camera with GPS and the compass (no WebXR on iOS). Hold the phone upright.') }) : null,
    el('div', { className: 'btn-row' }, cancel, startBtn));
  const back = el('div', { className: 'perm-backdrop' }, box);

  function render() {
    for (const s of STEPS) {
      const state = st[s.id];
      let row = rows.get(s.id);
      if (!row) {
        row = { li: el('li'), btn: el('button', { type: 'button', className: 'btn', textContent: t(s.button) }) };
        row.btn.addEventListener('click', () => {
          haptic(8);
          row.btn.disabled = true;
          row.btn.textContent = t('Waiting for your answer…');
          askPermission(s.id).then((r) => { st[s.id] = r; row.btn.disabled = false; render(); });
        });
        rows.set(s.id, row);
        list.append(row.li);
      }
      const mark = state === 'granted' ? '✓' : state === 'denied' ? '✕' : state === 'unsupported' ? '–' : String(STEPS.indexOf(s) + 1);
      const status = t(state === 'granted' ? 'Allowed' : state === 'denied' ? 'Blocked' : state === 'unsupported' ? 'Not available on this device' : s.why);
      row.btn.textContent = t(state === 'denied' ? 'Try again' : s.button);
      row.li.className = `perm-step ${state}`;
      row.li.replaceChildren(
        el('span', { className: 'perm-mark', textContent: mark }),
        el('div', { className: 'perm-body' },
          el('strong', { textContent: t(s.title) }),
          el('div', { className: 'muted', textContent: status }),
          state === 'denied' ? el('ul', { className: 'perm-help' }, ...deniedHelp(s.id, p).map((t) => el('li', { textContent: t }))) : null,
          state === 'prompt' || state === 'denied' ? row.btn : null));
    }
    const ready = allSettled(st);
    const next = STEPS.find((s) => st[s.id] === 'prompt');
    startBtn.replaceChildren(icon('next'), document.createTextNode(t(ready ? 'Start AR' : 'Start AR anyway')));
    startBtn.classList.toggle('btn-primary', ready);
    if (next) rows.get(next.id).btn.classList.add('btn-primary');
    for (const s of STEPS) if (s !== next) rows.get(s.id)?.btn.classList.remove('btn-primary');
  }

  // Back from the settings app: re-check. 'prompt' is also what an unqueryable permission reports (Safari
  // motion, Firefox camera), so it keeps a known grant; a denial becomes askable again.
  const recheck = () => {
    if (document.hidden) return;
    permissionStates().then((now) => {
      for (const s of STEPS) {
        if (now[s.id] !== 'prompt') st[s.id] = now[s.id];
        else if (st[s.id] === 'denied') st[s.id] = 'prompt';
      }
      render();
    });
  };
  document.addEventListener('visibilitychange', recheck);
  const close = () => { document.removeEventListener('visibilitychange', recheck); back.remove(); };
  startBtn.addEventListener('click', () => { close(); onStart(); });
  cancel.addEventListener('click', () => { close(); onCancel(); });
  render();
  document.body.append(back);
  (STEPS.map((s) => rows.get(s.id)).find((r, i) => st[STEPS[i].id] === 'prompt')?.btn ?? startBtn).focus();
  return { close };
}
