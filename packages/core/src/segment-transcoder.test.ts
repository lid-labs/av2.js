/**
 * Transcoder under Node, with a fake encoder (no WebCodecs) and the real decoder, on the
 * kf16 streams of work/mp4: timestamps, durations and structure of the H.264 fMP4 read by mp4box.
 * The real encoder is tested in a browser (tests/e2e, docs/transcode.md).
 */
import { existsSync, readFileSync } from "node:fs";
import { createFile, MP4BoxBuffer } from "mp4box";
import type { Sample } from "mp4box";
import { describe, expect, test } from "vitest";
import type { DecodedFrame } from "./decoder.js";
import type { EncodedChunk, EncoderFactory } from "./h264-encoder.js";
import { FMP4Demuxer } from "./fmp4-demuxer.js";
import { codecFromAvcC, SegmentTranscoder } from "./segment-transcoder.js";

const MP4 = new URL("../../../work/mp4/", import.meta.url);
const FILES = ["johnny_720p_q160_kf16.mp4", "pedestrian_1080p_q160_kf16.mp4"];
// Asked for with AV2JS_CORPUS=1 (scripts/test_core_js.sh): then a missing stream fails outright.
// Without the variable (fresh clone, CI) the tests on these streams are not declared.
const CORPUS = process.env.AV2JS_CORPUS === "1";
if (CORPUS && !FILES.every((f) => existsSync(new URL(f, MP4)))) {
  throw new Error("kf16 streams are missing from work/mp4: see docs/core-js.md, 'Reproduce'");
}

// minimal avcC: version 1, High (0x64), compatibility 0, level 4.0 (0x28)
const AVCC = Uint8Array.of(1, 0x64, 0x00, 0x28, 0xff, 0xe0, 0x00);

/** Fake encoder: one chunk per frame, same timestamp; `drop` and `swap` simulate failures. */
function fakeEncoder(opts: { drop?: number; swap?: boolean } = {}): { factory: EncoderFactory; seen: DecodedFrame[] } {
  const seen: DecodedFrame[] = [];
  const factory: EncoderFactory = async () => {
    let chunks: EncodedChunk[] = [];
    let n = 0;
    return {
      codec: "avc1.640028",
      latencyMode: "quality",
      async encode(frame, timestampUs, keyFrame) {
        seen.push(frame);
        if (n++ !== opts.drop) {
          chunks.push({ data: Uint8Array.of(n & 0xff), timestamp: timestampUs, isKeyframe: keyFrame, description: keyFrame ? AVCC : null });
        }
      },
      async flush() {
        if (opts.swap && chunks.length > 2) [chunks[1], chunks[2]] = [chunks[2]!, chunks[1]!];
        const out = chunks;
        chunks = [];
        return out;
      },
      close() {},
    };
  };
  return { factory, seen };
}

function split(mp4: Uint8Array): { init: Uint8Array; segments: Uint8Array[] } {
  const view = new DataView(mp4.buffer, mp4.byteOffset, mp4.byteLength);
  const moofs: number[] = [];
  for (let p = 0; p + 8 <= mp4.length; p += view.getUint32(p)) {
    if (String.fromCharCode(...mp4.subarray(p + 4, p + 8)) === "moof") moofs.push(p);
  }
  return { init: mp4.subarray(0, moofs[0]), segments: moofs.map((p, i) => mp4.subarray(p, moofs[i + 1] ?? mp4.length)) };
}

/** Reads back an H.264 fMP4 (init then segments): samples per segment. */
function readBack(init: Uint8Array, segments: Uint8Array[]): Sample[][] {
  const f = createFile();
  let samples: Sample[] = [];
  f.onReady = (info) => {
    f.setExtractionOptions(info.tracks[0]!.id, undefined, { nbSamples: 1e9 });
    f.start();
  };
  f.onSamples = (_id, _u, s) => samples.push(...s);
  let offset = 0;
  const feed = (b: Uint8Array) => {
    const c = b.slice();
    f.appendBuffer(MP4BoxBuffer.fromArrayBuffer(c.buffer, offset));
    offset += c.length;
  };
  feed(init);
  return segments.map((s) => {
    feed(s);
    const out = samples;
    samples = [];
    return out;
  });
}

function box(type: string, ...payloads: Uint8Array[]): Uint8Array {
  const size = 8 + payloads.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  out.set([...type].map((c) => c.charCodeAt(0)), 4);
  let pos = 8;
  for (const p of payloads) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

/**
 * Rewrites a one-moof segment as two moof + mdat pairs, the second one starting at sample `at`
 * with `dts` as its tfdt and no sync sample. Knows the layout av2_mux writes and nothing else:
 * one traf, one trun with data offset, first sample flags, sample sizes and composition offsets.
 */
function splitFragment(segment: Uint8Array, at: number, dts: number): Uint8Array {
  const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
  const find = (type: string, start: number, end: number) => {
    for (let p = start; p + 8 <= end; p += view.getUint32(p)) {
      if (String.fromCharCode(...segment.subarray(p + 4, p + 8)) === type) return { start: p, end: p + view.getUint32(p) };
    }
    throw new Error(`no ${type} box`);
  };
  const moof = find("moof", 0, segment.length);
  const mdat = find("mdat", moof.end, segment.length);
  const traf = find("traf", moof.start + 8, moof.end);
  const [mfhd, tfhd, tfdt, trun] = [
    find("mfhd", moof.start + 8, moof.end),
    ...["tfhd", "tfdt", "trun"].map((t) => find(t, traf.start + 8, traf.end)),
  ] as [typeof moof, typeof moof, typeof moof, typeof moof];
  if ((view.getUint32(trun.start + 8) & 0xffffff) !== 0x000a05) throw new Error("trun flags are not those of av2_mux");
  if (segment[tfdt.start + 8] !== 0) throw new Error("tfdt is not version 0");
  const count = view.getUint32(trun.start + 12);
  const entries = trun.start + 24; // 8 bytes per sample: size, composition offset
  const sizes = Array.from({ length: count }, (_, i) => view.getUint32(entries + 8 * i));
  const offset = (n: number) => sizes.slice(0, n).reduce((a, b) => a + b, 0);
  const u32 = (...values: number[]) => {
    const b = new Uint8Array(4 * values.length);
    values.forEach((v, i) => new DataView(b.buffer).setUint32(4 * i, v));
    return b;
  };
  const fragment = (from: number, to: number, firstFlags: number, baseDts: number) => {
    const newTrun = box("trun", segment.subarray(trun.start + 8, trun.start + 12), u32(to - from, 0, firstFlags),
      segment.subarray(entries + 8 * from, entries + 8 * to));
    const newMoof = box("moof", segment.subarray(mfhd.start, mfhd.end),
      box("traf", segment.subarray(tfhd.start, tfhd.end), box("tfdt", u32(0, baseDts)), newTrun));
    // data_offset, relative to the start of the moof: the trun is its last box
    new DataView(newMoof.buffer).setUint32(newMoof.length - newTrun.length + 16, newMoof.length + 8);
    return [newMoof, box("mdat", segment.subarray(mdat.start + 8 + offset(from), mdat.start + 8 + offset(to)))];
  };
  const parts = [
    ...fragment(0, at, view.getUint32(trun.start + 20), view.getUint32(tfdt.start + 12)),
    ...fragment(at, count, 0x01010000, dts),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((pos, p) => (out.set(p, pos), pos + p.length), 0);
  return out;
}

test("codecFromAvcC reads profile, compatibility and level", () => {
  expect(codecFromAvcC(AVCC)).toBe("avc1.640028");
});

for (const file of CORPUS ? FILES : []) {
  describe(file, () => {
    const { init, segments } = split(new Uint8Array(readFileSync(new URL(file, MP4))));

    test("4 transcoded segments: timestamps, durations, init only once", async () => {
      const { factory } = fakeEncoder();
      const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: factory });
      try {
        const results = [];
        for (const s of segments) results.push((await t.transcode(s))!);
        expect(results.map((r) => r.frames)).toEqual([16, 16, 16, 12]);
        expect(results.map((r) => r.init !== null)).toEqual([true, false, false, false]);
        expect(results.every((r) => r.codec === "avc1.640028" && r.dropped === 0)).toBe(true);

        const back = readBack(results[0]!.init!, results.map((r) => r.segment));
        const all = back.flat();
        expect(all.map((s) => s.cts)).toEqual([...Array(60).keys()]); // one frame per tick (60 fps, timescale 60)
        expect(all.every((s) => s.duration === 1 && s.cts === s.dts)).toBe(true);
        expect(back.map((seg) => seg.map((s) => s.is_sync))).toEqual(
          back.map((seg) => seg.map((_, i) => i === 0)),
        );
      } finally {
        t.close();
      }
    });

    test("frame lost by the encoder: the previous one lasts longer, the segment keeps its duration", async () => {
      const { factory } = fakeEncoder({ drop: 5 });
      const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: factory });
      try {
        const r = (await t.transcode(segments[0]!))!;
        expect(r.dropped).toBe(1);
        const [seg] = readBack(r.init!, [r.segment]);
        expect(seg!.length).toBe(15);
        expect(seg!.reduce((n, s) => n + s.duration, 0)).toBe(16);
        expect(seg![4]!.duration).toBe(2);
      } finally {
        t.close();
      }
    });

    test("chunks out of order (B-frames): error", async () => {
      const { factory } = fakeEncoder({ swap: true });
      const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: factory });
      try {
        await expect(t.transcode(segments[0]!)).rejects.toThrow(/out of order/);
      } finally {
        t.close();
      }
    });

    test("segment 2, reset, segment 0: each in its place, same frames as in order", async () => {
      const inOrder = fakeEncoder();
      const a = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: inOrder.factory });
      for (const s of segments) await a.transcode(s);
      a.close();

      const jump = fakeEncoder();
      const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: jump.factory });
      try {
        const r2 = (await t.transcode(segments[2]!))!;
        t.reset();
        const r0 = (await t.transcode(segments[0]!))!;
        // Read back separately: mp4box returns wrong cts after a step back (docs/core-js.md)
        const [s2] = readBack(r2.init!, [r2.segment]);
        const [s0] = readBack(r2.init!, [r0.segment]);
        expect(s2!.map((s) => s.cts)).toEqual([...Array(16).keys()].map((i) => 32 + i));
        expect(s0!.map((s) => s.cts)).toEqual([...Array(16).keys()]);
        // Frames handed to the encoder: identical to those of the in-order decode
        const same = (x: DecodedFrame, y: DecodedFrame) => x.timestamp === y.timestamp && Buffer.from(x.data).equals(Buffer.from(y.data));
        const ref = (k: number) => inOrder.seen.slice(16 * k, 16 * k + 16);
        expect(jump.seen.slice(0, 16).every((f, i) => same(f, ref(2)[i]!))).toBe(true);
        expect(jump.seen.slice(16, 32).every((f, i) => same(f, ref(0)[i]!))).toBe(true);
      } finally {
        t.close();
      }
    });

    test("segments 0, 2 then 1 without reset: each one at its own time", async () => {
      const { factory } = fakeEncoder();
      const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: factory });
      try {
        const first = (await t.transcode(segments[0]!))!;
        for (const k of [2, 1]) {
          const r = (await t.transcode(segments[k]!))!;
          // Read back apart: mp4box itself gives wrong cts after a step back
          const [seg] = readBack(first.init!, [r.segment]);
          expect(seg!.map((s) => s.cts)).toEqual([...Array(16).keys()].map((i) => 16 * k + i));
        }
      } finally {
        t.close();
      }
    });

    // hevc.js gave wrong timestamps to segments holding more than one moof (seeks misplaced)
    test("each GOP split over two moof boxes: same samples, same frames, timestamps in place", async () => {
      const plain = new FMP4Demuxer(init);
      const demuxer = new FMP4Demuxer(init);
      const two = segments.map((s) => {
        const samples = plain.parseSegment(s);
        const at = samples.length >> 1;
        const split = splitFragment(s, at, samples[at]!.dts);
        expect(demuxer.parseSegment(split)).toEqual(samples);
        return split;
      });

      const ref = fakeEncoder();
      const a = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: ref.factory });
      for (const s of segments) await a.transcode(s);
      a.close();

      const { factory, seen } = fakeEncoder();
      const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: factory });
      try {
        const results = [];
        for (const s of two) results.push((await t.transcode(s))!);
        expect(results.map((r) => r.frames)).toEqual([16, 16, 16, 12]);
        expect(results.every((r) => r.dropped === 0)).toBe(true);
        const back = readBack(results[0]!.init!, results.map((r) => r.segment));
        // The first cts of each output segment is its tfdt: the cts of the first moof, not the second
        expect(back.map((seg) => seg[0]!.cts)).toEqual([0, 16, 32, 48]);
        expect(back.flat().map((s) => s.cts)).toEqual([...Array(60).keys()]);
        expect(back.flat().every((s) => s.duration === 1 && s.cts === s.dts)).toBe(true);
        expect(back.map((seg) => seg.map((s) => s.is_sync))).toEqual(back.map((seg) => seg.map((_, i) => i === 0)));
        expect(seen.length).toBe(60);
        expect(seen.every((f, i) => f.timestamp === ref.seen[i]!.timestamp && Buffer.from(f.data).equals(Buffer.from(ref.seen[i]!.data)))).toBe(true);
      } finally {
        t.close();
      }
    });

    test("two segments in one buffer (two moof boxes, two key frames): one segment of 32 frames", async () => {
      const ref = fakeEncoder();
      const a = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: ref.factory });
      for (const s of segments) await a.transcode(s);
      a.close();

      const { factory, seen } = fakeEncoder();
      const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: factory });
      try {
        const both = new Uint8Array(segments[1]!.length + segments[2]!.length);
        both.set(segments[1]!);
        both.set(segments[2]!, segments[1]!.length);
        const r = (await t.transcode(both))!;
        expect([r.frames, r.dropped]).toEqual([32, 0]);
        const [seg] = readBack(r.init!, [r.segment]);
        expect(seg!.map((s) => s.cts)).toEqual([...Array(32).keys()].map((i) => 16 + i));
        expect(seg!.every((s) => s.duration === 1 && s.cts === s.dts)).toBe(true);
        expect(seen.every((f, i) => f.timestamp === ref.seen[16 + i]!.timestamp && Buffer.from(f.data).equals(Buffer.from(ref.seen[16 + i]!.data)))).toBe(true);
      } finally {
        t.close();
      }
    });
  });
}
