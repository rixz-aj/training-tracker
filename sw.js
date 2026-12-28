// Bump VERSION with every release: the phone keeps the old files until it changes.
const VERSION = '2';
const PREFIX = 'training-tracker-';
const CACHE = PREFIX + VERSION;
const FILES = [
  './', 'index.html', 'style.css', 'app.js', 'engine.js', 'store.js', 'charts.js', 'program.json',
  'manifest.webmanifest', 'icons/180.png', 'icons/192.png', 'icons/512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) =>
    c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys
      .filter((k) => k.startsWith(PREFIX) && k !== CACHE)
      .map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Sent when the user taps Update.
self.addEventListener('message', (e) => {
  if (e.data === 'update') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  const wanted = e.request.mode === 'navigate' ? 'index.html' : e.request;
  e.respondWith(caches.open(CACHE)
    .then((c) => c.match(wanted, { ignoreSearch: true }))
    .then((hit) => hit || fetch(e.request)));
});
