// Tracking providers for ar-webxr.js, {kind, start(ctx), onFrame(cb), stop(), startSensors(handlers)}. Each frame
// calls cb({t, pose: {p, q, emulated} | null, hit: {p, q} | null, reset}).
import * as THREE from 'three';
import { R2D, invApplyT, wrap360 } from '../core/calib.js';
import { enuToLl } from '../core/geo.js';
import { isAppleMobile } from '../core/ios-xr.js';
import { DRAG_DEG_PER_PX, WALK_KEYS, stepWalk } from '../core/walker.js';
import { cameraHeadingFromOrientation, floorHit, gauss, makeAr1, simXrPose } from '../core/xr-math.js';
import { startSensors } from './sensors.js';
import { createTouchControls, wantTouchControls } from './touchpad.js';

const vec = (v) => [v.x, v.y, v.z];
const quat = (q) => [q.x, q.y, q.z, q.w];

/** WebXR immersive-ar. The session must already be granted (requested inside the Start click). */
export function createWebXrProvider(session, framePerf) {
  let cb = null, renderer = null, hitSrc = null, ended = false, pendingReset = false;
  let afterRender = null; // skyline.js: camera image readback (valid only inside the XR frame)
  return {
    kind: 'webxr',
    async start({ renderer: r, scene, camera, view, onEnd }) {
      renderer = r;
      renderer.xr.enabled = true;
      // iOS WebXR wrappers draw the XR frames into the page's own canvas, composited over the native camera view:
      // it has to be in the page, full screen, under the HUD. Chrome on Android uses its own XR layer instead.
      if (isAppleMobile() && view && !renderer.domElement.isConnected) {
        Object.assign(renderer.domElement.style, { width: '100%', height: '100%', display: 'block' });
        view.append(renderer.domElement);
      }
      renderer.xr.setReferenceSpaceType('local-floor');
      // iOS WebXR wrappers (XR Browser, Needle App Clip) draw the camera natively behind a transparent web view: the
      // page's own backgrounds must be see-through while the session runs (css/app.css html.xr-session).
      document.documentElement.classList.add('xr-session');
      session.addEventListener('end', () => { ended = true; document.documentElement.classList.remove('xr-session'); renderer.setAnimationLoop(null); onEnd?.(); });
      await renderer.xr.setSession(session);
      // iOS wrappers lay out their camera layer on a resize (seen on iPad: the camera only appeared after resizing
      // the app): nudge them a few times once the session runs. Harmless elsewhere (resize() skips XR sizing).
      if (isAppleMobile()) for (const ms of [0, 250, 1000, 2500]) setTimeout(() => dispatchEvent(new Event('resize')), ms);
      const refSpace = renderer.xr.getReferenceSpace();
      // The UA re-centred the space (tracking recovered elsewhere): the XR frame jumped. iOS WebXR wrappers (XR Browser,
      // the Needle App Clip) give reference spaces without addEventListener: no reset event there.
      try {
        if (typeof refSpace?.addEventListener === 'function') refSpace.addEventListener('reset', () => { pendingReset = true; });
        else if (refSpace && 'onreset' in refSpace) refSpace.onreset = () => { pendingReset = true; };
      } catch (e) { console.warn('reference space reset event unavailable', e); }
      try {
        const viewer = await session.requestReferenceSpace('viewer');
        hitSrc = await session.requestHitTestSource({ space: viewer });
      } catch (e) { console.warn('hit-test unavailable', e); }
      renderer.setAnimationLoop((time, frame) => {
        if (!frame) return;
        framePerf.begin(time);
        const vp = frame.getViewerPose(refSpace);
        const pose = vp ? { p: vec(vp.transform.position), q: quat(vp.transform.orientation), emulated: !!vp.emulatedPosition } : null;
        let hit = null;
        if (hitSrc && vp) {
          let hp = null;
          try { hp = frame.getHitTestResults(hitSrc)[0]?.getPose(refSpace); } catch { /* wrapper without hit results this frame */ }
          if (hp) hit = { p: vec(hp.transform.position), q: quat(hp.transform.orientation) };
        }
        const reset = pendingReset;
        pendingReset = false;
        framePerf.lap('xr');
        cb?.({ t: time, pose, hit, reset });
        framePerf.lap('rest');
        renderer.render(scene, camera);
        framePerf.lap('render');
        afterRender?.(frame, refSpace, renderer, session);
        framePerf.lap('skylineXr');
        framePerf.end();
      });
      return {
        hitTest: !!hitSrc,
        domOverlay: session.domOverlayState?.type ?? null,
        features: session.enabledFeatures ?? null,
      };
    },
    onFrame(f) { cb = f; },
    onAfterRender(f) { afterRender = f; },
    startSensors({ onGps, onCameraHeading, onError, permission }) {
      return startSensors({
        onGps, onError, permission,
        // The view direction of the camera, not the phone's top edge: from the full absolute orientation.
        onOrientation: (o) => { const h = cameraHeadingFromOrientation(o); if (h != null) onCameraHeading(h, o.t, 'compass'); },
      });
    },
    stop() {
      renderer?.setAnimationLoop(null);
      hitSrc?.cancel?.();
      if (!ended) session.end().catch(() => {});
    },
  };
}

/**
 * ?xrsim=1: desktop stand-in for WebXR. A walker (WASD/arrows/QE, touch stick, drag to look) moves through
 * the true site; its XR pose is the true pose under a hidden transform truthT (XR origin at the start,
 * rotated by ?xrsimtheta, default 35°). Floor hits come from the camera ray, GPS has correlated noise
 * (?simgps=sigma_m, default 3) and the compass a bias + noise (?simcompass=bias,sigma, default 5,4).
 * Keys: L toggles a tracking loss, R fires a reference-space reset.
 */
export function createSimProvider({ startEn, params, pins = [], declinationDeg = 0, framePerf }) {
  const thetaDeg = Number(params.get('xrsimtheta') ?? 35);
  const truthT = { theta: (Number.isFinite(thetaDeg) ? thetaDeg : 35) / R2D, te: startEn[0], tn: startEn[1] };
  const gpsSigma = Math.max(0, Number(params.get('simgps') ?? 3) || 0);
  const [cBias, cSigma] = (params.get('simcompass') ?? '5,4').split(',').map(Number);
  const s = { e: startEn[0], n: startEn[1], headingDeg: 0, pitchDeg: -25 };
  const keys = new Set();
  let cb = null, renderer = null, running = false, lost = false, pendingReset = false, touch = null;
  const stops = [];
  const listen = (target, type, fn, o) => { target.addEventListener(type, fn, o); stops.push(() => target.removeEventListener(type, fn, o)); };
  const pose = () => simXrPose(s, truthT);

  return {
    kind: 'xrsim',
    truthT,
    async start({ renderer: r, scene, camera, view, app }) {
      renderer = r;
      renderer.setClearColor(0x26303b, 1);
      view.append(renderer.domElement);
      // XR-frame scenery: floor grid and true positions of the known points (posts).
      const grid = new THREE.GridHelper(400, 400, 0x4a5a6c, 0x34414f);
      scene.add(grid);
      const postMat = new THREE.MeshBasicMaterial({ color: 0xff4fd8 });
      for (const p of pins) {
        const [u, v] = invApplyT(truthT, p.en);
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.2, 12), postMat);
        post.position.set(u, 0.6, -v);
        scene.add(post);
      }
      listen(window, 'keydown', (e) => {
        if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName)) return;
        if (WALK_KEYS.test(e.code)) { keys.add(e.code); e.preventDefault(); }
        if (e.code === 'KeyL' && !e.repeat) lost = !lost;
        if (e.code === 'KeyR' && !e.repeat) pendingReset = true;
      });
      listen(window, 'keyup', (e) => keys.delete(e.code));
      listen(window, 'blur', () => keys.clear());
      if (wantTouchControls(params)) { touch = createTouchControls(app); app.classList.add('touch'); }
      const cv = renderer.domElement;
      cv.style.touchAction = 'none';
      let drag = null;
      listen(cv, 'pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId); });
      listen(cv, 'pointermove', (e) => {
        if (!drag) return;
        s.headingDeg = (s.headingDeg - (e.clientX - drag.x) * DRAG_DEG_PER_PX + 360) % 360;
        s.pitchDeg = Math.max(-89, Math.min(60, s.pitchDeg + (e.clientY - drag.y) * DRAG_DEG_PER_PX));
        drag = { x: e.clientX, y: e.clientY };
      });
      listen(cv, 'pointerup', () => { drag = null; });
      listen(cv, 'pointercancel', () => { drag = null; });

      running = true;
      let last = performance.now();
      renderer.setAnimationLoop((t) => {
        if (!running) return;
        framePerf.begin(t);
        const dt = Math.min(0.1, Math.max(0, t - last) / 1000);
        last = t;
        stepWalk(s, keys, dt, touch?.stick);
        const ps = pose();
        camera.position.set(...ps.p);
        camera.quaternion.set(...ps.q);
        const h = floorHit(ps.p, ps.q, 0);
        const reset = pendingReset;
        pendingReset = false;
        framePerf.lap('xr');
        cb?.({ t, pose: lost ? null : { ...ps, emulated: false }, hit: !lost && h ? { p: h, q: [0, 0, 0, 1] } : null, reset });
        framePerf.lap('rest');
        renderer.render(scene, camera);
        framePerf.lap('render');
        framePerf.end();
      });
      return { hitTest: true, domOverlay: 'sim', truthT };
    },
    onFrame(f) { cb = f; },
    /** Simulated sensors with the real callbacks' contract; GPS in true site ENU -> lat/lon via origin. */
    startSensors({ onGps, onCameraHeading, origin }) {
      const ne = makeAr1(gpsSigma, 20, gauss), nn = makeAr1(gpsSigma, 20, gauss);
      const fix = () => {
        const { lat, lon } = enuToLl(s.e + ne(1), s.n + nn(1), origin);
        onGps({ lat, lon, accuracyM: Math.max(1, gpsSigma * 1.3), t: performance.now() });
      };
      const comp = () => {
        if (lost) return;
        // Magnetic heading: true heading minus the declination calib.js adds back, plus bias and noise.
        const h = s.headingDeg - declinationDeg + (cBias || 0) + (cSigma || 0) * gauss();
        onCameraHeading(wrap360(h), performance.now(), 'sim');
      };
      const a = setInterval(fix, 1000), b = setInterval(comp, 200);
      return () => { clearInterval(a); clearInterval(b); };
    },
    stop() {
      running = false;
      renderer?.setAnimationLoop(null);
      for (const f of stops.splice(0)) f();
    },
  };
}
