// Optional 3D view of the dig session manager (manage.html): Cesium (CDN, loaded on first use) through
// cesium-scene.js createViewer, so Google Photorealistic 3D Tiles when /api/config has a key, else Cesium ion /
// open data. Readings are one PointPrimitiveCollection coloured like the flat map; spots are diamonds with
// labels. The camera starts where the flat map looks and hands its view back on the way out.
import { createViewer, groundHeight } from '../ui/cesium-scene.js';
import { doseColor, rangeForZoom, zoomForRange, toCesiumPitch, fromCesiumPitch } from './manage-core.js';
import { SPOT_COLORS } from './manage-map.js';
import { fmtValue } from '../ui/hud.js';
import { t } from '../i18n/i18n.js';

const CESIUM_BASE = 'https://cdn.jsdelivr.net/npm/cesium@1.148.1/Build/Cesium/';
let cesiumLoad = null;

function loadCesium() {
  return (cesiumLoad ??= new Promise((resolve, reject) => {
    if (globalThis.Cesium) { resolve(globalThis.Cesium); return; }
    globalThis.CESIUM_BASE_URL = CESIUM_BASE;
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = `${CESIUM_BASE}Widgets/widgets.css`;
    document.head.append(css);
    const s = document.createElement('script');
    s.src = `${CESIUM_BASE}Cesium.js`;
    s.onload = () => resolve(globalThis.Cesium);
    s.onerror = () => { cesiumLoad = null; reject(new Error(t('Cesium could not be loaded (offline or CDN blocked)'))); };
    document.head.append(s);
  }));
}

let configLoad = null;
const loadConfig = () => (configLoad ??= fetch('/api/config').then((r) => (r.ok ? r.json() : {}), () => ({})));

const HEIGHT_KEY = 'hotspots.digmap.ground';
const cachedGround = (lat, lon) => {
  try { const v = JSON.parse(localStorage.getItem(HEIGHT_KEY) || '{}')[`${lat.toFixed(3)},${lon.toFixed(3)}`]; return Number.isFinite(v) ? v : null; } catch { return null; }
};
const storeGround = (lat, lon, h) => {
  try {
    const all = JSON.parse(localStorage.getItem(HEIGHT_KEY) || '{}');
    all[`${lat.toFixed(3)},${lon.toFixed(3)}`] = Math.round(h * 10) / 10;
    localStorage.setItem(HEIGHT_KEY, JSON.stringify(all));
  } catch { /* storage off */ }
};

function diamondImage(color) {
  const c = document.createElement('canvas');
  c.width = 24; c.height = 24;
  const g = c.getContext('2d');
  g.translate(12, 12); g.rotate(Math.PI / 4);
  g.fillStyle = color; g.strokeStyle = '#000'; g.lineWidth = 2;
  g.fillRect(-7, -7, 14, 14); g.strokeRect(-7, -7, 14, 14);
  return c;
}

/**
 * open3d(container, {onPick, onStatus}) -> Promise<{show(view), hide() -> view, update(session, selected, domain)}>.
 * view: flat-map view {lat, lon, zoom, bearing, pitch, heightPx}.
 */
export async function open3d(container, { onPick = () => {}, onStatus = () => {} } = {}) {
  onStatus(t('Loading 3D…'));
  const [Cs, cfg] = await Promise.all([loadCesium(), loadConfig()]);
  const noGoogle = new URLSearchParams(location.search).get('google') === '0'; // ?google=0: open data (tests, no tile quota)
  const viewer = await createViewer(container, { googleKey: noGoogle ? null : cfg?.googleMapsApiKey || null, ionToken: cfg?.cesiumIonToken || null });
  viewer.scene.screenSpaceCameraController.enableCollisionDetection = true;
  const points = viewer.scene.primitives.add(new Cs.PointPrimitiveCollection());
  const ds = new Cs.CustomDataSource('dig-spots');
  await viewer.dataSources.add(ds);
  let ground = 0, last = { session: null, selected: null, domain: [0.1, 100] }, center = null;
  let drawn = { ms: null, spots: null, domain: null, ground: null, selected: null };
  const pointById = new Map(), spotById = new Map();
  const status = () => onStatus((viewer.hsInfo?.notes || []).join(' · '));
  viewer.hsInfo.onChange = status;
  status();

  const stylePoint = (p, isSel) => {
    p.pixelSize = isSel ? 14 : 7;
    p.outlineColor = isSel ? Cs.Color.WHITE : Cs.Color.BLACK.withAlpha(0.6);
    p.outlineWidth = isSel ? 3 : 1;
  };
  const styleSpot = (e, isSel) => { e.billboard.width = isSel ? 30 : 22; e.billboard.height = isSel ? 30 : 22; };

  /** Rebuild the readings only when their array, the colour domain or the ground changed; spots when theirs
   * did; a selection change alone restyles the old and the new selected mark. */
  function draw(force = false) {
    const { session, selected, domain } = last;
    const ms = session?.measurements || null, spots = session?.spots || null;
    const dom = `${domain[0]},${domain[1]}`;
    const groundMoved = drawn.ground !== ground;
    if (force || groundMoved || ms !== drawn.ms || dom !== drawn.domain) {
      points.removeAll();
      pointById.clear();
      const h = ground + 0.3;
      for (const m of ms || []) {
        const id = String(m.id);
        const p = points.add({
          id: { type: 'reading', id }, position: Cs.Cartesian3.fromDegrees(m.lon, m.lat, h),
          color: Cs.Color.fromCssColorString(doseColor(m.uSv_h, ...domain)), disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
        stylePoint(p, id === selected);
        pointById.set(id, p);
      }
    } else if (selected !== drawn.selected) {
      const p0 = pointById.get(drawn.selected), p1 = pointById.get(selected);
      if (p0) stylePoint(p0, false);
      if (p1) stylePoint(p1, true);
    }
    if (force || groundMoved || spots !== drawn.spots) {
      ds.entities.removeAll();
      spotById.clear();
      for (const p of spots || []) {
        const id = String(p.id), color = SPOT_COLORS[p.kind] || SPOT_COLORS.pit;
        const text = `${p.label || { source: t('Source'), pit: t('Pit'), note: t('Note') }[p.kind] || t('Spot')}${Number.isFinite(p.uSv_h) ? ` · ${fmtValue(p.uSv_h)} µSv/h` : ''}`;
        const e = ds.entities.add({
          id: `spot:${id}`, position: Cs.Cartesian3.fromDegrees(p.lon, p.lat, ground + 1.5),
          billboard: { image: diamondImage(color), disableDepthTestDistance: Number.POSITIVE_INFINITY },
          label: { text, font: '600 14px system-ui, sans-serif', fillColor: Cs.Color.WHITE, showBackground: true, backgroundColor: Cs.Color.BLACK.withAlpha(0.6),
            pixelOffset: new Cs.Cartesian2(0, -24), disableDepthTestDistance: Number.POSITIVE_INFINITY, scaleByDistance: new Cs.NearFarScalar(30, 1, 600, 0.6) },
        });
        styleSpot(e, id === selected);
        spotById.set(id, e);
      }
    } else if (selected !== drawn.selected) {
      const e0 = spotById.get(drawn.selected), e1 = spotById.get(selected);
      if (e0) styleSpot(e0, false);
      if (e1) styleSpot(e1, true);
    }
    drawn = { ms, spots, domain: dom, ground, selected };
    viewer.scene.requestRender();
  }

  const handler = new Cs.ScreenSpaceEventHandler(viewer.scene.canvas);
  handler.setInputAction((e) => {
    const hit = viewer.scene.pick(e.position);
    const id = hit?.id;
    if (id && typeof id === 'object' && id.type === 'reading') onPick({ type: 'reading', id: id.id });
    else if (id?.id && String(id.id).startsWith('spot:')) onPick({ type: 'spot', id: String(id.id).slice(5) });
    else onPick(null);
  }, Cs.ScreenSpaceEventType.LEFT_CLICK);

  function place(v) {
    const fovy = viewer.camera.frustum.fovy || Math.PI / 3;
    const range = rangeForZoom(v.zoom, v.lat, v.heightPx || container.clientHeight || 800, fovy);
    viewer.camera.lookAt(Cs.Cartesian3.fromDegrees(v.lon, v.lat, ground),
      new Cs.HeadingPitchRange(Cs.Math.toRadians(v.bearing || 0), Cs.Math.toRadians(toCesiumPitch(v.pitch || 0)), range));
    viewer.camera.lookAtTransform(Cs.Matrix4.IDENTITY);
  }

  return {
    viewer,
    async show(v) {
      center = v;
      viewer.useDefaultRenderLoop = true;
      ground = cachedGround(v.lat, v.lon) ?? ground;
      place(v);
      draw(true);
      // Ground under the centre from the 3D tiles / terrain, then re-aim and lift the marks onto it.
      const h = await Promise.race([groundHeight(viewer, v.lat, v.lon).catch(() => null), new Promise((r) => setTimeout(() => r(null), 12000))]);
      if (Number.isFinite(h) && center === v && Math.abs(h - ground) > 1) {
        ground = h;
        storeGround(v.lat, v.lon, h);
        place(v);
        draw();
      }
    },
    /** Stops rendering; the view the 3D camera looked at, for the flat map (null when it looked at the sky). */
    hide() {
      center = null;
      const c = viewer.scene.canvas;
      let target = null;
      try { target = viewer.scene.pickPositionSupported ? viewer.scene.pickPosition(new Cs.Cartesian2(c.clientWidth / 2, c.clientHeight / 2)) : null; } catch { /* no depth yet */ }
      if (!target) target = viewer.camera.pickEllipsoid(new Cs.Cartesian2(c.clientWidth / 2, c.clientHeight / 2));
      viewer.useDefaultRenderLoop = false;
      if (!target) return null;
      const carto = Cs.Cartographic.fromCartesian(target);
      const range = Cs.Cartesian3.distance(viewer.camera.positionWC, target);
      const lat = Cs.Math.toDegrees(carto.latitude), lon = Cs.Math.toDegrees(carto.longitude);
      return { lat, lon, zoom: zoomForRange(range, lat, c.clientHeight || 800, viewer.camera.frustum.fovy || Math.PI / 3),
        bearing: Cs.Math.toDegrees(viewer.camera.heading), pitch: fromCesiumPitch(Cs.Math.toDegrees(viewer.camera.pitch)) };
    },
    update(session, selected, domain) { last = { session, selected: selected == null ? null : String(selected), domain }; draw(); },
    flyTo(lat, lon) {
      const range = Math.min(150, Cs.Cartesian3.distance(viewer.camera.positionWC, Cs.Cartesian3.fromDegrees(lon, lat, ground)));
      viewer.camera.flyToBoundingSphere(new Cs.BoundingSphere(Cs.Cartesian3.fromDegrees(lon, lat, ground), 1),
        { offset: new Cs.HeadingPitchRange(viewer.camera.heading, Math.min(-0.3, viewer.camera.pitch), Math.max(25, range)), duration: 0.8 });
    },
  };
}
