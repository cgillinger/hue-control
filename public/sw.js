// Service worker: cache the app shell so the PWA opens instantly and works
// offline on the LAN. API calls always go to the network (never cached).
const CACHE = 'hue-shell-v11';
const SHELL = [
  '/', '/index.html',
  '/css/base.css', '/css/glow.css', '/css/fonts.css',
  '/js/app.js', '/js/dom.js', '/js/api.js', '/js/theme.js', '/js/themes.js',
  '/js/views/login.js', '/js/views/effects.js', '/js/views/schedules.js',
  '/js/views/users.js', '/js/views/bridge.js', '/js/views/switches.js', '/js/views/lamps.js',
  '/manifest.webmanifest', '/icons/icon.svg',
];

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
