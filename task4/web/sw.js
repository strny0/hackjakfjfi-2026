// App-shell cache, network-first. Never caches data (/api, /results, /logs, /realmap) or cross-origin.
const CACHE = 'hotspots-shell-v1';
const NEVER = ['/api/', '/results/', '/logs/', '/realmap/'];

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (NEVER.some((p) => url.pathname.startsWith(p))) return;
  if (!url.pathname.startsWith(new URL('./', self.location).pathname)) return; // shell lives under the sw scope
  e.respondWith(fetch(req).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy));
    }
    return res;
  }).catch(() => caches.match(req).then((hit) => hit || Promise.reject(new Error('offline')))));
});
