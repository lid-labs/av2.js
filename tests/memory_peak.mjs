// Peak of the WASM heap while decoding a DASH representation segment by segment, as a player
// does: init, then each segment demuxed, decoded and flushed (closed GOP). One JSON line.
// The peak is counted per module: one process per measure.
// Usage: node tests/memory_peak.mjs <representation dir> <st|mt> <threads>
// Needs packages/core/dist (scripts/test_core_js.sh).
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { AV2Decoder, FMP4Demuxer } from '../packages/core/dist/index.js';

const [dir, binary, threadsArg] = process.argv.slice(2);
const threads = Number(threadsArg);
if (!dir || !['st', 'mt'].includes(binary) || !Number.isInteger(threads) || threads < 1) {
  console.error('usage: memory_peak.mjs <representation dir> <st|mt> <threads>');
  process.exit(2);
}
const names = readdirSync(dir);
const init = names.find((n) => /^init\./.test(n));
const segments = names.filter((n) => n.endsWith('.m4s') && n !== init)
  .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
if (!init || segments.length === 0) throw new Error(`${dir}: init or segments not found`);

const demuxer = new FMP4Demuxer(new Uint8Array(readFileSync(join(dir, init))));
const decoder = await AV2Decoder.create({ binary, threads });
const start = performance.now();
let frames = 0, peak = 0, peakSegment = -1;
for (const [i, name] of segments.entries()) {
  const samples = demuxer.parseSegment(new Uint8Array(readFileSync(join(dir, name))));
  for (const s of samples) frames += decoder.decode(s.data, s.cts).length;
  frames += decoder.flush().length;
  if (decoder.memoryPeak > peak) { peak = decoder.memoryPeak; peakSegment = i; }
}
const { width, height } = demuxer.track;
console.log(JSON.stringify({
  mesure: 'memoire', representation: basename(resolve(dir)), width, height, binary: decoder.binary,
  threads: decoder.threads, segments: segments.length, frames, peak_bytes: peak,
  peak_mib: +(peak / 1048576).toFixed(1), peak_segment: peakSegment, memory_bytes: decoder.memorySize,
  seconds: +((performance.now() - start) / 1000).toFixed(1), dav2d: decoder.dav2dVersion, node: process.version,
}));
decoder.close();
process.exit(0);
