/**
 * End to end on the test streams (work/, not versioned; README: docs/core-js.md):
 * fragmented MP4 → FMP4Demuxer → AV2Decoder, against avmdec and av2_demux.
 * Writes one JSONL line per decode to $AV2JS_RESULTS, checked by scripts/check_results.py.
 */
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { AV2Decoder } from "./decoder.js";
import type { Binary, DecodedFrame } from "./decoder.js";
import { FMP4Demuxer } from "./fmp4-demuxer.js";
import type { Av2Sample } from "./fmp4-demuxer.js";

const WORK = new URL("../../../work/", import.meta.url);
const MP4 = new URL("mp4/", WORK);
const REF = new URL("results/avmdec_ref.jsonl", WORK);
// The corpus is asked for with AV2JS_CORPUS=1 (scripts/test_core_js.sh sets it): if it is then
// missing, fail outright, never a skipped test that would pass for a success. Without the
// variable (fresh clone, CI) only the versioned fixtures are tested, and this file says so below.
const CORPUS = process.env.AV2JS_CORPUS === "1";
if (CORPUS && (!existsSync(MP4) || !existsSync(REF))) {
  throw new Error("work/mp4 or work/results/avmdec_ref.jsonl is missing: see docs/core-js.md");
}
const files = CORPUS ? readdirSync(MP4).filter((n) => n.endsWith(".mp4")).sort() : [];
const ref = new Map<string, string>(
  !CORPUS ? [] : readFileSync(REF, "utf8").trim().split("\n").map((l) => {
    const r = JSON.parse(l) as { file: string; hash: string };
    return [r.file, r.hash];
  }),
);

/** Initialization segment (up to the first moof) and media segments (moof … up to the next one). */
function split(mp4: Uint8Array): { init: Uint8Array; segments: Uint8Array[] } {
  const view = new DataView(mp4.buffer, mp4.byteOffset, mp4.byteLength);
  const moofs: number[] = [];
  for (let p = 0; p + 8 <= mp4.length; p += view.getUint32(p)) {
    if (String.fromCharCode(...mp4.subarray(p + 4, p + 8)) === "moof") moofs.push(p);
  }
  return {
    init: mp4.subarray(0, moofs[0]),
    segments: moofs.map((p, i) => mp4.subarray(p, moofs[i + 1] ?? mp4.length)),
  };
}

class Fnv {
  h = 2166136261;
  add(data: Uint8Array): void {
    let h = this.h;
    for (let i = 0; i < data.length; i++) h = Math.imul(h ^ data[i]!, 16777619) >>> 0;
    this.h = h;
  }
  get hex(): string {
    return this.h.toString(16).padStart(8, "0");
  }
}

const hashOf = (frames: DecodedFrame[]) => {
  const f = new Fnv();
  for (const fr of frames) f.add(fr.data);
  return f.hex;
};
const sortedCts = (samples: Av2Sample[]) => samples.map((s) => s.cts).sort((a, b) => a - b);
const timestamps = (frames: DecodedFrame[]) => frames.map((f) => f.timestamp);

const VARIANTS: [Binary, number][] = [["st", 1], ["mt", 4]];

for (const name of files) {
  const stem = name.replace(/\.mp4$/, "");
  const ivf = `${stem}.ivf`;
  const { init, segments } = split(new Uint8Array(readFileSync(new URL(name, MP4))));

  describe(stem, () => {
    test("reconstruction identical to av2_demux", () => {
      const demuxer = new FMP4Demuxer(init);
      const tus = segments.flatMap((s) => demuxer.parseSegment(s)).map((s) => s.data);
      const got = Buffer.concat(tus);
      expect(got.equals(readFileSync(new URL(`${stem}.demux.obu`, MP4)))).toBe(true);
    });

    for (const [binary, threads] of VARIANTS) {
      test(`${binary} t${threads} : avmdec hash, continuously and segment by segment`, async () => {
        const dec = await AV2Decoder.create({ binary, threads });
        expect(dec.binary).toBe(binary);
        try {
          const demuxer = new FMP4Demuxer(init);
          const perSegment = segments.map((s) => demuxer.parseSegment(s));
          const all = perSegment.flat();

          // Continuously: a single drain, at the end
          const continuous = all.flatMap((s) => dec.decode(s.data, s.cts));
          continuous.push(...dec.flush());
          expect(continuous.length).toBe(all.length);
          expect(hashOf(continuous)).toBe(ref.get(ivf));
          expect(timestamps(continuous)).toEqual(sortedCts(all));

          // Segment by segment: drain at each fragment end (closed GOP)
          const bySegment: DecodedFrame[] = [];
          for (const samples of perSegment) {
            const frames = samples.flatMap((s) => dec.decode(s.data, s.cts));
            frames.push(...dec.flush());
            expect(frames.length).toBe(samples.length);
            expect(timestamps(frames)).toEqual(sortedCts(samples));
            bySegment.push(...frames);
          }
          expect(hashOf(bySegment)).toBe(ref.get(ivf));

          const line = { file: ivf, variant: binary, threads, frames: continuous.length, hash: hashOf(continuous),
            segments: segments.length, segment_frames: perSegment.map((s) => s.length), dav2d: dec.dav2dVersion };
          if (process.env.AV2JS_RESULTS) appendFileSync(process.env.AV2JS_RESULTS, JSON.stringify(line) + "\n");
        } finally {
          dec.close();
        }
      });
    }

    // Seek like a player: init then segments fed separately, out of order, with reset
    test.runIf(segments.length >= 3)("st t1 : segment 2, reset, then segment 0", async () => {
      const dec = await AV2Decoder.create({ binary: "st" });
      try {
        const reference = new FMP4Demuxer(init);
        const expected = segments.map((s) => {
          const samples = reference.parseSegment(s);
          const frames = samples.flatMap((x) => dec.decode(x.data, x.cts));
          frames.push(...dec.flush());
          return { cts: sortedCts(samples), hash: hashOf(frames) };
        });
        dec.reset();

        const demuxer = new FMP4Demuxer(init);
        for (const k of [2, 0]) {
          const samples = demuxer.parseSegment(segments[k]!);
          const frames = samples.flatMap((x) => dec.decode(x.data, x.cts));
          frames.push(...dec.flush());
          expect(timestamps(frames)).toEqual(expected[k]!.cts);
          expect(hashOf(frames)).toBe(expected[k]!.hash);
          demuxer.reset();
          dec.reset();
        }
      } finally {
        dec.close();
      }
    });

    // A seek without reset(). mp4box alone would chain the dts on the previous segment
    test.runIf(segments.length >= 4)("st t1 : segments 0, 2, 0 then 3, without reset", async () => {
      const dec = await AV2Decoder.create({ binary: "st" });
      try {
        const reference = new FMP4Demuxer(init);
        const expected = segments.map((s) => {
          const samples = reference.parseSegment(s);
          const frames = samples.flatMap((x) => dec.decode(x.data, x.cts));
          frames.push(...dec.flush());
          return { cts: sortedCts(samples), hash: hashOf(frames) };
        });
        dec.reset();

        const demuxer = new FMP4Demuxer(init);
        for (const k of [0, 2, 0, 3]) {
          const samples = demuxer.parseSegment(segments[k]!);
          const frames = samples.flatMap((x) => dec.decode(x.data, x.cts));
          frames.push(...dec.flush());
          expect(timestamps(frames)).toEqual(expected[k]!.cts);
          expect(hashOf(frames)).toBe(expected[k]!.hash);
        }
      } finally {
        dec.close();
      }
    });
  });
}

test.skipIf(CORPUS)("corpus tests not run: set AV2JS_CORPUS=1 with the streams in work/", () => {});

test.runIf(CORPUS)("refuses a track with in-band configuration (au02)", () => {
  const { init } = split(new Uint8Array(readFileSync(new URL(files[0]!, MP4))));
  const copy = init.slice();
  const at = Buffer.from(copy).indexOf("av02", Buffer.from(copy).indexOf("stsd")); // not the ftyp brand
  copy[at + 1] = "u".charCodeAt(0);
  expect(() => new FMP4Demuxer(copy)).toThrow(/au02/);
});
