const CACHE = 'ebsc-signin-shell-v28-layout';
const SHELL = ['./', './index.html', './style.css', './app.js', './snapshot-format.js', './manifest.webmanifest', './assets/ebsc-logo.png', './assets/EntranceSign.jpg', './assets/Falls-To NorthWest.jpg', './assets/Falls+Boathouse.jpg', './assets/ParadisePondBench.jpg', './assets/SunThroughTree.jpg', './assets/QR-SignInApp.png'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(Promise.all([
    caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))),
    self.clients.claim()
  ]));
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request)));
});
