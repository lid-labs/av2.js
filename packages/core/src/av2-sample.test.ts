// Rebuild paths that no test stream exercises, on hand-made OBUs.
import { describe, expect, test } from "vitest";
import { parseAv2C, rebuildSample, splitObus } from "./av2-sample.js";

/** Annex B OBU: leb128 size (< 128 here), header, payload. */
function obu(type: number, payload: number[] = [0xaa], xlayer?: number): number[] {
  const hdr = xlayer === undefined ? [type << 2] : [0x80 | (type << 2), xlayer];
  const body = [...hdr, ...payload];
  return [body.length, ...body];
}
const bytes = (...parts: number[][]) => Uint8Array.from(parts.flat());

const TD = [0x01, 0x08];
const SEQ = obu(1, [0x11]); // configuration, layer scope
const GLOBAL_CFG = obu(16, [0x22]); // global configuration (implicit xlayer 31)
const FRAME = obu(6, [0x33]);
const KEY = obu(4, [0x44]);
const config = splitObus(bytes(GLOBAL_CFG, SEQ));

describe("rebuildSample", () => {
  test("adds the missing temporal delimiter, keeps the sample's own", () => {
    expect(rebuildSample(bytes(FRAME), config, false, false)).toEqual(bytes(TD, FRAME));
    const withTd = bytes([0x02, 0x08, 0x00], FRAME); // 2-byte delimiter, left as is
    expect(rebuildSample(withTd, config, false, false)).toEqual(withTd);
  });

  test("injects the configuration at the first sample and at sync samples", () => {
    const injected = bytes(TD, GLOBAL_CFG, SEQ, FRAME);
    expect(rebuildSample(bytes(FRAME), config, true, false)).toEqual(injected);
    expect(rebuildSample(bytes(FRAME), config, false, true)).toEqual(injected);
    expect(rebuildSample(bytes(FRAME), config, false, false)).toEqual(bytes(TD, FRAME));
  });

  test("injects before a random access frame not marked as sync (key, OLK, RAS)", () => {
    for (const type of [4, 5, 21]) {
      const rap = obu(type, [0x55]);
      expect(rebuildSample(bytes(rap), config, false, false)).toEqual(bytes(TD, GLOBAL_CFG, SEQ, rap));
    }
  });

  test("removes exact copies of the configuration OBUs, only when it is injected", () => {
    const sample = bytes(SEQ, KEY);
    expect(rebuildSample(sample, config, true, false)).toEqual(bytes(TD, GLOBAL_CFG, SEQ, KEY));
    const other = obu(1, [0x99]); // same type, different bytes: kept
    expect(rebuildSample(bytes(other, KEY), config, true, false)).toEqual(bytes(TD, GLOBAL_CFG, SEQ, other, KEY));
    const inter = bytes(SEQ, FRAME); // without injection, nothing is removed
    expect(rebuildSample(inter, config, false, false)).toEqual(bytes(TD, SEQ, FRAME));
  });

  test("places global prefix metadata between global and layer configuration", () => {
    const prefix = obu(8, [0x01, 0x77], 31); // suffix bit at 0
    const suffix = obu(8, [0x81, 0x77], 31); // suffix bit at 1: stays in place
    const sample = bytes(prefix, suffix, KEY);
    expect(rebuildSample(sample, config, true, false)).toEqual(bytes(TD, GLOBAL_CFG, prefix, SEQ, suffix, KEY));
  });
});

describe("parseAv2C", () => {
  test("reads the announced OBUs and ignores the bytes that follow", () => {
    const obus = parseAv2C(bytes([0x00, 0x01], GLOBAL_CFG, SEQ, [0xff, 0xff]));
    expect(obus.map((o) => [...o.bytes])).toEqual([GLOBAL_CFG, SEQ]);
  });

  test("refuses a wrong count, a non-zero VERSION, truncated bytes", () => {
    expect(() => parseAv2C(bytes([0x00, 0x02], GLOBAL_CFG, SEQ))).toThrow(/announces 3/);
    expect(() => parseAv2C(bytes([0x10, 0x00], SEQ))).toThrow(/VERSION 1/);
    expect(() => splitObus(Uint8Array.of(0x05, 0x18, 0x00))).toThrow(/truncated/);
  });
});
