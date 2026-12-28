<h1>
  <img src="docs/assets/header.png" alt="av2.js — play AV2 in any browser without native support" width="100%">
</h1>

##### English | [简体中文](./README.zh_CN.md)

[![Star on GitHub](https://img.shields.io/github/stars/lid-labs/av2.js?style=for-the-badge&logo=github&label=Star%20on%20GitHub&color=38bdf8)](https://github.com/lid-labs/av2.js)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge)](LICENSE)

**Play AV2 video in browsers that have no AV2 decoder. No browser plugin. No second encode on your servers.**

av2.js runs [dav2d](https://code.videolan.org/videolan/dav2d), VideoLAN's AV2 decoder, in
WebAssembly with hand-written SIMD128 kernels, re-encodes each segment to H.264 with WebCodecs
in a Web Worker, and hands it to Media Source Extensions through a
[Shaka Player](https://github.com/shaka-project/shaka-player) transmuxer. A DASH stream with
`av02` tracks then plays in a plain `<video>` element.

**Up to 104 fps in 1080p through the whole chain in Chrome on a Mac M4 Pro, 47 fps on an
iPhone 16**, and the decoder is bit-exact with the AVM reference decoder on the 8 test streams —
[performance](#performance), [verification](#verification).

Same idea as [hevc.js](https://github.com/lid-labs/hevc.js), by the same author, applied to AV2.

**Status: v0.1.0**, a first release: `npm install @av2js/shaka-plugin @av2js/core shaka-player`.
A [live demo](https://lid-labs.github.io/av2.js/) runs in your browser; what comes next is in the
[roadmap](ROADMAP.md).

## Scope

| Covered | Not covered |
|---|---|
| DASH with `av02` tracks in fragmented MP4 | Audio and video multiplexed in one representation |
| 8-bit 4:2:0 streams with even displayed dimensions | 10-bit streams, other chroma formats (refused with a typed error, `Av2Error`) |
| Shaka Player 5.3 and later | Other players |
| Seeking, representation changes, a whole film | Shaka's `mediaSource.transmuxWorkerUrl` |

## Quick start with Shaka Player

```js
import shaka from "shaka-player";
import { registerAv2Transmuxer } from "@av2js/shaka-plugin";

registerAv2Transmuxer(shaka, {
  // dist/transcode-worker.js of @av2js/core, served by your application
  workerUrl: new URL("/av2js/dist/transcode-worker.js", location.href),
});

const player = new shaka.Player();
await player.attach(document.querySelector("video"));
await player.load("https://example.com/av2/manifest.mpd");
```

Serve the `dist/` and `wasm/` folders of `@av2js/core` side by side: the worker loads the
decoder from `../wasm/` next to its own folder.

```bash
mkdir -p public/av2js
cp -r node_modules/@av2js/core/dist node_modules/@av2js/core/wasm public/av2js/
```

Options and errors are in the README of [`@av2js/shaka-plugin`](packages/shaka-plugin).

## How it works

```
AV2 segment (fMP4) → demux → dav2d (WebAssembly) → I420 frames → WebCodecs H.264 encoder → fMP4 → MSE
```

1. Shaka Player asks the plugin whether it can turn `av02` into something the browser plays;
   the plugin answers with an H.264 codec string.
2. Each AV2 segment goes to a Web Worker, which demuxes it and decodes it with dav2d.
3. The decoded frames are re-encoded to H.264 by the browser's own encoder (WebCodecs).
4. The worker returns an H.264 segment with the same timestamps; Shaka appends it to its
   `SourceBuffer` as if the server had sent it.

The trade-off: the first segment has to be transcoded before playback starts (250 to 670 ms
measured on an iPhone 16), and the picture goes through a second, fast encode in the browser.

## Browser requirements

| Need | Why | Without it |
|---|---|---|
| WebCodecs H.264 encoder (`VideoEncoder`) | Re-encoding the decoded frames | The stream cannot play |
| WebAssembly SIMD | Both decoder binaries are built with it | Not supported |
| Cross-origin isolation (COOP and COEP headers) | Threads (`SharedArrayBuffer`) | The single-threaded decoder is used |

The Shaka demo is run by the test suite in Playwright's Chromium, Firefox and WebKit; the
measurements below were taken by hand in Chrome, Firefox and Safari on a Mac, and in Chrome
on an iPhone 16 (WebKit engine, like every iOS browser).

## Performance

Frames per second through the whole chain (decode and encode), 4 threads, measured in
December 2026 on short 8-bit test streams:

| Stream | Chrome, Mac M4 Pro | Firefox, Mac | Safari, Mac | Chrome iOS, iPhone 16 |
|---|---:|---:|---:|---:|
| PedestrianArea, 1080p | 104.5 | 63.7 | 99.7 | 46.6 |
| CrowdRun, 1080p (50 fps source) | 69.4 | 44.4 | 65.5 | 28.0 |
| Johnny, 720p | 200.2 | 152.5 | 182.2 | 129.7 |

The single-threaded WebAssembly binary weighs 399 kB gzipped. Method, conditions and the runs
that were ruled out: [`docs/transcode.md`](docs/transcode.md).

## Verification

- **Bit-exact with the reference decoder.** The frames decoded from the 8 test streams have the
  same hash as those of avmdec, the decoder of the AVM reference software, in both binaries
  and when decoding segment by segment: [`docs/core-js.md`](docs/core-js.md).
- **A whole film.** The 12 minutes of Tears of Steel (17,616 frames, 800p) played to the end
  in Safari on an iPhone, from a local server, without a lost frame:
  [`docs/memory.md`](docs/memory.md).
- **The rule for every change to the decoder.** A change that moves a hash is a bug;
  `scripts/build_core_wasm.sh` checks the kernels against the C code of dav2d (GDF excepted,
  covered by the hashes) and the hashes against avmdec. It is run by hand: the
  continuous integration runs the unit tests only.

## Packages

| Package | What it is |
|---|---|
| [`@av2js/core`](packages/core) | AV2 decoder (WebAssembly), fragmented MP4 demuxer for `av02` tracks, AV2 → H.264 segment transcoder and its worker |
| [`@av2js/shaka-plugin`](packages/shaka-plugin) | Shaka Player transmuxer built on the core |

```
packages/core/          decoder API, demuxer, transcoder, worker, the two .wasm binaries
packages/shaka-plugin/  the Shaka Player transmuxer
src/dav2d/              dav2d, with the SIMD128 kernels
src/av2js/              the C API compiled to WebAssembly
demo/                   test pages driven by the browser tests
site/                   sources of https://av2js.dev
scripts/, tests/        builds and tests; the tools run in Docker
docs/                   design notes and dated measurements
```

## Development

Nothing is installed on the host: the tools run in Docker images (the scripts also call the
host's `python3`).

```bash
docker build -t av2-node -f docker/node.Dockerfile docker
scripts/test_core_js.sh        # typecheck, unit and end-to-end tests, build, tarball of the core
scripts/test_shaka_plugin.sh   # same for the plugin
scripts/test_shaka_browser.sh  # the Shaka demo in Chromium, Firefox and WebKit
```

`pnpm install && pnpm -C packages/core build && pnpm test` runs the unit tests on the versioned
fixtures, as the continuous integration does. The scripts above also run the end-to-end tests,
which need AV2 streams under `work/`: [`docs/core-js.md`](docs/core-js.md) ("Reproduce") rebuilds
them with the AVM reference encoder, in about an hour. The Tears of Steel demo streams cannot be
rebuilt from the repository yet ([`docs/content.md`](docs/content.md)).

[CONTRIBUTING.md](CONTRIBUTING.md) describes the setup, the tests and the pull request process;
[SECURITY.md](SECURITY.md) says how to report a vulnerability;
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) applies to every exchange.

## Licence and patents

MIT, see [LICENSE](LICENSE). dav2d implements the AV2 format of the Alliance for Open Media,
covered by the AOM Patent License 1.0: its text is in [PATENTS](PATENTS). Third-party code
(dav2d, Emscripten and musl, mp4box.js) is listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
