// Start page, Sites column (index.html #my-sites): the sites this device uploaded or joined with a share link, plus
// the built-in one, each with Use in AR (the start page with the site picked), Manage and Share (manage.html). Hidden
// when the device has no site of its own or the server has no /api/sites (static hosting).
import { apiHeaders } from './share/identity.js';
import { resultsUrlFromLocation } from './core/data.js';
import { shapeSites, siteStateText, startSiteRows } from './manage/manage-sites.js';
import { uploadedSiteId } from './core/site-picker.js';
import { el } from './ui/glass.js';
import { t } from './i18n/i18n.js';

const box = document.getElementById('my-sites');
const KIND = { mine: ['st-mine', 'My upload'], shared: ['st-shared', 'Shared with you'] };

async function draw() {
  // The built-in results' manifest: its default placement is the built-in site's ?site= (shapeSites startSite).
  const [api, builtin] = await Promise.all([
    fetch('/api/sites', { cache: 'no-store', headers: apiHeaders() }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch(new URL('../results/manifest.json', location.href)).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  const picked = uploadedSiteId(new URL(resultsUrlFromLocation(location), location.href).href)
    || new URLSearchParams(location.search).get('site');
  const rows = startSiteRows(shapeSites(api, builtin).filter((x) => !x.placement), picked);
  box.hidden = !rows.length;
  if (!rows.length) return;
  box.replaceChildren(
    el('h3', { className: 'ms-h', textContent: t('Your sites') }),
    el('ul', { className: 'ms-list glass' }, rows.map((r) => {
      const [cls, label] = KIND[r.kind] || [];
      const ar = r.current
        ? el('span', { className: 'ms-cur', textContent: t('In use') })
        : r.ready ? el('a', { className: 'btn btn-primary', href: r.ar, textContent: t('Use in AR') })
          : el('span', { className: 'ms-cur', textContent: t(siteStateText(r)) });
      return el('li', { className: `ms-row${r.current ? ' on' : ''}` },
        el('div', { className: 'ms-name' },
          el('strong', { textContent: r.name }),
          cls ? el('span', { className: `ms-badge ${cls}`, textContent: t(label) }) : null),
        el('div', { className: 'ms-acts' }, ar,
          el('a', { className: 'btn', href: r.manage, textContent: t('Manage') }),
          r.ready ? el('a', { className: 'btn', href: r.share, textContent: t('Share') }) : null));
    })));
}

if (box) draw();
