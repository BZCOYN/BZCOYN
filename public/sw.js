const VERSION = 'coyn-power-shell-v11';
const OFFLINE_SHELL = 'bzcoyn-offline-shell';
const BRAND_ASSETS = [
  '/brand/icon.png',
  '/brand/coyn-logo.png',
  '/brand/weltrade-logo.svg',
  '/brand/weltrade-mark.png',
  '/brand/icon.svg',
  '/brand/bzcoyn-logo-transparent.svg',
  '/brand/chatgpt.svg',
  '/brand/grok-x.svg',
  '/brand/claude-spark.svg',
  '/brand/gemini-sparkle.svg',
  '/brand/btc.svg',
  '/brand/xau.svg',
];
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(BRAND_ASSETS)).catch(() => undefined));
});
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION && k !== OFFLINE_SHELL).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/hooks/')) return;
  if (event.request.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html') || url.pathname === '/sw.js') {
    event.respondWith((async () => {
      try {
        const res = await fetch(event.request, { cache: 'no-store' });
        if (res.ok && event.request.mode === 'navigate') {
          const cache = await caches.open(OFFLINE_SHELL);
          void cache.put('/__last_shell', res.clone());
        }
        return res;
      } catch {
        const cached = await caches.open(OFFLINE_SHELL).then((c) => c.match('/__last_shell'));
        return cached || new Response('<!doctype html><meta charset="utf-8"><title>COYN POWER 1.0</title><body style="background:#000;color:#fff;font-family:sans-serif;padding:32px">Offline. Reconnect to load COYN POWER 1.0.</body>', { headers: { 'Content-Type': 'text/html' } });
      }
    })());
    return;
  }
  if (url.pathname.startsWith('/brand/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(fetch(event.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(event.request, copy)); }
      return res;
    }).catch(() => caches.match(event.request)));
  }
});
