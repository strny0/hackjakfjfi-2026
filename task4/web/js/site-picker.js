// What the on-site worker loads (start screen, js/start.js): the site a link names (Site management's Open in AR, a
// share link: all its hotspots and layers), the sandbox (AR at the GPS fix without data, js/ar/sandbox.js test markers), the indoor room test,
// or the dig session of a ?session= link. DOM-free (node tests).

import { t } from './i18n/i18n.js';

export const PRESET_SITE = 'ntk';
/** Display names (English keys, t() them) and start-card descriptions of the built-in results' known sites. */
export const SITE_TITLES = { fjfi: 'FJFI statue site', ntk: 'NTK site' };
const SITE_META = {
  fjfi: "Dataset hotspots around the statue near FJFI, the organizer's demo site.",
  ntk: 'Dataset hotspots on the forecourt of the National Technical Library, Dejvice.',
};
/** A PC, not a phone or tablet: the AR modes need a phone's camera, GPS and motion sensors, so on a PC the start
 *  page shows them off (a PC is for site management). ua: navigator.userAgent, touch: navigator.maxTouchPoints,
 *  coarse: the primary pointer is a finger (matchMedia('(pointer: coarse)')). */
export function isDesktop({ ua = '', touch = 0, coarse = false } = {}) {
  if (/Android|iPhone|iPad|iPod|Mobi/i.test(ua)) return false;
  if (/Macintosh/.test(ua) && touch > 1) return false; // iPadOS asks for the desktop site
  return !coarse;
}
/** English title of a site id, or null for sites without one (callers show the id). */
export const siteTitle = (id) => SITE_TITLES[id] || null;
/** English title of the preset (the manifest's default site), else 'Survey site'. */
export const presetTitle = (manifest) => siteTitle(presetSite(manifest)) || 'Survey site';
/** English description of a site's start card. */
export const siteMeta = (id) => SITE_META[id] || "The survey dataset's hotspots and layers.";
/** Display name of a site of these results (translated): its known title, else the manifest site's name, else the
 *  manifest's name for an uploaded site's default site (uploaded: the results are an uploaded site's), else null. */
export function siteName(manifest, id, uploaded = false) {
  if (siteTitle(id)) return t(siteTitle(id));
  const own = manifest?.sites?.[id]?.name;
  if (typeof own === 'string' && own) return t(own);
  if (uploaded && id === presetSite(manifest) && manifest?.name) return String(manifest.name);
  return null;
}

/** Site of the preset: the manifest's default site (ntk in the deployed results), else ntk, else its first site. */
export function presetSite(manifest) {
  const sites = manifest?.sites || {};
  if (manifest?.default_site && sites[manifest.default_site]) return manifest.default_site;
  if (sites[PRESET_SITE]) return PRESET_SITE;
  return Object.keys(sites)[0] || PRESET_SITE;
}

/** Id of the uploaded site these results belong to (/results/sites/<id>/, manage.html's links), else null. Its
 *  manifest names its sites placed / original, so that id stands for the manifest's default site. */
export function uploadedSiteId(resultsHref) {
  const m = /\/results\/sites\/([^/?#]+)\/(?:manifest\.json)?(?:[?#].*)?$/.exec(String(resultsHref ?? ''));
  return m ? decodeURIComponent(m[1]) : null;
}

/** Site a session is shown on: {siteId, note}; its own site when the manifest has it, else the preset site (no note
 *  when the session's site is the uploaded site these results come from). */
export function sessionSite(site, manifest, resultsHref = null) {
  const fallback = presetSite(manifest);
  if (site && manifest?.sites?.[site]) return { siteId: site, note: '' };
  if (site && site === uploadedSiteId(resultsHref)) return { siteId: fallback, note: '' };
  return { siteId: fallback, note: site ? t('Site "{site}" is not in these results; shown on {fallback}.', { site, fallback }) : '' };
}

/** The same results without pipeline layers or hotspots (the sandbox): the grid stays (extent, minimap). */
export function noDataResults(results) {
  return { ...results, manifest: { ...results.manifest, layers: [], hotspots: null }, noData: true };
}

/** URL search without a session link's params (session, edit, role): a ?session= link that is gone. */
export function searchWithoutSession(search) {
  const q = new URLSearchParams(search || '');
  for (const k of ['session', 'edit', 'role']) q.delete(k);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** The AR mode line (start page, open.html): plain words; with ?dev=1 also chooseArMode's technical reason. */
export function arModeText(choice, dev = false) {
  const plain = choice?.mode === 'basic' ? t('Uses the camera view on this device') : t('Uses full AR tracking (WebXR)');
  return dev && choice?.reason ? `${plain} (${choice.reason})` : plain;
}
