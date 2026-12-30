/* global self, caches, URL, fetch, Response */
// Platform Lounge — Minimal Auditable Offline Shell Service Worker (Phase 7B)
// Hard Safety Rules:
// 1. NEVER intercept or cache `/api/*` requests or WebSocket upgrades.
// 2. NEVER cache room invite URLs (`/room/*`, `/pair/*`) or URL #fragments.
// 3. Network-first for HTML navigations (fallback to cached `/` shell when offline).
// 4. Versioned cache key cleans up old caches on activate.

const CACHE_NAME = 'platform-lounge-shell-__BUILD__';
// The build fills this with every hashed bundle, so lazy views also open offline.
const BUILD_ASSETS = [/* __ASSETS__ */];
const PRECACHE_URLS = [
  ...BUILD_ASSETS,
  '/',
  '/theme.js',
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
            void caches.open(CACHE_NAME).then((cache) => cache.put('/', copy));
          }
          return response;
        })
        .catch(async () => {
          // '/' only: a redirected '/index.html' response cannot answer a navigation.
          const cached = await caches.match('/');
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
    url.pathname === '/theme.js' ||
    url.pathname === '/manifest.webmanifest';

  if (!isStaticAsset) {
    return;
  }

  event.respondWith(
    caches.match(url.pathname, { ignoreVary: true }).then(async (cached) => {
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
