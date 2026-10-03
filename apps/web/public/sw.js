/*
 * REAL service worker.
 *
 * Two jobs, deliberately small:
 *
 *  1. Web Push: show a notification and open the right page when it is tapped.
 *  2. An offline fallback: when a page navigation fails because the device is
 *     offline, show a friendly "you are offline" page instead of the browser's
 *     error screen.
 *
 * It does NOT cache the feed, messages, API responses or any personal data,
 * and REAL does not work offline: nothing a signed-in user sees is ever
 * stored by this worker. Only the static offline page and the logo are cached.
 */

const CACHE = 'real-shell-v2';
const OFFLINE_URL = '/offline';
const PRECACHE = [OFFLINE_URL, '/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // `reload` bypasses the HTTP cache so a new worker always stores a fresh copy.
      .then((cache) => Promise.all(PRECACHE.map((url) => cache.add(new Request(url, { cache: 'reload' })))))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  // Only top-level page loads get the fallback. Everything else (API calls,
  // scripts, media, sockets) goes straight to the network, untouched.
  if (request.mode !== 'navigate') return;
  event.respondWith(
    fetch(request).catch(async () => {
      const cached = await caches.match(OFFLINE_URL);
      return cached ?? new Response('You are offline.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }),
  );
});

self.addEventListener('push', (event) => {
  let payload = { title: 'REAL', body: 'You have a new notification', url: '/notifications' };
  try {
    payload = { ...payload, ...event.data.json() };
  } catch {
    // Malformed payload: fall back to the generic notification above.
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: payload.url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Only ever navigate within our own origin.
  const target = new URL(event.notification.data?.url || '/notifications', self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const existing = windows.find((w) => new URL(w.url).origin === target.origin);
      if (existing) {
        existing.navigate(target.href);
        return existing.focus();
      }
      return self.clients.openWindow(target.href);
    }),
  );
});
