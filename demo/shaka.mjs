// Demo and test of the Shaka plugin (docs/shaka-plugin.md). Served by bench/serve.py, which serves demo/,
// the dist/ of @av2js/core and @av2js/shaka-plugin, shaka-player and work/dash with COOP/COEP.
import { TranscodeClient } from "@av2js/core/client";
import { registerAv2Transmuxer } from "../packages/shaka-plugin/dist/index.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
if (params.get("clip")) {
  // A stream outside the list (the test fixtures of tests/e2e/shaka.mjs) is added to it
  const clip = params.get("clip");
  if (![...$("clip").options].some((o) => o.value === clip)) $("clip").add(new Option(clip));
  $("clip").value = clip;
}
const lines = [];
const status = (text, error = false) => { $("status").textContent = text; $("status").className = error ? "error" : ""; };
const log = (obj) => {
  lines.push(JSON.stringify(obj));
  $("out").textContent = lines.join("\n");
  fetch("/results", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ page: "shaka", ...obj }) }).catch(() => {});
};
// For the automated tests (tests/e2e/shaka.mjs): state readable from the page
const state = (window.AV2JS = { done: false, error: null, segments: [], resets: 0, inits: 0, widths: [], sourceBuffers: [], shakaErrors: [] });

// Types of the SourceBuffers created: avc1 expected (transmuxer active), never av02
const MS = self.ManagedMediaSource ?? self.MediaSource;
const addSourceBuffer = MS.prototype.addSourceBuffer;
MS.prototype.addSourceBuffer = function (type) { state.sourceBuffers.push(type); return addSourceBuffer.call(this, type); };

// ?debug=1: timestamped steps in the page (diagnosis without an inspector, iPhone)
const t0 = performance.now();
const debug = params.get("debug") === "1"
  ? (msg) => log({ debug: msg, ms: Math.round(performance.now() - t0) })
  : () => {};
if (params.get("debug") === "1") {
  self.addEventListener("error", (e) => debug(`page error: ${e.message}`));
  self.addEventListener("unhandledrejection", (e) => debug(`unhandled rejection: ${e.reason?.message ?? e.reason}`));
}

/** Instrumented worker client: every transcoded segment and every reset is recorded. */
function countingClient(url) {
  debug(`worker created: ${url}`);
  const c = new TranscodeClient(url);
  c.worker.addEventListener("error", (e) => debug(`worker error: ${e.message || "loading"}`));
  const init = c.init.bind(c);
  c.init = async (bytes, options) => {
    debug(`init sent (${bytes.length} bytes)`);
    state.inits++;
    const r = await init(bytes, options);
    debug(`init ready: ${r.binary} ${r.threads} threads`);
    return r;
  };
  const transcode = c.transcode.bind(c);
  const reset = c.reset.bind(c);
  c.transcode = async (segment) => {
    debug(`segment sent (${segment.length} bytes)`);
    // fail=stall: the 2nd segment fails like a silent WebCodecs (test of the error display)
    if (params.get("fail") === "stall" && state.segments.length === 1) {
      throw new Error("WebCodecs VideoEncoder gave no answer for 10 s (flush avc1.640028 quality): restarting the browser may be enough");
    }
    const r = await transcode(segment);
    const line = { clip: $("clip").value, segment: state.segments.length, frames: r?.frames ?? 0, dropped: r?.dropped ?? 0,
      codec: r?.codec, init: !!r?.init, total_ms: r ? +r.totalMs.toFixed(1) : 0,
      // WASM heap of the worker: highest end reached so far, and size of the memory (docs/memory.md)
      peak_mib: r ? +(r.memoryPeak / 1048576).toFixed(1) : 0, memory_mib: r ? Math.round(r.memorySize / 1048576) : 0 };
    state.segments.push(line);
    // ?quiet=1 (whole film): segments are sent to the server but not piled up in the page
    if (params.get("quiet") === "1") {
      status(`Segment ${line.segment}: WASM heap peak ${line.peak_mib} MiB of ${line.memory_mib} MiB`);
      fetch("/results", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ page: "shaka", ...line }) }).catch(() => {});
    } else log(line);
    return r;
  };
  c.reset = async () => { state.resets++; return reset(); };
  return c;
}

const handle = registerAv2Transmuxer(shaka, {
  workerUrl: new URL("../packages/core/dist/transcode-worker.js", import.meta.url),
  threads: Number(params.get("threads") ?? 4),
  createClient: countingClient,
});
if (params.get("neighbor") === "1") {
  const E = shaka.transmuxer.TransmuxerEngine;
  // Same slot as the hevc.js plugin: video/mp4 type, APPLICATION priority
  E.registerTransmuxer('video/mp4; codecs="hvc1"', () => ({
    isSupported: (m) => /codecs="?(hev1|hvc1)/i.test(m), convertCodecs: (_c, m) => m, getOriginalMimeType: () => 'video/mp4; codecs="hvc1"',
    transmux: () => Promise.reject(new Error("fake neighbor plugin called")), destroy() {},
  }), E.PluginPriority.APPLICATION);
}
state.priority = handle.priority;

const env = () => ({ ua: navigator.userAgent, coi: self.crossOriginIsolated, cores: navigator.hardwareConcurrency, shaka: shaka.Player.version });

// Waits for position t; the end of playback or a Shaka error (ended promise) interrupts it
const waitTime = (video, t, ended) => Promise.race([ended, (async () => {
  while (!video.ended && (video.paused || video.currentTime <= t)) await new Promise((r) => setTimeout(r, 5));
})()]);

/**
 * Frames the browser shows, counted by requestVideoFrameCallback (issue #24): calls, distinct
 * media times, and the counter of the browser itself. `stop()` ends the count and returns it.
 */
function countPresented(video) {
  const count = { calls: 0, distinct: 0, presentedFrames: null };
  // ?rvfc=0: no callback registered. In Safari the callback itself changes what the counter of
  // the browser says (issue #24)
  if (!video.requestVideoFrameCallback || params.get("rvfc") === "0") return { count, stop: () => ({ ...count }) };
  const times = new Set();
  let handle = 0;
  const onFrame = (_now, meta) => {
    count.calls++;
    times.add(meta.mediaTime);
    count.distinct = times.size;
    count.presentedFrames = meta.presentedFrames;
    handle = video.requestVideoFrameCallback(onFrame);
  };
  handle = video.requestVideoFrameCallback(onFrame);
  return { count, stop: () => { video.cancelVideoFrameCallback(handle); return { ...count }; } };
}

/** totalVideoFrames and droppedVideoFrames of the video element, as Shaka reads them. */
const quality = (video) => {
  const q = video.getVideoPlaybackQuality?.();
  return q ? { total: q.totalVideoFrames, dropped: q.droppedVideoFrames } : null;
};

/**
 * One playback to the end; options: start position, seek once playback has started,
 * forced representation switch (the highest, the lowest at 3 s, the highest at 8 s).
 */
async function play(clip, { start = null, seek = null, switching = false, height = null, replay = false } = {}) {
  status(`Playing ${clip}…`);
  // Counters specific to this playback
  Object.assign(state, { segments: [], resets: 0, inits: 0, widths: [], sourceBuffers: [], shakaErrors: [] });
  const video = $("video");
  const onResize = () => { if (state.widths.at(-1) !== video.videoWidth) state.widths.push(video.videoWidth); };
  video.addEventListener("resize", onResize);
  const player = new shaka.Player();
  await player.attach(video);
  // Seek test: a small buffer, and no 2 s step back on an empty segment (docs/shaka-plugin.md)
  if (seek !== null) player.configure({ streaming: { bufferingGoal: 0.5, rebufferingGoal: 0.1, inaccurateManifestTolerance: 0 } });
  // Forced switch: without ABR (it would override the choice) and with a short buffer (the switch
  // only takes effect beyond what is already buffered)
  if (switching) player.configure({ abr: { enabled: false }, streaming: { bufferingGoal: 2, rebufferingGoal: 0.5 } });
  player.addEventListener("error", (e) => state.shakaErrors.push({ code: e.detail.code, category: e.detail.category, data: String(e.detail.data).slice(0, 300) }));
  if (params.get("debug") === "1") {
    for (const ev of ["loading", "loaded", "buffering", "streaming", "trackschanged"]) {
      player.addEventListener(ev, (e) => debug(`shaka ${ev}${ev === "buffering" ? ` ${e.buffering}` : ""}`));
    }
    for (const ev of ["loadedmetadata", "canplay", "playing", "waiting", "stalled", "error"]) {
      video.addEventListener(ev, () => debug(`video ${ev} (readyState ${video.readyState}, t ${video.currentTime.toFixed(2)})`));
    }
    debug(`MSE: ${self.ManagedMediaSource ? "ManagedMediaSource" : "MediaSource"}, isolated: ${self.crossOriginIsolated}`);
  }
  try {
    debug(`loading ${clip}`);
    await player.load(`../work/dash/${clip}/manifest.mpd`, start ?? undefined);
    const byHeight = () => player.getVariantTracks().sort((a, b) => a.height - b.height);
    if (switching) player.selectVariantTrack(byHeight().at(-1), true);
    // ?height=800: one representation for the whole playback (memory measure), ABR off
    if (height !== null) {
      const track = byHeight().find((t) => t.height === height);
      if (!track) throw new Error(`no ${height}-line representation in ${clip}`);
      player.configure({ abr: { enabled: false } });
      player.selectVariantTrack(track, true);
    }
    // End of playback, or first Shaka error
    const ended = new Promise((resolve, reject) => {
      video.addEventListener("ended", resolve, { once: true });
      // 3018 from the plugin: the original message is in data[0]
      player.addEventListener("error", (e) => {
        const cause = e.detail.data?.[0]?.message;
        reject(new Error(`Shaka ${e.detail.code}${cause ? `: ${cause}` : ""}`));
      }, { once: true });
    });
    ended.catch(() => {}); // awaited below: not an unhandled rejection in the meantime
    const presented = countPresented(video);
    const playing = video.play().catch(() => status("Press play (user gesture required)."));
    if (seek !== null) {
      // Seek after 0.25 s of playback: to enforce the start position, Shaka (PlayheadMover) resets
      // the position every 100 ms while it still has its initial value (0); an earlier seek to 0
      // would be undone
      while (video.paused || video.currentTime <= (start ?? 0) + 0.25) await new Promise((r) => setTimeout(r, 5));
      state.seekAfter = state.segments.length;
      video.currentTime = seek;
    }
    if (switching) {
      await waitTime(video, 3, ended);
      player.selectVariantTrack(byHeight()[0], false);
      await waitTime(video, 8, ended);
      player.selectVariantTrack(byHeight().at(-1), false);
    }
    // An error on the first segment (refused stream): play() never settles, the error ends the wait
    await Promise.race([playing, ended]);
    await ended;
    // Counters at the end and one second later: the one of Safari is late at the end and
    // catches up (issue #24, docs/shaka-plugin.md)
    const atEnd = { quality: quality(video), presented: { ...presented.count } };
    await new Promise((r) => setTimeout(r, 1000));
    const later = { quality: quality(video), presented: presented.stop() };
    // Read before the replay, which would add its own frames and errors
    const st = player.getStats();
    const errors = [...state.shakaErrors];
    // ?replay=1: the same buffered frames played again from 0, without transcoding
    let again = null;
    if (replay) {
      const before = { quality: quality(video), segments: state.segments.length };
      const second = countPresented(video);
      // A Shaka error or a refused play() ends the replay: the first playback keeps its measures
      const done = new Promise((resolve, reject) => {
        video.addEventListener("ended", resolve, { once: true });
        player.addEventListener("error", (e) => reject(new Error(`Shaka ${e.detail.code}`)), { once: true });
      });
      done.catch(() => {});
      try {
        video.currentTime = 0;
        await video.play();
        await done;
        await new Promise((r) => setTimeout(r, 1000));
        const q = quality(video);
        await new Promise((r) => setTimeout(r, 2000)); // Safari: up to 3 s to catch up
        const late = quality(video);
        again = { total: q && q.total - before.quality.total, dropped: q && q.dropped - before.quality.dropped,
          total_3s: late && late.total - before.quality.total,
          presented: second.stop(), transcoded: state.segments.length - before.segments };
      } catch (e) {
        second.stop();
        again = { error: e.message ?? String(e) };
      }
    }
    const b = video.buffered;
    const summary = { clip, start, seek, forced_height: height,
      peak_mib: Math.max(0, ...state.segments.map((l) => l.peak_mib)), memory_mib: state.segments.at(-1)?.memory_mib ?? 0, segments: state.segments.length, frames: state.segments.reduce((n, l) => n + l.frames, 0),
      dropped_transcode: state.segments.reduce((n, l) => n + l.dropped, 0), resets: state.resets, inits: state.inits, widths: state.widths,
      decoded: st.decodedFrames, dropped: st.droppedFrames, width: st.width, height: st.height,
      at_end: atEnd, one_second_later: later, replay: again,
      // Size the browser displays, where width and height above are those of the manifest
      videoWidth: video.videoWidth, videoHeight: video.videoHeight,
      buffered: [...Array(b.length).keys()].map((i) => [+b.start(i).toFixed(3), +b.end(i).toFixed(3)]),
      sourceBuffers: state.sourceBuffers, errors, ...env() };
    state.summary = summary;
    log(summary);
    status(`Done: ${summary.frames} frames transcoded in ${summary.segments} segments, ${summary.decoded} decoded by the browser.`);
    return summary;
  } finally {
    video.removeEventListener("resize", onResize);
    await player.destroy();
  }
}

const num = (k) => (params.get(k) === null ? null : Number(params.get(k)));
const fromUrl = () => play($("clip").value, { start: num("start"), seek: num("seek"), switching: params.get("switch") === "1", height: num("height"),
  replay: params.get("replay") === "1" });

/** ?auto=all: the 4 streams, then start at 1.3 s and back to 0 on PedestrianArea; one line per playback. */
async function playAll() {
  // Test streams only: the Tears of Steel excerpt is not on the temporary site
  const runs = [...$("clip").options].filter((o) => o.value.endsWith("_kf16")).map((o) => [o.value, {}]);
  runs.push(["pedestrian_1080p_q160_kf16", { start: 1.3, seek: 0 }]);
  // replay=1 applies to each playback (issue #24)
  const more = { replay: params.get("replay") === "1" };
  for (const [clip, opts] of runs) {
    $("clip").value = clip;
    await play(clip, { ...opts, ...more }).catch((e) => log({ clip, ...opts, error: e.message ?? String(e.code ?? e), errors: state.shakaErrors, ...env() }));
  }
  log({ done: true, ...env() });
}

const run = (f) => () => f().then(() => { state.done = true; }, (e) => {
  state.error = e.message ?? String(e.code ?? e); state.done = true; status(state.error, true);
});
$("play").onclick = run(fromUrl);
if (params.get("auto") === "1") run(fromUrl)();
if (params.get("auto") === "all") run(playAll)();
