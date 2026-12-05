const STATIC_CACHE = 'commonroom-static-v1';
const FEED_CACHE_PREFIX = 'commonroom-feed-v1:';
const STATIC_ASSETS = [
  '/manifest.webmanifest',
  '/icons/icon-192.svg',
  '/icons/icon-512.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(STATIC_ASSETS)),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'CACHE_FEED_SNAPSHOT' && data.userId && data.workspaceId) {
    const cacheName = `${FEED_CACHE_PREFIX}${data.userId}:${data.workspaceId}`;
    event.waitUntil(
      (async () => {
        // Keep only one recent feed snapshot per user+workspace
        const cache = await caches.open(cacheName);
        const existingKeys = await cache.keys();
        await Promise.all(existingKeys.map((req) => cache.delete(req)));
        const snapshotRequest = new Request(
          `/_offline_snapshot/${encodeURIComponent(data.workspaceId)}`,
        );
        const snapshotResponse = new Response(JSON.stringify(data.payload), {
          headers: { 'Content-Type': 'application/json' },
        });
        await cache.put(snapshotRequest, snapshotResponse);
      })(),
    );
  }

  if (data.type === 'CLEAR_USER_CACHES') {
    event.waitUntil(
      (async () => {
        const names = await caches.keys();
        await Promise.all(
          names
            .filter((n) => n.startsWith(FEED_CACHE_PREFIX))
            .map((n) => caches.delete(n)),
        );
      })(),
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never cache auth responses, DMs, private-room messages, files, or requests with Authorization
  if (
    req.headers.has('authorization') ||
    url.pathname.startsWith('/auth') ||
    url.pathname.startsWith('/rooms') ||
    url.pathname.startsWith('/files') ||
    url.pathname.startsWith('/notifications')
  ) {
    return;
  }

  // Cache-first for static shell assets only
  if (
    url.origin === self.location.origin &&
    (url.pathname.startsWith('/_next/static/') ||
      url.pathname === '/manifest.webmanifest' ||
      url.pathname.startsWith('/icons/'))
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(STATIC_CACHE).then((c) => c.put(req, clone));
          }
          return res;
        });
      }),
    );
  }
});
