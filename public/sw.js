// Service worker: cache the app shell so the PWA opens instantly and works
// offline on the LAN. API calls always go to the network (never cached).
// Filled in by the server (src/version.js), so every change to a file gives a new
// worker and a new cache by itself.
const CACHE = 'hue-shell-__BUILD__';
const SHELL = ['__SHELL__'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api')) return; // network owns the API

  // Network-first: always fresh when the server is reachable (so updates land
  // immediately), with the cache as an offline fallback.
  e.respondWith(
    fetch(e.request)
      .then((resp) => {
        if (resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return resp;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match('/index.html')))
  );
});
