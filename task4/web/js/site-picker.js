// What the on-site worker loads (start screen, js/start.js): the NTK site (all pipeline hotspots and layers, no
// server session), the sandbox (AR at the GPS fix without data, js/sandbox.js test markers), the indoor room test,
// or the dig session of a ?session= link. DOM-free (node tests).

export const PRESET_SITE = 'ntk';
export const PRESET_TITLE = 'NTK site';

/** Site of the NTK preset: the manifest's default site (ntk in the deployed results), else ntk, else its first site. */
export function presetSite(manifest) {
  const sites = manifest?.sites || {};
  if (manifest?.default_site && sites[manifest.default_site]) return manifest.default_site;
  if (sites[PRESET_SITE]) return PRESET_SITE;
  return Object.keys(sites)[0] || PRESET_SITE;
}

/** Site a session is shown on: {siteId, note}; its own site when the manifest has it, else the preset site. */
export function sessionSite(site, manifest) {
  const fallback = presetSite(manifest);
  if (site && manifest?.sites?.[site]) return { siteId: site, note: '' };
  return { siteId: fallback, note: site ? `Site "${site}" is not in these results; shown on ${fallback}.` : '' };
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
