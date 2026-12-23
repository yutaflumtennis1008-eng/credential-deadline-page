"use strict";
// 画面の部品（HTML・プログラム・アイコン）の控えを端末に置き、つながらないときに出す。
// データ（GAS の API）は別のサイトなので、ここでは扱わない（app.js が端末に控えを置く）。
// 控えは「サイト + パス」だけを鍵にして保存し、URL のクエリ（合言葉 k）は残さない。
var CACHE = "cd-shell-v1";
var SHELL = ["./", "app.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"];

function keyOf(url) { return url.origin + url.pathname; }

self.addEventListener("install", function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    return Promise.all(SHELL.map(function (path) {
      var url = new URL(path, self.registration.scope);
      return fetch(url.href, { cache: "no-cache" }).then(function (res) { if (res.ok) return cache.put(keyOf(url), res); }).catch(function () { /* 次に開いたときに入る */ });
    }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener("activate", function (event) {
  event.waitUntil(caches.keys().then(function (names) {
    return Promise.all(names.filter(function (n) { return n !== CACHE; }).map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }));
});

// つながるときは新しいものを取りに行き（控えも更新）、4 秒かかるか失敗したら控えを出す
self.addEventListener("fetch", function (event) {
  var req = event.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  var key = keyOf(url);
  event.respondWith(caches.open(CACHE).then(function (cache) {
    var fromNet = fetch(req).then(function (res) {
      if (res && res.ok) cache.put(key, res.clone());
      return res;
    });
    var timeout = new Promise(function (resolve) { setTimeout(resolve, 4000); });
    return Promise.race([fromNet.catch(function () { return null; }), timeout]).then(function (res) {
      if (res) return res;
      return cache.match(key).then(function (hit) { return hit || fromNet; });
    });
  }));
});
