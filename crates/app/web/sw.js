// sudoloco service worker: offline app shell, blind push wakes, and app-icon badge numbers.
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
  './signaling-client.mjs',
  './signaling-presence.mjs',
  './app.js',
  './app_bg.wasm',
];

// Keep the unread count independent of shell upgrades. A feed snapshot
// supersedes all wake increments queued before it. Never cache wake data.
const BADGE_STORE = 'sl-unread-v1';
const appUrl = () => new URL('./', self.registration.scope || self.location.href);
let badgeCount = 0;
let badgeWrites = Promise.resolve();
function updateBadge(snapshot) {
  badgeWrites = badgeWrites.then(async () => {
    let cache, key;
    try {
      key = new URL('.unread', appUrl()).href;
      cache = await caches.open(BADGE_STORE);
      if (snapshot === undefined) {
        const previous = await cache.match(key);
        if (previous) badgeCount = Number(await previous.text()) || 0;
      }
    } catch { /* private browsing can disable storage */ }
    await applyAppBadge(snapshot === undefined ? badgeCount + 1 : snapshot);
    try {
      await cache?.put(key, new Response(String(badgeCount)));
    } catch { /* fall back to the in-memory count */ }
  });
  return badgeWrites;
}

async function appWindows() {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const base = appUrl();
  const entry = new URL('index.html', base).pathname;
  return clients.filter(client => {
    if (!client.url || client.frameType === 'nested') return false;
    const url = new URL(client.url);
    return url.origin === base.origin && (url.pathname === base.pathname || url.pathname === entry);
  });
}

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
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/v1/')) return;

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
    event.waitUntil(updateBadge(data.count));
  }
});

// A blind push wake (no secret in the payload) focuses an open client OR
// increments the home-screen app icon badge and displays a neutral wake banner.
self.addEventListener('push', (event) => {
  let wake = {};
  try { wake = event.data ? event.data.json() : {}; } catch { /* blind by design */ }
  if (wake.type !== 'wake') return;
  event.waitUntil((async () => {
    await updateBadge();
    const clients = await appWindows();
    for (const client of clients) {
      client.postMessage(wake);
    }
    return self.registration.showNotification('sudoloco', {
      body: wake.kind === 'sudo' ? 'An approval is waiting.' : 'New activity on your host.',
      icon: './icon-192x192.png',
      badge: './icon-192x192.png',
      tag: `sudoloco-${wake.kind}`,
      // Opaque wake IDs select a card only after the app has authenticated.
      data: { kind: wake.kind, id: wake.id },
      silent: false,
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  const {kind,id} = event.notification.data || {};
  // Local onboarding notifications only focus or open the app shell; they
  // never carry a review route or any host data.
  const route = kind !== 'onboarding' && kind === 'sudo' &&
    typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? id : '';
  event.notification.close();
  event.waitUntil(appWindows().then(async (clients) => {
    for (const client of clients) {
      try {
        // Focusing resumes host sync. Navigation would discard unsaved drafts.
        await client.focus();
        client.postMessage?.({type:'review-wake',id:route});
        return;
      } catch { /* client closed between matchAll and focus */ }
    }
    const url = appUrl();
    if (route) url.hash = 'review/' + route;
    else url.searchParams.set('app', '1');
    return self.clients.openWindow(url.href);
  }));
});
