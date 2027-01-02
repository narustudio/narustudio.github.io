/* Naru Studio — service worker (PWA)
 *
 * Strategy
 *   - Navigations / index.html ........ network-first, so new books appear right after each deploy
 *                                        (offline: cached shell if the network fails mid-way, else offline.html)
 *   - Same-origin static assets ....... stale-while-revalidate (icons, covers, manifest)
 *   - Everything else ................. network only (not intercepted)
 *
 * Bump VERSION when the caching logic changes; old naru-pwa-* caches are deleted on activate.
 */
const VERSION = 'naru-pwa-v1';
const SHELL_CACHE = VERSION + '-shell';
const RUNTIME_CACHE = VERSION + '-runtime';
const OFFLINE_URL = './offline.html';
const INDEX_URL = './index.html';

const PRECACHE_URLS = [
  './',
  INDEX_URL,
  OFFLINE_URL,
  './manifest.webmanifest',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/apple-touch-icon.png',
  './assets/naru-logo.png'
];

/* ---------- install: precache the app shell, take over right away ---------- */
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

/* ---------- activate: claim clients, drop every older naru-pwa-* cache ---------- */
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.indexOf('naru-pwa-') === 0 && key !== SHELL_CACHE && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

/* ---------- helpers ---------- */
function isSameOrigin(url) {
  return url.origin === self.location.origin;
}

/* Newest copy from the network, updated into a cache; on failure fall back to the offline page. */
async function networkFirstNavigation(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      cache.put(INDEX_URL, response.clone());
      cache.put('./', response.clone());
    }
    return response;
  } catch (err) {
    const offline = await caches.match(OFFLINE_URL, { ignoreSearch: true });
    if (offline) return offline;
    return new Response('You are offline. Please check your connection and try again.', {
      status: 503,
      statusText: 'Offline',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

/* Serve from cache at once, refresh in the background (cache-first with revalidation). */
async function staleWhileRevalidate(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(request, { ignoreSearch: request.url.indexOf('?') === -1 });
  const network = fetch(request).then(async (response) => {
    if (response && (response.ok || response.type === 'opaque')) {
      await cache.put(request, response.clone());
      trimCache(RUNTIME_CACHE, 160);
    }
    return response;
  }).catch(() => null);

  if (cached) {
    // keep the refresh alive even if nobody uses the result
    network.then(() => {});
    return cached;
  }
  const fresh = await network;
  if (fresh) return fresh;
  return new Response('', { status: 504, statusText: 'Offline' });
}

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length > maxEntries) {
      await Promise.all(keys.slice(0, keys.length - maxEntries).map((key) => cache.delete(key)));
    }
  } catch (e) { /* best effort */ }
}

/* ---------- fetch: route by request type ---------- */
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (!isSameOrigin(url)) return; // Google Fonts, Gumroad, Amazon … untouched

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  // index.html requested directly (e.g. reload of /index.html): same freshness rule
  if (url.pathname === new URL(INDEX_URL, self.location.href).pathname) {
    event.respondWith(fetch(request).then(async (response) => {
      if (response && response.ok) {
        const cache = await caches.open(SHELL_CACHE);
        cache.put(INDEX_URL, response.clone());
      }
      return response;
    }).catch(async () => {
      return (await caches.match(INDEX_URL)) || (await caches.match(OFFLINE_URL)) ||
        new Response('Offline', { status: 503 });
    }));
    return;
  }

  if (url.pathname.indexOf('/assets/') !== -1 || url.pathname.endsWith('manifest.webmanifest') ||
      url.pathname.endsWith('/offline.html')) {
    event.respondWith(staleWhileRevalidate(request));
    return;
  }

  // any other same-origin GET: network-first, cache fallback
  event.respondWith(
    fetch(request).then(async (response) => {
      if (response && response.ok) {
        const cache = await caches.open(RUNTIME_CACHE);
        cache.put(request, response.clone());
      }
      return response;
    }).catch(async () => (await caches.match(request)) || new Response('', { status: 504, statusText: 'Offline' }))
  );
});

/* ---------- optional manual update message (page → SW) ---------- */
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
});
