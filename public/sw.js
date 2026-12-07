// Minimal service worker: offline fallback only.
// - Precaches /offline.html and the icons.
// - Page navigations go to the network; if the network fails, /offline.html is shown.
// - Never caches or intercepts: non-GET requests, /admin, /api, /account, /cart, /checkout, /track, or anything
//   carrying cookies-dependent data. Shopper and owner data is never stored by this worker.
const VERSION = "v1";
const CACHE = `offline-${VERSION}`;
const PRECACHE = ["/offline.html", "/icons/icon-192.png", "/icons/icon-512.png"];
const NEVER = /^\/(admin|api|account|cart|checkout|track|wishlist)(\/|$)/;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || NEVER.test(url.pathname)) return;
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).catch(() => caches.match("/offline.html")));
    return;
  }
  if (PRECACHE.includes(url.pathname)) e.respondWith(caches.match(req).then((r) => r || fetch(req)));
});
