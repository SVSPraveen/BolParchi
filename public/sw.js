const CACHE_VERSION = 'bolparchi-shell-v2';
const APP_SHELL_URLS = [
  '/',
  '/settings',
  '/spike',
  '/slip/shell',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];
const OPTIONAL_SHELL_URLS = ['/impact'];
const STATIC_ASSET_REGEX = /\/_next\/static\/[^"'\s<>\\]+\.(?:js|css|woff2?|ttf|svg|png)/g;

async function warmShellStaticAssets(cache) {
  const htmlUrls = ['/', '/settings', '/spike', '/slip/shell'];
  const assetUrls = new Set();

  await Promise.allSettled(
    htmlUrls.map(async (pageUrl) => {
      const res = await cache.match(pageUrl);
      if (!res) return;
      const html = await res.text();
      const matches = html.match(STATIC_ASSET_REGEX);
      if (matches) {
        for (const asset of matches) {
          assetUrls.add(asset);
        }
      }
    }),
  );

  await Promise.allSettled(
    Array.from(assetUrls).map(async (assetUrl) => {
      const existing = await cache.match(assetUrl);
      if (existing) return;
      const res = await fetch(assetUrl);
      if (res.ok) {
        await cache.put(assetUrl, res);
      }
    }),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then(async (cache) => {
        await cache.addAll(APP_SHELL_URLS);
        await Promise.allSettled(
          OPTIONAL_SHELL_URLS.map(async (optUrl) => {
            const res = await fetch(optUrl);
            if (res.ok) {
              await cache.put(optUrl, res);
            }
          }),
        );
        await warmShellStaticAssets(cache);
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_VERSION)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            const pathCopy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => {
              cache.put(request, copy);
              cache.put(url.pathname, pathCopy);
            });
          }
          return response;
        })
        .catch(async () => {
          const exact = await caches.match(request);
          if (exact) return exact;
          const byPath = await caches.match(url.pathname);
          if (byPath) return byPath;
          if (url.pathname.startsWith('/slip/')) {
            const slipShell = await caches.match('/slip/shell');
            if (slipShell) return slipShell;
          }
          return (await caches.match('/')) || Response.error();
        }),
    );
    return;
  }

  const isRscRequest =
    url.searchParams.has('_rsc') || request.headers.get('RSC') === '1';
  if (isRscRequest) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => (await caches.match(request)) || Response.error()),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached || Response.error());

      return cached || networkFetch;
    }),
  );
});
