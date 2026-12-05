// Browser sensors for camera AR: GPS (watchPosition) + compass/device orientation (iOS and Android).
// Error codes passed to onError(code, message): insecure-context, no-geolocation, permission-denied,
// position-unavailable, orientation-permission, needs-gesture, no-compass.

const NO_COMPASS_AFTER_MS = 3000;
// Android: Chromium only fires deviceorientation when an angle changes by more than ~0.1 deg, so a silent
// relative stream means the phone is not turning and its last alpha is still valid. After this long without
// a relative sample the stream counts as dead (bounded like fusion's disturbed re-seed, 30 s).
const REL_MAX_AGE_MS = 30000;
const REL_MOVED_DEG = 0.5; // trust the relative alpha only once it has moved (no-gyro devices may report a constant)

export const isIos = () => typeof DeviceOrientationEvent !== 'undefined'
  && typeof DeviceOrientationEvent.requestPermission === 'function';

/** Current screen rotation in degrees (0, 90, 180, 270). */
export function screenAngle() {
  const a = globalThis.screen?.orientation?.angle ?? globalThis.orientation ?? 0;
  return ((Number(a) || 0) % 360 + 360) % 360;
}

// Chromium now also has DeviceOrientationEvent.requestPermission (so isIos() is true there too); Brave answers
// 'denied' because it blocks motion sensors on purpose (anti-fingerprinting).
function deniedMessage() {
  if (globalThis.navigator?.brave) return 'Brave blocks motion sensors — open this page in Chrome, or drag in Align to set the heading';
  if (/iPhone|iPad|Macintosh/.test(globalThis.navigator?.userAgent ?? '') && !/Chrome|CriOS|Android/.test(navigator.userAgent)) {
    return 'Motion & orientation access denied — allow it in Safari settings and reload';
  }
  return 'Motion sensors blocked — allow "Motion sensors" in the site settings (lock icon) and reload';
}

let permissionPromise = null;
/** iOS 13+: must be called synchronously inside a user-gesture handler (click/touchend).
 *  Returns Promise<'granted'|'denied'|'not-required'>; repeated calls reuse a granted result. */
export function requestOrientationPermission() {
  if (!isIos()) return Promise.resolve('not-required');
  if (permissionPromise) return permissionPromise;
  const p = DeviceOrientationEvent.requestPermission().catch((e) => {
    // Called without a gesture: Safari rejects (NotAllowedError) -> allow a retry from a button.
    permissionPromise = null;
    throw e;
  });
  permissionPromise = p.then((r) => { if (r !== 'granted') permissionPromise = null; return r; });
  return permissionPromise;
}

/**
 * startSensors({onGps({lat, lon, accuracyM, t}), onHeading(deg, t, refYawDeg), onOrientation({alpha, beta,
 * gamma, screenAngle, absolute, t}), onError(code, message), permission?: Promise from a gesture}) -> stop()
 * Headings are device-frame compass headings (0 = north, clockwise), i.e. "360 - absolute alpha";
 * refYawDeg is the same quantity from the gyro-stable relative alpha (arbitrary zero): iOS always; Android
 * (Chrome: separate absolute and relative events) only when onRelativeOrientation is given, which then gets
 * the relative event's {alpha, beta, gamma, screenAngle, absolute: false, t}. onOrientation keeps getting the
 * absolute event either way (WebXR derives its compass heading from it).
 * The view direction (screen-orientation aware) is computed from the orientation quaternion (fusion.js).
 */
export function startSensors({ onGps = () => {}, onHeading = () => {}, onOrientation = () => {}, onRelativeOrientation = null, onError = () => {}, permission = null } = {}) {
  const stops = [];
  // A permission request made earlier inside the Start click (start.js) is reused here.
  if (permission && !permissionPromise) {
    permissionPromise = Promise.resolve(permission).then((r) => { if (r !== 'granted') permissionPromise = null; return r; },
      (e) => { permissionPromise = null; throw e; });
  }
  const secure = globalThis.isSecureContext !== false;
  if (!secure) onError('insecure-context', 'Not a secure context (open the https:// URL): GPS, compass and camera are blocked');

  // --- GPS ---
  if (!navigator.geolocation) onError('no-geolocation', 'No GPS (geolocation API unavailable)');
  else if (secure) {
    const id = navigator.geolocation.watchPosition(
      (p) => onGps({ lat: p.coords.latitude, lon: p.coords.longitude, accuracyM: p.coords.accuracy, t: performance.now(), fixTime: p.timestamp }),
      (e) => {
        if (e.code === 1) onError('permission-denied', 'Location permission denied — allow location for this site');
        else onError('position-unavailable', `GPS: ${e.message || 'position unavailable'}`);
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
    );
    stops.push(() => navigator.geolocation.clearWatch(id));
  }

  // --- Orientation / compass ---
  let gotHeading = false, rel = null;
  const ios = isIos();
  const handler = (absoluteEvent) => (ev) => {
    if (ev.alpha == null && ev.webkitCompassHeading == null) return;
    const t = performance.now();
    const sa = screenAngle();
    const absolute = absoluteEvent || ev.absolute === true;
    onOrientation({ alpha: ev.alpha ?? 0, beta: ev.beta ?? 0, gamma: ev.gamma ?? 0, screenAngle: sa, absolute, t });
    if (Number.isFinite(ev.webkitCompassHeading) && ev.webkitCompassAccuracy !== -1) {
      gotHeading = true;
      onHeading(ev.webkitCompassHeading, t, Number.isFinite(ev.alpha) ? (360 - ev.alpha) % 360 : undefined);
    } else if (absolute && Number.isFinite(ev.alpha)) {
      gotHeading = true;
      const ref = rel?.moved && t - rel.t < REL_MAX_AGE_MS ? (360 - rel.alpha) % 360 : undefined;
      onHeading((360 - ev.alpha) % 360, t, ref);
    }
  };
  // Chrome Android fires a separate relative (gyro + accelerometer, no magnetometer) deviceorientation.
  const relHandler = (ev) => {
    if (ev.absolute === true || !Number.isFinite(ev.alpha)) return;
    const t = performance.now();
    const a0 = rel ? rel.a0 : ev.alpha;
    const moved = !!rel?.moved || Math.abs(((ev.alpha - a0 + 540) % 360) - 180) > REL_MOVED_DEG;
    rel = { alpha: ev.alpha, t, a0, moved };
    onRelativeOrientation({ alpha: ev.alpha, beta: ev.beta ?? 0, gamma: ev.gamma ?? 0, screenAngle: screenAngle(), absolute: false, t });
  };
  const listen = (type, fn) => { window.addEventListener(type, fn); stops.push(() => window.removeEventListener(type, fn)); };

  let attached = false;
  const attach = () => {
    if (attached) return;
    attached = true;
    if ('ondeviceorientationabsolute' in window) {
      listen('deviceorientationabsolute', handler(true));
      if (onRelativeOrientation) listen('deviceorientation', relHandler);
    } else listen('deviceorientation', handler(false)); // iOS (webkitCompassHeading) / Firefox (absolute flag)
    const timer = setTimeout(() => {
      if (!gotHeading) onError('no-compass', 'No compass on this device — drag in Align to set the heading');
    }, NO_COMPASS_AFTER_MS);
    stops.push(() => clearTimeout(timer));
  };

  const enable = () => requestOrientationPermission().then((r) => {
    if (r !== 'denied') { attach(); return true; }
    onError('orientation-permission', deniedMessage());
    return false;
  }).catch(() => { onError('needs-gesture', 'Tap "Enable compass" to allow motion & orientation'); return false; });

  if (ios) enable();
  else if (typeof DeviceOrientationEvent === 'undefined') onError('no-compass', 'No orientation sensors — drag in Align to set the heading');
  else attach();

  const stop = () => { for (const s of stops.splice(0)) s(); };
  /** iOS retry: call synchronously from a click handler. Resolves true once listening. */
  stop.enableCompass = enable;
  stop.needsGesture = () => ios && !attached;
  return stop;
}
