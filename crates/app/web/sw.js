// sudo-touch service worker: offline app shell, blind push wakes, and app-icon badge numbers.
//
// The direct device-auth plane (iroh QUIC) never goes through here — it lives in
// the page's wasm. Only the static shell is cached; every /api/* request to the
// Cloudflare Worker (E2EE history, blind push wakes) always goes to the network.

const CACHE = 'sudoloco-v0.2.2';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.ico',
  './favicon-32x32.png',
  './icon-192x192.png',
  './icon-512x512.png',
  './icon-512x512-maskable.png',
  './apple-touch-icon.png',
  './jsQR.js',
  './bridge.js',
  './app.js',
  './app_bg.wasm',
];

let badgeCount = 0;

async function applyAppBadge(count) {
  badgeCount = Math.max(0, Number(count) || 0);
  try {
    if (badgeCount > 0 && typeof self.navigator?.setAppBadge === 'function') {
      await self.navigator.setAppBadge(badgeCount);
    } else if (badgeCount === 0 && typeof self.navigator?.clearAppBadge === 'function') {
      await self.navigator.clearAppBadge();
    }
  } catch {
    // Unsupported browsers simply ignore the Badging API.
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(SHELL.map((url) => cache.add(new Request(url, { cache: 'reload' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('sudoloco-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(event.request, { ignoreSearch: event.request.mode === 'navigate' });
    if (cached) return cached;
    return fetch(event.request);
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data && data.type === 'badge') {
    event.waitUntil(applyAppBadge(data.count));
  }
});

// A blind push wake (no secret in the payload) focuses an open client OR
// increments the home-screen app icon badge and displays a neutral wake banner.
self.addEventListener('push', (event) => {
  let wake = {};
  try { wake = event.data ? event.data.json() : {}; } catch { /* blind by design */ }
  if (wake.type !== 'wake') return;
  event.waitUntil((async () => {
    await applyAppBadge(badgeCount + 1);
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      client.postMessage(wake);
    }
    return self.registration.showNotification('sudoloco', {
      body: wake.kind === 'sudo' ? 'A sudo approval is waiting.' : 'New activity on your host.',
      icon: './icon-192x192.png',
      badge: './icon-192x192.png',
      tag: `sudo-touch-${wake.kind}`,
      silent: false,
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
    for (const client of clients) {
      if ('focus' in client) {
        await client.focus();
        return client.navigate('./');
      }
    }
    return self.clients.openWindow('./');
  }));
});
