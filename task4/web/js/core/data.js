// Results loading. Node-safe: JSZip is dynamically imported (or injected), no DOM needed.

export function resultsUrlFromLocation(loc) {
  const p = new URLSearchParams(loc.search || '').get('results');
  return p || '../results/';
}

export function makeResults(manifest, manifestUrl, { urlFn, jsonFn, fetchFn } = {}) {
  const base = new URL(manifestUrl, globalThis.location?.href);
  const doFetch = fetchFn || ((...a) => globalThis.fetch(...a));
  const url = urlFn || ((rel) => new URL(rel, base).href);
  const json = jsonFn || (async (rel) => {
    const u = url(rel);
    const r = await doFetch(u);
    if (!r.ok) throw new Error(`fetch ${u}: HTTP ${r.status}`);
    return r.json();
  });
  return { manifest, base, url, json };
}

/** baseUrl: folder URL (trailing slash) or direct manifest.json URL. */
export async function loadResults(baseUrl, { fetchFn } = {}) {
  const doFetch = fetchFn || ((...a) => globalThis.fetch(...a));
  let mUrl = baseUrl;
  if (!/\.json(\?.*)?$/.test(baseUrl)) mUrl = baseUrl.replace(/\/?$/, '/') + 'manifest.json';
  const abs = new URL(mUrl, globalThis.location?.href).href;
  const r = await doFetch(abs);
  if (!r.ok) throw new Error(`cannot load ${abs}: HTTP ${r.status}`);
  return makeResults(await r.json(), abs, { fetchFn: doFetch });
}

const MIME = { png: 'image/png', json: 'application/json', geojson: 'application/geo+json', md: 'text/markdown', tif: 'image/tiff', mp4: 'video/mp4' };

export async function loadResultsZip(file, { JSZip, objectUrl } = {}) {
  if (!JSZip) JSZip = (await import('jszip')).default;
  const mk = objectUrl || ((blob) => URL.createObjectURL(blob));
  const zip = await JSZip.loadAsync(file);
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  const mName = names.find((n) => /(^|\/)manifest\.json$/.test(n));
  if (!mName) throw new Error('zip has no manifest.json');
  const prefix = mName.slice(0, mName.length - 'manifest.json'.length);
  const entries = new Map();
  for (const n of names) if (n.startsWith(prefix)) entries.set(n.slice(prefix.length), zip.files[n]);
  const manifest = JSON.parse(await entries.get('manifest.json').async('string'));
  const norm = (rel) => rel.replace(/^\.\//, '');
  // url() must be synchronous: pre-create object URLs.
  const sync = new Map();
  for (const [rel, ent] of entries) {
    const b = await ent.async('blob');
    sync.set(rel, mk(new Blob([b], { type: MIME[rel.split('.').pop()] || '' }), rel));
  }
  const url = (rel) => {
    const u = sync.get(norm(rel));
    if (!u) throw new Error(`not in zip: ${rel}`);
    return u;
  };
  const json = async (rel) => {
    const ent = entries.get(norm(rel));
    if (!ent) throw new Error(`not in zip: ${rel}`);
    return JSON.parse(await ent.async('string'));
  };
  return makeResults(manifest, 'zip:///results/manifest.json', { urlFn: url, jsonFn: json });
}
