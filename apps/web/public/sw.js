/* global self, caches, URL, fetch, Response */
// Platform Lounge — Minimal Auditable Offline Shell Service Worker (Phase 7B)
// Hard Safety Rules:
// 1. NEVER intercept or cache `/api/*` requests or WebSocket upgrades.
// 2. NEVER cache room invite URLs (`/room/*`, `/pair/*`) or URL #fragments.
// 3. Network-first for HTML navigations (fallback to cached `/` shell when offline).
// 4. Versioned cache key cleans up old caches on activate.

const CACHE_NAME = 'platform-lounge-shell-v7b-1';
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }

  // Never intercept WebSocket upgrades.
  if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Hard rule: NEVER intercept or cache `/api/*`.
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  // Never cache room or companion invite paths (keep secrets/fragments untouched).
  const isInviteRoute = url.pathname.startsWith('/room/') || url.pathname.startsWith('/pair/');

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (!isInviteRoute && response.ok && response.type === 'basic') {
            const copy = response.clone();
            void caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          }
          return response;
        })
        .catch(async () => {
          const cached =
            (await caches.match('/index.html')) || (await caches.match('/'));
          return cached || Response.error();
        })
    );
    return;
  }

  if (isInviteRoute) {
    return;
  }

  // Cache static shell assets (`/assets/*`, `/icons/*`, `/manifest.webmanifest`).
  const isStaticAsset =
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest';

  if (!isStaticAsset) {
    return;
  }

  event.respondWith(
    caches.match(url.pathname).then(async (cached) => {
      if (cached && url.pathname.startsWith('/assets/')) {
        return cached;
      }
      try {
        const response = await fetch(request);
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          void caches.open(CACHE_NAME).then((cache) => cache.put(url.pathname, copy));
        }
        return response;
      } catch {
        return cached || Response.error();
      }
    })
  );
});
