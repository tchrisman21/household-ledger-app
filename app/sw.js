// Keeps the launcher page and icons on the phone so the app opens even on a bad connection.
var CACHE = "ledger-launcher-v8";
var FILES = ["./", "index.html", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "badge-96.png", "fast/", "fast/index.html", "fast/fast.js"];
self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  if (/\/app\/fast\//.test(new URL(e.request.url).pathname)) {   // open at once from this device, and refresh it for next time
    var fresh = fetch(e.request, { cache: "no-cache" }).then(function (r) { if (r.ok) { var c2 = r.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, c2); }); } return r; });
    e.waitUntil(fresh.catch(function () {}));
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(function (r) { return r || fresh; })); return;
  }
  e.respondWith(fetch(e.request).then(function (r) {
    var copy = r.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, copy); }); return r;
  }).catch(function () { return caches.match(e.request, { ignoreSearch: true }).then(function (r) { return r || caches.match("index.html"); }); }));
});

// Pop-up alerts: the message arrives locked, and the browser opens it only for this page.
self.addEventListener("push", function (e) {
  var m = {}; try { m = e.data.json(); } catch (x) { /* shown without details */ }
  e.waitUntil(self.registration.showNotification(String(m.t || "Household Ledger"), { body: String(m.b || "Open your ledger to see what's new."), icon: "icon-192.png", badge: "badge-96.png", tag: String(m.g || "ledger"), renotify: true, data: { u: /^#\/[a-z]*$/.test(m.u || "") ? m.u : "#/home" } }));
});
self.addEventListener("notificationclick", function (e) {
  e.notification.close(); var u = (e.notification.data || {}).u || "#/home";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (l) {
    var c = l.filter(function (x) { return /\/app\/fast\//.test(x.url); })[0]; if (c) { c.postMessage({ go: u }); return c.focus(); }
    return self.clients.openWindow("fast/" + u);
  }));
});
