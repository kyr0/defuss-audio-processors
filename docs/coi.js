// Cross-origin isolation for static hosts that set no headers (GitHub Pages): live mode needs SharedArrayBuffer, and
// browsers give it only to a page served with COOP same-origin and COEP require-corp. Loaded as a page script, this
// file registers itself as a service worker and reloads once it controls the page; as the service worker, it adds
// both headers to every same-origin response. Every resource of the site is same-origin, so require-corp blocks
// nothing. A page that stays unisolated after the reload keeps working offline; its live buttons say why.
// VERIFIED: make e2e serves docs/ without COOP or COEP and Chromium reports crossOriginIsolated after the reload.
// A hard reload (Shift+Reload) bypasses the worker, so the page is neither controlled nor isolated although the worker
// is active (reported 2026-12-07: live mode kept asking for a reload). This file used to wait for a controller change
// that never comes then; now an active worker that does not control the page reloads it by script. The first
// navigation from a hard-reloaded page can bypass the worker too, so a second reload follows while the page is still
// not controlled; the count is cleared whenever the page is isolated, so every hard reload gets its two, and a browser
// that refuses isolation (a controlled page that stays unisolated) reloads once and never loops.
// VERIFIED (2026-12-07): in Chrome 158, two Cmd+Shift+R in a row each ended isolated and controlled; in Playwright's
// Chromium, a hard reload by CDP (Page.reload ignoreCache) left the old file's page unisolated, and the first script
// navigation within 4 s of it stayed uncontrolled while the second did not. UNKNOWN: why a second CDP hard reload can
// stay uncontrolled after both reloads; a normal reload ends it.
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
      // two reloads at most, and a second only while the worker does not control the page: the first navigation from
      // a hard-reloaded page bypasses the worker too; a browser that refuses isolation (controlled, still unisolated)
      // must not loop
      const done = Number(sessionStorage.getItem(key) || 0);
      if (done >= 2 || (done >= 1 && navigator.serviceWorker.controller)) return;
      sessionStorage.setItem(key, String(done + 1));
      location.reload();
    };
    // active: the page loaded before the worker took it, or a hard reload bypassed it; a reload by script is controlled
    if (registration.active) reload();
    else navigator.serviceWorker.addEventListener('controllerchange', reload);
  });
} else if (window.crossOriginIsolated) sessionStorage.removeItem('coi-reloaded');
