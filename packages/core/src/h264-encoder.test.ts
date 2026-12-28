/**
 * Choice of latency mode and profile, on a fake VideoEncoder (Node has no WebCodecs).
 * Based on the fallback tests of hevc.js (h264-encoder.test.ts, MIT, same author). The real
 * encoder is exercised by tests/e2e/transcode.mjs.
 */
import { afterEach, expect, test, vi } from "vitest";
import type { DecodedFrame } from "./decoder.js";
import { __resetEncoderChoice, createH264Encoder, EncoderStalledError, outputColor, videoColorSpace } from "./h264-encoder.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  __resetEncoderChoice();
});

interface Fake {
  /** Modes refused as on Firefox Mac: configure accepts, flush rejects (hevc.js #406) */
  asyncRefuse?: string[];
  /** Profiles (codec prefix) that reorder frames, as Firefox Linux does in High */
  reorder?: string[];
  /** Queue size reported after each encode */
  queue?: number;
  /** Silent WebCodecs, as a stuck Safari iOS: unanswered promises, no dequeue */
  stall?: "isConfigSupported" | "flush" | "dequeue";
}

function stub(fake: Fake = {}) {
  const configured: VideoEncoderConfig[] = [];
  const frames: VideoFrameBufferInit[] = [];
  class FakeVideoFrame {
    constructor(_data: unknown, readonly init: VideoFrameBufferInit) { frames.push(init); }
    get timestamp() { return this.init.timestamp; }
    close() {}
  }
  class FakeVideoEncoder extends EventTarget {
    state = "unconfigured";
    encodeQueueSize = 0;
    private config!: VideoEncoderConfig;
    private pending: number[] = [];
    private first = true;
    constructor(private readonly init: VideoEncoderInit) { super(); }
    configure(config: VideoEncoderConfig) {
      configured.push(config);
      this.config = config;
      this.state = "configured";
    }
    encode(frame: FakeVideoFrame) {
      this.pending.push(frame.timestamp);
      this.encodeQueueSize = fake.stall === "dequeue" ? this.pending.length : fake.queue ?? 0;
      if (fake.queue && fake.stall !== "dequeue") setTimeout(() => { this.encodeQueueSize = 0; this.dispatchEvent(new Event("dequeue")); }, 5);
    }
    flush() {
      if (fake.stall === "flush") return new Promise<void>(() => {});
      if (fake.asyncRefuse?.includes(this.config.latencyMode ?? "")) {
        const e = new Error("The given encoding is not supported.");
        e.name = "EncodingError";
        (this.init.error as (e: Error) => void)(e);
        this.state = "closed";
        return Promise.reject(e);
      }
      const out = this.pending;
      this.pending = [];
      if (fake.reorder?.some((p) => this.config.codec.startsWith(p)) && out.length > 2) [out[1], out[2]] = [out[2]!, out[1]!];
      for (const timestamp of out) {
        const chunk = { timestamp, byteLength: 1, type: timestamp === 0 ? "key" : "delta", copyTo: (d: Uint8Array) => d.set([9]) };
        const meta = this.first ? { decoderConfig: { codec: this.config.codec, description: Uint8Array.of(1, 0x64, 0, 0x28) } } : undefined;
        this.first = false;
        (this.init.output as (c: unknown, m: unknown) => void)(chunk, meta);
      }
      return Promise.resolve();
    }
    close() { this.state = "closed"; }
    static isConfigSupported(config: VideoEncoderConfig) {
      if (fake.stall === "isConfigSupported") return new Promise(() => {});
      return Promise.resolve({ supported: true, config });
    }
  }
  vi.stubGlobal("VideoFrame", FakeVideoFrame);
  vi.stubGlobal("VideoEncoder", FakeVideoEncoder);
  return { configured, frames };
}

const frame = (w = 1280, h = 720): DecodedFrame => ({
  width: w, height: h, timestamp: 0, data: new Uint8Array((w * h * 3) / 2),
  color: { primaries: 2, transfer: 2, matrix: 2, fullRange: false },
});
const config = { width: 1280, height: 720, fps: 60 };

test("without WebCodecs: explicit error", async () => {
  await expect(createH264Encoder(config)).rejects.toThrow(/VideoEncoder is missing/);
});

test("quality first, in High, 0.1 bit per pixel", async () => {
  const { configured } = stub();
  const enc = await createH264Encoder(config);
  expect([enc.codec, enc.latencyMode]).toEqual(["avc1.640028", "quality"]);
  expect(configured.at(-1)).toMatchObject({ bitrate: Math.round(1280 * 720 * 60 * 0.1), latencyMode: "quality", avc: { format: "avc" } });
});

test("level according to size: 4.2 at 1080p", async () => {
  stub();
  expect((await createH264Encoder({ width: 1920, height: 1080, fps: 25 })).codec).toBe("avc1.64002a");
});

test("quality refused after the fact (flush rejected): realtime", async () => {
  stub({ asyncRefuse: ["quality"] });
  const enc = await createH264Encoder(config);
  expect(enc.latencyMode).toBe("realtime");
});

test("B-frames in High: fallback to Baseline", async () => {
  stub({ reorder: ["avc1.64"] });
  const enc = await createH264Encoder(config);
  expect([enc.codec, enc.latencyMode]).toEqual(["avc1.42e028", "quality"]);
});

test("all refused: error naming each attempt, and the choice is not remembered", async () => {
  stub({ asyncRefuse: ["quality", "realtime"] });
  await expect(createH264Encoder(config)).rejects.toThrow(/avc1.640028 quality, avc1.640028 realtime, avc1.42e028 quality, avc1.42e028 realtime/);
  vi.unstubAllGlobals();
  stub();
  expect((await createH264Encoder(config)).latencyMode).toBe("quality");
});

test("the choice is made once per context", async () => {
  const { configured } = stub();
  await createH264Encoder(config);
  const n = configured.length;
  await createH264Encoder(config);
  expect(configured.length).toBe(n + 1); // only the configure of the encoder itself
});

test("encode waits for dequeue when the queue exceeds 1; flush returns chunks and avcC", async () => {
  stub({ queue: 2 });
  const enc = await createH264Encoder(config);
  let returned = false;
  const p = enc.encode(frame(), 0, true).then(() => { returned = true; });
  await Promise.resolve();
  expect(returned).toBe(false);
  await p;
  await enc.encode(frame(), 16_667, false);
  const chunks = await enc.flush();
  expect(chunks.map((c) => [c.timestamp, c.isKeyframe, c.description !== null])).toEqual([[0, true, true], [16_667, false, false]]);
  expect(await enc.flush()).toEqual([]);
});

// Stuck Safari iOS 27.2 (docs/shaka-plugin.md, "Ruled out"): without a timeout, these waits
// never return. Removing a withTimeout from h264-encoder.ts makes the related test fail.
test.each(["isConfigSupported", "flush"] as const)("WebCodecs silent during the choice (%s): error in 5 s, without trying the other configurations", async (stall) => {
  vi.useFakeTimers();
  const { configured } = stub({ stall });
  const p = createH264Encoder(config);
  const done = expect(p).rejects.toThrow(EncoderStalledError);
  await vi.advanceTimersByTimeAsync(5_000);
  await done;
  await expect(p).rejects.toThrow(/no answer for 5 s .*avc1.640028.*restarting the browser/);
  expect(configured.length).toBeLessThanOrEqual(1);
});

test("queue stuck without dequeue: encode returns an error in 10 s", async () => {
  vi.useFakeTimers();
  stub({ stall: "dequeue" });
  const enc = await createH264Encoder(config);
  await enc.encode(frame(), 0, true);
  const p = enc.encode(frame(), 16_667, false);
  const done = expect(p).rejects.toThrow(/no answer for 10 s \(encode avc1.640028 quality\)/);
  await vi.advanceTimersByTimeAsync(9_999);
  let settled = false;
  p.catch(() => {}).finally(() => { settled = true; });
  await Promise.resolve();
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await done;
});

test("segment flush without an answer: error in 10 s", async () => {
  vi.useFakeTimers();
  stub();
  const enc = await createH264Encoder(config);
  // Block the flush of the already created encoder
  (enc as unknown as { encoder: { flush: () => Promise<void> } }).encoder.flush = () => new Promise(() => {});
  const p = enc.flush();
  const done = expect(p).rejects.toThrow(/no answer for 10 s \(flush avc1.640028 quality\)/);
  await vi.advanceTimersByTimeAsync(10_000);
  await done;
});

test("colour description: WebCodecs names, BT.709 for what WebCodecs cannot name", () => {
  const bt709 = { primaries: "bt709", transfer: "bt709", matrix: "bt709" };
  expect(videoColorSpace({ primaries: 6, transfer: 6, matrix: 6, fullRange: false }))
    .toEqual({ primaries: "smpte170m", transfer: "smpte170m", matrix: "smpte170m", fullRange: false });
  expect(videoColorSpace({ primaries: 1, transfer: 1, matrix: 1, fullRange: true })).toEqual({ ...bt709, fullRange: true });
  expect(videoColorSpace({ primaries: 2, transfer: 2, matrix: 2, fullRange: false })).toEqual({ ...bt709, fullRange: false });
  // Each code point on its own: PQ and the identity matrix (RGB) become BT.709, the range is kept
  expect(outputColor({ primaries: 5, transfer: 13, matrix: 0, fullRange: false })).toEqual({ primaries: 5, transfer: 13, matrix: 1, fullRange: false });
  expect(outputColor({ primaries: 9, transfer: 16, matrix: 9, fullRange: true })).toEqual({ primaries: 9, transfer: 1, matrix: 9, fullRange: true });
  // 8-bit BT.2020 (issue #74): code points kept for the colr box and the VUI, WebCodecs names for the frame
  const bt2020 = { primaries: 9, transfer: 14, matrix: 9, fullRange: false };
  expect(outputColor(bt2020)).toEqual(bt2020);
  expect(videoColorSpace(bt2020)).toEqual({ primaries: "bt2020", transfer: "bt709", matrix: "bt2020-ncl", fullRange: false });
});

test("the VideoFrame carries the colour description of the decoded frame", async () => {
  const { frames } = stub();
  const enc = await createH264Encoder(config);
  await enc.encode({ ...frame(), color: { primaries: 6, transfer: 6, matrix: 6, fullRange: true } }, 0, true);
  expect(frames.at(-1)!.colorSpace).toEqual({ primaries: "smpte170m", transfer: "smpte170m", matrix: "smpte170m", fullRange: true });
  enc.close();
});
