// Cesium (a ~2 MB classic script, the AR minimap and skyline and the simulator read globalThis.Cesium when their
// modules load) is fetched when a mode is picked, not for the landing page. index.html sets CESIUM_BASE_URL.
let loading = null;

const added = (el) => new Promise((resolve, reject) => { el.onload = resolve; el.onerror = reject; });

/** Resolves once Cesium.js ran and widgets.css applied. A load failure (offline) resolves too, with a warning: the
 *  modules cope without Cesium, as before. The next call tries again. */
export function loadCesium() {
  if (globalThis.Cesium) return Promise.resolve();
  return loading ||= (() => {
    const base = globalThis.CESIUM_BASE_URL;
    // Widgets CSS goes where the static <link> used to be, before app.css, so the app's overrides still win.
    const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `${base}Widgets/widgets.css` });
    const s = Object.assign(document.createElement('script'), { src: `${base}Cesium.js` });
    const done = Promise.all([added(css), added(s)]);
    const app = document.querySelector('link[rel=stylesheet][href$="app.css"]');
    if (app) app.before(css); else document.head.append(css);
    document.head.append(s);
    return done.catch((e) => {
      console.warn(`Cesium did not load (${e?.target?.src || e?.target?.href || e}): the 3D views stay off`);
      css.remove(); s.remove(); loading = null;
    });
  })();
}
