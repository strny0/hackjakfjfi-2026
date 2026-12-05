// Small 3D minimap (second Cesium viewer): oblique, heading-up, 120 m above the user; tap to enlarge,
// in pick mode hold to drop the point.
import { createViewer, addDataLayers, groundHeight } from './cesium-scene.js';
import { HOLD_MS, haptic } from './glass.js';

const ALT_M = 120;          // camera height above the user
const PITCH_DEG = -65;      // oblique top-down
const ALT_EXPANDED_M = 220;

function arrowCanvas(color = '#2b8cff') {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 48;
  const g = cv.getContext('2d');
  g.translate(24, 24);
  g.beginPath(); g.moveTo(0, -20); g.lineTo(14, 16); g.lineTo(0, 8); g.lineTo(-14, 16); g.closePath();
  g.fillStyle = color; g.fill();
  g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke();
  return cv;
}

/** createMinimap(container, results, mapper, {googleKey, ionToken, hotspots}) ->
 *  Promise<{update(pose), setTarget(hotspot|null), expand(bool), setVisible(id, on), viewer,
 *           pickMode(cb|null, {altM}), zoomPick(factor), setPins([{lat, lon, label, kind}])}>
 *  pickMode: expanded top-down view frozen around the user; a long press calls cb({lat, lon}) instead of toggling. */
export async function createMinimap(container, results, mapper, opts = {}) {
  const Cs = globalThis.Cesium;
  const viewer = await createViewer(container, { googleKey: opts.googleKey, ionToken: opts.ionToken, minimal: true });
  viewer.scene.screenSpaceCameraController.enableInputs = false;
  const layers = await addDataLayers(viewer, results, mapper, { hotspots: opts.hotspots || [], lineWidth: 2, labels: false, rasterAlpha: 0.5 });

  const user = viewer.entities.add({
    position: Cs.Cartesian3.fromDegrees(mapper.origin.lon, mapper.origin.lat, 0),
    billboard: { image: arrowCanvas(), width: 28, height: 28, disableDepthTestDistance: Number.POSITIVE_INFINITY },
  });
  const target = viewer.entities.add({
    show: false,
    position: Cs.Cartesian3.fromDegrees(mapper.origin.lon, mapper.origin.lat, 0),
    point: { pixelSize: 16, color: Cs.Color.YELLOW, outlineColor: Cs.Color.BLACK, outlineWidth: 3, disableDepthTestDistance: Number.POSITIVE_INFINITY },
    label: {
      text: '', font: '700 14px system-ui, sans-serif', fillColor: Cs.Color.YELLOW, outlineColor: Cs.Color.BLACK, outlineWidth: 3,
      style: Cs.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new Cs.Cartesian2(0, -18), disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
  });

  let expanded = false;
  let last = null, shown = null, shownAt = 0;
  let pick = null; // {cb, alt, framed}
  let pins = [];
  // Ellipsoid height of the ground under the user, from the 3D tiles or the ion terrain (groundHeight). Callers
  // pass groundM = 0, but Prague's ground is ~250 m above the ellipsoid: a camera at 120 m would sit under the
  // mesh or the terrain and show the inside of the globe (Brave: Google tiles fail -> ion terrain).
  let groundH = 0, groundAt = null, sampling = false;
  const gnd = () => (Number.isFinite(last?.groundM) ? last.groundM : 0) + groundH;
  function sampleGround(lat, lon) {
    if (sampling) return;
    if (groundAt && Math.abs(lat - groundAt.lat) * 111e3 < 30 && Math.abs(lon - groundAt.lon) * 71e3 < 30) return;
    sampling = true;
    groundHeight(viewer, lat, lon).then((h) => {
      if (Number.isFinite(h)) { groundH = h; groundAt = { lat, lon }; placePins(); if (last) api.update(last, true); }
    }, () => {}).finally(() => { sampling = false; });
  }
  // Google tiles failed and the scene switched to open data / ion terrain: sample again.
  if (viewer.hsInfo) viewer.hsInfo.onChange = () => { groundAt = null; groundH = 0; if (last) api.update(last, true); };

  // Pins are usually set before the first ground sample: re-place them whenever the ground height is known or
  // changes, or they sit ~250 m under the mesh and, with the tilted camera and no depth test, are drawn far
  // off their spot (towards the camera).
  let pinH = null;
  function placePins() {
    const h = gnd() + 0.5;
    pinH = h;
    for (const p of pins) {
      const c = Cs.Cartographic.fromCartesian(p.position.getValue(Cs.JulianDate.now()));
      p.position = Cs.Cartesian3.fromRadians(c.longitude, c.latitude, h);
    }
    if (pins.length) viewer.scene.requestRender();
  }

  function pickAt(x, y) {
    const c2 = new Cs.Cartesian2(x, y);
    let cart = null;
    if (viewer.hsInfo?.tileset && viewer.scene.pickPositionSupported) cart = viewer.scene.pickPosition(c2);
    if (!cart && viewer.scene.globe.show) {
      const ray = viewer.camera.getPickRay(c2);
      cart = ray ? viewer.scene.globe.pick(ray, viewer.scene) : null;
    }
    if (!cart) cart = viewer.camera.pickEllipsoid(c2, viewer.scene.globe.ellipsoid);
    if (!cart) return null;
    const c = Cs.Cartographic.fromCartesian(cart);
    return { lat: Cs.Math.toDegrees(c.latitude), lon: Cs.Math.toDegrees(c.longitude) };
  }
  const api = {
    viewer,
    /** Diagnostics for the recorder: data mode, tile counters, context loss, ground height, camera. */
    diag() {
      const i = viewer.hsInfo || {};
      const cam = Cs.Cartographic.fromCartesian(viewer.camera.positionWC);
      return { mode: i.mode, notes: i.notes, ...(i.stats || {}), groundH: Math.round(groundH * 10) / 10, groundSampled: !!groundAt,
        camH: Math.round(cam.height), tilesLoaded: i.tileset ? i.tileset.tilesLoaded : undefined, globe: viewer.scene.globe.show, globeLoaded: viewer.scene.globe.show ? viewer.scene.globe.tilesLoaded : undefined,
        w: viewer.canvas.width, h: viewer.canvas.height, expanded };
    },
    setVisible(id, on) { layers.setVisible(id, on); viewer.scene.requestRender(); },
    update(pose, force = false) {
      last = pose;
      // requestRenderMode: render only on a visible change (the thumbnail is ~1 m/px: 0.25 m / 1 deg is sub-pixel at
      // the centre), at most ~15 Hz expanded and ~8 Hz as a thumbnail. Every render is a second WebGL context
      // competing with the XR frame on the phone GPU.
      const now = performance.now();
      const dh = Math.abs((((pose.headingDeg || 0) - (shown?.headingDeg || 0)) % 360 + 540) % 360 - 180);
      const moved = !shown || Math.abs(pose.lat - shown.lat) * 111e3 > 0.25 || Math.abs(pose.lon - shown.lon) * 71e3 > 0.25
        || dh > 1 || pose.groundM !== shown.groundM;
      if (!force && (!moved || now - shownAt < (expanded ? 66 : 125))) return;
      shown = pose; shownAt = now;
      sampleGround(pose.lat, pose.lon);
      const ground = (Number.isFinite(pose.groundM) ? pose.groundM : 0) + groundH;
      if (pinH === null || Math.abs(ground + 0.5 - pinH) > 0.3) placePins();
      const pos = Cs.Cartesian3.fromDegrees(pose.lon, pose.lat, ground + 1);
      user.position = pos;
      if (pick) {
        // Picking: straight down, heading-up, frozen once framed so the map holds still under the finger.
        if (!pick.framed) {
          viewer.camera.lookAt(pos, new Cs.HeadingPitchRange(Cs.Math.toRadians(pose.headingDeg || 0), Cs.Math.toRadians(-89.9), pick.alt));
          pick.framed = true;
        }
        viewer.scene.requestRender();
        return;
      }
      const alt = expanded ? ALT_EXPANDED_M : ALT_M;
      const pitch = Cs.Math.toRadians(PITCH_DEG);
      viewer.camera.lookAt(pos, new Cs.HeadingPitchRange(Cs.Math.toRadians(pose.headingDeg || 0), pitch, alt / Math.sin(-pitch)));
      if (target.show) {
        const c = Cs.Cartographic.fromCartesian(target.position.getValue(Cs.JulianDate.now()));
        target.position = Cs.Cartesian3.fromDegrees(Cs.Math.toDegrees(c.longitude), Cs.Math.toDegrees(c.latitude), ground + 1);
      }
      viewer.scene.requestRender();
    },
    setTarget(hs) {
      target.show = !!hs;
      if (!hs) { viewer.scene.requestRender(); return; }
      target.position = Cs.Cartesian3.fromDegrees(hs.lon, hs.lat, gnd() + 1);
      target.label.text = `#${hs.id}`;
      viewer.scene.requestRender();
    },
    expand(on) {
      expanded = !!on;
      container.classList.toggle('expanded', expanded);
      if (last) api.update(last, true);
    },
    pickMode(cb, { altM = 60 } = {}) {
      pick = cb ? { cb, alt: altM, framed: false } : null;
      container.classList.toggle('picking', !!pick);
      api.expand(!!pick);
    },
    zoomPick(factor) {
      if (!pick) return;
      pick.alt = Math.max(15, Math.min(400, pick.alt * factor));
      pick.framed = false;
      if (last) api.update(last, true);
    },
    setPins(list) {
      for (const p of pins) viewer.entities.remove(p);
      pins = (list || []).map((p) => viewer.entities.add({
        position: Cs.Cartesian3.fromDegrees(p.lon, p.lat, gnd() + 0.5),
        point: { pixelSize: 12, color: p.kind === 'landmark' ? Cs.Color.LIME : Cs.Color.CYAN, outlineColor: Cs.Color.BLACK, outlineWidth: 2, disableDepthTestDistance: Number.POSITIVE_INFINITY },
        label: {
          text: p.label || '', font: '600 13px system-ui, sans-serif', fillColor: Cs.Color.WHITE, outlineColor: Cs.Color.BLACK, outlineWidth: 3,
          style: Cs.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new Cs.Cartesian2(0, -16), disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      }));
      viewer.scene.requestRender();
    },
  };

  // Tap (no drag) toggles full-screen. In pick mode a long press (HOLD_MS, ring under the finger) reports the
  // ground point, so a stray tap while handling the phone cannot set a landmark; a short tap shows a hint.
  const ring = Object.assign(document.createElement('div'), { className: 'pick-ring', hidden: true });
  const hint = Object.assign(document.createElement('div'), { className: 'pick-hint', textContent: 'Hold to drop the point' });
  container.append(ring, hint);
  let down = null, holdTimer = 0;
  const endHold = () => { clearTimeout(holdTimer); ring.hidden = true; ring.classList.remove('run'); };
  container.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    endHold();
    down = { x: e.clientX, y: e.clientY, id: e.pointerId };
    if (!pick) return;
    const r = container.getBoundingClientRect();
    ring.style.left = `${e.clientX - r.left}px`;
    ring.style.top = `${e.clientY - r.top}px`;
    ring.hidden = false;
    void ring.offsetWidth;
    ring.classList.add('run');
    holdTimer = setTimeout(() => {
      endHold();
      const d = down;
      down = null;
      if (!pick || !d) return;
      const cr = viewer.canvas.getBoundingClientRect();
      const ll = pickAt(d.x - cr.left, d.y - cr.top);
      if (ll) { haptic(20); pick.cb(ll); }
    }, HOLD_MS);
  });
  container.addEventListener('pointermove', (e) => {
    if (down && e.pointerId === down.id && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) { endHold(); down = null; }
  });
  container.addEventListener('pointercancel', () => { endHold(); down = null; });
  container.addEventListener('contextmenu', (e) => e.preventDefault());
  container.addEventListener('pointerup', (e) => {
    endHold();
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) {
      if (pick) { hint.classList.remove('show'); void hint.offsetWidth; hint.classList.add('show'); }
      else api.expand(!expanded);
    }
    down = null;
  });
  return api;
}
