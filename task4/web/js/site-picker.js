// What the on-site worker loads (start screen, js/start.js): the default site (all pipeline hotspots and layers, no
// server session), the sandbox (AR at the GPS fix without data, js/ar/sandbox.js test markers), the indoor room test,
// or the dig session of a ?session= link. DOM-free (node tests).

import { t } from './i18n/i18n.js';

export const PRESET_SITE = 'ntk';
/** Display names (English keys, t() them) and start-card descriptions of the built-in results' known sites. */
export const SITE_TITLES = { fjfi: 'FJFI statue site', ntk: 'NTK site' };
const SITE_META = {
  fjfi: "Dataset hotspots around the statue near FJFI, the organizer's demo site.",
  ntk: 'Dataset hotspots on the forecourt of the National Technical Library, Dejvice.',
};
/** English title of a site id, or null for sites without one (callers show the id). */
export const siteTitle = (id) => SITE_TITLES[id] || null;
/** English title of the preset (the manifest's default site), else 'Survey site'. */
export const presetTitle = (manifest) => siteTitle(presetSite(manifest)) || 'Survey site';
/** English description of the preset card. */
export const presetMeta = (manifest) => SITE_META[presetSite(manifest)] || "The survey dataset's hotspots and layers.";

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
