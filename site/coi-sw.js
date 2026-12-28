// Service worker that makes the site cross-origin isolated on a host that cannot send the COOP
// and COEP headers (GitHub Pages): it adds them to every response it relays. The multi-threaded
// decoder needs that isolation (SharedArrayBuffer). Registered by coi.js.
// To retire it (host that sends the headers): deleting this file is not enough, returning
// visitors keep the worker. Serve here a worker that calls self.registration.unregister().
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const request = event.request;
  // Chromium sends this combination when DevTools reloads a page: fetch() would throw on it
  if (request.cache === "only-if-cached" && request.mode !== "same-origin") return;
  event.respondWith(fetch(request).then((response) => {
    // Opaque response (no-cors, another origin): its headers cannot be read or changed
    if (response.status === 0) return response;
    const headers = new Headers(response.headers);
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }));
});
