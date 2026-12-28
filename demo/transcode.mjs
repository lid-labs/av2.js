// Demo and measurement page for transcoding (docs/transcode.md). Served by
// bench/serve.py, which serves demo/, packages/core/dist, packages/core/wasm and work/mp4 with COOP/COEP.
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// file=fixtures/<name>.mp4 reads a versioned fixture (packages/core/fixtures) instead of work/mp4
if (params.get("file")) {
  const file = params.get("file");
  if (![...$("file").options].some((o) => o.value === file)) $("file").add(new Option(file));
  $("file").value = file;
}
const options = { threads: Number(params.get("threads") ?? 4), binary: params.get("binary") || undefined };
const lines = [];
const status = (text, error = false) => { $("status").textContent = text; $("status").className = error ? "error" : ""; };
const log = (obj) => {
  lines.push(JSON.stringify(obj));
  $("out").textContent = lines.join("\n");
  // Served by bench/serve.py: the line also goes to work/results/browser.jsonl (elsewhere: 404 ignored)
  fetch("/results", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ page: "transcode", ...obj }) }).catch(() => {});
};
// For the automated tests (tests/e2e): state readable from the page
const state = (window.AV2JS = { done: false, error: null, segments: [], loops: [] });

function split(mp4) {
  const view = new DataView(mp4.buffer, mp4.byteOffset, mp4.byteLength);
  const moofs = [];
  for (let p = 0; p + 8 <= mp4.length; p += view.getUint32(p)) {
    if (String.fromCharCode(...mp4.subarray(p + 4, p + 8)) === "moof") moofs.push(p);
  }
  return { init: mp4.slice(0, moofs[0]), segments: moofs.map((p, i) => mp4.slice(p, moofs[i + 1] ?? mp4.length)) };
}

import { TranscodeClient } from "../packages/core/dist/transcode-client.js";

const WORKER = new URL("../packages/core/dist/transcode-worker.js", import.meta.url);
const startWorker = () => new TranscodeClient(WORKER);

async function load(file) {
  const res = await fetch(file.startsWith("fixtures/") ? `../packages/core/${file}` : `../work/mp4/${file}`);
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return split(new Uint8Array(await res.arrayBuffer()));
}

const env = () => ({ ua: navigator.userAgent, coi: self.crossOriginIsolated, cores: navigator.hardwareConcurrency });

/** An open MediaSource, attached to the video of the page. */
async function openSource() {
  const MS = self.ManagedMediaSource ?? self.MediaSource;
  const ms = new MS();
  const video = $("video");
  // Without this, Safari does not open a ManagedMediaSource (AirPlay possible)
  video.disableRemotePlayback = true;
  video.src = URL.createObjectURL(ms);
  await new Promise((r) => ms.addEventListener("sourceopen", r, { once: true }));
  return { MS, ms, video };
}

const appendTo = (sb, buf) => new Promise((resolve, reject) => {
  sb.addEventListener("updateend", resolve, { once: true });
  sb.addEventListener("error", () => reject(new Error("SourceBuffer: error")), { once: true });
  sb.appendBuffer(buf);
});

async function play() {
  const file = $("file").value;
  status(`Playing ${file}…`);
  const { init, segments } = await load(file);
  const w = startWorker();
  const ready = await w.init(init, options);
  const { MS, ms, video } = await openSource();
  let sb = null;
  const append = (buf) => appendTo(sb, buf);
  for (const [id, seg] of segments.entries()) {
    const result = await w.transcode(seg);
    if (!sb) sb = ms.addSourceBuffer(`video/mp4; codecs="${result.codec}"`);
    if (result.init) await append(result.init);
    await append(result.segment);
    const line = { file, segment: id, binary: ready.binary, threads: ready.threads, codec: result.codec, frames: result.frames,
      dropped: result.dropped, decode_ms: +result.decodeMs.toFixed(1), total_ms: +result.totalMs.toFixed(1), mse: MS.name };
    state.segments.push(line);
    log(line);
  }
  ms.endOfStream();
  w.close();
  const b = video.buffered;
  state.buffered = [...Array(b.length).keys()].map((i) => [b.start(i), b.end(i)]);
  status(`${segments.length} segments appended, ranges ${JSON.stringify(state.buffered)}. Playing…`);
  await video.play().catch(() => status("Press play (user gesture required)."));
}

/** One measurement: loops over the segments for `seconds`; returns the summary. */
async function measure(file, mode, seconds) {
  status(`Measuring ${mode} on ${file}, ${seconds} s…`);
  const { init, segments } = await load(file);
  const w = startWorker();
  const loops = [];
  try {
    const ready = await w.init(init, options);
    await w.measure(segments, mode, seconds, (l) => {
      const line = { file, mode, binary: ready.binary, threads: ready.threads, loop: l.loop, frames: l.frames,
        ms: +l.ms.toFixed(1), fps: +((l.frames * 1000) / l.ms).toFixed(1), codec: l.codec };
      loops.push(line);
      state.loops.push(line);
    });
    // First pass set apart: compilation and warm-up (plan review, 22/12)
    const rest = loops.slice(1);
    const sum = (k) => rest.reduce((n, l) => n + l[k], 0);
    const summary = { file, mode, binary: ready.binary, threads: ready.threads, seconds, loops: rest.length,
      first_ms: loops[0]?.ms, codec: loops[0]?.codec, fps: rest.length ? +((sum("frames") * 1000) / sum("ms")).toFixed(1) : null,
      fps_min: rest.length ? Math.min(...rest.map((l) => l.fps)) : null, ...env() };
    log(summary);
    status(`${mode}: ${summary.fps} fps (minimum ${summary.fps_min}) over ${rest.length} loops.`);
    return summary;
  } finally {
    w.close();
  }
}

/** ?auto=all: each stream of the list, in the three modes, without a gesture (no playback). */
async function measureAll() {
  const seconds = Number(params.get("seconds") ?? 30);
  // file and mode, if given, restrict the measurement to this stream and this mode
  const files = params.get("file") ? [params.get("file")] : [...$("file").options].map((o) => o.value);
  const modes = params.get("mode") ? [params.get("mode")] : ["decode", "encode", "both"];
  for (const file of files) for (const mode of modes) await measure(file, mode, seconds);
  log({ done: true, ...env() });
}

/** Centre of each flat patch of a colour fixture, read from a canvas on a frame shown after a seek. */
async function shownPatches({ size, columns, rgb }) {
  const video = $("video");
  video.pause();
  await new Promise((resolve) => {
    video.addEventListener("seeked", resolve, { once: true });
    video.currentTime = 0.05; // inside the clip: 4 frames at 30 fps
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(video, 0, 0);
  return rgb.map((_, i) => {
    const x = ((i % columns) + 0.5) * size;
    const y = (Math.floor(i / columns) + 0.5) * size;
    return [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)];
  });
}

/** Puts a fragmented H.264 file of the fixtures in the video as it is, without transcoding. */
async function showReference(name) {
  const res = await fetch(`../packages/core/fixtures/${name}`);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const data = new Uint8Array(await res.arrayBuffer());
  // Codec string from the avcC: profile, constraints and level follow its version byte
  const avcC = data.findIndex((_, i) => String.fromCharCode(...data.subarray(i, i + 4)) === "avcC");
  const codec = "avc1." + [...data.subarray(avcC + 5, avcC + 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const { ms } = await openSource();
  await appendTo(ms.addSourceBuffer(`video/mp4; codecs="${codec}"`), data);
  ms.endOfStream();
}

/**
 * ?auto=patches&file=fixtures/colour_<name>.mp4: the colours shown for the transcoded fixture,
 * then for its H.264 reference (x264, same colour description) in the same video element.
 * `worst` is the largest difference between the two: a browser that manages colours (Safari)
 * shows neither at the R'G'B' values of the source, whose distance is `worst_source`.
 */
async function measurePatches() {
  await play();
  const name = $("file").value.replace("fixtures/", "");
  const { patches, colour, reference } = (await (await fetch("../packages/core/fixtures/fixtures.json")).json())[name];
  const shown = await shownPatches(patches);
  await showReference(reference);
  const wanted = await shownPatches(patches);
  const distance = (to) => Math.max(...shown.flatMap((px, i) => px.map((v, k) => Math.abs(v - to[i][k]))));
  state.patches = { file: name, colour, codec: state.segments[0]?.codec, source: patches.rgb, reference: wanted, shown,
    worst: distance(wanted), worst_source: distance(patches.rgb) };
  log({ ...state.patches, ...env() });
  status(`Largest difference from the H.264 reference: ${state.patches.worst} (from the source colours: ${state.patches.worst_source}).`);
}

const run = (f) => () => f().then(() => { state.done = true; }, (e) => {
  state.error = e.message; state.done = true; status(e.message, true);
});
state.api = { startWorker, load };
$("play").onclick = run(play);
$("measure").onclick = run(() => measure($("file").value, $("mode").value, Number($("seconds").value)));
if (params.get("auto") === "all") run(measureAll)();
if (params.get("auto") === "patches") run(measurePatches)();
