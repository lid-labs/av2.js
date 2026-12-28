/**
 * Streams the CTC clips never exercise, on the small versioned fixtures of packages/core/fixtures
 * (scripts/make_fixtures.py): the conformance window (cropping) against avmdec, and one typed
 * error per refusal (10-bit, 4:4:4, odd dimensions), and the colour description on flat patches.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { avcCWithColor, sampleWithColor } from "./avc-color.js";
import { AV2Decoder } from "./decoder.js";
import type { Binary, ColorDescription, DecodedFrame } from "./decoder.js";
import { Av2Error, isAv2Error } from "./errors.js";
import { splitObus } from "./av2-sample.js";
import { FMP4Demuxer, parseInit } from "./fmp4-demuxer.js";
import type { EncoderConfig, EncoderFactory } from "./h264-encoder.js";
import { SegmentTranscoder } from "./segment-transcoder.js";

interface Fixture { width: number; height: number; frames: number; avmdec: string }

const DIR = new URL("../fixtures/", import.meta.url);
const INDEX = JSON.parse(readFileSync(new URL("fixtures.json", DIR), "utf8")) as Record<string, Fixture>;

/** Init segment (up to the first moof) and the single media segment that follows. */
function load(name: string): { init: Uint8Array; segment: Uint8Array; meta: Fixture } {
  const mp4 = new Uint8Array(readFileSync(new URL(name, DIR)));
  const moof = Buffer.from(mp4).indexOf("moof") - 4;
  return { init: mp4.subarray(0, moof), segment: mp4.subarray(moof), meta: INDEX[name]! };
}

/** FNV-1a of the frames in output order, as bench/fnv_file.c computes it on the avmdec output. */
function hashOf(frames: DecodedFrame[]): string {
  let h = 2166136261;
  for (const f of frames) for (let i = 0; i < f.data.length; i++) h = Math.imul(h ^ f.data[i]!, 16777619) >>> 0;
  return h.toString(16).padStart(8, "0");
}

async function decodeAll(name: string, binary: Binary = "st", threads = 1): Promise<DecodedFrame[]> {
  const { init, segment } = load(name);
  const dec = await AV2Decoder.create({ binary, threads });
  try {
    const frames = new FMP4Demuxer(init).parseSegment(segment).flatMap((s) => dec.decode(s.data, s.cts));
    return [...frames, ...dec.flush()];
  } finally {
    dec.close();
  }
}

/** Encoder that outputs one chunk per frame; records its configurations and the colour of each frame. */
function fakeEncoder(
  avcC = Uint8Array.of(1, 0x64, 0x00, 0x28, 0xff, 0xe0, 0x00), key = Uint8Array.of(0),
): { factory: EncoderFactory; configs: EncoderConfig[]; colors: ColorDescription[] } {
  const configs: EncoderConfig[] = [];
  const colors: ColorDescription[] = [];
  const factory: EncoderFactory = async (config) => {
    configs.push(config);
    let chunks: Awaited<ReturnType<Awaited<ReturnType<EncoderFactory>>["flush"]>> = [];
    return {
      codec: "avc1.640028",
      latencyMode: "quality",
      async encode(frame, timestamp, isKeyframe) {
        colors.push(frame.color);
        chunks.push({ data: isKeyframe ? key : Uint8Array.of(0), timestamp, isKeyframe, description: isKeyframe ? avcC : null });
      },
      async flush() {
        const out = chunks;
        chunks = [];
        return out;
      },
      close() {},
    };
  };
  return { factory, configs, colors };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => { throw new Error("no error thrown"); }, (e: unknown) => e);
}

describe("conformance window", () => {
  const VARIANTS: [Binary, number][] = [["st", 1], ["mt", 4]];
  for (const name of ["crop_1920x1088_to_1080.mp4", "crop_144x112_to_128x96.mp4"]) {
    for (const [binary, threads] of VARIANTS) {
      test(`${name}, ${binary} t${threads}: size of the window, avmdec fingerprint`, async () => {
        const { meta } = load(name);
        const frames = await decodeAll(name, binary, threads);
        expect(frames.length).toBe(meta.frames);
        expect(frames.every((f) => f.width === meta.width && f.height === meta.height)).toBe(true);
        expect(hashOf(frames)).toBe(meta.avmdec);
      });
    }
  }

  test("transcoder: the H.264 encoder and track take the size of the window", async () => {
    const { init, segment, meta } = load("crop_1920x1088_to_1080.mp4");
    expect(new FMP4Demuxer(init).track).toMatchObject({ width: 1920, height: 1088 }); // coded size
    const { factory, configs } = fakeEncoder();
    const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: factory });
    try {
      const r = (await t.transcode(segment))!;
      expect(r.frames).toBe(meta.frames);
      expect(configs).toMatchObject([{ width: 1920, height: 1080 }]);
      const out = Buffer.from(r.init!);
      const entry = out.indexOf("avc1", out.indexOf("stsd"));
      expect([out.readUInt16BE(entry + 28), out.readUInt16BE(entry + 30)]).toEqual([1920, 1080]);
    } finally {
      t.close();
    }
  });
});

describe("memory of the WASM heap", () => {
  test("memoryPeak: above zero, within the memory, never decreasing; reported per segment", async () => {
    const { init, segment } = load("crop_1920x1088_to_1080.mp4");
    const dec = await AV2Decoder.create({ binary: "st" });
    try {
      const before = dec.memoryPeak;
      expect(before).toBeGreaterThan(0);
      for (const s of new FMP4Demuxer(init).parseSegment(segment)) dec.decode(s.data, s.cts);
      dec.flush();
      // The module is shared with the other tests of this file: the peak can only stay or rise.
      // 1920×1088 frames were decoded: more than the 3 MB of one 4:2:0 frame was needed
      expect(dec.memoryPeak).toBeGreaterThanOrEqual(before);
      expect(dec.memoryPeak).toBeGreaterThan(3_000_000);
      expect(dec.memoryPeak).toBeLessThanOrEqual(dec.memorySize);
    } finally {
      dec.close();
    }
    const { factory } = fakeEncoder();
    const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: factory });
    try {
      const r = (await t.transcode(segment))!;
      expect(r.memoryPeak).toBeGreaterThan(3_000_000);
      expect(r.memoryPeak).toBeLessThanOrEqual(r.memorySize);
    } finally {
      t.close();
    }
  });
});

describe("refused streams", () => {
  test("10-bit: unsupported-bit-depth", async () => {
    const error = await rejection(decodeAll("bitdepth10_64x64.mp4"));
    expect(error).toBeInstanceOf(Av2Error);
    expect(isAv2Error(error)).toBe(true);
    expect(error).toMatchObject({ name: "Av2Error", code: "unsupported-bit-depth" });
    expect((error as Error).message).toBe("AV2 stream is not 8-bit: only 8-bit streams are supported");
  });

  test("4:4:4: unsupported-chroma-format", async () => {
    const error = await rejection(decodeAll("yuv444_64x64.mp4"));
    expect(error).toBeInstanceOf(Av2Error);
    expect(error).toMatchObject({ code: "unsupported-chroma-format" });
    expect((error as Error).message).toBe("AV2 stream is not 4:2:0: only 4:2:0 streams are supported");
  });

  test("odd dimensions: decoded as avmdec, refused by the transcoder (unsupported-dimensions)", async () => {
    const { init, segment, meta } = load("odd_65x49.mp4");
    const frames = await decodeAll("odd_65x49.mp4");
    expect(frames.every((f) => f.width === 65 && f.height === 49)).toBe(true);
    expect(hashOf(frames)).toBe(meta.avmdec);

    const { factory, configs } = fakeEncoder();
    const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: factory });
    try {
      const error = await rejection(t.transcode(segment));
      expect(error).toBeInstanceOf(Av2Error);
      expect(error).toMatchObject({ code: "unsupported-dimensions" });
      expect((error as Error).message).toBe("odd dimensions (65×49) are not supported");
      expect(configs).toEqual([]); // refused before any encoder is created
    } finally {
      t.close();
    }
  });

  test("the decoder works again after a refusal and a reset", async () => {
    const bad = load("yuv444_64x64.mp4");
    const good = load("crop_144x112_to_128x96.mp4");
    const dec = await AV2Decoder.create({ binary: "st" });
    try {
      const samples = new FMP4Demuxer(bad.init).parseSegment(bad.segment);
      expect(() => [...samples.flatMap((s) => dec.decode(s.data, s.cts)), ...dec.flush()]).toThrow(Av2Error);
      dec.reset();
      const frames = new FMP4Demuxer(good.init).parseSegment(good.segment).flatMap((s) => dec.decode(s.data, s.cts));
      frames.push(...dec.flush());
      expect(hashOf(frames)).toBe(good.meta.avmdec);
    } finally {
      dec.close();
    }
  });

  test("a corrupted sample: decode-error", async () => {
    const { init, segment } = load("crop_144x112_to_128x96.mp4");
    const dec = await AV2Decoder.create({ binary: "st" });
    try {
      const [first] = new FMP4Demuxer(init).parseSegment(segment);
      const broken = first!.data.slice();
      broken.fill(0xff, 4);
      expect(() => [...dec.decode(broken, 0), ...dec.flush()]).toThrow(expect.objectContaining({ code: "decode-error" }));
    } finally {
      dec.close();
    }
  });
});

describe("colour description", () => {
  interface Colour {
    colour: ColorDescription;
    patches: { size: number; columns: number; ycbcr: number[][] };
    contentInterpretationObu: string;
  }
  const UNSPECIFIED = { primaries: 2, transfer: 2, matrix: 2, fullRange: false };

  /** Transcodes the fixture: colour of the frames given to the encoder, bytes after `colr` + `nclx` in the H.264 init. */
  async function transcoded(name: string): Promise<{ colors: ColorDescription[]; colr: number[] }> {
    const { init, segment } = load(name);
    const { factory, colors } = fakeEncoder();
    const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: factory });
    try {
      const out = (await t.transcode(segment))!.init!;
      const at = Buffer.from(out).indexOf("colrnclx");
      expect(at).toBeGreaterThan(0);
      return { colors, colr: [...out.subarray(at + 8, at + 15)] };
    } finally {
      t.close();
    }
  }

  for (const name of ["colour_bt601_limited.mp4", "colour_bt709_full.mp4", "colour_bt2020_limited.mp4"]) {
    const meta = INDEX[name] as Fixture & Colour;
    const { colour, patches } = meta;

    test(`${name}: colr box of the track given to the encoder and to the H.264 init, patches as encoded`, async () => {
      expect(parseInit(load(name).init).color).toEqual(colour);
      const frames = await decodeAll(name);
      expect(hashOf(frames)).toBe(meta.avmdec);
      // Centre of each patch: Y, Cb and Cr within 2 of the source (flat areas, lossy coding)
      const f = frames[0]!;
      const cw = f.width >> 1;
      const luma = f.width * f.height;
      patches.ycbcr.forEach((want, i) => {
        const x = ((i % patches.columns) + 0.5) * patches.size;
        const y = (Math.floor(i / patches.columns) + 0.5) * patches.size;
        const c = (y >> 1) * cw + (x >> 1);
        const got = [f.data[y * f.width + x]!, f.data[luma + c]!, f.data[luma + cw * (f.height >> 1) + c]!];
        expect(got.every((v, k) => Math.abs(v - want[k]!) <= 2), `patch ${i}: ${got} for ${want}`).toBe(true);
      });
      const { colors, colr } = await transcoded(name);
      expect(colors).toEqual(Array(meta.frames).fill(colour));
      expect(colr).toEqual([0, colour.primaries, 0, colour.transfer, 0, colour.matrix, colour.fullRange ? 0x80 : 0]);
    });

    // av2_mux drops the content interpretation OBU (av2-isobmff forbids it in samples): the MP4
    // decodes as unspecified, and the OBU put back before the frame gives the description
    test(`${name}: the decoder reads the description of a content interpretation OBU`, async () => {
      const { init, segment } = load(name);
      const [sample] = new FMP4Demuxer(init).parseSegment(segment);
      const obus = splitObus(sample!.data);
      const ci = Uint8Array.from(Buffer.from(meta.contentInterpretationObu, "hex"));
      const withCi = Buffer.concat([...obus.slice(0, -1).map((o) => o.bytes), ci, obus.at(-1)!.bytes]);
      const dec = await AV2Decoder.create({ binary: "st" });
      try {
        expect([...dec.decode(sample!.data, 0), ...dec.flush()].map((f) => f.color)).toEqual([UNSPECIFIED]);
        dec.reset();
        expect([...dec.decode(withCi, 0), ...dec.flush()].map((f) => f.color)).toEqual([colour]);
      } finally {
        dec.close();
      }
    });
  }

  test("the colour is written in the SPS of the avcC and of the key frames (WebKit, Firefox)", async () => {
    // What WebKit 27.2 outputs: an SPS without colour in the avcC, and again in each key frame
    const sps = Uint8Array.from(Buffer.from("67640c28ac191a8180868078442350", "hex"));
    const pps = Uint8Array.of(0x68, 0xce, 0x3c, 0x80);
    const avcC = Uint8Array.of(1, 0x64, 0x0c, 0x28, 0xff, 0xe1, 0, sps.length, ...sps, 1, 0, pps.length, ...pps);
    const key = Uint8Array.of(0, 0, 0, sps.length, ...sps, 0, 0, 0, pps.length, ...pps, 0, 0, 0, 2, 0x65, 0x88);
    const { init, segment } = load("colour_bt709_full.mp4");
    const t = await SegmentTranscoder.create(init, { binary: "st", encoderFactory: fakeEncoder(avcC, key).factory });
    try {
      const r = (await t.transcode(segment))!;
      const color: ColorDescription = { primaries: 1, transfer: 1, matrix: 1, fullRange: true };
      const hex = (a: Uint8Array) => Buffer.from(a).toString("hex");
      expect(hex(avcCWithColor(avcC, color))).not.toBe(hex(avcC));
      expect(hex(r.init!)).toContain(hex(avcCWithColor(avcC, color)));
      expect(hex(r.segment)).toContain(hex(sampleWithColor(key, 4, color)));
      expect(hex(r.segment)).not.toContain(hex(sps));
    } finally {
      t.close();
    }
  });

  test("track without a colour description: BT.709 limited range for the encoder and the H.264 init", async () => {
    expect(parseInit(load("crop_144x112_to_128x96.mp4").init).color).toEqual(UNSPECIFIED);
    const { colors, colr } = await transcoded("crop_144x112_to_128x96.mp4");
    expect(colors[0]).toEqual(UNSPECIFIED);
    expect(colr).toEqual([0, 1, 0, 1, 0, 1, 0]);
  });
});
