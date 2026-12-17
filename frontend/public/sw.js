// Service Worker for Coffee House PWA
//
// Bump this whenever a deploy changes the app.
const CACHE_NAME = 'coffee-house-cache-v11';
const ASSETS_TO_CACHE = [
  '/',
  '/offline.html',
  '/manifest.json',
  '/favicon.ico',
  '/icon-192.png',
  '/icon-512.png'
];

const isLocalhost =
  self.location.hostname === 'localhost' ||
  self.location.hostname === '127.0.0.1' ||
  self.location.hostname.endsWith('.local');

// Never intercept API, media, or Next.js build/HMR chunks
const shouldBypass = (url) =>
  isLocalhost ||
  url.pathname.startsWith('/api/') ||
  url.pathname.startsWith('/media/') ||
  url.pathname.startsWith('/_next/') ||
  url.pathname.startsWith('/__next');

self.addEventListener('install', (event) => {
  if (isLocalhost) {
    self.skipWaiting();
    return;
  }
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.all(
        ASSETS_TO_CACHE.map((asset) =>
          cache.add(asset).catch((err) => {
            console.warn('[sw] precache skipped', asset, err);
          })
        )
      );
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(async (cacheNames) => {
      if (isLocalhost) {
        await Promise.all(cacheNames.map((cache) => caches.delete(cache)));
        if (self.registration) {
          await self.registration.unregister();
        }
        return;
      }
      return Promise.all(
        cacheNames.map((cache) => {
          if (
            (cache.startsWith('artisanal-coffee-cache-') || cache.startsWith('coffee-house-cache-')) &&
            cache !== CACHE_NAME
          ) {
            return caches.delete(cache);
          }
          return undefined;
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Same-origin only, and bypass ignored routes
  if (url.origin !== self.location.origin || shouldBypass(url)) return;

  // Navigations: network first so a deploy is picked up immediately, falling
  // back to the cached shell only when genuinely offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cachedRoot = await caches.match('/');
          if (cachedRoot) return cachedRoot;
          const offlinePage = await caches.match('/offline.html');
          return offlinePage || new Response('Offline', { status: 503 });
        })
    );
    return;
  }

  // Static assets (icons, manifest): cache first, fallback to network
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => {
          // Gracefully handle network fetch failures without throwing uncaught promise rejections
          return new Response('', { status: 408, statusText: 'Request timed out or offline' });
        });
    })
  );
});

// Browser / PWA Push Notification handlers (SRS FR-N3)
self.addEventListener('push', (event) => {
  let payload = { title: 'Coffee House', body: 'You have an order update.', url: '/account?tab=orders' };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    }
  } catch {
    if (event.data) {
      payload.body = event.data.text();
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: payload.url || '/account?tab=orders' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});