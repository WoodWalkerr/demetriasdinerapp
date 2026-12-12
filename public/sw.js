// Demetria's Diner: makes the website installable ("Add to Home Screen") and opens it with no signal.
// Always asks the network first, so menus, prices and orders are never stale. Never touches /api/
// (orders, payments, staff) or anything that isn't a plain GET. Only the customer pages are cached.
const CACHE = 'dd-v7';
const SHELL = ['/', '/css/site.css', '/js/splash.js', '/js/season.js', '/js/site.js', '/icons/icon-192.png', '/manifest.webmanifest'];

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

// Phone notifications (staff alerts, and customers' "your order is ready"): shown even when the site is closed.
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
  const staff = url.pathname.startsWith('/staff');
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const w = list.find((c) => { const p = new URL(c.url).pathname; return staff ? p.startsWith('/staff') : !p.startsWith('/staff') && !p.startsWith('/portal'); });
    if (w && staff) { w.postMessage({ type: url.hash === '#low' ? 'low-stock' : 'open', url: url.pathname + url.hash }); return w.focus(); } // the app is open: no reload
    if (w) return w.focus(); // the customer's order page is already open and refreshes by itself
    return self.clients.openWindow(url.href);
  }));
});
