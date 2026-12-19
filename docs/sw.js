// Waymark's service worker: the page, the engine and the map data stay on the phone, so planning works with a
// weak signal and the page opens from the home screen. Map tiles always come from the network.
// Areas built on the phone from OpenStreetMap live in their own cache, 'waymark-areas', which updates never clear.
// The map packs (several MB) live in 'waymark-data', also kept across updates (Ryan, 12/18: every page update was
// downloading them again, so the page was slow to open and to make its first routes).
const CACHE = 'waymark-v62';
const DATA = 'waymark-data';
const KEEP = [CACHE, DATA, 'waymark-areas', 'waymark-runs'];
const SHELL = ['./', 'index.html', 'app.js', 'app.css', 'fit.js', 'planner.js', 'planner-worker.js', 'markers.js', 'tour.js', 'icons.js', 'stats.js', 'engine/engine.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'flyover/maplibre-gl.mjs', 'flyover/maplibre-gl-worker.mjs',
  'flyover/maplibre-gl-shared.mjs', 'flyover/maplibre-gl.css'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => !KEEP.includes(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.includes('/data/') && url.pathname.endsWith('.gz')) {
    // Map data is versioned in its URL (?v=built): keep it until a newer one replaces it.
    e.respondWith(caches.open(DATA).then(async c => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) {
        const base = url.pathname;
        for (const k of await c.keys()) if (new URL(k.url).pathname === base) await c.delete(k);
        await c.put(e.request, res.clone());
      }
      return res;
    }));
    return;
  }
  // Everything else: the network first, the copy on the phone when there's no signal.
  // no-cache: check with the server every time, past GitHub Pages' 10-minute browser cache, so updates show at once.
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
