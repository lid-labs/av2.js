/**
 * Segment transcoder: AV2 fMP4 segment → H.264 fMP4 segment, playable through MSE.
 *
 * Per segment: demux, sample by sample decoding, each frame goes to the encoder as soon as
 * it comes out, decoder drain (closed GOP), then mux. The timestamp of each frame comes from the
 * decoder (the cts of the sample that contained it): nothing is rebuilt in JS.
 */

import { avcCWithColor, sampleWithColor } from "./avc-color.js";
import { AV2Decoder } from "./decoder.js";
import type { ColorDescription, DecodedFrame, DecoderOptions } from "./decoder.js";
import { Av2Error } from "./errors.js";
import { FMP4Demuxer } from "./fmp4-demuxer.js";
import { createH264Encoder, outputColor } from "./h264-encoder.js";
import type { EncodedChunk, EncoderFactory, FrameEncoder } from "./h264-encoder.js";
import { FMP4Muxer } from "./fmp4-muxer.js";
import type { MuxerSample } from "./fmp4-muxer.js";

export interface TranscoderOptions extends DecoderOptions {
  /** H.264 bitrate in bit/s; default 0.1 bit per pixel */
  bitrate?: number;
  /**
   * Encoder to use; default WebCodecs (createH264Encoder)
   * @internal for the tests: the encoder interface is not part of the public API
   */
  encoderFactory?: EncoderFactory;
}

export interface TranscodedSegment {
  /** New H.264 initialization segment, to append before `segment`; null if it has not changed */
  init: Uint8Array | null;
  /** `codecs` string of the H.264, taken from the avcC (`avc1.PPCCLL`) */
  codec: string;
  segment: Uint8Array;
  frames: number;
  /** Frames with no output chunk: the previous one stays displayed in their place */
  dropped: number;
  /** WASM heap after this segment, in bytes: highest end reached, and size of the memory */
  memoryPeak: number;
  memorySize: number;
  /** Time spent in the decoder (synchronous calls) and total time, in ms */
  decodeMs: number;
  totalMs: number;
}

const now = () => performance.now();

/** `avc1.PPCCLL` from the AVCDecoderConfigurationRecord (bytes 1 to 3). */
export function codecFromAvcC(avcC: Uint8Array): string {
  if (avcC.length < 4) throw new Error("avcC too short");
  return "avc1." + [...avcC.subarray(1, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export class SegmentTranscoder {
  private readonly muxer = new FMP4Muxer();
  private avcC: Uint8Array | null = null;
  private color: ColorDescription | null = null;
  private codec = "";

  private constructor(
    private readonly demuxer: FMP4Demuxer,
    private readonly decoder: AV2Decoder,
    private readonly encoderFactory: EncoderFactory,
    private readonly bitrate: number | undefined,
  ) {}

  static async create(init: Uint8Array, options: TranscoderOptions = {}): Promise<SegmentTranscoder> {
    const demuxer = new FMP4Demuxer(init);
    const decoder = await AV2Decoder.create(options);
    return new SegmentTranscoder(demuxer, decoder, options.encoderFactory ?? createH264Encoder, options.bitrate);
  }

  /** Binary and threads actually chosen by the decoder */
  get binary(): string {
    return this.decoder.binary;
  }

  get threads(): number {
    return this.decoder.threads;
  }

  get timescale(): number {
    return this.demuxer.track.timescale;
  }

  /** Transcodes a media segment (moof + mdat); null if it holds no sample. */
  async transcode(segment: Uint8Array): Promise<TranscodedSegment | null> {
    const t0 = now();
    const samples = this.demuxer.parseSegment(segment);
    if (samples.length === 0) return null;
    const { timescale } = this.demuxer.track;
    const toUs = (ticks: number) => Math.round((ticks * 1_000_000) / timescale);
    // New encoder per segment: key frame first, no state from one segment to the next.
    // Created on the first decoded frame: its size is the one displayed (conformance window
    // applied), which the track of the MP4 does not give (av2_mux writes the coded size).
    const out: { encoder: FrameEncoder | null; width: number; height: number; color: ColorDescription | null } =
      { encoder: null, width: 0, height: 0, color: null };
    const ticksOf = new Map<number, number>(); // VideoFrame µs → source ticks
    let decodeMs = 0;
    let frames = 0;
    let chunks: EncodedChunk[];
    try {
      // The colr box of the track wins, as ISOBMFF has it; without one, the description the
      // decoder read in the stream
      const color = (f: DecodedFrame) => this.demuxer.track.color ?? f.color;
      const encodeAll = async (decoded: DecodedFrame[]) => {
        for (const f of decoded) {
          if (!out.encoder) {
            // H.264 4:2:0 as the encoders produce it has even dimensions
            if (f.width % 2 || f.height % 2) {
              throw new Av2Error("unsupported-dimensions", `odd dimensions (${f.width}×${f.height}) are not supported`);
            }
            out.width = f.width;
            out.height = f.height;
            // The colour description of the first frame goes to the init segment
            out.color = outputColor(color(f));
            out.encoder = await this.encoderFactory({
              width: f.width, height: f.height, fps: timescale / samples[0]!.duration, bitrate: this.bitrate,
            });
          }
          const us = toUs(f.timestamp);
          ticksOf.set(us, f.timestamp);
          await out.encoder.encode({ ...f, color: color(f) }, us, frames === 0);
          frames++;
        }
      };
      for (const s of samples) {
        const td = now();
        const decoded = this.decoder.decode(s.data, s.cts);
        decodeMs += now() - td;
        await encodeAll(decoded);
      }
      const td = now();
      const rest = this.decoder.flush();
      decodeMs += now() - td;
      await encodeAll(rest);
      chunks = out.encoder ? await out.encoder.flush() : [];
    } finally {
      out.encoder?.close();
    }

    // Each chunk finds its frame by timestamp, never by position: a frame lost
    // by the encoder lengthens the previous one instead of shifting all the following ones.
    const ticks = chunks.map((c) => {
      const t = ticksOf.get(c.timestamp);
      if (t === undefined) throw new Error(`chunk at ${c.timestamp} µs without a source frame`);
      return t;
    });
    for (let i = 1; i < ticks.length; i++) {
      if (ticks[i]! <= ticks[i - 1]!) throw new Error("H.264 chunks out of order (B-frames): not supported");
    }
    if (!chunks[0]?.isKeyframe) throw new Error("the H.264 segment does not start with a key frame");
    const end = Math.max(...samples.map((s) => s.cts + s.duration));
    const color = out.color!;
    // The colour goes in the SPS too, the ones of the key frames included: the colr box alone
    // is not read by every player
    const raw = chunks.find((c) => c.description)?.description ?? null;
    const desc = raw && avcCWithColor(raw, color);
    const lengthSize = ((desc ?? this.avcC)?.[4] ?? 3) % 4 + 1;
    const muxed: MuxerSample[] = chunks.map((c, i) => ({
      data: c.isKeyframe ? sampleWithColor(c.data, lengthSize, color) : c.data,
      duration: (ticks[i + 1] ?? end) - ticks[i]!,
      isKeyframe: c.isKeyframe,
      compositionTimeOffset: 0,
    }));

    let init: Uint8Array | null = null;
    const sameColor = this.color !== null && (Object.keys(color) as (keyof ColorDescription)[]).every((k) => color[k] === this.color![k]);
    if (desc && (!this.avcC || !equal(desc, this.avcC) || !sameColor)) {
      this.avcC = desc;
      this.color = color;
      this.codec = codecFromAvcC(desc);
      init = this.muxer.generateInit({ width: out.width, height: out.height, timescale, avcC: desc, color });
    }
    if (!this.avcC) throw new Error("the encoder gave no avcC");
    return {
      init,
      codec: this.codec,
      segment: this.muxer.muxSegment(muxed, ticks[0]!),
      frames,
      dropped: frames - chunks.length,
      memoryPeak: this.decoder.memoryPeak,
      memorySize: this.decoder.memorySize,
      decodeMs,
      totalMs: now() - t0,
    };
  }

  /** Before a non-contiguous segment (seek): demuxer and decoder start from scratch. */
  reset(): void {
    this.demuxer.reset();
    this.decoder.reset();
  }

  close(): void {
    this.decoder.close();
  }
}
