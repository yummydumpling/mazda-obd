// Offline support. Files are served from the cache at once and refreshed in the background, so a
// new version shows up the second time the app is opened after an update.
// When you add a file to the app, add it to FILES too.
const CACHE = 'mazda-obd';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/ui.js', 'js/charts.js', 'js/markdown.js', 'js/analysis.js', 'js/car.js', 'js/claude.js', 'js/chat.js',
  'js/db.js', 'js/ble.js', 'js/connection.js', 'js/recorder.js',
  'js/obd/elm.js', 'js/obd/pids.js', 'js/obd/dtc.js', 'js/obd/session.js', 'js/obd/poller.js', 'js/obd/simulator.js', 'js/obd/ble-pick.js',
  'js/views/shared.js', 'js/views/live.js', 'js/views/record.js', 'js/views/recording.js', 'js/views/codes.js', 'js/views/ask.js', 'js/views/service.js', 'js/views/settings.js',
];
const APP_URLS = new Set(FILES.map((f) => new URL(f, self.registration.scope).href));

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  url.hash = url.search = '';
  // Only the app's own files: calls to the Claude API are left alone.
  if (e.request.method !== 'GET' || !APP_URLS.has(url.href)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(url.href);
    const refresh = fetch(url.href, { cache: 'no-cache' }).then(async (res) => {
      if (res.ok) await cache.put(url.href, res.clone());
      return res;
    });
    if (!cached) return refresh;
    e.waitUntil(refresh.catch(() => {}));
    return cached;
  })());
});
