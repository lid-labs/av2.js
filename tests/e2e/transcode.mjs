// Browser test of the transcoding (scripts/test_transcode_browser.sh): demo/transcode.html served
// by bench/serve.py, in Playwright's Chromium, WebKit and Firefox. Software encoders: this
// test checks behaviour, not throughput (docs/transcode.md).
//
// Per browser and per stream: 4 segments transcoded, 60 frames, none dropped, a single range
// buffered from 0 to the stream duration, playback to the end; then segment 2, reset, segment 0 in the worker.
// One JSON line per case on standard output; exit code 1 on the first discrepancy.
import { chromium, firefox, webkit } from "playwright";

const BASE = process.env.BASE ?? "http://127.0.0.1:8765";
// Stream and expected duration: 60 frames, at 60 fps for johnny, 25 fps for pedestrian
const FILES = { "johnny_720p_q160_kf16.mp4": 1, "pedestrian_1080p_q160_kf16.mp4": 2.4 };
let failed = false;

function check(name, ok, detail) {
  if (!ok) failed = true;
  return ok ? null : `${name}: ${JSON.stringify(detail)}`;
}

for (const [name, type] of [["chromium", chromium], ["webkit", webkit], ["firefox", firefox]]) {
  const browser = await type.launch();
  try {
    for (const [file, seconds] of Object.entries(FILES)) {
      const page = await browser.newPage();
      const logs = [];
      page.on("pageerror", (e) => logs.push(`pageerror ${e.message}`));
      page.on("console", (m) => m.type() === "error" && logs.push(m.text()));
      await page.goto(`${BASE}/demo/transcode.html?file=${file}&threads=4`);
      await page.click("#play");
      await page.waitForFunction(() => window.AV2JS.done, null, { timeout: 300_000 });
      const play = await page.evaluate(() => ({ error: window.AV2JS.error, segments: window.AV2JS.segments, buffered: window.AV2JS.buffered }));
      let ended = false;
      if (!play.error) {
        ended = await page.evaluate(() => new Promise((resolve) => {
          const v = document.getElementById("video");
          if (v.ended) return resolve(true);
          v.addEventListener("ended", () => resolve(true), { once: true });
          v.play().catch(() => {});
          setTimeout(() => resolve(v.ended), 20_000);
        }));
      }
      // Seek: segment 2, reset, segment 0, in a fresh worker
      const jump = play.error ? null : await page.evaluate(async (f) => {
        const { startWorker, load } = window.AV2JS.api;
        const { init, segments } = await load(f);
        const w = startWorker();
        try {
          await w.init(init, { threads: 4 });
          const r2 = await w.transcode(segments[2]);
          await w.reset();
          const r0 = await w.transcode(segments[0]);
          return { frames: [r2.frames, r0.frames], dropped: r2.dropped + r0.dropped };
        } catch (e) {
          return { error: e.message };
        } finally {
          w.close();
        }
      }, file);
      const s = play.segments;
      const errors = [
        check("error", !play.error, play.error),
        check("segments", s.length === 4, s.length),
        check("frames", s.reduce((n, x) => n + x.frames, 0) === 60, s.map((x) => x.frames)),
        check("dropped", s.every((x) => x.dropped === 0), s.map((x) => x.dropped)),
        check("buffer", play.buffered?.length === 1 && Math.abs(play.buffered[0][0]) < 0.02 && Math.abs(play.buffered[0][1] - seconds) < 0.02, play.buffered),
        check("playback end", ended, ended),
        check("seek", jump && !jump.error && jump.frames.join() === "16,16" && jump.dropped === 0, jump),
      ].filter(Boolean);
      console.log(JSON.stringify({
        browser: name, version: browser.version(), file, codec: s[0]?.codec, binary: s[0]?.binary, threads: s[0]?.threads,
        mse: s[0]?.mse, ok: errors.length === 0, errors, logs,
      }));
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
process.exit(failed ? 1 : 0);
