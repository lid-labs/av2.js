// Decodes an IVF through the av2js_decoder_* API (src/av2js/decoder.c) under Node, three passes in
// the same decoder. Pass 2: follows the drain of pass 1, without reset (the stream restarts from a
// key frame, like a closed-GOP segment); a send during the drain must be refused. Pass 3:
// follows a reset thrown in the middle of a decode (10 packets sent). One JSONL line per pass;
// FNV-1a hash of the frames in output order, same computation as the native benchmark harness (not published),
// checked by scripts/check_results.py against avmdec.
// ts_increasing: the output timestamps (pts of the IVF packet that held the frame) increase
// strictly; recorded, not required: false in IVF, where one packet carries several frames
// (docs/core-wasm.md).
// Usage: node tests/decode_ivf.mjs <binary_dir> <file.ivf> [threads=1]
import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [dir, file, threadsArg = '1'] = process.argv.slice(2);
const threads = Number(threadsArg);
if (!dir || !file || !Number.isInteger(threads) || threads < 1) {
  console.error('usage: decode_ivf.mjs <binary_dir> <file.ivf> [threads>=1]');
  process.exit(2);
}
const { default: createModule } = await import(pathToFileURL(resolve(dir, 'av2js_decoder.mjs')).href);
const m = await createModule();

const ivf = readFileSync(file);
if (ivf.toString('latin1', 0, 4) !== 'DKIF') throw new Error('not an IVF');
const packets = [];
for (let off = ivf.readUInt16LE(6); off + 12 <= ivf.length;) {
  const len = ivf.readUInt32LE(off);
  const pts = Number(ivf.readBigInt64LE(off + 4));
  off += 12;
  if (len === 0 || off + len > ivf.length) throw new Error('truncated IVF packet');
  packets.push({ data: ivf.subarray(off, off + len), pts });
  off += len;
}

const fail = (what, r) => { console.error(`${what}: error ${r}`); process.exit(1); };
const dec = m._av2js_decoder_create(threads);
if (!dec) fail('create', 0);

function send(p) {
  const ptr = m._malloc(p.data.length);
  if (!ptr) fail('malloc', 0);
  m.HEAPU8.set(p.data, ptr);
  const r = m._av2js_decoder_send(dec, ptr, p.data.length, p.pts);
  m._free(ptr);
  return r;
}

function decodePass() {
  let hash = 2166136261, frames = 0, last = -Infinity, increasing = true;
  const take = () => {
    let r;
    while ((r = m._av2js_decoder_get_picture(dec)) === 1) {
      const w = m._av2js_frame_width(dec), h = m._av2js_frame_height(dec);
      const size = w * h + 2 * ((w + 1) >> 1) * ((h + 1) >> 1);
      const ptr = m._av2js_frame_data(dec);
      const px = m.HEAPU8.subarray(ptr, ptr + size);
      for (let i = 0; i < size; i++) hash = Math.imul(hash ^ px[i], 16777619) >>> 0;
      const ts = m._av2js_frame_timestamp(dec);
      if (ts <= last) increasing = false;
      last = ts;
      frames++;
    }
    if (r < 0) fail('get_picture', r);
  };
  for (const p of packets) {
    const r = send(p);
    if (r < 0) fail('send', r);
    take();
  }
  m._av2js_decoder_drain(dec);
  if (send(packets[0]) >= 0) fail('send accepted during the drain', 0);
  take();
  return { frames, hash: hash.toString(16).padStart(8, '0'), ts_increasing: increasing };
}

let r2;
for (const pass of [1, 2, 3]) {
  if (pass === 3) {
    for (const p of packets.slice(0, 10)) {   // frames read between two sends, then thrown away
      const r = send(p);
      if (r < 0) fail('send', r);
      while ((r2 = m._av2js_decoder_get_picture(dec)) === 1);
      if (r2 < 0) fail('get_picture', r2);
    }
    m._av2js_decoder_reset(dec);
  }
  console.log(JSON.stringify({
    file: basename(file), variant: basename(resolve(dir)), threads, pass, packets: packets.length,
    dav2d: m.UTF8ToString(m._av2js_dav2d_version()), ...decodePass(),
  }));
}
m._av2js_decoder_destroy(dec);
process.exit(0);   // superfluous: Node exits on its own, mt binary included (checked on 22 December 2026)
