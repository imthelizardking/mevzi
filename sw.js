const CACHE_NAME = 'mevzi-offline-v26';
const ASSETS = [
  './',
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

// Strip the `redirected` flag so Service Worker navigation requests (e.g. Cloudflare
// Workers redirecting /index.html -> /) never fail in mobile PWA standalone mode.
async function cleanResponse(res) {
  if (!res || !res.redirected) return res;
  const body = await res.arrayBuffer();
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers: new Headers(res.headers)
  });
}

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
  if (url.origin !== self.location.origin) return;

  // Navigation requests (including PWA start_url ./ or legacy ./index.html):
  // Fetch root shell cleanly without passing a redirected Response back to navigate.
  if (event.request.mode === 'navigate') {
    const fetchTarget = url.pathname.endsWith('/index.html') ? './' : event.request;
    event.respondWith(
      fetch(fetchTarget)
        .then(cleanResponse)
        .then((clean) => {
          if (clean && clean.ok) {
            const clone = clean.clone();
            caches.open(CACHE_NAME).then((c) => c.put('./', clone));
          }
          return clean;
        })
        .catch(() =>
          caches.match('./').then((cached) => cached || caches.match(event.request))
        )
    );
    return;
  }

  // Heavy immutable offline assets (Tesseract WASM + world map): Cache-First
  if (url.pathname.includes('/assets/')) {
    event.respondWith(
      caches.match(event.request).then((cached) => cached || fetch(event.request)
        .then(cleanResponse)
        .then((clean) => {
          if (clean && clean.ok) {
            const clone = clean.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
          }
          return clean;
        }))
    );
    return;
  }

  // App shell & JS/CSS: Network-First with Offline Cache Fallback
  event.respondWith(
    fetch(event.request)
      .then(cleanResponse)
      .then((clean) => {
        if (clean && clean.ok) {
          const clone = clean.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
        }
        return clean;
      })
      .catch(() => caches.match(event.request))
  );
});
