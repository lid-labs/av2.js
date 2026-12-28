/**
 * Fragmented MP4 demuxer for an AV2 track (`av02`), as a DASH or HLS player receives it:
 * the initialization segment, then the media segments one by one.
 *
 * mp4box.js reads the sample table of each fragment (cts, dts, sync). It knows
 * neither `av02` nor `av2C`: the track, its dimensions and its configuration are read by hand from
 * the initialization segment.
 */

import { createFile, MP4BoxBuffer } from "mp4box";
import type { ISOFile, Sample } from "mp4box";
import { parseAv2C, rebuildSample } from "./av2-sample.js";
import type { Obu } from "./av2-sample.js";
import type { ColorDescription } from "./decoder.js";
import { Av2Error, isAv2Error } from "./errors.js";

export interface Av2Track {
  trackId: number;
  /** Unit of the sample timestamps, in ticks per second */
  timescale: number;
  width: number;
  height: number;
  /** Payload of the `av2C` box */
  av2C: Uint8Array;
  /**
   * Colour description of the `colr` box (type nclx) of the sample entry, null without one.
   * In MP4 it is the only one: av2-isobmff forbids the content interpretation OBU in samples.
   */
  color: ColorDescription | null;
}

export interface Av2Sample {
  /** Temporal unit in Annex B, ready for `AV2Decoder.decode` */
  data: Uint8Array;
  /** Presentation timestamp, in ticks of `Av2Track.timescale` */
  cts: number;
  dts: number;
  duration: number;
  isSync: boolean;
}

interface Box {
  type: string;
  /** Start of the content, after the box header */
  start: number;
  end: number;
}

function children(b: Uint8Array, start: number, end: number): Box[] {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Box[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    let size = view.getUint32(pos);
    let hdr = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(pos + 8));
      hdr = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < hdr || pos + size > end) throw new Error(`malformed box at byte ${pos}`);
    const type = String.fromCharCode(b[pos + 4]!, b[pos + 5]!, b[pos + 6]!, b[pos + 7]!);
    out.push({ type, start: pos + hdr, end: pos + size });
    pos += size;
  }
  return out;
}

function child(b: Uint8Array, parent: Box, type: string): Box {
  const found = children(b, parent.start, parent.end).find((c) => c.type === type);
  if (!found) throw new Error(`no ${type} box in ${parent.type}`);
  return found;
}

/** Fixed size of a VisualSampleEntry after its box header (ISO/IEC 14496-12). */
const VISUAL_SAMPLE_ENTRY_SIZE = 78;

/** First track whose sample entry is `av02`, read from the initialization segment. */
export function parseInit(init: Uint8Array): Av2Track {
  const view = new DataView(init.buffer, init.byteOffset, init.byteLength);
  const moov = children(init, 0, init.length).find((c) => c.type === "moov");
  if (!moov) throw new Error("init segment without moov");
  for (const trak of children(init, moov.start, moov.end).filter((c) => c.type === "trak")) {
    const mdia = child(init, trak, "mdia");
    const stsd = child(init, child(init, child(init, mdia, "minf"), "stbl"), "stsd");
    const entries = children(init, stsd.start + 8, stsd.end);
    const types = entries.map((e) => e.type);
    if (!types.includes("av02") && !types.includes("au02")) continue;
    // A single entry: av2_demux reinjects the configuration when the entry changes from one
    // sample to the next, a path that none of our streams exercises.
    if (entries.length !== 1) throw new Error(`AV2 track with ${entries.length} sample entries: not supported`);
    const entry = entries[0]!;
    if (entry.type === "au02") throw new Error("in-band configuration (au02): not supported");
    const av2C = children(init, entry.start + VISUAL_SAMPLE_ENTRY_SIZE, entry.end).find((c) => c.type === "av2C");
    if (!av2C) throw new Error("av02 entry without av2C");
    const tkhd = child(init, trak, "tkhd");
    const mdhd = child(init, mdia, "mdhd");
    // tkhd and mdhd: version on 1 byte, dates on 32 bits in version 0 and 64 bits in version 1
    const at = (box: Box, v0: number, v1: number) => {
      const off = init[box.start] === 1 ? v1 : v0;
      if (box.start + off + 4 > box.end) throw new Error(`${box.type} box too short`);
      return off;
    };
    if (entry.start + 28 > entry.end) throw new Error("av02 entry too short");
    // ColourInformationBox (ISO/IEC 14496-12): colour type, three 16-bit code points, range bit
    const colr = children(init, entry.start + VISUAL_SAMPLE_ENTRY_SIZE, entry.end).find(
      (c) => c.type === "colr" && c.end - c.start >= 11 && view.getUint32(c.start) === 0x6e636c78, // nclx
    );
    return {
      trackId: view.getUint32(tkhd.start + at(tkhd, 12, 20)),
      timescale: view.getUint32(mdhd.start + at(mdhd, 12, 20)),
      width: view.getUint16(entry.start + 24),
      height: view.getUint16(entry.start + 26),
      av2C: init.slice(av2C.start, av2C.end),
      color: colr ? {
        primaries: view.getUint16(colr.start + 4),
        transfer: view.getUint16(colr.start + 6),
        matrix: view.getUint16(colr.start + 8),
        fullRange: (init[colr.start + 10]! & 0x80) !== 0,
      } : null,
    };
  }
  throw new Error("no av02 track");
}

/**
 * Decode time of the first fragment of a media segment: the `tfdt` of the track in its first
 * `moof`, in ticks; null without one.
 */
function firstDecodeTime(segment: Uint8Array, trackId: number): number | null {
  const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
  // Top level read by hand, up to the first moof: a segment cut in its mdat stays mp4box's to judge
  let moof: Box | null = null;
  for (let pos = 0; pos + 8 <= segment.length && !moof; ) {
    const size = view.getUint32(pos);
    if (size < 8 || pos + size > segment.length) return null;
    if (view.getUint32(pos + 4) === 0x6d6f6f66) moof = { type: "moof", start: pos + 8, end: pos + size };
    pos += size;
  }
  if (!moof) return null;
  for (const traf of children(segment, moof.start, moof.end).filter((c) => c.type === "traf")) {
    const boxes = children(segment, traf.start, traf.end);
    const tfhd = boxes.find((c) => c.type === "tfhd");
    const tfdt = boxes.find((c) => c.type === "tfdt");
    if (!tfhd || !tfdt || tfhd.end - tfhd.start < 8 || view.getUint32(tfhd.start + 4) !== trackId) continue;
    // Version on 1 byte and 3 bytes of flags, then the time on 64 bits (version 1) or 32
    const wide = segment[tfdt.start] === 1;
    if (tfdt.end - tfdt.start < (wide ? 12 : 8)) return null;
    return wide ? Number(view.getBigUint64(tfdt.start + 4)) : view.getUint32(tfdt.start + 4);
  }
  return null;
}

/**
 * A malformed MP4 fails in many ways, some inside mp4box (TypeError, RangeError): one typed error
 * for all of them.
 */
function invalidContainer<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    if (isAv2Error(e)) throw e;
    throw new Av2Error("invalid-container", `malformed MP4: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * @example
 * ```ts
 * const demuxer = new FMP4Demuxer(initSegment);
 * for (const s of demuxer.parseSegment(mediaSegment)) decoder.decode(s.data, s.cts);
 * ```
 */
export class FMP4Demuxer {
  readonly track: Av2Track;
  private readonly init: Uint8Array;
  private readonly config: Obu[];
  private file!: ISOFile;
  private offset = 0;
  private first = true;
  private pending: Sample[] = [];
  private error: string | null = null;
  /** Decode time the next contiguous segment starts at; null before the first sample */
  private nextDts: number | null = null;

  constructor(init: Uint8Array) {
    this.init = init.slice();
    this.track = invalidContainer(() => parseInit(this.init));
    this.config = invalidContainer(() => parseAv2C(this.track.av2C));
    invalidContainer(() => this.reset());
  }

  /**
   * Starts again from the initialization segment alone, before a non-contiguous segment (seek, resume).
   * Recreates the mp4box reader: after a step back in the same instance, it returns wrong
   * cts (fragment 0 read after 2: cts 48 instead of 0, measured on mp4box 2.5.0).
   */
  reset(): void {
    this.file = createFile();
    this.file.onError = (module, message) => {
      this.error = `${module}: ${message}`;
    };
    this.file.onReady = () => {
      this.file.setExtractionOptions(this.track.trackId, undefined, { nbSamples: Number.MAX_SAFE_INTEGER });
      this.file.start();
    };
    this.file.onSamples = (_id, _user, samples) => {
      this.pending.push(...samples);
    };
    this.offset = 0;
    this.first = true;
    this.pending = [];
    this.error = null;
    this.nextDts = null;
    this.append(this.init);
  }

  /**
   * Samples of a media segment (moof + mdat), in decoding order.
   * A segment that does not start where the previous one ended (seek, missing segment) is read
   * as after `reset()`: mp4box reads the `tfdt` of the first fragment of an instance only and
   * would give it the times of a contiguous segment (issue #72).
   * Throws an `Av2Error` (`invalid-container`) on a malformed segment; call `reset()` after it.
   */
  parseSegment(segment: Uint8Array): Av2Sample[] {
    return invalidContainer(() => this.samplesOf(segment));
  }

  private samplesOf(segment: Uint8Array): Av2Sample[] {
    const start = firstDecodeTime(segment, this.track.trackId);
    if (start !== null && this.nextDts !== null && start !== this.nextDts) this.reset();
    this.append(segment);
    const samples = this.pending;
    this.pending = [];
    const out = samples.map((s) => {
      if (!s.data) throw new Error(`sample ${s.number} without data`);
      const data = rebuildSample(s.data, this.config, s.is_sync, this.first);
      this.first = false;
      return { data, cts: s.cts, dts: s.dts, duration: s.duration, isSync: s.is_sync };
    });
    // After the copy: releaseUsedSamples erases the data of the returned samples
    const last = samples.at(-1);
    if (last) {
      this.file.releaseUsedSamples(this.track.trackId, last.number + 1);
      this.nextDts = last.dts + last.duration;
    }
    return out;
  }

  private append(bytes: Uint8Array): void {
    const copy = bytes.slice();
    this.file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(copy.buffer, this.offset));
    this.offset += copy.byteLength;
    if (this.error) throw new Error(`mp4box: ${this.error}`);
  }
}
