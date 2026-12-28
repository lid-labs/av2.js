/**
 * @av2js/shaka-plugin: registers the AV2 transmuxer with Shaka Player (≥ 5.3).
 *
 *   import shaka from "shaka-player";
 *   import { registerAv2Transmuxer } from "@av2js/shaka-plugin";
 *   const av2 = registerAv2Transmuxer(shaka, { workerUrl: "/av2js/transcode-worker.js" });
 *   // … av2.unregister() to remove it
 *
 * Not supported: Shaka's `mediaSource.transmuxWorkerUrl` (the transmux would run in Shaka's
 * worker, where this plugin is not registered).
 */

import { Av2Transmuxer } from "./transmuxer.js";
import type { Av2TransmuxerConfig, ClientFactory } from "./transmuxer.js";

export { Av2Transmuxer, DECLARED_CODECS, isAv2Mime } from "./transmuxer.js";
export type { Av2TransmuxerConfig, ClientFactory, TransmuxOutput } from "./transmuxer.js";

export const AV2_MIME_TYPE = 'video/mp4; codecs="av02"';

/** Subset of `shaka` used here. */
export interface ShakaLike {
  transmuxer: {
    TransmuxerEngine: {
      registerTransmuxer(mimeType: string, plugin: () => unknown, priority: number): void;
      unregisterTransmuxer(mimeType: string, priority: number): void;
      PluginPriority: Record<string, number>;
    };
  };
  /** Absent from a fake shaka: failures are then passed up as they are */
  util?: {
    Error: (new (severity: number, category: number, code: number, ...data: unknown[]) => unknown) & {
      Severity: Record<string, number>;
      Category: Record<string, number>;
      Code: Record<string, number>;
    };
  };
}

export interface RegisterOptions extends Av2TransmuxerConfig {
  /**
   * Shaka priority. Shaka keeps a single transmuxer per type without parameters (`video/mp4`) and
   * per priority: the default, PREFERRED, leaves APPLICATION free, where other `video/mp4` plugins
   * register (the hevc.js one for instance). Shaka probes them all, from the highest priority to
   * the lowest, and keeps the first one that accepts the stream.
   */
  priority?: number;
  /** Replaces the worker client (tests) */
  createClient?: ClientFactory;
}

export interface Av2TransmuxerHandle {
  readonly priority: number;
  /**
   * Frees the slot (`video/mp4`, priority). Shaka exports nothing to tell who holds it:
   * if another plugin has taken it in the meantime, that one is removed.
   */
  unregister(): void;
}

export function registerAv2Transmuxer(shaka: ShakaLike, options: RegisterOptions): Av2TransmuxerHandle {
  const engine = shaka?.transmuxer?.TransmuxerEngine;
  if (!engine || typeof engine.registerTransmuxer !== "function") {
    throw new Error("[av2.js/shaka] shaka.transmuxer.TransmuxerEngine not found (Shaka Player ≥ 5.3 required)");
  }
  if (!options?.workerUrl) throw new Error("[av2.js/shaka] workerUrl is missing (@av2js/core/transcode-worker)");
  const { priority: requested, createClient, ...config } = options;
  const priority = requested ?? engine.PluginPriority.PREFERRED!;
  // Like Shaka's own transmuxers: a failure becomes error 3018 (TRANSMUXING_FAILED), critical,
  // with the original error in data[0]. Without this, Shaka relays an error with no code or category.
  const ShakaError = shaka.util?.Error;
  const wrapError = ShakaError
    ? (error: unknown) => new ShakaError(ShakaError.Severity.CRITICAL!, ShakaError.Category.MEDIA!, ShakaError.Code.TRANSMUXING_FAILED!, error)
    : undefined;
  const factory = () => new Av2Transmuxer(AV2_MIME_TYPE, config, createClient, wrapError);
  engine.registerTransmuxer(AV2_MIME_TYPE, factory, priority);
  return {
    priority,
    unregister() {
      engine.unregisterTransmuxer(AV2_MIME_TYPE, priority);
    },
  };
}
