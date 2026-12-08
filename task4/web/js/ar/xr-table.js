// Tabletop (room.js tableSite): the two marks are opposite corners of a table and the map (base imagery, 3D buildings)
// is fitted between them; zoom buttons and a two-finger pinch scale it about the table centre.
import * as THREE from 'three';
import { R2D, enuToXrMatrix } from '../core/calib.js';
import { t as tr } from '../i18n/i18n.js';
import { el, haptic, icon } from '../ui/glass.js';
import { clampZoom, gridFrame, tableLayout, tableZoom, zoomStep } from './room.js';
import { addTableBuildings, addTableMap } from './table-map.js';
import { loadOsmBuildings } from './osm-buildings.js';

/**
 * ids: the two corner landmark ids. onChange: the status line needs a redraw. isEnded: the session is over.
 * Returns {faces (id -> view direction at the mark), fitNow(), fit(), place(overlay, groundY), statusLines(), dispose()}.
 */
export function createTable({ cornersEnu, ids, cal, rec, ui, app, view, overlay, mapper, px, ionToken, buildings, note, onChange, isEnded }) {
  const grid = gridFrame(cornersEnu);
  const faces = new Map(), scale = new THREE.Matrix4();
  // base: the fit between the corners; fit: that fit zoomed by zoomK (room.js tableZoom), as drawn.
  let base = null, fit = null, key = '', mapSrc = null, zoomK = 1, bld = null;
  const bldAbort = typeof AbortController === 'function' ? new AbortController() : null;

  const text = () => (fit
    ? tr('Map 1:{n} · {mw} × {mh} m on the table', {
      n: Math.round(1 / (mapper.scale * fit.f)),
      mw: (grid.w * fit.f).toFixed(2), mh: (grid.h * fit.f).toFixed(2) })
    : tr('Mark two opposite corners of the table'));

  // Once both corners are marked (again after a redo), the map scaled into their rectangle.
  function fitNow() {
    const ls = ids.map((id) => cal.landmarks.get(id));
    if (ls.length < 2 || ls.some((l) => !l)) {
      if (fit) onChange();
      base = fit = null; key = '';
      zoomBtns.hidden = true;
      return null;
    }
    const k = ls.map((l) => l.p.join()).join(';');
    if (k === key) return fit;
    const face = ids.map((id) => faces.get(id) || [0, 0])
      .reduce((a, v) => { const L = Math.hypot(v[0], v[1]) || 1; return [a[0] + v[0] / L, a[1] + v[1] / L]; }, [0, 0]);
    key = k;
    base = tableLayout(ls[0].p, ls[1].p, face, grid);
    fit = tableZoom(base, grid, zoomK);
    rec.push({ k: 'event', name: 'table-fit', f: base.f, zoom: zoomK, rect: base.rect, size: base.size, phiDeg: base.phi * R2D });
    zoomBtns.hidden = false;
    ui.toast(text());
    onChange();
    return fit;
  }

  // − / + (√2 steps), back to the fit; the map runs past the table when zoomed in.
  const zoomLabel = el('span', { className: 'table-zoom-k' });
  function setZoom(k, toast = true) {
    zoomK = clampZoom(k);
    if (base) fit = tableZoom(base, grid, zoomK);
    zoomLabel.textContent = `${zoomK < 1 ? zoomK.toFixed(2).replace(/0$/, '') : Number(zoomK.toFixed(1))}×`;
    onChange();
    if (!toast) return;
    rec.push({ k: 'event', name: 'table-zoom', zoom: zoomK, how: 'button' });
    if (fit) ui.toast(text());
  }
  const roundBtn = (label, ico, fn) => {
    const b = el('button', { type: 'button', className: 'round-btn', 'aria-label': label, title: label }, typeof ico === 'string' ? icon(ico) : ico);
    b.addEventListener('click', () => { haptic(8); fn(); });
    return b;
  };
  const bldBtn = roundBtn(tr('3D buildings on / off'), 'buildings', () => {
    if (!bld) return;
    bld.visible = !bld.visible;
    bldBtn.classList.toggle('on', bld.visible);
    rec.push({ k: 'event', name: 'table-buildings-shown', on: bld.visible });
  });
  const zoomBtns = el('div', { className: 'table-zoom', hidden: true },
    roundBtn(tr('Zoom in'), 'plus', () => setZoom(zoomStep(zoomK, 1))),
    roundBtn(tr('Zoom out'), 'minus', () => setZoom(zoomStep(zoomK, -1))),
    roundBtn(tr('Fit to the table'), zoomLabel, () => setZoom(1)),
    bldBtn);
  bldBtn.hidden = true;
  ui.topRight.append(zoomBtns);
  setZoom(1, false);

  // Pinch: two fingers on the camera view (not on a control or a sheet). touch-action none: the browser must not
  // take the two-finger gesture (pointercancel).
  view.style.touchAction = 'none';
  const touches = new Map();
  let pinch0 = null;
  const free = (e) => !e.target.closest?.('button, input, select, textarea, a, .sheet, .glass, [role=dialog]');
  const spread = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  app.addEventListener('pointerdown', (e) => {
    if (!base || !free(e)) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) pinch0 = { d: Math.max(1, spread()), k: zoomK };
  });
  app.addEventListener('pointermove', (e) => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch0 && touches.size === 2) setZoom(pinch0.k * (spread() / pinch0.d), false);
  });
  const lift = (e) => {
    if (!touches.delete(e.pointerId)) return;
    if (pinch0 && touches.size < 2) { pinch0 = null; rec.push({ k: 'event', name: 'table-zoom', zoom: zoomK, how: 'pinch' }); if (fit) ui.toast(text()); }
  };
  app.addEventListener('pointerup', lift);
  app.addEventListener('pointercancel', lift);

  if (overlay) {
    addTableMap(overlay, { grid, origin: mapper.origin, scale: mapper.scale, px })
      .then((src) => { mapSrc = src; onChange(); rec.push({ k: 'event', name: 'table-map', src }); })
      .catch((e) => { console.error(e); note('table-map', `base map: ${e.message || e}`, false); });
    // Cesium OSM Buildings with an ion token, else none (no notice).
    if (buildings) {
      loadOsmBuildings({ ionToken, grid, origin: mapper.origin, scale: mapper.scale, signal: bldAbort?.signal })
        .then((b) => {
          rec.push({ k: 'event', name: 'table-buildings', n: b?.buildings ?? 0, tiles: b?.tiles ?? 0, bytes: b?.bytes ?? 0 });
          if (!b || isEnded()) return;
          bld = addTableBuildings(overlay, b);
          bldBtn.hidden = false;
          bldBtn.classList.add('on');
          onChange();
        })
        .catch((e) => { if (e?.name !== 'AbortError') { console.warn('table buildings', e); rec.push({ k: 'event', name: 'table-buildings', error: String(e?.message || e) }); } });
    }
  }

  return {
    faces, fitNow,
    fit: () => fit,
    /** Overlay matrix for the current fit at the marks' height; false (hidden) until both corners are marked. */
    place(group, groundY) {
      const f = fitNow();
      if (f) group.matrix.fromArray(enuToXrMatrix(f.T, groundY)).multiply(scale.makeScale(f.f, f.f, f.f));
      return !!f;
    },
    statusLines: () => [text(),
      mapSrc === 'cuzk' ? tr('Imagery: ČÚZK orthophoto') : mapSrc === 'osm' ? tr('Imagery: © OpenStreetMap contributors') : null,
      bld ? tr('3D buildings: Cesium OSM Buildings, © OpenStreetMap contributors') : null],
    dispose() { bldAbort?.abort(); },
  };
}
