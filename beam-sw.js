/* Beam works offline: this keeps a copy of everything /beam/ needs.
 * It lives at the site root only so it can also catch the short link that color codes carry
 * (joshkoppanalil.com/B); every other page on the site is left alone. */
var CACHE = 'beam-v16';
var FILES = [
  '/beam/', '/beam/beam.js', '/beam/rq.wasm', '/beam/turbo.js', '/beam/worker.js', '/beam/gpu.js', '/beam/sound.js', '/beam/audio.js', '/beam/mic.js',
  '/beam/vendor/qrcode.js', '/beam/vendor/zxing-reader.js', '/beam/vendor/zxing_reader.wasm', '/beam/vendor/fzstd.js',
  '/beam/vendor/zstd.js', '/beam/vendor/zstd.wasm',
  '/beam/manifest.webmanifest', '/beam/icon-192.png', '/beam/icon-512.png', '/beam/icon-180.png',
  '/assets/bw.css', '/assets/bw.js', '/favicon.svg', '/favicon.ico'
];
var FONTS = 'https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600;700&family=Martian+Mono:wght@400;500&display=swap';

self.addEventListener('install', function (e) {
  // All of Beam's own files or nothing: if any fails to download, this version doesn't install and
  // the previous, complete copy keeps working offline. (Fonts are optional; the page has fallbacks.)
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(FILES.map(function (f) { return new Request(f, { cache: 'reload' }); })).then(function () {
      return fetch(FONTS).then(function (r) { if (r.ok) return c.put(FONTS, r); }).catch(function () {});
    });
  }).then(function () { return self.skipWaiting(); }).catch(function (err) {
    return caches.delete(CACHE).then(function () { throw err; }); // leave no half-filled cache behind
  }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k.indexOf('beam-') === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function ours(url) {
  if (url.origin === self.location.origin) {
    var p = url.pathname;
    return p.indexOf('/beam/') === 0 || p === '/beam' || p === '/B' || p === '/B/' || p === '/assets/bw.css' || p === '/assets/bw.js' || p === '/favicon.svg' || p === '/favicon.ico';
  }
  return url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com';
}
// Online: always the latest files (and refresh the copy). Offline or too slow: the copy.
function networkFirst(req, key) {
  return caches.open(CACHE).then(function (c) {
    var net = fetch(req).then(function (r) {
      if (r && (r.ok || r.type === 'opaque')) c.put(key || req, r.clone());
      return r;
    });
    var timer;
    var slow = new Promise(function (res) { timer = setTimeout(res, 4000); }).then(function () { return c.match(key || req, { ignoreSearch: true }); });
    return Promise.race([net.catch(function () { return null; }), slow]).then(function (r) {
      clearTimeout(timer);
      return r || c.match(key || req, { ignoreSearch: true }).then(function (m) { return m || net; });
    });
  });
}
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (!ours(url)) return;
  if (url.origin === self.location.origin && (url.pathname === '/B' || url.pathname === '/B/')) {
    e.respondWith(Response.redirect('/beam/#r', 302)); // the short link on color codes: open the receiver
    return;
  }
  if (url.host === 'fonts.gstatic.com') { // font files never change: copy first
    e.respondWith(caches.open(CACHE).then(function (c) {
      return c.match(req).then(function (m) { return m || fetch(req).then(function (r) { c.put(req, r.clone()); return r; }); });
    }));
    return;
  }
  var key = req.mode === 'navigate' && url.pathname.indexOf('/beam') === 0 ? '/beam/' : null;
  e.respondWith(networkFirst(req, key));
});
