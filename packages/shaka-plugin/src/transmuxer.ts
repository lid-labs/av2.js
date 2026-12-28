/**
 * Shaka transmuxer (`shaka.extern.Transmuxer`): AV2 fMP4 segments → H.264 fMP4, transcoded in
 * the @av2js/core worker. Behaviours of Shaka 5.3.10 it relies on
 * (docs/shaka-plugin.md):
 * - `transmux` may return `{data, init}`: Shaka appends `init` then `data`; an empty buffer is
 *   not appended. The avcC only exists after the first encoded chunk: the AV2 init therefore
 *   returns an empty buffer, and the H.264 init goes out with the first media segment;
 * - Shaka reads timescale and tfdt from the original AV2 stream: the output keeps the same scale;
 * - Shaka creates and destroys instances to probe `isSupported` and `convertCodecs`: the
 *   constructor does nothing, the worker is born on the first `transmux`.
 */

import { TranscodeClient } from "@av2js/core/client";
import type { WorkerTranscoderOptions } from "@av2js/core/client";

export interface Av2TransmuxerConfig extends WorkerTranscoderOptions {
  /** URL of `@av2js/core/transcode-worker` (dist/transcode-worker.js) */
  workerUrl: string | URL;
}

/** What the transmuxer expects from the worker client (TranscodeClient; replaceable in tests). */
export type ClientFactory = (workerUrl: string | URL) => Pick<TranscodeClient, "init" | "transcode" | "reset" | "close">;

/** Result of `transmux`: Shaka ≥ 5.3 accepts `{data, init}`. */
export type TransmuxOutput = Uint8Array | { data: Uint8Array; init: Uint8Array };

// Fields read from shaka.media.SegmentReference; null for an initialization segment
interface SegmentReference {
  startTime: number;
  endTime: number;
}

const AV2_MIME = /^video\/mp4\s*;.*codecs\s*=\s*"?\s*av02/i;
/**
 * String declared to Shaka in place of AV2. It is used for `addSourceBuffer` and
 * MediaCapabilities, before any encoding: High profile, level 4.0 (1080p at 30 fps). Chromium,
 * WebKit and Firefox accept that it differs from the real avcC (measured on 22 December 2026, docs/shaka-plugin.md).
 */
export const DECLARED_CODECS = "avc1.640028";
// Gap tolerated between the end of a segment and the start of the next one before calling it a seek (s)
const JUMP_TOLERANCE = 1e-3;

export function isAv2Mime(mimeType: string): boolean {
  // Muxed audio and video (codecs="av02…,mp4a…"): a single output track, refused
  return AV2_MIME.test(mimeType) && !/codecs\s*=\s*"?[^"]*,/i.test(mimeType);
}

function bytesOf(data: BufferSource): Uint8Array {
  return ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
}

function equal(a: Uint8Array, b: Uint8Array | null): boolean {
  if (!b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export class Av2Transmuxer {
  private client: ReturnType<ClientFactory> | null = null;
  // AV2 init of the current transcoder, H.264 init produced for it, end of the last segment
  private av2Init: Uint8Array | null = null;
  private h264Init: Uint8Array | null = null;
  private lastEnd: number | null = null;

  constructor(
    private readonly mimeType: string,
    private readonly config: Av2TransmuxerConfig,
    private readonly createClient: ClientFactory = (url) => new TranscodeClient(url),
    /** Wraps a transcoding failure into a Shaka error (registerAv2Transmuxer) */
    private readonly wrapError: (error: unknown) => unknown = (error) => error,
  ) {}

  destroy(): void {
    this.client?.close();
    this.client = null;
    this.av2Init = this.h264Init = null;
    this.lastEnd = null;
  }

  isSupported(mimeType: string, contentType?: string): boolean {
    return (contentType == null || contentType === "video") && isAv2Mime(mimeType);
  }

  convertCodecs(_contentType: string, mimeType: string): string {
    return isAv2Mime(mimeType) ? `video/mp4; codecs="${DECLARED_CODECS}"` : mimeType;
  }

  getOriginalMimeType(): string {
    return this.mimeType;
  }

  async transmux(
    data: BufferSource,
    _stream: unknown,
    reference: SegmentReference | null,
    _duration?: number,
    _contentType?: string,
  ): Promise<TransmuxOutput> {
    try {
      return await this.run(bytesOf(data), reference);
    } catch (error) {
      throw this.wrapError(error);
    }
  }

  private async run(bytes: Uint8Array, reference: SegmentReference | null): Promise<TransmuxOutput> {
    if (!reference) return this.init(bytes);
    if (!this.client) throw new Error("[av2.js/shaka] media segment received before the init segment");
    // Seek: the demuxer and the encoder start over
    if (this.lastEnd !== null && Math.abs(reference.startTime - this.lastEnd) > JUMP_TOLERANCE) {
      await this.client.reset();
    }
    this.lastEnd = reference.endTime;
    const result = await this.client.transcode(bytes);
    if (!result) return new Uint8Array(0);
    if (!result.init) return result.segment;
    this.h264Init = result.init.slice();
    return { data: result.segment, init: result.init };
  }

  private async init(bytes: Uint8Array): Promise<Uint8Array> {
    // Same init as before (Shaka sends it again, for instance after emptying the buffer): the
    // transcoder stays, the H.264 init already produced is returned as is
    if (this.client && equal(bytes, this.av2Init)) return this.h264Init?.slice() ?? new Uint8Array(0);
    this.client ??= this.createClient(this.config.workerUrl);
    const { workerUrl: _, ...options } = this.config;
    const copy = bytes.slice();
    await this.client.init(copy, options);
    this.av2Init = copy;
    this.h264Init = null;
    this.lastEnd = null;
    return new Uint8Array(0);
  }
}
