// Browser test of the website (scripts/test_site_browser.sh): the assembled site served by
// scripts/serve_site.py, in Playwright's Chromium, WebKit and Firefox.
//
// Per browser:
// - home page: the hero and its fonts are there, no failed request, no page error;
// - live player: the stream starts, through the transmuxer (SourceBuffer in avc1, never av02),
//   and plays past 2 s;
// - missing manifest: the status shows the Shaka error code;
// - documentation and legal pages: they load with the shared styles, their links to the other
//   pages answer.
// - cross-origin isolation with and without server headers (service worker in the second case).
// One JSON line per browser and server on standard output; exit code 1 at the first gap.
import { chromium, firefox, webkit } from "playwright";

// Two servers: one sends the COOP and COEP headers, the other does not (as GitHub Pages) and the
// site must isolate itself through its service worker (site/coi.js), with one reload
const SERVERS = [["headers", "http://127.0.0.1:8770"], ["plain", "http://127.0.0.1:8771"]];
let failed = false;

for (const [name, type] of [["chromium", chromium], ["webkit", webkit], ["firefox", firefox]]) {
 for (const [server, BASE] of SERVERS) {
  const browser = await type.launch();
  const gaps = [];
  const check = (what, ok, detail) => { if (!ok) gaps.push(`${what}: ${JSON.stringify(detail)}`); };
  try {
    // 1080p screen: at 1280×720 Playwright's WebKit refuses the 800-line rendition (error 4032)
    const screen = { width: 1920, height: 1080 };
    const page = await browser.newPage({ screen, viewport: screen });
    const problems = [];
    page.on("pageerror", (e) => problems.push(`pageerror ${e.message}`));
    // A request the page cancels itself is not a failure. Chromium reported cancelled segments of
    // the 800-line rendition during playback on 2 runs out of 6 (Shaka aborts requests when it
    // changes rendition: likely cause, not verified); leaving the home page cancels the rest
    const ABORTED = /ERR_ABORTED|NS_BINDING_ABORTED|cancelled/i;
    let leftHome = false;
    page.on("requestfailed", (r) => {
      const why = r.failure()?.errorText ?? "";
      if (!leftHome && !ABORTED.test(why)) problems.push(`requestfailed ${r.url()} ${why}`);
    });
    page.on("response", (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
    // SourceBuffer types, recorded before the page's own scripts run
    await page.addInitScript(() => {
      const MS = self.ManagedMediaSource ?? self.MediaSource;
      self.sourceBuffers = [];
      const add = MS.prototype.addSourceBuffer;
      MS.prototype.addSourceBuffer = function (type) { self.sourceBuffers.push(type); return add.call(this, type); };
    });

    await page.goto(`${BASE}/`);
    // Without headers the page registers the service worker and reloads itself once
    await page.waitForFunction(() => self.crossOriginIsolated, null, { timeout: 15000 }).catch(() => {});
    check("h1", (await page.textContent("h1")) === "av2.js", await page.textContent("h1"));
    await page.evaluate(() => document.fonts.ready);
    const fonts = await page.evaluate(() => ["800 16px 'Bricolage Grotesque'", "400 16px Inter"].map((f) => document.fonts.check(f)));
    check("fonts", fonts.every(Boolean), fonts);
    const hero = await page.evaluate(() => getComputedStyle(document.querySelector(".hero")).backgroundImage);
    check("hero gradient", hero.includes("header-tiles.svg") && hero.includes("linear-gradient"), hero);
    check("isolated", await page.evaluate(() => self.crossOriginIsolated), false);
    const worker = await page.evaluate(() => !!navigator.serviceWorker?.controller);
    check("service worker", worker === (server === "plain"), worker);

    await page.locator("#playground").scrollIntoViewIfNeeded();
    const played = await page.waitForFunction(() => document.getElementById("player").currentTime > 2, null, { timeout: 60000 })
      .then(() => true, () => false);
    const state = await page.evaluate(() => ({
      status: document.getElementById("status").textContent,
      codec: document.getElementById("codec-status-text").textContent,
      time: document.getElementById("player").currentTime,
      width: document.getElementById("player").videoWidth,
      sourceBuffers: self.sourceBuffers,
    }));
    check("playback", played && state.status === "Playing via Shaka Player + av2.js", state);
    check("transmuxer", state.sourceBuffers.length > 0 && state.sourceBuffers.every((t) => t.includes("avc1")), state.sourceBuffers);

    // Missing manifest: the status names the Shaka error (1001, BAD_HTTP_STATUS), not a bare "Error: ".
    // Only with server headers: page.route() does not see what a service worker fetches
    let failure = null;
    if (server === "headers") {
      const broken = await browser.newPage({ screen, viewport: screen });
      await broken.route("**/manifest.mpd", (route) => route.fulfill({ status: 404, body: "" }));
      await broken.goto(`${BASE}/`);
      await broken.locator("#playground").scrollIntoViewIfNeeded();
      failure = await broken.waitForFunction(() => document.getElementById("status").textContent.startsWith("Error"), null, { timeout: 30000 })
        .then(() => broken.evaluate(() => document.getElementById("status").textContent), () => "no error shown");
      check("missing manifest", /^Error: Shaka 1001\b/.test(failure), failure);
      await broken.close();
    }

    const pages = {};
    leftHome = true;
    for (const path of ["docs/shaka-plugin.html", "legal.html"]) {
      await page.goto(`${BASE}/${path}`);
      const nav = await page.evaluate(() => getComputedStyle(document.querySelector(".site-nav")).backgroundImage);
      check(`${path} styles`, nav.includes("linear-gradient"), nav);
      const links = await page.evaluate(() => [...document.querySelectorAll("a[href]")].map((a) => a.href).filter((h) => h.startsWith(location.origin)));
      for (const link of new Set(links)) {
        const status = (await page.request.get(link)).status();
        check(`${path} link ${link}`, status === 200, status);
      }
      pages[path] = links.length;
    }
    check("requests", problems.length === 0, problems);
    console.log(JSON.stringify({ browser: name, version: browser.version(), server, ok: gaps.length === 0, ...state, failure, pages, gaps }));
  } catch (e) {
    gaps.push(String(e));
    console.log(JSON.stringify({ browser: name, server, ok: false, gaps }));
  } finally {
    await browser.close();
  }
  if (gaps.length) failed = true;
 }
}
process.exit(failed ? 1 : 0);
