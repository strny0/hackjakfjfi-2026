// Small 3D minimap (second Cesium viewer): oblique, heading-up, 120 m above the user; tap to enlarge.
import { createViewer, addDataLayers } from './cesium-scene.js';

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
 *  pickMode: expanded top-down view frozen around the user; a tap calls cb({lat, lon}) instead of toggling. */
export async function createMinimap(container, results, mapper, opts = {}) {
  const Cs = globalThis.Cesium;
  const viewer = await createViewer(container, { googleKey: opts.googleKey, ionToken: opts.ionToken, minimal: true });
  viewer.scene.screenSpaceCameraController.enableInputs = false;
  const layers = await addDataLayers(viewer, results, mapper, { hotspots: opts.hotspots || [], lineWidth: 2, labels: false });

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
    setVisible(id, on) { layers.setVisible(id, on); viewer.scene.requestRender(); },
    update(pose, force = false) {
      last = pose;
      // requestRenderMode: render at most ~15 Hz and only when the pose actually changed.
      const now = performance.now();
      const moved = !shown || Math.abs(pose.lat - shown.lat) * 111e3 > 0.05 || Math.abs(pose.lon - shown.lon) * 71e3 > 0.05
        || Math.abs((pose.headingDeg || 0) - (shown.headingDeg || 0)) > 0.5 || pose.groundM !== shown.groundM;
      if (!force && (!moved || now - shownAt < 66)) return;
      shown = pose; shownAt = now;
      const ground = Number.isFinite(pose.groundM) ? pose.groundM : 0;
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
      target.position = Cs.Cartesian3.fromDegrees(hs.lon, hs.lat, (last?.groundM ?? 0) + 1);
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
        position: Cs.Cartesian3.fromDegrees(p.lon, p.lat, (last?.groundM ?? 0) + 0.5),
        point: { pixelSize: 12, color: p.kind === 'landmark' ? Cs.Color.LIME : Cs.Color.CYAN, outlineColor: Cs.Color.BLACK, outlineWidth: 2, disableDepthTestDistance: Number.POSITIVE_INFINITY },
        label: {
          text: p.label || '', font: '600 13px system-ui, sans-serif', fillColor: Cs.Color.WHITE, outlineColor: Cs.Color.BLACK, outlineWidth: 3,
          style: Cs.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new Cs.Cartesian2(0, -16), disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      }));
      viewer.scene.requestRender();
    },
  };

  // Tap (no drag) toggles full-screen; in pick mode it reports the tapped ground point.
  let down = null;
  container.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  container.addEventListener('pointerup', (e) => {
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) {
      if (pick) {
        const r = viewer.canvas.getBoundingClientRect();
        const ll = pickAt(e.clientX - r.left, e.clientY - r.top);
        if (ll) pick.cb(ll);
      } else api.expand(!expanded);
    }
    down = null;
  });
  return api;
}
