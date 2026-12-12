// sudo-touch service worker: offline app shell, network-only for the control plane.
//
// The direct device-auth plane (iroh QUIC) never goes through here — it lives in
// the page's wasm. Only the static shell is cached; every /api/* request to the
// Cloudflare Worker (E2EE history, blind push wakes) always goes to the network.

const CACHE = 'sudo-touch-v0.2.0';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.svg',
  './bridge.js',
  './app.js',
  './app_bg.wasm',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // The wasm build may be mid-deploy: cache what exists, don't fail the install.
    await Promise.allSettled(SHELL.map((url) => cache.add(new Request(url, { cache: 'reload' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return; // iroh relays, fonts, none of our business.
  if (url.pathname.startsWith('/api/')) return;    // the Worker plane is never cached.

  // Cache-first for the shell, revalidating in the background.
  event.respondWith((async () => {
    const cached = await caches.match(event.request, { ignoreSearch: event.request.mode === 'navigate' });
    if (cached) {
      event.waitUntil((async () => {
        try {
          const fresh = await fetch(event.request, { cache: 'reload' });
          if (fresh && fresh.ok) {
            const cache = await caches.open(CACHE);
            await cache.put(event.request, fresh.clone());
          }
        } catch { /* offline: the cached shell is the point */ }
      })());
      return cached;
    }
    return fetch(event.request);
  })());
});

// A blind push wake (no secret in the payload) focuses the app so the direct
// iroh plane can take over for the actual challenge.
self.addEventListener('push', (event) => {
  let wake = {};
  try { wake = event.data ? event.data.json() : {}; } catch { /* blind by design */ }
  if (wake.type !== 'wake') return;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    for (const client of clients) {
      client.postMessage(wake);
      if ('focus' in client) return client.focus();
    }
    return self.registration.showNotification('sudo-touch', {
      body: wake.kind === 'sudo' ? 'A sudo approval is waiting.' : 'New activity on your host.',
      icon: './icon.svg',
      tag: `sudo-touch-${wake.kind}`,
      silent: wake.kind === 'sudo' ? false : true,
    });
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    for (const client of clients) {
      if ('focus' in client) return client.focus();
    }
    return self.clients.openWindow('./');
  }));
});