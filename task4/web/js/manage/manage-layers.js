// manage.html map side: the shown site's results, legend, layers panel and the 2D / 3D switch.
import { el } from '../ui/glass.js';
import { fmtValue } from '../ui/hud.js';
import { rampCss } from '../core/overlay-math.js';
import { KIND_TEXT } from '../share/session.js';
import { SPOT_KINDS } from '../share/session-edit.js';
import { t } from '../i18n/i18n.js';
import { BASEMAPS } from './manage-map.js';
import { decadeTicks } from './manage-core.js';
import { app, $, prefs, savePrefs, toast, diamond, legend, globeEl, note3d, frameOf, placementOf } from './manage-app.js';
import { pick, setMode, renderModebar } from './manage-session.js';
import { offer } from './manage-list.js';

/** Show results a on the map, drawn where placement siteId (a session's site; null: the default) puts them. */
export function showSite(a, siteId) {
  const f = frameOf(a?.m, placementOf(a, siteId));
  if (a === app.analysis && f === app.frame) return;
  app.analysis = a; app.frame = f;
  app.flat.setAnalysis(a ? { corners: a.m.grid?.corners_wgs84, doseUrl: a.doseUrl, isoUrl: a.isoUrl, isoData: a.isoData, hotspots: a.hotspots } : null);
  if (!$('layers').hidden) renderLayers();
}

/** Centre the map on a site: its data area where the site places it, else its centre. */
export function fitSite(site, a) {
  const cs = a?.m.grid?.corners_wgs84;
  if (cs?.length) {
    app.flat.fitBounds({ west: Math.min(...cs.map((c) => c[0])), east: Math.max(...cs.map((c) => c[0])), south: Math.min(...cs.map((c) => c[1])), north: Math.max(...cs.map((c) => c[1])) }, { duration: 0 });
  } else if (site.center) app.flat.map?.jumpTo?.({ center: [site.center.lon, site.center.lat], zoom: 17 });
  else return;
  // 3D on: aim it where the map now looks, as switching to 3D does (Google tile failures switch the 3D view to open data)
  if (app.is3d && app.g3d) app.g3d.show(app.rawMap.getView()).catch(() => {});
}

/** A session as the 3D view draws it: spots and readings where the site shows them (cached per array + frame). */
const viewArr = new WeakMap();
export function viewSession(s) {
  if (!s || app.frame.identity) return s;
  const map = (arr) => {
    if (!Array.isArray(arr)) return arr;
    const hit = viewArr.get(arr);
    if (hit && hit.f === app.frame) return hit.out;
    const out = arr.map((o) => { const v = app.frame.toView(o.lat, o.lon); return { ...o, lat: v.lat, lon: v.lon }; });
    viewArr.set(arr, { f: app.frame, out });
    return out;
  };
  return { ...s, spots: map(s.spots), measurements: map(s.measurements) };
}

// legend + layers
// The legend folds to its title (tap it); on a phone it starts folded so it doesn't cover the map.
let legendOpen = !globalThis.matchMedia?.('(max-width: 700px)').matches;
export function renderLegend() {
  const ticks = decadeTicks(...app.domain);
  legend.classList.toggle('folded', !legendOpen);
  const head = el('button', { type: 'button', className: 'lg-title', 'aria-expanded': String(legendOpen), title: t('Show or hide the legend') },
    `${t('Dose rate')} `, el('small', { textContent: 'µSv/h' }), el('span', { className: 'lg-fold', 'aria-hidden': 'true', textContent: '▾' }));
  head.addEventListener('click', (e) => {
    e.stopPropagation();
    legendOpen = !legendOpen;
    legend.classList.toggle('folded', !legendOpen);
    head.setAttribute('aria-expanded', String(legendOpen));
  });
  legend.replaceChildren(
    head,
    el('div', { className: 'lg-bar', style: `background:${rampCss('to right')}` }),
    el('div', { className: 'lg-ticks' }, ...ticks.map((v, i) => el('span', { style: `left:${(i / (ticks.length - 1)) * 100}%`, textContent: fmtValue(v) }))),
    el('div', { className: 'lg-kinds' }, ...SPOT_KINDS.map((k) => el('span', {}, diamond(k), t(KIND_TEXT[k])))));
}

export function applyOverlays() {
  app.flat.setOverlays(prefs.overlays);
}

export function renderLayers() {
  const box = $('layers');
  const radio = (id) => el('label', { className: 'opt' }, el('input', { type: 'radio', name: 'basemap', checked: prefs.basemap === id,
    onchange: () => { prefs.basemap = id; prefs.chosen.basemap = true; savePrefs(); app.flat.setBasemap(id); } }), el('span', { textContent: t(BASEMAPS[id].name) }));
  const check = (key, text, enabled = true, sub = '') => el('label', { className: `opt${enabled ? '' : ' off'}`, title: enabled ? '' : t('Not available on this server') },
    el('input', { type: 'checkbox', checked: prefs.overlays[key] && enabled, disabled: !enabled,
      onchange: (e) => { prefs.overlays[key] = e.target.checked; prefs.chosen[key] = true; savePrefs(); applyOverlays(); } }),
    el('span', { textContent: text }), sub ? el('small', { textContent: sub }) : null);
  box.replaceChildren(
    el('h3', { textContent: t('Base map') }), ...Object.keys(BASEMAPS).map(radio),
    el('h3', { textContent: t('Overlays') }),
    check('dose', t('Analysis dose map'), !!app.analysis?.hasDose),
    check('iso', t('Isolines 1 / 10 / 100 µSv/h'), !!app.analysis?.hasIso),
    check('hotspots', t('Pipeline hotspots'), !!app.analysis?.hotspots.length),
    check('landmarks', t('Site landmarks')),
    ...(app.analysis ? [] : [el('p', { className: 'muted small', textContent: t('No analysis results (results/) on this server.') })]));
}

// 2D / 3D
let g3dLoad = null;
export async function set3d(on) {
  if (on === app.is3d) return;
  for (const i of document.querySelectorAll('input[name="view"]')) i.checked = (i.value === '3d') === on;
  if (on) {
    app.is3d = true;
    if (app.cur) setMode('select');
    renderModebar();
    globeEl.hidden = false;
    note3d.hidden = false;
    try {
      app.g3d ??= await (g3dLoad ??= import('./manage-3d.js').then((mod) => mod.open3d(globeEl, {
        onPick: (ref) => pick(ref),
        onStatus: (t) => { note3d.textContent = t; note3d.hidden = !t || !app.is3d; },
      })));
    } catch (e) {
      g3dLoad = null;
      toast(t('3D view failed: {msg}', { msg: e.message }), { err: true, ms: 8000 });
      return set3d(false);
    }
    if (!app.is3d) return;
    app.g3d.update(viewSession(app.cur?.s ?? null), app.cur?.selected ?? null, app.domain);
    app.g3d.show(app.rawMap.getView()).catch(() => {}); // where the map looks (real world), not the survey-data frame
    offer.hidden = true;
  } else {
    app.is3d = false;
    const v = app.g3d?.hide();
    if (v && Number.isFinite(v.zoom)) app.rawMap.setView({ ...v, zoom: Math.min(22, Math.max(3, v.zoom)) });
    globeEl.hidden = true;
    note3d.hidden = true;
    app.flat.resize();
    renderModebar();
  }
}
