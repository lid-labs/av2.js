# @av2js/core

AV2 for the browser: [dav2d](https://code.videolan.org/videolan/dav2d) compiled to WebAssembly,
a fragmented MP4 demuxer for `av02` tracks, and a transcoder that turns AV2 segments into H.264
segments with WebCodecs, ready for Media Source Extensions.

To play AV2 in Shaka Player, use [`@av2js/shaka-plugin`](https://github.com/lid-labs/av2.js/tree/main/packages/shaka-plugin),
which wraps this package.

> Pre-release: the package is not on npm yet.

```bash
npm install @av2js/core
```

## Transcode segments in a worker

```js
import { TranscodeClient, isAv2Error } from "@av2js/core/client";

// dist/transcode-worker.js of this package, served by your application
const client = new TranscodeClient(new URL("/av2js/dist/transcode-worker.js", location.href));
await client.init(initSegment, { threads: 4 });

try {
  const out = await client.transcode(mediaSegment); // null if the segment holds no sample
  if (out) {
    // out.init: H.264 init segment, when it changed; out.codec: its codec string
    if (out.init) await append(sourceBuffer, out.init);
    await append(sourceBuffer, out.segment);
  }
} catch (error) {
  if (isAv2Error(error)) console.warn(error.code);     // e.g. "unsupported-bit-depth"
  else throw error;
}

await client.reset(); // before a segment that does not follow the previous one (seek)
client.close();

// appendBuffer is asynchronous: wait for "updateend" before the next call
function append(sourceBuffer, data) {
  return new Promise((resolve, reject) => {
    sourceBuffer.addEventListener("updateend", resolve, { once: true });
    sourceBuffer.addEventListener("error", reject, { once: true });
    sourceBuffer.appendBuffer(data);
  });
}
```

`@av2js/core/client` has no dependency and loads as it is in a page. The worker loads the
decoder from `../wasm/` next to its own `dist/` folder: serve both folders side by side.

## Decode frames yourself

```js
import { AV2Decoder, FMP4Demuxer } from "@av2js/core";

const demuxer = new FMP4Demuxer(initSegment);
const decoder = await AV2Decoder.create({ threads: 4 });

for (const sample of demuxer.parseSegment(mediaSegment)) {
  for (const frame of decoder.decode(sample.data, sample.cts)) {
    // frame.data is I420 without padding: Y (width × height), then U, then V
  }
}
for (const frame of decoder.flush()) { /* frames still waiting at the end of the segment */ }
decoder.close();
```

## API

| Export | Members |
|---|---|
| `AV2Decoder` | `create(options?)`, `binary`, `threads`, `dav2dVersion`, `memoryPeak`, `memorySize`, `decode(data, timestamp)`, `flush()`, `reset()`, `close()` |
| `FMP4Demuxer` | `new FMP4Demuxer(init)`, `track`, `parseSegment(segment)`, `reset()` |
| `SegmentTranscoder` | `create(init, options?)`, `binary`, `threads`, `timescale`, `transcode(segment)`, `reset()`, `close()` |
| `TranscodeClient` | `new TranscodeClient(workerUrl)`, `init(init, options?)`, `transcode(segment)`, `reset()`, `close()` |
| `Av2Error`, `isAv2Error` | `code`, `message` |

Options: `threads` (1 to 8, default: the available cores), `binary` (`"st"` or `"mt"`), and for
the transcoder `bitrate` (H.264 bit rate in bit/s, default 0.1 bit per pixel).

`Av2Error.code` is one of `unsupported-bit-depth`, `unsupported-chroma-format`,
`unsupported-dimensions`, `decode-error`, `invalid-container`. Test with `isAv2Error`, not
`instanceof`: an error that crossed the worker boundary is rebuilt by the client.

Anything else in the package is internal and may change without notice.

## Limits

- 8-bit 4:2:0 streams only; the transcoder also refuses odd displayed dimensions.
- Two binaries: `mt` (multi-threaded, fixed 256 MiB shared memory) is used when the page is
  cross-origin isolated (COOP and COEP headers) and `threads > 1`; otherwise `st` (one thread).
- The transcoder needs a WebCodecs H.264 encoder (`VideoEncoder`).
- Fragmented MP4 with one `av02` sample entry; in-band configuration (`au02`) is not supported.

## Licence

MIT. Patent grant in `PATENTS`; third-party code (dav2d, Emscripten and musl, mp4box.js) in
`THIRD-PARTY-NOTICES.md`.
