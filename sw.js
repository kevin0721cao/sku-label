// scan-wedge-v3-gun
// Retire old service worker: clear caches and unregister so phones load the new index.html.
const SW_BUILD = 'scan-wedge-v3-gun';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map(k => caches.delete(k)));
    await self.registration.unregister();
    const cs = await self.clients.matchAll({ type: 'window' });
    cs.forEach(c => c.navigate(c.url));
  })());
});
self.addEventListener('fetch', () => {});
