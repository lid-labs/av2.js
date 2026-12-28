import { describe, expect, test } from "vitest";
import { avcCWithColor, sampleWithColor } from "./avc-color.js";
import type { ColorDescription } from "./decoder.js";

const hex = (s: string) => Uint8Array.from(s.match(/../g)!, (b) => parseInt(b, 16));
const toHex = (a: Uint8Array) => [...a].map((b) => b.toString(16).padStart(2, "0")).join("");

// SPS the encoders of Playwright 1.64.1 put in their key frames for a 384x256 stream (23/12/2026)
/** WebKit 27.2, High: a VUI with the bitstream restriction, no video signal type. */
const WEBKIT_SPS = hex("67640c28ac191a8180868078442350");
/** Firefox 157, Baseline: a VUI with the timing info, emulation prevention bytes in it. */
const FIREFOX_SPS = hex("6742c028d9018086840000030004007a12003c60c920");
/** Chromium 156, High: a VUI that already says BT.601 limited range. */
const CHROMIUM_SPS = hex("67640c0dac18d03010935060606078442350");
const PPS = hex("68ce3c80");

const BT601: ColorDescription = { primaries: 6, transfer: 6, matrix: 6, fullRange: false };
const BT709_FULL: ColorDescription = { primaries: 1, transfer: 1, matrix: 1, fullRange: true };

function avcC(sps: Uint8Array, tail: number[] = []): Uint8Array {
  return Uint8Array.of(1, sps[1]!, sps[2]!, sps[3]!, 0xff, 0xe1, 0, sps.length, ...sps, 1, 0, PPS.length, ...PPS, ...tail);
}

/** The SPS of an avcC with one SPS. */
function spsOf(config: Uint8Array): Uint8Array {
  return config.subarray(8, 8 + ((config[6]! << 8) | config[7]!));
}

/**
 * What the test needs of an SPS (H.264 7.3.2.1.1 and E.1.1): the bits before and after the
 * video signal type, as strings, and the signal type itself.
 */
function read(sps: Uint8Array) {
  const bytes: number[] = [];
  for (let i = 1; i < sps.length; i++) {
    if (i >= 3 && sps[i] === 3 && sps[i - 1] === 0 && sps[i - 2] === 0) continue;
    bytes.push(sps[i]!);
  }
  const bits = bytes.map((b) => b.toString(2).padStart(8, "0")).join("");
  let p = 0;
  const u = (n: number) => { const v = n ? parseInt(bits.slice(p, p + n), 2) : 0; p += n; return v; };
  const ue = () => { let z = 0; while (u(1) === 0) z++; return 2 ** z - 1 + u(z); };
  const profile = u(8);
  u(16);
  ue();
  if (profile === 100) { ue(); ue(); ue(); u(2); }
  ue();
  if (ue() === 0) ue();
  ue(); u(1); ue(); ue();
  if (!u(1)) u(1);
  u(1);
  if (u(1)) for (let i = 0; i < 4; i++) ue();
  const vuiAt = p;
  const start = bits.slice(0, vuiAt);
  if (!u(1)) return { vui: false as const, start, before: start, after: bits.slice(p) };
  if (u(1) && u(8) === 255) u(32);
  if (u(1)) u(1);
  const before = bits.slice(0, p);
  const signal = u(1) ? { format: u(3), fullRange: u(1) === 1, described: u(1) === 1 } : null;
  const color = signal?.described ? { primaries: u(8), transfer: u(8), matrix: u(8), fullRange: signal.fullRange } : null;
  return { vui: true as const, start, before, signal, color, after: bits.slice(p) };
}

/** No 00 00 0x sequence below 3 in the NAL unit: the emulation prevention is in place. */
function escaped(nal: Uint8Array): boolean {
  return !nal.some((b, i) => i >= 2 && b <= 2 && nal[i - 1] === 0 && nal[i - 2] === 0);
}

describe("colour description in the SPS", () => {
  test.each([["WebKit", WEBKIT_SPS], ["Firefox", FIREFOX_SPS]])("%s: a video signal type is added, the rest of the VUI kept", (_, sps) => {
    const source = read(sps);
    expect(source.vui && source.signal).toBe(null);
    for (const color of [BT601, BT709_FULL]) {
      const out = spsOf(avcCWithColor(avcC(sps), color));
      const got = read(out);
      expect(got.vui && got.color).toEqual(color);
      expect(got.vui && got.signal!.format).toBe(5); // unspecified
      expect(got.before).toBe(source.before);
      // Same bits up to the stop bit: timing, bitstream restriction
      const tail = (s: string) => s.slice(0, s.lastIndexOf("1"));
      expect(tail(got.after)).toBe(tail(source.after));
      expect(out[0]).toBe(sps[0]);
      expect(escaped(out)).toBe(true);
    }
  });

  test("Firefox: the emulation prevention bytes are put back where the payload needs them", () => {
    // The zeros of the timing info (00 00 00 04, 00 00 00 7a) are still there, 32 bits further
    expect(toHex(FIREFOX_SPS)).toContain("000003");
    expect(toHex(spsOf(avcCWithColor(avcC(FIREFOX_SPS), BT709_FULL)))).toContain("000003");
  });

  test("Chromium: the description the encoder wrote is replaced, and the same one changes nothing", () => {
    const source = avcC(CHROMIUM_SPS, [0xfd, 0xf8, 0xf8, 0x00]);
    const first = read(CHROMIUM_SPS);
    expect(first.vui && first.color).toEqual(BT601);
    expect(toHex(avcCWithColor(source, BT601))).toBe(toHex(source));
    const out = avcCWithColor(source, BT709_FULL);
    const got = read(spsOf(out));
    expect(got.vui && got.color).toEqual(BT709_FULL);
    expect(got.vui && got.signal!.format).toBe(first.vui && first.signal!.format);
    expect(got.after).toBe(first.after);
    // The PPS and the trailing fields of the High profile follow the SPS as they were
    expect(toHex(out).endsWith(toHex(PPS) + "fdf8f800")).toBe(true);
    expect(out.length).toBe(source.length);
  });

  test("an SPS without VUI gets one with the video signal type alone", () => {
    // The Firefox SPS cut at its VUI flag, set to 0, then the stop bit
    const bits = read(FIREFOX_SPS).start;
    const padded = (bits + "0" + "1").padEnd(Math.ceil((bits.length + 2) / 8) * 8, "0");
    const sps = Uint8Array.of(0x67, ...padded.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
    expect(read(sps).vui).toBe(false);
    const got = read(spsOf(avcCWithColor(avcC(sps), BT709_FULL)));
    expect(got.vui && got.color).toEqual(BT709_FULL);
    expect(got.before).toBe(bits + "100");
    // chroma location, timing, the two HRD, picture structure, bitstream restriction: none
    expect(got.after).toBe("000000" + "1" + "0".repeat(got.after.length - 7));
  });

  test("the SPS length of the avcC follows", () => {
    const out = avcCWithColor(avcC(WEBKIT_SPS), BT601);
    const length = (out[6]! << 8) | out[7]!;
    expect(length).toBe(WEBKIT_SPS.length + 4); // 3 + 1 + 1 + 24 = 29 bits more, then the padding
    expect(toHex(out.subarray(8 + length))).toBe("010004" + toHex(PPS));
  });

  test("an avcC it cannot follow is returned as it was", () => {
    // Firefox 157: the header byte of the SPS twice, read as profile 103
    const doubled = avcC(Uint8Array.of(0x67, ...FIREFOX_SPS));
    expect(avcCWithColor(doubled, BT601)).toBe(doubled);
    const truncated = avcC(WEBKIT_SPS.subarray(0, 6));
    expect(avcCWithColor(truncated, BT601)).toBe(truncated);
    const short = avcC(WEBKIT_SPS).subarray(0, 12); // SPS length beyond the data
    expect(avcCWithColor(short, BT601)).toBe(short);
    const fake = Uint8Array.of(1, 0x64, 0x00, 0x28, 0xff, 0xe0, 0x00); // no SPS at all
    expect(toHex(avcCWithColor(fake, BT601))).toBe(toHex(fake));
  });
});

describe("colour description in the SPS of a key frame", () => {
  const unit = (nal: Uint8Array, size = 4) => {
    const prefix = new Uint8Array(size);
    prefix[size - 1] = nal.length;
    return [...prefix, ...nal];
  };
  const slice = Uint8Array.of(0x65, 0x88, 0x84, 0x00, 0x21);

  test.each([4, 2])("the SPS is rewritten behind a %d-byte length, the other units kept", (size) => {
    const sample = Uint8Array.from([...unit(FIREFOX_SPS, size), ...unit(PPS, size), ...unit(slice, size)]);
    const out = sampleWithColor(sample, size, BT709_FULL);
    const length = out[size - 1]!; // 29 bits more, and the emulation prevention bytes move
    expect(length).toBeGreaterThan(FIREFOX_SPS.length);
    const got = read(out.subarray(size, size + length));
    expect(got.vui && got.color).toEqual(BT709_FULL);
    expect(toHex(out.subarray(size + length))).toBe(toHex(Uint8Array.from([...unit(PPS, size), ...unit(slice, size)])));
  });

  test("a sample without SPS, or one it cannot follow, is returned as it was", () => {
    const plain = Uint8Array.from([...unit(PPS), ...unit(slice)]);
    expect(sampleWithColor(plain, 4, BT601)).toBe(plain);
    const cut = Uint8Array.from([...unit(FIREFOX_SPS), ...unit(slice)]).subarray(0, 30);
    expect(sampleWithColor(cut, 4, BT601)).toBe(cut);
    const one = Uint8Array.of(0); // the fake encoder of the tests
    expect(sampleWithColor(one, 4, BT601)).toBe(one);
  });
});
