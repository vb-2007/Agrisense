// Minimal service worker: caches the app shell so the UI still opens with
// no/patchy internet — same pattern as Dukaan Manager's sw.js. Requests to
// the local backend (server.mjs, a different origin/port) and any other
// cross-origin request are left alone and go straight to the network,
// since satellite data has to be live or explicitly cached by the app
// itself, not silently served stale by the service worker.
const CACHE = 'agrisense-shell-v1';
const SHELL = ['/', '/index.html', '/manifest.json', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Only handle same-origin GET requests for the app shell — everything
  // else (the backend on :5174, map tiles, ISRO/NRSC WMS, etc.) is left to
  // the network untouched.
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    caches.match(e.request).then((cached) => cached || fetch(e.request).catch(() => caches.match('/index.html')))
  );
});
