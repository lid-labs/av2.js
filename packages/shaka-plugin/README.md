# @av2js/shaka-plugin

[Shaka Player](https://github.com/shaka-project/shaka-player) (≥ 5.3) transmuxer that plays AV2
(`av02` in fragmented MP4, DASH) in a browser without an AV2 decoder: each segment is decoded
in WebAssembly and re-encoded to H.264 with WebCodecs, in a worker (`@av2js/core`).

> Pre-release: the package is not on npm yet.

```bash
npm install @av2js/shaka-plugin @av2js/core shaka-player
```

```js
import shaka from "shaka-player";
import { registerAv2Transmuxer } from "@av2js/shaka-plugin";

const av2 = registerAv2Transmuxer(shaka, {
  // dist/transcode-worker.js of @av2js/core, served by your application
  workerUrl: new URL("/av2js/dist/transcode-worker.js", location.href),
  threads: 4,
});

const player = new shaka.Player();
await player.attach(document.querySelector("video"));
await player.load("https://example.com/av2/manifest.mpd");
// … av2.unregister() to remove the transmuxer
```

The worker loads the decoder from `../wasm/` next to its own `dist/` folder: serve both folders
of `@av2js/core` side by side.

## How it works

1. Shaka Player asks the plugin whether it can turn `av02` into something the browser plays;
   the plugin answers with an H.264 codec string (`avc1.640028`).
2. The worker is created at the first segment, not before.
3. Each AV2 segment is demuxed, decoded by dav2d in WebAssembly and re-encoded to H.264 by the
   browser's WebCodecs encoder.
4. The plugin returns an H.264 segment with the same timestamps, which Shaka appends as usual.
5. A seek or a change of representation resets the decoder; the H.264 initialization segment is
   sent again when it changes.

## Options

- `workerUrl` (required): URL of `@av2js/core/transcode-worker`.
- `threads`, `binary`, `bitrate`: passed to the transcoder (see `@av2js/core`).
- `priority`: Shaka plugin priority, `PREFERRED` by default. Shaka keeps one transmuxer per
  `video/mp4` and per priority; `APPLICATION` stays free for other plugins ([hevc.js](https://github.com/lid-labs/hevc.js)).

## Behaviour and limits

- **Cross-origin isolation** (COOP and COEP headers) is needed for the multi-threaded decoder;
  without it the single-threaded decoder is used.
- **Errors**: a failed transcode becomes Shaka error 3018 (`TRANSMUXING_FAILED`), critical, with
  the original error in `data[0]` (for instance a WebCodecs encoder that gave no answer for
  10 s). A refused stream leaves an `Av2Error` there, whose `code` says why:
  `unsupported-bit-depth`, `unsupported-chroma-format`, `unsupported-dimensions`,
  `decode-error` or `invalid-container` (corrupted stream).
- **Not supported**: Shaka's `mediaSource.transmuxWorkerUrl`, audio and video multiplexed in one
  representation, bit depths other than 8.

## Licence

MIT. Patent grant in `PATENTS`; third-party notices in `THIRD-PARTY-NOTICES.md`.
