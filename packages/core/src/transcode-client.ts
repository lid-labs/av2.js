/**
 * Client of the transcoding worker (`@av2js/core/client`): each message carries an id,
 * which the reply repeats; buffers are copied then transferred, the caller keeps its own.
 * No runtime dependency (neither mp4box nor WASM): loads as is in a page.
 *
 * Protocol: packages/core/src/transcode-worker.ts.
 */

import type { Binary } from "./decoder.js";
import { Av2Error } from "./errors.js";
import type { Av2ErrorCode } from "./errors.js";
import type { TranscodedSegment } from "./segment-transcoder.js";

export { Av2Error, isAv2Error } from "./errors.js";
export type { Av2ErrorCode, Binary, TranscodedSegment };

export interface WorkerTranscoderOptions {
  threads?: number;
  binary?: Binary;
  /** H.264 bitrate in bit/s; default 0.1 bit per pixel */
  bitrate?: number;
}

/** @internal */
export type MeasureMode = "decode" | "encode" | "both";

/** @internal */
export interface MeasureLoop {
  loop: number;
  frames: number;
  ms: number;
  /** Codecs string produced (and latency mode in encode only) */
  codec?: string;
}

interface Pending {
  resolve: (data: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

/**
 * Longest wait for the answer to `init`. A worker that stops while it loads the decoder sends
 * nothing, neither an answer nor an error event: seen in Safari iOS after an "Out of memory"
 * (issue #75). A normal init takes under a second once the files are there; the margin is for
 * the download of the binary (1 MB).
 */
const INIT_TIMEOUT_MS = 30_000;

/** Copy of a buffer into its own ArrayBuffer, transferable without touching the original. */
function own(data: Uint8Array): ArrayBuffer {
  return data.slice().buffer as ArrayBuffer;
}

export class TranscodeClient {
  /** @internal read by the debug log of demo/shaka.mjs */
  readonly worker: Worker;
  private readonly pending = new Map<number, Pending>();
  private next = 0;
  private broken: Error | null = null;
  private onLoop: ((loop: MeasureLoop) => void) | null = null;

  constructor(workerUrl: string | URL) {
    this.worker = new Worker(workerUrl, { type: "module" });
    this.worker.onmessage = ({ data }: MessageEvent<Record<string, unknown>>) => {
      if (data.type === "loop") {
        this.onLoop?.(data as unknown as MeasureLoop);
        return;
      }
      const p = this.pending.get(data.id as number);
      if (!p) return;
      this.pending.delete(data.id as number);
      if (data.type === "error") {
        // An Av2Error of the worker comes back as an Av2Error, with its code
        const message = String(data.message);
        p.reject(data.code ? new Av2Error(data.code as Av2ErrorCode, message) : new Error(message));
      }
      else p.resolve(data);
    };
    // Script not found, module load error: everything pending fails, and everything after it too
    this.worker.onerror = (e: ErrorEvent) => {
      e.preventDefault?.();
      this.fail(new Error(`transcode worker: ${e.message || "failed to load"}`));
    };
  }

  /** AV2 initialization segment: creates the transcoder; returns the chosen binary and threads. */
  async init(init: Uint8Array, options: WorkerTranscoderOptions = {}): Promise<{ binary: Binary; threads: number }> {
    const answer = this.call({ type: "init", init: own(init), options }, true);
    // No answer in time: the worker is given up, as after close()
    const timer = setTimeout(() => {
      this.worker.terminate();
      this.fail(new Error(`transcode worker: no answer to init after ${INIT_TIMEOUT_MS / 1000} s (out of memory?)`));
    }, INIT_TIMEOUT_MS);
    try {
      const r = await answer;
      return { binary: r.binary as Binary, threads: r.threads as number };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Media segment (moof + mdat); null if it holds no sample. */
  async transcode(segment: Uint8Array): Promise<TranscodedSegment | null> {
    const r = await this.call({ type: "segment", data: own(segment) }, true);
    return r.result as TranscodedSegment | null;
  }

  /** Before a non-contiguous segment (seek). */
  async reset(): Promise<void> {
    await this.call({ type: "reset" });
  }

  /**
   * Worker measurement (demo/transcode.html); send `init` again before transcoding afterwards.
   * @internal bench tool of the demo, not part of the public API
   */
  async measure(segments: Uint8Array[], mode: MeasureMode, seconds: number, onLoop: (l: MeasureLoop) => void): Promise<void> {
    this.onLoop = onLoop;
    try {
      await this.call({ type: "measure", segments: segments.map(own), mode, seconds }, true);
    } finally {
      this.onLoop = null;
    }
  }

  close(): void {
    this.worker.terminate();
    this.fail(new Error("transcode worker closed"));
  }

  private call(msg: Record<string, unknown>, transfer = false): Promise<Record<string, unknown>> {
    if (this.broken) return Promise.reject(this.broken);
    const id = this.next++;
    const buffers: Transferable[] = [];
    if (transfer) {
      for (const v of Object.values(msg)) {
        if (v instanceof ArrayBuffer) buffers.push(v);
        else if (Array.isArray(v)) buffers.push(...v.filter((x): x is ArrayBuffer => x instanceof ArrayBuffer));
      }
    }
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...msg, id }, buffers);
    });
  }

  private fail(error: Error): void {
    this.broken ??= error;
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
  }
}
