# av2.js

AV2 video in browsers that have no AV2 decoder.

av2.js decodes AV2 with [dav2d](https://code.videolan.org/videolan/dav2d) compiled to
WebAssembly, re-encodes each segment to H.264 with WebCodecs, and hands the result to Media
Source Extensions. A plugin does this inside [Shaka Player](https://github.com/shaka-project/shaka-player),
so that a DASH stream with `av02` tracks plays in a plain `<video>` element.

Status: pre-release, working towards v0.1.0.

## Packages

| Package | What it is |
|---|---|
| [`@av2js/core`](packages/core) | AV2 decoder (WebAssembly), fragmented MP4 demuxer for `av02` tracks, AV2 → H.264 segment transcoder and its worker |
| [`@av2js/shaka-plugin`](packages/shaka-plugin) | Shaka Player transmuxer built on the core |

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

The worker loads the decoder from `../wasm/` next to its own `dist/` folder: serve both folders
of `@av2js/core` side by side.

## Limits

- 8-bit 4:2:0 streams only, with even displayed dimensions. Other streams are refused with a
  typed error (`Av2Error`).
- The multi-threaded decoder needs a cross-origin isolated page (COOP and COEP headers).
  Without them the single-threaded decoder is used.
- The browser must have a WebCodecs H.264 encoder (`VideoEncoder`).
- Audio and video multiplexed in one representation are not supported.

## Development

Nothing is installed on the host: the tools run in Docker images.

```bash
docker build -t av2-node -f docker/node.Dockerfile docker
scripts/test_core_js.sh        # typecheck, unit and end-to-end tests, build, tarball of the core
scripts/test_shaka_plugin.sh   # same for the plugin
scripts/test_shaka_browser.sh  # the Shaka demo in Chromium, Firefox and WebKit
```

The end-to-end tests need AV2 streams under `work/`, which is not versioned; `docs/` says how
each one is produced. Measurements and design notes live in [`docs/`](docs) and are dated.

[CONTRIBUTING.md](CONTRIBUTING.md) describes the setup, the tests and the pull request process;
[SECURITY.md](SECURITY.md) says how to report a vulnerability.

## Licence

MIT, see [LICENSE](LICENSE). Patent grant in [PATENTS](PATENTS). Third-party code (dav2d,
Emscripten and musl, mp4box.js) is listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
