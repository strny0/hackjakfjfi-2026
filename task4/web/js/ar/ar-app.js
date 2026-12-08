// ar.html: AR on the results (?results=, else the server's) at ?site= (or room / the manifest's default), without the
// start screen. ?xrsim=1 starts the desktop stand-in at once; otherwise a Start tap picks WebXR or camera AR.
import { loadResults, resultsUrlFromLocation } from '../core/data.js';
import { noDataResults, presetSite } from '../core/site-picker.js';
import { addExitButton } from '../ui/exit-button.js';
import { el } from '../ui/glass.js';
import { bootAr, detectAr } from './boot.js';
import { roomSite } from './room.js';

const q = new URLSearchParams(location.search);
const fail = (e) => {
  console.error(e);
  if (!document.querySelector('.app')) document.body.append(el('div', { className: 'fatal', textContent: `AR failed: ${e.message || e}` }));
};

try {
  const config = await fetch('/api/config').then((r) => (r.ok ? r.json() : null)).catch(() => null); // absent when served statically
  let results = await loadResults(!q.get('results') && config?.resultsUrl ? config.resultsUrl : resultsUrlFromLocation(location));
  const sites = (results.manifest.sites ||= {});
  if (results.manifest.grid?.corners_wgs84 && !sites.room) sites.room = roomSite(results.manifest, q);
  const siteId = q.get('site') || presetSite(results.manifest);
  if (!sites[siteId]) throw new Error(`unknown site "${siteId}"`);
  if (q.has('sandbox')) results = noDataResults(results);
  const opts = {
    results, siteId, search: location.search,
    googleKey: config?.googleMapsApiKey || null, ionToken: q.get('ion') || config?.cesiumIonToken || null,
  };
  const run = (mode) => bootAr(mode, opts).then(({ overlayRoot, xrSession }) => addExitButton(overlayRoot || document.querySelector('.app'), xrSession));
  const { choice } = await detectAr(q);
  if (choice.mode === 'xrsim') await run('xrsim');
  else {
    const btn = el('button', { type: 'button', className: 'btn btn-primary', textContent: `Start AR (${choice.reason})` });
    Object.assign(btn.style, { position: 'absolute', top: '40%', left: '16px', right: '16px' });
    // bootAr synchronously inside the tap: the WebXR session request needs its user activation.
    btn.addEventListener('click', () => { btn.remove(); run(choice.mode).catch(fail); });
    document.body.append(btn);
  }
} catch (e) { fail(e); }
