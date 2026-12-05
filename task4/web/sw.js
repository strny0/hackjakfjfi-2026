// Offline support for the field: a site visited once with signal keeps working without it.
// - app shell (under this scope): network-first, cached copy if the network fails or stalls
// - /results/ (maps, hotspots, manifest): same, in a separate cache
// - pinned CDN libraries (three.js, JSZip): cache-first, the URLs are versioned and immutable
// Never cached: /api, /logs, /realmap, Cesium (the desk map needs online tiles anyway), other origins.
const SHELL = 'hotspots-shell-v2';
const DATA = 'hotspots-data-v1';
const LIBS = 'hotspots-libs-v1';
const KEEP = [SHELL, DATA, LIBS];
const NEVER = ['/api/', '/logs/', '/realmap/'];
const CDN = 'https://cdn.jsdelivr.net';
const CDN_LIBS = ['/npm/three@', '/npm/jszip@'];
const STALL_MS = 4000; // weak signal: serve the cached copy instead of waiting for a stalled request

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => !KEEP.includes(k)).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function put(cacheName, req, res) {
  if (res.ok) {
    const copy = res.clone();
    caches.open(cacheName).then((c) => c.put(req, copy)).catch(() => {});
  }
  return res;
}

function networkFirst(cacheName, req) {
  const net = fetch(req).then((res) => put(cacheName, req, res));
  const cached = caches.open(cacheName).then((c) => c.match(req));
  const stalled = new Promise((resolve) => setTimeout(resolve, STALL_MS))
    .then(() => cached).then((hit) => hit || net);
  return Promise.race([net, stalled])
    .catch(() => cached.then((hit) => hit || Promise.reject(new Error('offline'))));
}

function cacheFirst(cacheName, req) {
  return caches.open(cacheName).then((c) => c.match(req))
    .then((hit) => hit || fetch(req).then((res) => put(cacheName, req, res)));
}

self.addEventListener('fetch', (e) => {
  if (e.request.url.endsWith('/version.json')) return; // "is a newer build deployed?" must ask the network
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === CDN) {
    if (CDN_LIBS.some((p) => url.pathname.startsWith(p))) e.respondWith(cacheFirst(LIBS, req));
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (NEVER.some((p) => url.pathname.startsWith(p))) return;
  if (url.pathname.startsWith('/results/')) { e.respondWith(networkFirst(DATA, req)); return; }
  if (url.pathname.startsWith(new URL('./', self.location).pathname)) e.respondWith(networkFirst(SHELL, req));
});
