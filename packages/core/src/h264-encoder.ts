/**
 * H.264 encoder through WebCodecs: decoded I420 frame → EncodedVideoChunk.
 *
 * Based on hevc.js (packages/core/src/h264-encoder.ts, commit 4b2204f, MIT license, same author):
 * profile chosen by resolution, bitrate of 0.1 bit per pixel, avc format, latency mode
 * chosen by an empty encode. Changes, measured by the plan review of PR C
 * (Chrome 159 and Firefox 162 on Mac M4 Pro, Playwright's Firefox 157, 22/12/2026):
 * - `quality` first: in `realtime`, Chrome Mac drops frames without an error when the bitrate
 *   is tight (CrowdRun 1080p at 3 Mbit/s: 60 outputs for 120 frames; hevc.js#442);
 * - B-frame probe: Firefox on Linux reorders in the High profile, not in Baseline;
 * - the 8-bit I420 frame goes as is into the VideoFrame, without per-pixel conversion;
 * - wait for `dequeue` when the queue exceeds 1: the next sample is decoded
 *   while the encoder works, and memory stays bounded;
 * - maximum delay on every WebCodecs wait (`EncoderStalledError`).
 */

import type { ColorDescription, DecodedFrame } from "./decoder.js";

export interface EncoderConfig {
  width: number;
  height: number;
  fps: number;
  /** Bits per second; default 0.1 bit per pixel */
  bitrate?: number;
}

export interface EncodedChunk {
  data: Uint8Array;
  /** µs, that of the VideoFrame */
  timestamp: number;
  isKeyframe: boolean;
  /** avcC given by the encoder with this chunk, if there is one */
  description: Uint8Array | null;
}

/** What the transcoder needs; a fake encoder implements it in the tests. */
export interface FrameEncoder {
  readonly codec: string;
  readonly latencyMode: string;
  /** Returns when the encoder can take the next frame. */
  encode(frame: DecodedFrame, timestampUs: number, keyFrame: boolean): Promise<void>;
  /** Waits for encoding to finish and returns the chunks produced since the previous flush. */
  flush(): Promise<EncodedChunk[]>;
  close(): void;
}

export type EncoderFactory = (config: EncoderConfig) => Promise<FrameEncoder>;

// CICP code points (ITU-T H.273) given to WebCodecs under their names. Left out: the identity
// matrix (RGB, not the 4:2:0 frames we encode), PQ and HLG, which belong to the 10-bit streams
// the decoder refuses. BT.2020 is kept: an 8-bit SDR stream can declare it (issue #74). Its
// names are in the WebCodecs specification but not in the DOM types of TypeScript, hence the
// strings; its 10-bit transfer (14) is the curve of BT.709, the only name WebCodecs has for it.
const PRIMARIES: Record<number, string> = { 1: "bt709", 5: "bt470bg", 6: "smpte170m", 9: "bt2020" };
const TRANSFER: Record<number, string> = { 1: "bt709", 6: "smpte170m", 13: "iec61966-2-1", 14: "bt709" };
const MATRIX: Record<number, string> = { 1: "bt709", 5: "bt470bg", 6: "smpte170m", 9: "bt2020-ncl" };

/**
 * Colour description given to the H.264 output for a source one: each code point WebCodecs
 * cannot name, unspecified (2) included, becomes BT.709 (1). The range is kept.
 */
export function outputColor(source: ColorDescription): ColorDescription {
  return {
    primaries: source.primaries in PRIMARIES ? source.primaries : 1,
    transfer: source.transfer in TRANSFER ? source.transfer : 1,
    matrix: source.matrix in MATRIX ? source.matrix : 1,
    fullRange: source.fullRange,
  };
}

/** `colorSpace` of the VideoFrame for a source colour description. */
export function videoColorSpace(source: ColorDescription): VideoColorSpaceInit {
  const c = outputColor(source);
  return {
    primaries: PRIMARIES[c.primaries]!, transfer: TRANSFER[c.transfer]!, matrix: MATRIX[c.matrix]!, fullRange: c.fullRange,
  } as VideoColorSpaceInit;
}

const LATENCY_MODES = ["quality", "realtime"] as const;
type LatencyMode = (typeof LATENCY_MODES)[number];
type Profile = "high" | "baseline";

/** Level according to size: 4.0 up to 720p, 4.2 up to 1080p, 5.1 beyond. */
function pickCodec(width: number, height: number, profile: Profile): string {
  const pixels = width * height;
  const level = pixels > 2073600 ? "33" : pixels > 921600 ? "2a" : "28";
  return `avc1.${profile === "high" ? "6400" : "42e0"}${level}`;
}

function buildConfig(c: EncoderConfig, mode: LatencyMode, profile: Profile): VideoEncoderConfig {
  return {
    codec: pickCodec(c.width, c.height, profile),
    width: c.width,
    height: c.height,
    bitrate: c.bitrate ?? Math.round(c.width * c.height * c.fps * 0.1),
    framerate: c.fps,
    hardwareAcceleration: "no-preference",
    latencyMode: mode,
    avc: { format: "avc" },
  };
}

/**
 * Maximum delays. Safari iOS 27.2 was seen with a WebCodecs inert until it was restarted:
 * `isConfigSupported` and `flush` unanswered, queue growing without `dequeue` or error
 * (docs/shaka-plugin.md, "Ruled out"). The probes answer in under 100 ms; a segment of
 * 16 1080p frames encodes in under 500 ms on iPhone 16: the delays leave some margin.
 */
const PROBE_TIMEOUT_MS = 5_000;
const WORK_TIMEOUT_MS = 10_000;

/** WebCodecs did not answer in time: the wait is given up. */
export class EncoderStalledError extends Error {
  constructor(step: string, ms: number) {
    super(`WebCodecs VideoEncoder gave no answer for ${ms / 1000} s (${step}): restarting the browser may be enough`);
    this.name = "EncoderStalledError";
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, step: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new EncoderStalledError(step, ms)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/**
 * Does this mode really encode? `isConfigSupported` and `configure` are not enough: Firefox
 * Mac accepts `realtime` then closes the encoder with an EncodingError, with no frame (hevc.js #406).
 * An empty flush right after `configure` detects it, without encoding a frame.
 */
async function encodesAtAll(config: VideoEncoderConfig): Promise<boolean> {
  let failed = false;
  let encoder: VideoEncoder | null = null;
  try {
    const support = await withTimeout(VideoEncoder.isConfigSupported(config), PROBE_TIMEOUT_MS, `isConfigSupported ${config.codec}`);
    if (support.supported !== true) return false;
    encoder = new VideoEncoder({ output: () => {}, error: () => { failed = true; } });
    encoder.configure(config);
    await withTimeout(encoder.flush(), PROBE_TIMEOUT_MS, `empty flush ${config.codec} ${config.latencyMode}`);
    return encoder.state === "configured" && !failed;
  } catch (error) {
    // A silent encoder will not answer the next configuration any better: stop here
    if (error instanceof EncoderStalledError) throw error;
    return false;
  } finally {
    try { encoder?.close(); } catch { /* already closed */ }
  }
}

/** Encodes 6 gray frames and tells whether the chunks come out of order (B-frames). */
async function reorders(config: VideoEncoderConfig): Promise<boolean> {
  const out: number[] = [];
  const encoder = new VideoEncoder({ output: (c) => out.push(c.timestamp), error: () => {} });
  try {
    encoder.configure(config);
    const { width, height } = config;
    const gray = new Uint8Array(width * height + 2 * ((width + 1) >> 1) * ((height + 1) >> 1)).fill(128);
    for (let i = 0; i < 6; i++) {
      const vf = new VideoFrame(gray, { format: "I420", codedWidth: width, codedHeight: height, timestamp: i * 40_000 });
      encoder.encode(vf, { keyFrame: i === 0 });
      vf.close();
    }
    await withTimeout(encoder.flush(), PROBE_TIMEOUT_MS, `B-frame probe ${config.codec} ${config.latencyMode}`);
    return out.some((t, i) => i > 0 && t < out[i - 1]!);
  } finally {
    try { encoder.close(); } catch { /* already closed */ }
  }
}

/**
 * Mode and profile kept for this context (page or worker), once: a refusal is a
 * property of the engine, not of the resolution (hevc.js #406, measured at 720p, 1080p and 4K).
 */
let choice: Promise<{ mode: LatencyMode; profile: Profile }> | null = null;

/** For the tests: forgets the choice. */
export function __resetEncoderChoice(): void {
  choice = null;
}

function chooseOnce(c: EncoderConfig): Promise<{ mode: LatencyMode; profile: Profile }> {
  choice ??= (async () => {
    const refused: string[] = [];
    for (const profile of ["high", "baseline"] as const) {
      for (const mode of LATENCY_MODES) {
        const config = buildConfig(c, mode, profile);
        if (!(await encodesAtAll(config))) {
          refused.push(`${config.codec} ${mode}`);
          continue;
        }
        if (profile === "high" && (await reorders(config))) {
          refused.push(`${config.codec} ${mode} (B-frames)`);
          break; // same profile in realtime: move on to Baseline
        }
        return { mode, profile };
      }
    }
    throw new Error(`no usable H.264 configuration: ${refused.join(", ")}`);
  })();
  // A failure is not remembered: a new attempt makes the choice again
  choice.catch(() => { choice = null; });
  return choice;
}

class H264Encoder implements FrameEncoder {
  readonly codec: string;
  readonly latencyMode: string;
  private readonly encoder: VideoEncoder;
  private chunks: EncodedChunk[] = [];
  private error: Error | null = null;
  private wake: (() => void) | null = null;

  constructor(config: VideoEncoderConfig) {
    this.codec = config.codec;
    this.latencyMode = config.latencyMode ?? "quality";
    this.encoder = new VideoEncoder({
      output: (chunk, metadata) => this.output(chunk, metadata),
      // Never throw here (task outside any stack): encode and flush report it
      error: (e) => {
        this.error = e instanceof Error ? e : new Error(String(e));
        this.wake?.();
      },
    });
    this.encoder.configure(config);
  }

  async encode(frame: DecodedFrame, timestampUs: number, keyFrame: boolean): Promise<void> {
    this.check();
    const vf = new VideoFrame(frame.data, {
      format: "I420",
      codedWidth: frame.width,
      codedHeight: frame.height,
      timestamp: timestampUs,
      colorSpace: videoColorSpace(frame.color),
    });
    try {
      this.encoder.encode(vf, { keyFrame });
    } finally {
      vf.close();
    }
    while (this.encoder.encodeQueueSize > 1 && !this.error) {
      try {
        await withTimeout(new Promise<void>((resolve) => {
          this.wake = resolve;
          this.encoder.addEventListener("dequeue", () => resolve(), { once: true });
        }), WORK_TIMEOUT_MS, `encode ${this.codec} ${this.latencyMode}`);
      } finally {
        this.wake = null;
      }
    }
    this.check();
  }

  async flush(): Promise<EncodedChunk[]> {
    try {
      await withTimeout(this.encoder.flush(), WORK_TIMEOUT_MS, `flush ${this.codec} ${this.latencyMode}`);
    } catch (error) {
      if (error instanceof EncoderStalledError) throw error;
      throw new Error(`VideoEncoder.flush (${this.codec}, ${this.latencyMode}): ${describe(this.error ?? error)}`);
    }
    this.check();
    const out = this.chunks;
    this.chunks = [];
    return out;
  }

  close(): void {
    try { this.encoder.close(); } catch { /* already closed */ }
  }

  private check(): void {
    if (this.error) throw new Error(`VideoEncoder (${this.codec}, ${this.latencyMode}): ${describe(this.error)}`);
  }

  private output(chunk: EncodedVideoChunk, metadata?: EncodedVideoChunkMetadata): void {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    const desc = metadata?.decoderConfig?.description;
    let description: Uint8Array | null = null;
    if (desc) {
      const view = ArrayBuffer.isView(desc)
        ? new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength)
        : new Uint8Array(desc);
      description = view.slice();
    }
    this.chunks.push({ data, timestamp: chunk.timestamp, isKeyframe: chunk.type === "key", description });
  }
}

/** WebCodecs encoder; the first call of the context chooses mode and profile (≈ 100 ms). */
export const createH264Encoder: EncoderFactory = async (config) => {
  if (typeof VideoEncoder === "undefined") throw new Error("WebCodecs VideoEncoder is missing");
  const { mode, profile } = await chooseOnce(config);
  return new H264Encoder(buildConfig(config, mode, profile));
};
