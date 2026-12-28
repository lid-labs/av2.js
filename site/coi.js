// Cross-origin isolation without server headers: registers coi-sw.js, then reloads the page once
// so that the document itself comes through the service worker. Does nothing when the host
// already sends the headers. If isolation still fails (no service worker, private browsing), the
// page keeps working with the single-threaded decoder.
(() => {
  const RELOADED = "av2js-coi-reloaded";
  // Isolated: the guard is cleared, so a later forced reload (which bypasses the service worker)
  // can isolate the page again
  try {
    if (self.crossOriginIsolated) return sessionStorage.removeItem(RELOADED);
    if (!("serviceWorker" in navigator) || sessionStorage.getItem(RELOADED)) return;
  } catch {
    return; // storage refused (blocked cookies): no guard against a reload loop, so no reload
  }
  navigator.serviceWorker.register(new URL("coi-sw.js", document.currentScript.src)).then(async () => {
    await navigator.serviceWorker.ready;
    sessionStorage.setItem(RELOADED, "1");
    location.reload();
  }, () => {});
})();
