/**
 * Corrupted inputs (issue #25): truncated and damaged init segments, media segments and samples.
 * Each one must end in a result or an `Av2Error`, never in a hang or an untyped error, and the
 * intact stream must decode as avmdec right after, through the same object.
 * The damage is drawn from a seeded generator: the same inputs at every run.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { AV2Decoder } from "./decoder.js";
import type { Binary, DecodedFrame } from "./decoder.js";
import { isAv2Error } from "./errors.js";
import { FMP4Demuxer } from "./fmp4-demuxer.js";
import type { EncoderFactory } from "./h264-encoder.js";
import { SegmentTranscoder } from "./segment-transcoder.js";

const DIR = new URL("../fixtures/", import.meta.url);
const INDEX = JSON.parse(readFileSync(new URL("fixtures.json", DIR), "utf8")) as Record<string, { avmdec: string }>;
const FIXTURES = ["crop_144x112_to_128x96.mp4", "colour_bt601_limited.mp4"];

function load(name: string): { init: Uint8Array; segment: Uint8Array; avmdec: string } {
  const mp4 = new Uint8Array(readFileSync(new URL(name, DIR)));
  const moof = Buffer.from(mp4).indexOf("moof") - 4;
  return { init: mp4.slice(0, moof), segment: mp4.slice(moof), avmdec: INDEX[name]!.avmdec };
}

/** FNV-1a of the frames in output order, as bench/fnv_file.c computes it on the avmdec output. */
function hashOf(frames: DecodedFrame[]): string {
  let h = 2166136261;
  for (const f of frames) for (let i = 0; i < f.data.length; i++) h = Math.imul(h ^ f.data[i]!, 16777619) >>> 0;
  return h.toString(16).padStart(8, "0");
}

/** mulberry32 */
function generator(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Truncations all along the input, then single bit flips and runs of 8 random bytes. */
function damaged(bytes: Uint8Array, seed: number, flips: number, runs: number): Uint8Array[] {
  const random = generator(seed);
  const at = () => Math.floor(random() * bytes.length);
  const out: Uint8Array[] = [];
  for (let n = 0; n < bytes.length; n += Math.max(1, Math.floor(bytes.length / 97))) out.push(bytes.slice(0, n));
  for (let i = 0; i < flips; i++) {
    const b = bytes.slice();
    b[at()]! ^= 1 << Math.floor(random() * 8);
    out.push(b);
  }
  for (let i = 0; i < runs; i++) {
    const b = bytes.slice();
    const start = at();
    for (let k = start; k < Math.min(start + 8, b.length); k++) b[k] = Math.floor(random() * 256);
    out.push(b);
  }
  return out;
}

/** Encoder that records the frames it is given: the transcoder runs without WebCodecs. */
function recorder(): { factory: EncoderFactory; frames: DecodedFrame[] } {
  const frames: DecodedFrame[] = [];
  const avcC = Uint8Array.of(1, 0x64, 0x00, 0x28, 0xff, 0xe0, 0x00);
  const factory: EncoderFactory = async () => {
    let chunks: { data: Uint8Array; timestamp: number; isKeyframe: boolean; description: Uint8Array | null }[] = [];
    return {
      codec: "avc1.640028",
      latencyMode: "quality",
      async encode(frame, timestamp, isKeyframe) {
        frames.push(frame);
        chunks.push({ data: Uint8Array.of(0), timestamp, isKeyframe, description: isKeyframe ? avcC : null });
      },
      async flush() {
        const out = chunks;
        chunks = [];
        return out;
      },
      close() {},
    };
  };
  return { factory, frames };
}

/**
 * An `Av2Error`, or the one refusal of the muxer that damaged timestamps reach (frames out of
 * order). A TypeError out of mp4box, or anything that is not an Error, is a failure.
 */
function expectClean(error: unknown): string {
  if (isAv2Error(error)) return error.code;
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toMatch(/^H\.264 chunks out of order/);
  return "out-of-order";
}

const bump = (counts: Record<string, number>, key: string) => (counts[key] = (counts[key] ?? 0) + 1);

describe.each(FIXTURES)("corrupted inputs: %s", (name) => {
  const { init, segment, avmdec } = load(name);

  test("damaged media segments: a result or a typed error, and the intact one right after", async () => {
    const { factory, frames } = recorder();
    const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: factory });
    const outcomes: Record<string, number> = {};
    try {
      for (const bytes of damaged(segment, 24, 400, 150)) {
        try {
          bump(outcomes, (await t.transcode(bytes)) ? "transcoded" : "no sample");
        } catch (e) {
          bump(outcomes, expectClean(e));
        }
        t.reset();
        frames.length = 0;
        await t.transcode(segment);
        expect(hashOf(frames)).toBe(avmdec);
      }
    } finally {
      t.close();
    }
    // The suite is of no use if the damage stops reaching the demuxer or the decoder
    expect(outcomes["decode-error"]).toBeGreaterThan(100);
    expect(outcomes["invalid-container"]).toBeGreaterThan(5);
  });

  test("damaged init segments: refused with a typed error, or usable", async () => {
    const outcomes: Record<string, number> = {};
    for (const bytes of damaged(init, 7, 400, 0)) {
      let t: SegmentTranscoder;
      try {
        t = await SegmentTranscoder.create(bytes, { binary: "st", encoderFactory: recorder().factory });
      } catch (e) {
        expect(isAv2Error(e)).toBe(true);
        bump(outcomes, `create: ${(e as { code: string }).code}`);
        continue;
      }
      try {
        bump(outcomes, (await t.transcode(segment)) ? "transcoded" : "no sample");
      } catch (e) {
        bump(outcomes, expectClean(e));
      } finally {
        t.close();
      }
    }
    expect(outcomes["create: invalid-container"]).toBeGreaterThan(100);
  });

  test.each<Binary>(["st", "mt"])("damaged samples, %s binary: decode-error or frames, and avmdec right after", async (binary) => {
    const samples = new FMP4Demuxer(init).parseSegment(segment);
    const dec = await AV2Decoder.create({ binary, threads: 4 });
    const decodeWith = (replace: (data: Uint8Array, i: number) => Uint8Array) => {
      dec.reset();
      const frames = samples.flatMap((s, i) => dec.decode(replace(s.data, i), s.cts));
      return [...frames, ...dec.flush()];
    };
    let refused = 0;
    try {
      for (const [i, s] of samples.entries()) {
        for (const bytes of damaged(s.data, 3 + i, binary === "st" ? 150 : 40, binary === "st" ? 60 : 20)) {
          try {
            decodeWith((data, k) => (k === i ? bytes : data));
          } catch (e) {
            expect(e).toMatchObject({ name: "Av2Error", code: "decode-error" });
            refused++;
          }
          expect(hashOf(decodeWith((data) => data))).toBe(avmdec);
        }
      }
    } finally {
      dec.close();
    }
    expect(refused).toBeGreaterThan(100);
  }, 120_000);
});
