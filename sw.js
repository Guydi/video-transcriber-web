// GitHub Pages can't send the COOP/COEP headers that let the CPU engine use
// several threads, so this service worker adds them to the site's own files.
// It stores nothing. Requests to other sites (the model download) are not touched.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const r = e.request;
  if (new URL(r.url).origin !== self.location.origin) return;
  if (r.cache === 'only-if-cached' && r.mode !== 'same-origin') return;
  // no-cache: ask the server if a file changed, so a new version is never mixed with an old one
  e.respondWith(fetch(r, { cache: 'no-cache' }).then(res => {
    if (res.status === 0) return res;
    const h = new Headers(res.headers);
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
    h.set('Cross-Origin-Embedder-Policy', 'credentialless');
    h.set('Cross-Origin-Resource-Policy', 'same-origin');
    const noBody = [204, 205, 304].includes(res.status);
    return new Response(noBody ? null : res.body, { status: res.status, statusText: res.statusText, headers: h });
  }));
});
