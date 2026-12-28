/**
 * MP4 `av02` sample → temporal unit ready for the decoder (OBUs in Annex B format).
 *
 * Follows av2_demux (AVM av2-tools), not the 5 steps of the av2-isobmff draft §3.4.1, which
 * reinject the configuration before every sample: temporal delimiter, then the configuration
 * OBUs of `av2C` at the first sample and at every random access point, then the
 * rest of the sample without exact copies of those OBUs. Deviation and choice: docs/core-js.md.
 */

/** Temporal delimiter in Annex B: leb128(1), header of type 2. */
const TEMPORAL_DELIMITER = Uint8Array.of(0x01, 0x08);

const OBU_TEMPORAL_DELIMITER = 2;
const OBU_CLOSED_LOOP_KEY = 4;
const OBU_OPEN_LOOP_KEY = 5;
const OBU_RAS_FRAME = 21;
const OBU_METADATA_SHORT = 8;
const OBU_METADATA_GROUP = 9;
/** Types without a header extension whose scope is global (xlayer_id 31). */
const GLOBAL_TYPES = new Set([2, 16, 17, 18, 20, 25]);

export interface Obu {
  /** The whole OBU, leb128 size prefix included */
  bytes: Uint8Array;
  type: number;
  xlayerId: number;
  /** Prefix metadata of global scope: goes before the configuration block */
  globalPrefixMetadata: boolean;
}

/**
 * Splits Annex B OBUs (leb128 size then OBU), at most `max`. Throws on malformed
 * bytes, where av2_demux stops silently and loses the end of the sample.
 */
export function splitObus(data: Uint8Array, max = Infinity): Obu[] {
  const obus: Obu[] = [];
  let pos = 0;
  while (pos < data.length && obus.length < max) {
    let size = 0;
    let i = 0;
    for (;;) {
      if (i === 8 || pos + i >= data.length) throw new Error(`truncated OBU at byte ${pos}`);
      const b = data[pos + i]!;
      size += (b & 0x7f) * 2 ** (7 * i);
      i++;
      if (!(b & 0x80)) break;
    }
    const start = pos + i;
    if (size === 0 || start + size > data.length) throw new Error(`truncated OBU at byte ${pos}`);
    const h = data[start]!;
    const type = (h >> 2) & 0x1f;
    let xlayerId = 0;
    let hdrLen = 1;
    if (h & 0x80) {
      if (size < 2) throw new Error(`truncated OBU at byte ${pos}`);
      xlayerId = data[start + 1]! & 0x1f;
      hdrLen = 2;
    } else if (GLOBAL_TYPES.has(type)) {
      xlayerId = 31;
    }
    const globalPrefixMetadata =
      (type === OBU_METADATA_SHORT || type === OBU_METADATA_GROUP) &&
      xlayerId === 31 &&
      size > hdrLen &&
      (data[start + hdrLen]! & 0x80) === 0;
    obus.push({ bytes: data.subarray(pos, start + size), type, xlayerId, globalPrefixMetadata });
    pos = start + size;
  }
  return obus;
}

/**
 * Payload of the `av2C` box (without its box header): VERSION on 4 bits, 4 reserved
 * bits, config_obus_count_minus1 on 8 bits, then the configuration OBUs in Annex B.
 * Bytes following the last announced OBU are ignored, as ISOBMFF requires.
 */
export function parseAv2C(payload: Uint8Array): Obu[] {
  if (payload.length < 2) throw new Error("av2C too short");
  if (payload[0]! >> 4 !== 0) throw new Error(`av2C with VERSION ${payload[0]! >> 4} refused`);
  const expected = payload[1]! + 1;
  const obus = splitObus(payload.subarray(2), expected);
  if (obus.length !== expected) {
    throw new Error(`av2C announces ${expected} configuration OBU(s), ${obus.length} found`);
  }
  return obus;
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Rebuilds the temporal unit of a sample.
 * @param first first sample since initialization or a reset: configuration injected
 */
export function rebuildSample(
  sample: Uint8Array,
  config: readonly Obu[],
  isSync: boolean,
  first: boolean,
): Uint8Array {
  const obus = splitObus(sample);
  const out: Uint8Array[] = [];
  let k = 0;
  if (obus[0]?.type === OBU_TEMPORAL_DELIMITER) {
    out.push(obus[0].bytes);
    k = 1;
  } else {
    out.push(TEMPORAL_DELIMITER);
  }
  const rap = obus.some(
    (o) => o.type === OBU_CLOSED_LOOP_KEY || o.type === OBU_OPEN_LOOP_KEY || o.type === OBU_RAS_FRAME,
  );
  const inject = first || isSync || rap;
  if (inject) {
    // Global configuration, then global prefix metadata of the sample, then the rest
    // of the configuration: the AV2 §7.3.5 order, which av2_demux follows.
    let c = 0;
    while (c < config.length && config[c]!.xlayerId === 31) out.push(config[c++]!.bytes);
    while (k < obus.length && obus[k]!.globalPrefixMetadata) out.push(obus[k++]!.bytes);
    while (c < config.length) out.push(config[c++]!.bytes);
  }
  for (; k < obus.length; k++) {
    const o = obus[k]!;
    if (inject && config.some((c) => equal(c.bytes, o.bytes))) continue;
    out.push(o.bytes);
  }
  const total = out.reduce((n, b) => n + b.length, 0);
  const tu = new Uint8Array(total);
  let pos = 0;
  for (const b of out) {
    tu.set(b, pos);
    pos += b.length;
  }
  return tu;
}
