// Cross-origin isolation for static hosts that set no headers (GitHub Pages): live mode needs SharedArrayBuffer, and
// browsers give it only to a page served with COOP same-origin and COEP require-corp. Loaded as a page script, this
// file registers itself as a service worker and reloads once it controls the page; as the service worker, it adds
// both headers to every same-origin response. Every resource of the site is same-origin, so require-corp blocks
// nothing. A page that stays unisolated after the reload keeps working offline; its live buttons say why.
// VERIFIED: make e2e serves docs/ without COOP or COEP and Chromium reports crossOriginIsolated after the reload.
if (typeof window === 'undefined') {
  self.addEventListener('install', () => self.skipWaiting());
  self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
  self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;
    if (new URL(request.url).origin !== self.location.origin) return;
    event.respondWith(
      fetch(request).then((response) => {
        if (response.status === 0) return response;
        const headers = new Headers(response.headers);
        headers.set('Cross-Origin-Opener-Policy', 'same-origin');
        headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      }),
    );
  });
} else if (!window.crossOriginIsolated && window.isSecureContext && 'serviceWorker' in navigator) {
  const key = 'coi-reloaded';
  navigator.serviceWorker.register(document.currentScript.src).then((registration) => {
    const reload = () => {
      if (sessionStorage.getItem(key)) return; // one reload only: a browser that refuses isolation must not loop
      sessionStorage.setItem(key, '1');
      location.reload();
    };
    if (registration.active && navigator.serviceWorker.controller) reload();
    else navigator.serviceWorker.addEventListener('controllerchange', reload);
  });
} else if (window.crossOriginIsolated) sessionStorage.removeItem('coi-reloaded');
