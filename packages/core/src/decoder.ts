/**
 * AV2 decoder: 8-bit dav2d compiled to WASM (src/av2js/decoder.c, docs/core-wasm.md).
 *
 * Two binaries: `st` (one thread, everywhere) and `mt` (pthreads, needs crossOriginIsolated). One
 * module per binary, loaded once and shared by the decoders: the `mt` binary cannot be
 * freed (256 MiB and 8 workers per module), so `close()` frees the decoder, never the module.
 */

import { Av2Error } from "./errors.js";

export type Binary = "st" | "mt";

export interface DecoderOptions {
  /** dav2d threads, 1 to 8; ignored by the `st` binary. Default: available cores. */
  threads?: number;
  /** Default: `mt` if the page is isolated (crossOriginIsolated) and threads > 1, else `st`. */
  binary?: Binary;
}

/** Colour description of the stream, as CICP code points (ITU-T H.273); 2 means unspecified. */
export interface ColorDescription {
  primaries: number;
  transfer: number;
  matrix: number;
  /** False without a colour description in the stream */
  fullRange: boolean;
}

/**
 * Decoded frame, in I420 without padding: Y (width × height), then U, then V.
 * `width` and `height` are those of the conformance window (cropping) when the stream has one.
 */
export interface DecodedFrame {
  width: number;
  height: number;
  data: Uint8Array;
  /** Timestamp passed to `decode` with the sample that contained the frame */
  timestamp: number;
  color: ColorDescription;
}

/** Exports of the emscripten module (EXPORTED_FUNCTIONS of scripts/build_core_wasm.sh). */
interface Module {
  HEAPU8: Uint8Array;
  UTF8ToString(ptr: number): string;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _av2js_decoder_create(threads: number): number;
  _av2js_decoder_send(dec: number, buf: number, size: number, ts: number): number;
  _av2js_decoder_drain(dec: number): void;
  _av2js_decoder_get_picture(dec: number): number;
  _av2js_decoder_reset(dec: number): void;
  _av2js_decoder_destroy(dec: number): void;
  _av2js_frame_data(dec: number): number;
  _av2js_frame_width(dec: number): number;
  _av2js_frame_height(dec: number): number;
  _av2js_frame_timestamp(dec: number): number;
  _av2js_frame_color(dec: number): number;
  _av2js_dav2d_version(): number;
  _av2js_memory_peak(): number;
}

const MAX_THREADS = 8;

// Return codes of src/av2js/decoder.c for the streams it refuses
const ERR_BIT_DEPTH = -1001;
const ERR_CHROMA = -1002;

function decoderError(code: number): Av2Error {
  if (code === ERR_BIT_DEPTH) {
    return new Av2Error("unsupported-bit-depth", "AV2 stream is not 8-bit: only 8-bit streams are supported");
  }
  if (code === ERR_CHROMA) {
    return new Av2Error("unsupported-chroma-format", "AV2 stream is not 4:2:0: only 4:2:0 streams are supported");
  }
  return new Av2Error("decode-error", `AV2 decoding failed (dav2d error ${code})`);
}
const modules = new Map<Binary, Promise<Module>>();

function loadModule(binary: Binary): Promise<Module> {
  let m = modules.get(binary);
  if (!m) {
    // Literal paths: a bundler follows each one; ../wasm is published next to dist/
    const load =
      binary === "mt"
        ? import("../wasm/mt/av2js_decoder.mjs")
        : import("../wasm/st/av2js_decoder.mjs");
    m = load.then((mod) => mod.default() as Promise<Module>);
    // Load failure: do not keep the rejected promise, a new attempt must reload
    m.catch(() => modules.delete(binary));
    modules.set(binary, m);
  }
  return m;
}

function defaultThreads(): number {
  const n = globalThis.navigator?.hardwareConcurrency ?? 1;
  return Math.max(1, Math.min(MAX_THREADS, n));
}

export class AV2Decoder {
  private handle: number;

  private constructor(
    private readonly m: Module,
    handle: number,
    readonly binary: Binary,
    readonly threads: number,
  ) {
    this.handle = handle;
  }

  static async create(options: DecoderOptions = {}): Promise<AV2Decoder> {
    const wanted = Math.max(1, Math.min(MAX_THREADS, Math.floor(options.threads ?? defaultThreads())));
    const binary = options.binary ?? (globalThis.crossOriginIsolated && wanted > 1 ? "mt" : "st");
    const threads = binary === "st" ? 1 : wanted;
    const m = await loadModule(binary);
    const handle = m._av2js_decoder_create(threads);
    if (!handle) throw new Error("av2js_decoder_create failed");
    return new AV2Decoder(m, handle, binary, threads);
  }

  /** Version of dav2d compiled into the binary. */
  get dav2dVersion(): string {
    return this.m.UTF8ToString(this.m._av2js_dav2d_version());
  }

  /**
   * Highest end of the WASM heap reached so far, in bytes: the memory the binary really needed.
   * Counted per binary, not per decoder: the decoders of a page share one module.
   */
  get memoryPeak(): number {
    return this.m._av2js_memory_peak();
  }

  /** Size of the WASM memory, in bytes: fixed for `mt` (256 MiB), grown on demand for `st`. */
  get memorySize(): number {
    return this.m.HEAPU8.length;
  }

  /**
   * Decodes one temporal unit (a rebuilt MP4 sample). Returns the output frames, in
   * display order: often one, sometimes zero (frames pending) or two.
   * Throws an `Av2Error`; call `reset()` before decoding again.
   */
  decode(data: Uint8Array, timestamp: number): DecodedFrame[] {
    const h = this.live();
    const ptr = this.m._malloc(data.length);
    if (!ptr) throw new Error(`malloc(${data.length}) failed`);
    let r: number;
    try {
      this.m.HEAPU8.set(data, ptr);
      r = this.m._av2js_decoder_send(h, ptr, data.length, timestamp);
    } finally {
      this.m._free(ptr);
    }
    if (r < 0) throw decoderError(r);
    return this.pictures();
  }

  /**
   * Drains the decoder at the end of a segment (closed GOP): returns the frames still pending. Then
   * the decoder only accepts a key frame, that of the next segment.
   */
  flush(): DecodedFrame[] {
    this.m._av2js_decoder_drain(this.live());
    return this.pictures();
  }

  /** Forgets the frames in flight and the sequence header: before a seek, or after an error. */
  reset(): void {
    this.m._av2js_decoder_reset(this.live());
  }

  /** Frees the decoder (not the WASM module, which is shared). */
  close(): void {
    if (this.handle) {
      this.m._av2js_decoder_destroy(this.handle);
      this.handle = 0;
    }
  }

  private live(): number {
    if (!this.handle) throw new Error("decoder closed");
    return this.handle;
  }

  private pictures(): DecodedFrame[] {
    const h = this.handle;
    const out: DecodedFrame[] = [];
    for (;;) {
      const r = this.m._av2js_decoder_get_picture(h);
      if (r === 0) return out;
      if (r < 0) throw decoderError(r);
      const width = this.m._av2js_frame_width(h);
      const height = this.m._av2js_frame_height(h);
      const size = width * height + 2 * ((width + 1) >> 1) * ((height + 1) >> 1);
      const ptr = this.m._av2js_frame_data(h);
      // Copy: the WASM buffer is reused by the next frame
      const c = this.m._av2js_frame_color(h);
      const color = { primaries: c & 0xff, transfer: (c >> 8) & 0xff, matrix: (c >> 16) & 0xff, fullRange: (c >> 24) === 1 };
      out.push({ width, height, data: this.m.HEAPU8.slice(ptr, ptr + size), timestamp: this.m._av2js_frame_timestamp(h), color });
    }
  }
}
