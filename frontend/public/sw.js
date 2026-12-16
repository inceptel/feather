// Minimal installability service worker: never caches API or HTML responses so deploys stay live.
self.addEventListener('install', () => { self.skipWaiting() })
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()) })
