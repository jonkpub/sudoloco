const CACHE='loco-blood-preview-v1'; const SHELL=['./','./index.html','./host.mjs','./surface.css','./app.wasm','./manifest.webmanifest','./icon-192x192.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL))));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin||!u.pathname.startsWith(new URL(self.registration.scope).pathname)||!SHELL.some(s=>new URL(s,self.registration.scope).pathname===u.pathname))return;e.respondWith(caches.open(CACHE).then(async c=>(await c.match(e.request))||fetch(e.request)));});
