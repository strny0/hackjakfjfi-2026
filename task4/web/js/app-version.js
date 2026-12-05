// Which build is running, and is a newer one deployed? deploy.sh stamps the commit into index.html
// (<meta name="hotspots-build">) and writes version.json; the service worker never caches version.json.
// Locally (no deploy) both are absent: no version line, no checks.

const VERSION_URL = new URL('../version.json', import.meta.url);

/** The build this page was loaded from: {commit, date} or null (dev / not deployed). */
export function loadedBuild(doc = globalThis.document) {
  const commit = doc?.querySelector('meta[name="hotspots-build"]')?.content;
  if (!commit || commit === 'dev') return null;
  return { commit, date: doc.querySelector('meta[name="hotspots-build-date"]')?.content || null };
}

/** The build currently deployed on the server (null when offline or not deployed). */
export async function deployedBuild() {
  try {
    const r = await fetch(VERSION_URL, { cache: 'no-store' });
    if (!r.ok) return null;
    const v = await r.json();
    return typeof v?.commit === 'string' ? v : null;
  } catch { return null; }
}

/** "73c478d · 5 Dec 11:20" (local time). */
export function fmtBuild(b) {
  if (!b) return '';
  const d = b.date ? new Date(b.date) : null;
  const when = d && !Number.isNaN(+d)
    ? `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'short' })} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    : '';
  return [b.commit, when].filter(Boolean).join(' · ');
}

/** Calls onNewer(deployed, loaded) once per newer build: now, every minute, when the page becomes visible
 *  and when the network comes back. Returns stop(). */
export function watchBuild(onNewer, { everyMs = 60000 } = {}) {
  const loaded = loadedBuild();
  if (!loaded) return () => {};
  let told = null;
  const check = async () => {
    const d = await deployedBuild();
    if (d && d.commit !== loaded.commit && d.commit !== told) { told = d.commit; onNewer(d, loaded); }
  };
  const vis = () => { if (document.visibilityState === 'visible') check(); };
  const t = setInterval(check, everyMs);
  document.addEventListener('visibilitychange', vis);
  addEventListener('online', check);
  check();
  return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); removeEventListener('online', check); };
}
