// Browser test of the Shaka plugin (scripts/test_shaka_browser.sh): demo/shaka.html served by
// bench/serve.py, in Playwright's Chromium, WebKit and Firefox.
//
// Cases per browser:
// - full playback of each stream: 4 segments transcoded, 60 frames, no reset, SourceBuffer
//   in avc1 (never av02), one buffered range from 0 to the duration, 60 frames decoded by the
//   browser (Playwright's WebKit: at least 55, it counted 57 to 60 depending on the run
//   on 22 December 2026, for 60 frames transcoded without loss; its counter is not cumulative, all 60
//   frames are presented: docs/shaka-plugin.md, "Frames counted by Safari and WebKit");
// - a fake video/mp4 plugin at APPLICATION priority alongside (slot of the hevc.js plugin);
// - start at 1.3 s then seek to 0: at least one reset, one buffered range up to the end,
//   playback to the end;
// - Tears of Steel excerpt at 3 resolutions (work/dash/tos_extrait, 352 frames, 8 segments),
//   without ABR: the highest, the lowest at 3 s, the highest at 8 s (switch=1). Expected:
//   widths 1920, 854, 1920 on display, at least 3 AV2 inits received by the transmuxer, one
//   buffered range from 0 to the end, all frames transcoded;
// - whole film (work/dash/tos, skipped if absent: SKIP_TOS=1), Shaka's ABR on: start at
//   720 s, playback to the end (734 s), no error and no frame dropped in transcoding, range
//   buffered up to the end. TOS_FULL=1: instead, full playback of the film in Chromium only
//   (12 min 14 s, 367 segments, 17,616 frames), run by hand;
// - 2nd segment failing like a silent WebCodecs (fail=stall, fake client of the demo): Shaka
//   stops playback on error 3018, with the transcoder's message;
// - cropped stream (packages/core/fixtures, 1920×1088 coded, conformance window of 1920×1080):
//   played to the end and displayed in 1920×1080 ;
// - 10-bit stream of the fixtures: Shaka stops on error 3018 with the message of the Av2Error.
// One JSON line per case on standard output; exit code 1 on the first discrepancy.
import { chromium, firefox, webkit } from "playwright";

const BASE = process.env.BASE ?? "http://127.0.0.1:8765";
// Durations: 60 frames at 60 fps (johnny), 25 fps (pedestrian)
const TOS = { clip: "tos", seconds: 734, query: "start=720", tail: true };
// TOS_HEIGHT=800 (with TOS_FULL=1): one representation for the whole film, to measure the peak of
// the WASM heap (docs/memory.md). TOS_BROWSERS=chromium,webkit,firefox: default chromium.
const HEIGHT = process.env.TOS_HEIGHT;
const FULL = { clip: "tos", seconds: 734, segments: 367, frames: 17616, full: true, query: HEIGHT ? `height=${HEIGHT}&quiet=1` : undefined };
const ALL = [
  { clip: "johnny_720p_q160_kf16", seconds: 1 },
  { clip: "pedestrian_1080p_q160_kf16", seconds: 2.4 },
  { clip: "pedestrian_1080p_q160_kf16", seconds: 2.4, query: "neighbor=1" },
  // Start at 1.3 s then back to 0: segment 1 was never loaded, the backward seek
  // forces a reset however far ahead the buffer is (a forward seek depends on it)
  { clip: "pedestrian_1080p_q160_kf16", seconds: 2.4, query: "start=1.3&seek=0", seek: true },
  { clip: "tos_extrait", seconds: 14.667, query: "switch=1", segments: 8, frames: 352, switching: true },
  { clip: "johnny_720p_q160_kf16", seconds: 1, query: "fail=stall", fails: /^Shaka 3018: WebCodecs VideoEncoder gave no answer/ },
  // Screen of 1088 lines: make_dash.py writes the coded size in the manifest (1920×1088), which
  // WebKit refuses on a 1080-line screen (error 4032) before any segment is fetched
  { clip: "crop_1920x1088_to_1080", seconds: 4 / 30, segments: 1, frames: 4, shown: [1920, 1080], screen: { width: 1920, height: 1088 } },
  { clip: "bitdepth10_64x64", seconds: 4 / 30, fails: /^Shaka 3018: AV2 stream is not 8-bit: only 8-bit streams are supported$/ },
  ...(process.env.SKIP_TOS === "1" ? [] : [TOS]),
];
const CASES = process.env.TOS_FULL === "1" ? [FULL] : ALL;
const BROWSERS = [["chromium", chromium], ["webkit", webkit], ["firefox", firefox]].filter(([n]) => process.env.TOS_FULL !== "1" || (process.env.TOS_BROWSERS ?? "chromium").split(",").includes(n));
if (process.env.SKIP_TOS === "1") console.log(JSON.stringify({ clip: "tos", skipped: "work/dash/tos absent" }));
let failed = false;

function check(name, ok, detail) {
  if (!ok) failed = true;
  return ok ? null : `${name}: ${JSON.stringify(detail)}`;
}

for (const [name, type] of BROWSERS) {
  const browser = await type.launch();
  try {
    for (const c of CASES) {
      // 1080p screen: Playwright's WebKit, 1280×720 by default, classes itself among
      // televisions and refuses the 1080p variant (error 4032)
      const screen = c.screen ?? { width: 1920, height: 1080 };
      const page = await browser.newPage({ screen, viewport: screen });
      const logs = [];
      page.on("pageerror", (e) => logs.push(`pageerror ${e.message}`));
      page.on("console", (m) => m.type() === "error" && logs.push(m.text()));
      let s;
      try {
        await page.goto(`${BASE}/demo/shaka.html?auto=1&clip=${c.clip}${c.query ? `&${c.query}` : ""}`);
        await page.waitForFunction(() => window.AV2JS.done, null, { timeout: c.full ? 1_200_000 : 120_000 });
        s = await page.evaluate(() => ({ ...window.AV2JS.summary, error: window.AV2JS.error, priority: window.AV2JS.priority, list: window.AV2JS.segments, seekAfter: window.AV2JS.seekAfter, status: document.getElementById("status").textContent }));
      } catch (e) {
        s = { error: e.message.slice(0, 300) };
      }
      const b = s.buffered ?? [];
      const errors = c.fails ? [
        check("error 3018", c.fails.test(s.error ?? ""), s.error),
        check("shown", s.status === s.error, s.status),
      ].filter(Boolean) : [
        check("error", !s.error && !s.errors?.length, s.error ?? s.errors),
        check("SourceBuffer", s.sourceBuffers?.length > 0 && s.sourceBuffers.every((t) => /avc1/.test(t) && !/av02/.test(t)), s.sourceBuffers),
        // After a seek outside the buffer, Shaka empties it: the range no longer starts at 0. On the
        // whole film, Shaka also frees what is far behind the playhead (bufferBehind, 30 s)
        check("buffer", b.length === 1 && (c.seek || c.tail || c.full || Math.abs(b[0][0]) < 0.02) && Math.abs(b[0][1] - c.seconds) < 0.02, b),
        ...(c.seek || c.tail
          ? [...(c.seek ? [check("reset", s.resets >= 1, s.resets)] : []), check("decoded", s.decoded > 0, s.decoded)]
          : [
              check("segments", s.list?.length === (c.segments ?? 4), s.list?.length),
              check("frames", s.frames === (c.frames ?? 60), s.frames),
              check("reset", s.resets === 0, s.resets),
              // WebKit: at least 55 out of 60 (11/12); 351 out of 352 measured for the excerpt
              check("decoded", name === "webkit" ? s.decoded >= Math.floor((c.frames ?? 60) * 11 / 12) : s.decoded === (c.frames ?? 60), s.decoded),
              ...(c.shown ? [check("displayed size", s.videoWidth === c.shown[0] && s.videoHeight === c.shown[1], [s.videoWidth, s.videoHeight])] : []),
              ...(c.switching ? [
                // Firefox first reports a width of 24 px, before the first frame
                check("widths", JSON.stringify(s.widths?.filter((w) => w >= 100)) === "[1920,854,1920]", s.widths),
                check("inits", s.inits >= 3, s.inits),
              ] : []),
            ]),
        check("dropped (transcoding)", (s.list ?? []).every((x) => x.dropped === 0), s.list?.map((x) => x.dropped)),
      ].filter(Boolean);
      console.log(JSON.stringify({
        browser: name, version: browser.version(), peak_mib: s.peak_mib, memory_mib: s.memory_mib, clip: c.clip, query: c.query ?? "", shaka: s.shaka, priority: s.priority,
        codec: s.list?.[0]?.codec, seekAfter: s.seekAfter, segments: s.list?.length, frames: s.frames, resets: s.resets, decoded: s.decoded,
        // Frames the browser says it presented (requestVideoFrameCallback), one second after the end
        presented: s.one_second_later?.presented.presentedFrames,
        dropped: s.dropped, inits: s.inits, widths: s.widths, shown: c.shown ? [s.videoWidth, s.videoHeight] : undefined, error: c.fails ? s.error : undefined, perSegment: c.seek ? s.list?.map((x) => x.frames) : undefined, seekAfter: s.seekAfter, ok: errors.length === 0, errors, logs,
      }));
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
process.exit(failed ? 1 : 0);
