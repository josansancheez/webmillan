/**
 * Service Worker ligero para habilitar la instalación PWA del Portal de Clientes.
 * Usa estrategia network-first para que los documentos y datos estén siempre actualizados.
 */
self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  if (event.request.url.includes('api/portal.php')) return;
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});
