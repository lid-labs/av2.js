// Live player of the home page: Shaka Player with the av2.js transmuxer, on the Tears of Steel
// excerpt. Paths are those of the assembled site (scripts/build_site.sh).
import { registerAv2Transmuxer } from "./av2js/shaka-plugin/dist/index.js";

const SHAKA_URL = new URL("./vendor/shaka-player/shaka-player.compiled.js", import.meta.url);
const WORKER_URL = new URL("./av2js/core/dist/transcode-worker.js", import.meta.url);
const MANIFEST_URL = new URL("./streams/tos_extrait/manifest.mpd", import.meta.url);
// Codec string of the excerpt's highest rendition; any H.264 encoder will do (Baseline included)
const AV2_TYPE = 'video/mp4; codecs="av02.0004M"';
const H264_CONFIG = { codec: "avc1.42001f", width: 320, height: 240 };

const $ = (id) => document.getElementById(id);
const setStatus = (text) => { $("status").textContent = text; };

function hasNativeAv2() {
  // iPhone Safari only exposes ManagedMediaSource
  const MS = self.MediaSource ?? self.ManagedMediaSource;
  return !!MS && MS.isTypeSupported(AV2_TYPE);
}

async function canEncodeH264() {
  if (typeof VideoEncoder === "undefined") return false;
  try {
    return !!(await VideoEncoder.isConfigSupported(H264_CONFIG)).supported;
  } catch {
    return false;
  }
}

/** Says which path this browser takes: "native", "software", or null when the stream cannot play. */
async function detectSupport() {
  const base = "inline-flex items-center gap-2 px-4 py-2 rounded-lg border text-sm font-medium font-mono ";
  const show = (classes, text) => {
    $("codec-status").className = base + classes;
    $("codec-status-text").textContent = text;
  };
  if (hasNativeAv2()) {
    show("bg-smoke border-ash text-green-400", "Your browser decodes AV2 natively: Shaka plays the stream without av2.js.");
    return "native";
  }
  if (await canEncodeH264()) {
    show("bg-accent/10 border-accent/25 text-accent-light", "No AV2 decoder in this browser — av2.js decodes in software (WebAssembly + WebCodecs).");
    return "software";
  }
  show("bg-smoke border-ash text-red-400", "AV2 playback unavailable: this browser has no WebCodecs H.264 encoder.");
  return null;
}

/** Shaka Player is a classic script (it sets window.shaka): loaded only when the player is. */
function loadShaka() {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SHAKA_URL.href;
    script.onload = () => resolve(self.shaka);
    script.onerror = () => reject(new Error("Shaka Player failed to load"));
    document.head.append(script);
  });
}

/** Status text of a failure: a Shaka error by its code (and cause), anything else by its message. */
function describe(error) {
  if (typeof error?.code !== "number") return `Error: ${error?.message || error}`;
  // 3018: the transcoder failed, its own error is in data[0]
  const cause = error.data?.[0]?.message;
  return `Error: Shaka ${error.code}${cause ? ` — ${cause}` : ""}`;
}

async function loadStream(path) {
  const video = $("player");
  try {
    setStatus("Loading AV2 stream…");
    const shaka = await loadShaka();
    registerAv2Transmuxer(shaka, { workerUrl: WORKER_URL });
    const player = new shaka.Player();
    await player.attach(video);
    player.addEventListener("error", (e) => setStatus(describe(e.detail)));
    video.addEventListener("playing", () => setStatus(path === "native" ? "Playing via Shaka Player" : "Playing via Shaka Player + av2.js"), { once: true });
    await player.load(MANIFEST_URL.href);
    // Muted, so autoplay is allowed; if the browser still refuses, the controls remain
    video.play().catch(() => setStatus("Press play to start."));
  } catch (e) {
    // A failed load both fires the event above and rejects: same text either way
    setStatus(describe(e));
  }
}

// Nothing is loaded or transcoded until the player scrolls into view.
const path = await detectSupport();
if (path) {
  const section = $("playground");
  if (!("IntersectionObserver" in self)) {
    loadStream(path);
  } else {
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      loadStream(path);
    }, { rootMargin: "200px" });
    observer.observe(section);
  }
} else {
  setStatus("");
}
