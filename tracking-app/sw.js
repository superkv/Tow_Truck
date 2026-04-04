// RoadReady Service Worker — Web Push notifications + network-first pages
const CACHE = 'roadready-v3';
const SHELL = [
  '/driver/',
  '/driver/home',
  '/driver/job',
  '/driver/active',
  '/driver/history',
  '/manifest.json',
];

// ── Install: pre-cache shell (network-fetched, always fresh) ───────────────
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

// ── Activate: delete old caches, claim clients ─────────────────────────────
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    ).then(() => clients.claim())
  );
});

// ── Fetch: network-first for pages, skip for API ───────────────────────────
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // Always go to network for API calls
  if (url.pathname.startsWith('/api/')) return;

  // Network-first for HTML pages: try network, fall back to cache if offline
  event.respondWith(
    fetch(event.request)
      .then(response => {
        // Cache the fresh response for offline use
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE).then(cache => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});

// ── Push: show notification ─────────────────────────────────────────────────
self.addEventListener('push', event => {
  let data = { title: 'RoadReady', body: 'Tap to open the app', url: '/driver/home' };
  try { data = event.data.json(); } catch {}

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body:               data.body,
      icon:               '/icons/icon-192.png',
      badge:              '/icons/icon-192.png',
      requireInteraction: true,
      tag:                'roadready-job',
      data:               { url: data.url },
    })
  );
});

// ── Notification click: open the right page ────────────────────────────────
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = event.notification.data?.url || '/driver/home';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const client of list) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          client.navigate(target);
          return client.focus();
        }
      }
      return clients.openWindow(target);
    })
  );
});
