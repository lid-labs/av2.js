/**
 * Transcoding module worker (`new Worker(url, { type: "module" })`). The `mt` binary
 * works there: Atomics.wait is allowed in a worker.
 *
 * Messages received, handled one by one in arrival order:
 *   { type: "init", id, init: ArrayBuffer, options?: TranscoderOptions without encoderFactory }
 *   { type: "segment", id, data: ArrayBuffer }
 *   { type: "reset", id }                              before a non-contiguous segment
 *   { type: "measure", id, segments: ArrayBuffer[], mode: "decode" | "encode" | "both", seconds }
 * Messages sent:
 *   { type: "ready", id, binary, threads }
 *   { type: "done", id }                               reset done
 *   { type: "segment", id, result: TranscodedSegment | null }   (buffers transferred)
 *   { type: "loop", id, loop, frames, ms, codec }      one measurement loop; codec: the
 *                                                      encoder string, and its latency mode
 *   { type: "measured", id }
 *   { type: "error", id, message, code? }             code: that of an Av2Error (errors.ts)
 */

import { AV2Decoder } from "./decoder.js";
import type { DecodedFrame } from "./decoder.js";
import { isAv2Error } from "./errors.js";
import { FMP4Demuxer } from "./fmp4-demuxer.js";
import { createH264Encoder } from "./h264-encoder.js";
import { SegmentTranscoder } from "./segment-transcoder.js";
import type { TranscoderOptions } from "./segment-transcoder.js";

type Message =
  | { type: "init"; id: number; init: ArrayBuffer; options?: Omit<TranscoderOptions, "encoderFactory"> }
  | { type: "segment"; id: number; data: ArrayBuffer }
  | { type: "reset"; id: number }
  | { type: "measure"; id: number; segments: ArrayBuffer[]; mode: "decode" | "encode" | "both"; seconds: number };

// Worker context: postMessage with a transfer list (only the DOM lib in tsconfig)
const post = (msg: unknown, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(msg, transfer);

let init: Uint8Array | null = null;
let options: Omit<TranscoderOptions, "encoderFactory"> = {};
let transcoder: SegmentTranscoder | null = null;
let queue: Promise<void> = Promise.resolve();

self.onmessage = (e: MessageEvent<Message>) => {
  const msg = e.data;
  // Serialized: a segment or a reset never interleaves with a transcode in progress
  queue = queue.then(() => handle(msg)).catch((err: unknown) => {
    const code = isAv2Error(err) ? err.code : undefined;
    post({ type: "error", id: msg.id, message: err instanceof Error ? err.message : String(err), code });
  });
};

async function handle(msg: Message): Promise<void> {
  switch (msg.type) {
    case "init": {
      transcoder?.close();
      init = new Uint8Array(msg.init);
      options = msg.options ?? {};
      transcoder = await SegmentTranscoder.create(init, options);
      post({ type: "ready", id: msg.id, binary: transcoder.binary, threads: transcoder.threads });
      return;
    }
    case "segment": {
      if (!transcoder) throw new Error("init expected before segment");
      const result = await transcoder.transcode(new Uint8Array(msg.data));
      const transfer: Transferable[] = [];
      if (result) {
        transfer.push(result.segment.buffer as ArrayBuffer);
        if (result.init) transfer.push(result.init.buffer as ArrayBuffer);
      }
      post({ type: "segment", id: msg.id, result }, transfer);
      return;
    }
    case "reset":
      transcoder?.reset();
      post({ type: "done", id: msg.id });
      return;
    case "measure":
      if (!init) throw new Error("init expected before measure");
      // The mt binary has only 8 workers: a single live decoder during the measurement. After a
      // measurement, send init again before transcoding.
      transcoder?.close();
      transcoder = null;
      await measure(msg.id, init, msg.segments.map((b) => new Uint8Array(b)), msg.mode, msg.seconds);
      post({ type: "measured", id: msg.id });
      return;
  }
}

/**
 * Loops over the segments for at least `seconds` and reports the time of each loop.
 * - decode: demux and decoding only;
 * - encode: encoding only of frames decoded beforehand, segment by segment (upper bound:
 *   free processor);
 * - both: full transcoding, the only figure that matters for real time.
 */
async function measure(id: number, init: Uint8Array, segments: Uint8Array[], mode: string, seconds: number) {
  const start = performance.now();
  const demuxer = new FMP4Demuxer(init);
  const transcoder = mode === "both" ? await SegmentTranscoder.create(init, options) : null;
  const decoder = transcoder ? null : await AV2Decoder.create(options);
  const { timescale } = demuxer.track;
  try {
    for (let loop = 0; loop === 0 || performance.now() - start < seconds * 1000; loop++) {
      demuxer.reset();
      decoder?.reset();
      transcoder?.reset();
      let ms = 0;
      let frames = 0;
      let codec: string | undefined;
      for (const seg of segments) {
        if (transcoder || !decoder) {
          const t = performance.now();
          const r = await transcoder!.transcode(seg);
          ms += performance.now() - t;
          frames += r?.frames ?? 0;
          codec ??= r?.codec;
          continue;
        }
        const t = performance.now();
        const samples = demuxer.parseSegment(seg);
        const decoded: DecodedFrame[] = samples.flatMap((s) => decoder.decode(s.data, s.cts));
        decoded.push(...decoder.flush());
        if (mode === "decode") {
          ms += performance.now() - t;
          frames += decoded.length;
          continue;
        }
        // Size of the decoded frames: the conformance window, not the coded size of the track
        const { width, height } = decoded[0]!;
        const encoder = await createH264Encoder({ width, height, fps: timescale / samples[0]!.duration });
        const te = performance.now();
        for (const [i, f] of decoded.entries()) await encoder.encode(f, Math.round((f.timestamp * 1e6) / timescale), i === 0);
        await encoder.flush();
        ms += performance.now() - te;
        codec ??= `${encoder.codec} ${encoder.latencyMode}`;
        encoder.close();
        frames += decoded.length;
      }
      post({ type: "loop", id, loop, frames, ms, codec });
    }
  } finally {
    decoder?.close();
    transcoder?.close();
  }
}
