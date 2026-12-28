// Turns on sw.js where the server didn't send the headers itself. The headers
// apply only to a page loaded through it, so the first visit reloads once.
(async () => {
  const KEY = 'isolate-reloaded';
  const store = { get: () => { try { return sessionStorage.getItem(KEY); } catch { return '1'; } },
                  set: () => { try { sessionStorage.setItem(KEY, '1'); } catch {} },
                  clear: () => { try { sessionStorage.removeItem(KEY); } catch {} } };
  if (self.crossOriginIsolated) return store.clear();
  if (!self.isSecureContext || !('serviceWorker' in navigator) || store.get()) return;
  try {
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    if (window.__transcriber?.queueItems().length) return;   // never drop files already added
    store.set();
    location.reload();
  } catch (e) { console.warn('isolation unavailable, one thread only', e); }
})();
