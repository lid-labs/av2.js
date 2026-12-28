// Browser test of the colour signalling (scripts/test_colour_browser.sh): the flat patches of
// packages/core/fixtures/colour_*.mp4, transcoded by demo/transcode.html and played through MSE
// in Chromium, WebKit and Firefox of Playwright, are read back from a canvas, then compared
// with the same patches in an H.264 reference (x264, same colour description) played in the
// same page. The two must show the same colours within TOLERANCE: our output is then signalled
// as well as an H.264 stream can be. A stream left as BT.709 limited range is further off
// wherever the browser honours the description (docs/transcode.md).
// One JSON line per case on standard output; exit code 1 at the first mismatch.
import { readFileSync } from "node:fs";
import { chromium, firefox, webkit } from "playwright";

const BASE = process.env.BASE ?? "http://127.0.0.1:8765";
const INDEX = JSON.parse(readFileSync(process.env.FIXTURES ?? "/r/packages/core/fixtures/fixtures.json", "utf8"));
const FILES = Object.keys(INDEX).filter((name) => INDEX[name].colour);
const TOLERANCE = 6;
let failed = false;

for (const [name, type] of [["chromium", chromium], ["webkit", webkit], ["firefox", firefox]]) {
  const browser = await type.launch();
  try {
    for (const file of FILES) {
      const page = await browser.newPage();
      const logs = [];
      page.on("pageerror", (e) => logs.push(`pageerror ${e.message}`));
      page.on("console", (m) => m.type() === "error" && logs.push(m.text()));
      await page.goto(`${BASE}/demo/transcode.html?file=fixtures/${file}&threads=1&auto=patches`);
      await page.waitForFunction(() => window.AV2JS.done, null, { timeout: 120_000 });
      const { error, patches } = await page.evaluate(() => ({ error: window.AV2JS.error, patches: window.AV2JS.patches }));
      const ok = !error && patches.worst <= TOLERANCE;
      if (!ok) failed = true;
      console.log(JSON.stringify({ browser: name, version: browser.version(), ...(patches ?? { file }), tolerance: TOLERANCE, ok, error, logs }));
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
process.exit(failed ? 1 : 0);
