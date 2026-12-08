// sim.html: boots the simulator on the results (?results=, else the server's, else ../results/) at ?site= or the
// manifest's default site.
import { loadResults, resultsUrlFromLocation } from '../core/data.js';
import { presetSite } from '../core/site-picker.js';
import { start } from './simulator.js';

const q = new URLSearchParams(location.search);
try {
  const config = await fetch('/api/config').then((r) => (r.ok ? r.json() : null)).catch(() => null); // absent when served statically
  const results = await loadResults(!q.get('results') && config?.resultsUrl ? config.resultsUrl : resultsUrlFromLocation(location));
  const siteId = q.get('site') || presetSite(results.manifest);
  if (!results.manifest.sites?.[siteId]) throw new Error(`unknown site "${siteId}"`);
  await start({
    results, siteId, view: q.get('view'),
    googleKey: config?.googleMapsApiKey || null, ionToken: q.get('ion') || config?.cesiumIonToken || null,
  });
} catch (e) {
  console.error(e);
  if (!document.querySelector('.app')) {
    document.body.append(Object.assign(document.createElement('div'), { className: 'fatal', textContent: `Simulator failed: ${e.message || e}` }));
  }
}
