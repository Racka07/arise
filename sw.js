// ARISE service worker.
// App shell: network-first with an offline fallback, so updates show up right away.
// Data files (data/*.json) are never touched here: the app always fetches them
// fresh and keeps its own offline copy in IndexedDB.
const CACHE = 'arise-shell-v6';
const V = '20270101b';
const SHELL = [
  './', 'index.html', `css/style.css?v=${V}`, `js/app.js?v=${V}`, `js/analysis.js?v=${V}`,
  'manifest.json', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.includes('/data/')) return; // never cache workout / coach data
  e.respondWith(
    // Revalidate with the server so a freshly deployed file is never skipped for a cached one.
    (e.request.mode === 'navigate' ? fetch(e.request) : fetch(e.request, { cache: 'no-cache' }))
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))),
  );
});
