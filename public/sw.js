// Slate (CrewHub) service worker. Plain JS on purpose (no build step) so it's easy to read.
//
// What it does:
//   - App files (index.html, /assets/*, icons): served from cache, refreshed in the background
//     (stale-while-revalidate). Hashed /assets/* never change, so this is safe.
//   - Page loads (navigation): network first, cached index.html when offline, so a release is
//     never hidden behind an old index.html. /version.json is never cached.
//   - Supabase (API, auth, realtime): never cached here. Offline data comes from the app's own
//     IndexedDB copy of the last successful reads (src/lib/offline.ts).
//   - Push: shows the notification and opens the app on tap.
//
// Bump VERSION when this file changes so old caches are cleared.
// __BUILD__ is replaced with the release's build id (vite.config.ts, F69), so every release gets
// fresh caches and the old ones are deleted when it takes over.
const VERSION = 'crewhub-v4-__BUILD__'; // v3: Slate icons and fonts; v4: per-release caches
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png',
  '/fonts/inter-latin-400-normal.woff2', '/fonts/inter-latin-600-normal.woff2', '/fonts/archivo-latin-900-normal.woff2'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Supabase goes straight to the network
  // Which release is live (src/lib/update.ts): always the network, never a saved answer.
  if (url.pathname === '/version.json') return;

  // Page loads: try the network, fall back to the cached app when offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put('/index.html', copy));
          return res;
        })
        .catch(() => caches.match('/index.html')),
    );
    return;
  }

  // App files: answer from cache right away, refresh the cache in the background.
  event.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const hit = await cache.match(req);
      const refresh = fetch(req)
        .then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => hit);
      return hit || refresh;
    }),
  );
});

// Push from push-send: { title, body, url }.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data && event.data.text() }; }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Slate', {
      body: data.body || '',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: data.url || '/' },
    }),
  );
});

// Tap on a notification: open its screen in an open CrewHub window (focus it), or open one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // The push carries the notification's in-app link, e.g. /?tab=hub&section=board&n=<id> (0021).
  // Only CrewHub's own pages are opened.
  let target = '/';
  try {
    const u = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
    if (u.origin === self.location.origin) target = u.pathname + u.search;
  } catch { /* bad url: open the app */ }
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if ('focus' in w) { w.navigate(target).catch(() => {}); return w.focus(); }
      }
      return self.clients.openWindow(target);
    }),
  );
});
