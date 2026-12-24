const CACHE_NAME = 'mevzi-offline-v25';
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './js/geo.js',
  './js/xlsx.js',
  './js/importer.js',
  './js/timers.js',
  './js/summarizer.js',
  './js/db.js',
  './js/nlp.js',
  './js/ocr.js',
  './js/map.js',
  './js/app.js',
  './assets/favicon.png',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/map/world-110m.json',
  './assets/tesseract/tesseract.min.js',
  './assets/tesseract/worker.min.js',
  './assets/tesseract/tesseract-core-lstm.wasm.js',
  './assets/tesseract/eng.traineddata.gz'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // Heavy immutable offline assets (Tesseract WASM + world map): Cache-First
  if (url.pathname.includes('/assets/')) {
    event.respondWith(
      caches.match(event.request).then((cached) => cached || fetch(event.request).then((res) => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
        }
        return res;
      }))
    );
    return;
  }

  // App shell & JS/CSS: Network-First with Offline Cache Fallback
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
