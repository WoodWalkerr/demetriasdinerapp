// Demetria's Diner: makes the website installable ("Add to Home Screen") and opens it with no signal.
// Always asks the network first, so menus, prices and orders are never stale. Never touches /api/
// (orders, payments, staff) or anything that isn't a plain GET. Only the customer pages are cached.
const CACHE = 'dd-v5';
const SHELL = ['/', '/css/site.css', '/js/splash.js', '/js/site.js', '/icons/icon-192.png', '/manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/staff') || url.pathname.startsWith('/portal') || url.pathname.endsWith('.webmanifest')) return; // staff + portal: always live, never cached
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && (req.mode === 'navigate' || SHELL.includes(url.pathname) || url.pathname.startsWith('/icons/'))) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req.mode === 'navigate' ? '/' : req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req.mode === 'navigate' ? '/' : req).then((r) => r || caches.match('/'))),
  );
});

// Staff phone notifications (low stock): shown even when the app is closed; tapping opens the staff app.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || "Demetria's staff", {
    body: d.body || '', tag: d.tag || 'staff', renotify: true, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: d.url || '/staff' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/staff', location.origin);
  if (url.origin !== location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const w = list.find((c) => new URL(c.url).pathname.startsWith('/staff'));
    if (w) { w.postMessage({ type: url.hash === '#low' ? 'low-stock' : 'open', url: url.href }); return w.focus(); } // the app is open: show the list there, no reload
    return self.clients.openWindow(url.href);
  }));
});
