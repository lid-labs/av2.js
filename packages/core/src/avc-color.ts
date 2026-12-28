/**
 * Colour description written in the SPS of an avcC (H.264, ITU-T H.264 annex E).
 *
 * The `colr` box of the init segment is not enough: Firefox 157 ignores it and WebKit 27.2 does
 * not take the range from it, and only the encoder of Chromium writes the colour of the
 * VideoFrame in the VUI (flat patches read back from a canvas, docs/transcode.md). The players
 * all read the VUI, so `video_signal_type` is set there, whatever the encoder wrote: in the
 * SPS of the avcC, and in the ones WebKit and Firefox repeat in each key frame, which a decoder
 * takes over those of the avcC.
 */

import type { ColorDescription } from "./decoder.js";

/** Profiles whose SPS carries the chroma format and the bit depths (H.264 7.3.2.1.1). */
const HIGH_PROFILES = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135];
/** Baseline, Main and Extended: the profiles without those fields. */
const OTHER_PROFILES = [66, 77, 88];
/** `video_format` written when the SPS had none: 5, unspecified. */
const VIDEO_FORMAT_UNSPECIFIED = 5;

/** Bits of a NAL unit payload, emulation prevention bytes (00 00 03) removed. */
function rbspBits(nal: Uint8Array): number[] {
  const bits: number[] = [];
  for (let i = 1, zeros = 0; i < nal.length; i++) {
    const byte = nal[i]!;
    if (zeros >= 2 && byte === 3) {
      zeros = 0;
      continue;
    }
    zeros = byte === 0 ? zeros + 1 : 0;
    for (let k = 7; k >= 0; k--) bits.push((byte >> k) & 1);
  }
  return bits;
}

/** NAL unit from its header byte and payload bits (a multiple of 8), emulation prevention added. */
function nalFromBits(header: number, bits: number[]): Uint8Array {
  const out = [header];
  for (let i = 0, zeros = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let k = 0; k < 8; k++) byte = (byte << 1) | bits[i + k]!;
    if (zeros >= 2 && byte <= 3) {
      out.push(3);
      zeros = 0;
    }
    out.push(byte);
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return Uint8Array.from(out);
}

function uintBits(value: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => (value >> (count - 1 - i)) & 1);
}

/** The SPS with `video_signal_type` set to `color`; throws on an SPS it cannot follow. */
function spsWithColor(sps: Uint8Array, color: ColorDescription): Uint8Array {
  const bits = rbspBits(sps);
  let p = 0;
  const u = (n: number): number => {
    if (p + n > bits.length) throw new Error("SPS too short");
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 2 + bits[p++]!;
    return v;
  };
  const ue = (): number => {
    let zeros = 0;
    while (u(1) === 0) zeros++;
    return 2 ** zeros - 1 + u(zeros);
  };

  const profile = u(8);
  // Firefox 157 gives an avcC whose SPS has its header byte twice, hence a profile of 103; the
  // SPS it decodes is the one of the key frames
  if (!HIGH_PROFILES.includes(profile) && !OTHER_PROFILES.includes(profile)) throw new Error(`SPS: unknown profile ${profile}`);
  u(16); // constraint flags, level_idc
  ue(); // seq_parameter_set_id
  if (HIGH_PROFILES.includes(profile)) {
    if (ue() === 3) u(1); // chroma_format_idc, separate_colour_plane_flag
    ue(); // bit_depth_luma_minus8
    ue(); // bit_depth_chroma_minus8
    u(1); // qpprime_y_zero_transform_bypass_flag
    if (u(1)) throw new Error("SPS with scaling matrices");
  }
  ue(); // log2_max_frame_num_minus4
  const pocType = ue();
  if (pocType === 0) ue();
  else if (pocType === 1) {
    u(1);
    ue(); // offset_for_non_ref_pic, signed: same length as ue
    ue();
    for (let n = ue(); n > 0; n--) ue();
  }
  ue(); // max_num_ref_frames
  u(1); // gaps_in_frame_num_value_allowed_flag
  ue(); // pic_width_in_mbs_minus1
  ue(); // pic_height_in_map_units_minus1
  if (!u(1)) u(1); // frame_mbs_only_flag, mb_adaptive_frame_field_flag
  u(1); // direct_8x8_inference_flag
  if (u(1)) for (let i = 0; i < 4; i++) ue(); // frame cropping
  const vuiAt = p;

  // Stop bit of the RBSP: its last set bit
  const stop = bits.lastIndexOf(1);
  const signal = (format: number) => [
    1, ...uintBits(format, 3), color.fullRange ? 1 : 0,
    1, ...uintBits(color.primaries, 8), ...uintBits(color.transfer, 8), ...uintBits(color.matrix, 8),
  ];
  let out: number[];
  if (u(1)) {
    if (u(1) && u(8) === 255) u(32); // aspect ratio, Extended_SAR
    if (u(1)) u(1); // overscan
    const signalAt = p;
    let format = VIDEO_FORMAT_UNSPECIFIED;
    if (u(1)) {
      format = u(3);
      u(1); // video_full_range_flag
      if (u(1)) u(24); // colour description
    }
    if (p > stop) throw new Error("SPS: truncated VUI");
    // What follows (chroma location, timing, HRD, bitstream restriction) is kept bit for bit
    out = [...bits.slice(0, signalAt), ...signal(format), ...bits.slice(p, stop)];
  } else {
    // No VUI: one with the signal type alone, every other flag at 0 (ten of them, the colour
    // description aside), which leaves the values inferred without a VUI as they were
    out = [...bits.slice(0, vuiAt), 1, 0, 0, ...signal(VIDEO_FORMAT_UNSPECIFIED), 0, 0, 0, 0, 0, 0];
  }
  out.push(1);
  while (out.length % 8) out.push(0);
  return nalFromBits(sps[0]!, out);
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * The avcC with the colour description written in each of its SPS. An avcC or an SPS this
 * cannot follow (scaling matrices, truncated data) is returned as it was: the `colr` box
 * still says the colour.
 */
export function avcCWithColor(avcC: Uint8Array, color: ColorDescription): Uint8Array {
  try {
    const parts: Uint8Array[] = [avcC.subarray(0, 6)];
    const count = avcC[5]! & 0x1f;
    let at = 6;
    for (let i = 0; i < count; i++) {
      if (at + 2 > avcC.length) return avcC;
      const length = (avcC[at]! << 8) | avcC[at + 1]!;
      if (length < 4 || at + 2 + length > avcC.length) return avcC;
      const sps = spsWithColor(avcC.subarray(at + 2, at + 2 + length), color);
      parts.push(Uint8Array.of(sps.length >> 8, sps.length & 0xff), sps);
      at += 2 + length;
    }
    parts.push(avcC.subarray(at)); // PPS and, in the High profiles, the trailing fields
    return join(parts);
  } catch {
    return avcC;
  }
}

/**
 * The sample (NAL units behind a length of `lengthSize` bytes) with the colour description
 * written in each SPS it carries; the same array when it has none, or one this cannot follow.
 */
export function sampleWithColor(data: Uint8Array, lengthSize: number, color: ColorDescription): Uint8Array {
  try {
    const parts: Uint8Array[] = [];
    let changed = false;
    for (let at = 0; at < data.length;) {
      if (at + lengthSize > data.length) return data;
      let length = 0;
      for (let i = 0; i < lengthSize; i++) length = length * 256 + data[at + i]!;
      const end = at + lengthSize + length;
      if (length === 0 || end > data.length) return data;
      let nal = data.subarray(at + lengthSize, end);
      if ((nal[0]! & 0x1f) === 7) {
        nal = spsWithColor(nal, color);
        changed = true;
      }
      const prefix = new Uint8Array(lengthSize);
      for (let i = 0, n = nal.length; i < lengthSize; i++, n = Math.floor(n / 256)) prefix[lengthSize - 1 - i] = n & 0xff;
      parts.push(prefix, nal);
      at = end;
    }
    return changed ? join(parts) : data;
  } catch {
    return data;
  }
}
