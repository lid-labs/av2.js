# `@av2js/core`: fMP4 demuxer and JS decoder (22 December 2026)

What the package contains, how it is verified, what remains.

## Contents

- **pnpm monorepo** (`package.json`, `pnpm-workspace.yaml`), package `packages/core`,
  `"private": true` until publication. Tooling in the `av2-node` image
  (`docker/node.Dockerfile`: Node 24.24.0, pnpm 12.30.1), dependencies pinned by
  `pnpm-lock.yaml`: mp4box 2.6.0, TypeScript 7.1.2, tsup 9.0.0, vitest 5.1.2.
- **`AV2Decoder`** (`src/decoder.ts`) on top of the C API `av2js_decoder_*` (`docs/core-wasm.md`).
  - `create({ threads, binary })`: `mt` if the page is isolated (`crossOriginIsolated`) and
    `threads > 1`, otherwise `st`; `binary` forces the choice. One module per binary, loaded
    once and shared: the `mt` binary is never freed, `close()` frees the decoder only.
  - `decode(unit, timestamp)` returns 0, 1 or 2 frames, in display order, each with the
    timestamp of the sample that contained it. Frames are in compact I420, copied out of the
    WASM heap.
  - `flush()` at the end of a segment (closed GOP); `reset()` before a seek.
  - Timestamps are in track ticks (`Av2Track.timescale`): the conversion to microseconds
    is done by the transcoder (`docs/transcode.md`).
  - `DecodedFrame.color`: color description read from the stream (`ColorDescription`, CICP
    codes). In an MP4 it is in the track's `colr` box (`Av2Track.color`), which takes precedence
    (`docs/transcode.md`, "Color").
- **`FMP4Demuxer`** (`src/fmp4-demuxer.ts`): initialization segment in the constructor, then
  `parseSegment(moof + mdat)`. mp4box.js 2.x knows neither `av02` nor `av2C`: the track
  (chosen by its `av02` entry), its dimensions, its `timescale` and `av2C` are read by hand;
  mp4box only provides the sample table of each fragment. `reset()` recreates the mp4box
  reader and gives it the initialization again: within one instance, a fragment read after
  a later fragment comes out with wrong `cts` values (fragment 0 after fragment 2: `cts` 48
  instead of 0, measured on mp4box 2.5.0).
- **Sample reformatting** (`src/av2-sample.ts`): TypeScript reimplementation of the av2_demux
  algorithm (AOM av2-tools, `apps/av2_demux/av2_demuxer.cpp`, BSD-3-Clause-Clear license),
  with no code copied.
  1. Temporal delimiter (`01 08`) in front of each sample, unless it already carries one.
  2. At access points (first sample since the initialization or a reset, sync sample, or
     sample that contains a `CLOSED_LOOP_KEY`, `OPEN_LOOP_KEY` or `RAS_FRAME` frame): global
     configuration OBUs from `av2C`, then the sample's global prefix metadata, then the rest of
     the configuration.
  3. The rest of the sample, without the exact copies of the injected configuration OBUs.
- **Versioned binaries**: `packages/core/wasm/{st,mt}/` (`.mjs`, `.wasm`, `EMCC_VERSION`),
  copied by `scripts/build_core_wasm.sh`, which reports any difference from what it has just
  produced. `dist/index.js` loads them with `import("../wasm/<st|mt>/av2js_decoder.mjs")`.

## Differences from the av2-isobmff draft and from av2_demux

- **Draft** (§3.4.1, `index.bs` lines 572-585, commit `5e2d7a346571`): 5 steps, the 5th
  optional. There the configuration is written in front of each sample (a note encourages
  writing it only when needed), and all the "possibly out-of-band" OBUs of the sample are
  removed, not only the exact copies. We follow av2_demux: the output is byte-for-byte
  identical to its output on the 8 MP4s, and decodes identically to avmdec.
- **av2_demux** stops silently on a malformed OBU and loses the end of the sample;
  `splitObus` throws an error.
- **Explicitly rejected**: a track with several sample entries (av2_demux re-injects the
  configuration when the entry changes, a path that no stream exercises), in-band configuration
  (`au02`), an `av2C` with a non-zero VERSION.

## Verification (22 December 2026, Mac M4 Pro, `scripts/test_core_js.sh`, av2-node image)

- **Streams**: the 4 CTC streams (one keyframe, one fragment) and 4 streams re-encoded with a
  keyframe every 16 frames (`scripts/encode_clips.sh 160 5 16`: keyframes 0, 16, 32 and 48,
  fragments of 16, 16, 16 and 12 frames), put into MP4 by `scripts/mp4_roundtrip.py`
  (identical round trip, 4 `moof`). avmdec hashes: `docs/results/core-js-20261222.jsonl`
  and `scripts/avmdec_ref.sh`.
- **Unit tests** (7, `src/av2-sample.test.ts`, crafted OBUs): delimiter absent or present,
  injection at the first sample, at the sync sample and in front of a keyframe, OLK or RAS not
  marked sync, removal of exact copies, position of global prefix metadata, `av2C` (count,
  VERSION, extra bytes), truncated OBU.
- **End to end** (`src/decode.test.ts`, init and segments given separately, as a player would):
  - reconstruction identical to the `.demux.obu` files of av2_demux, on the 8 MP4s;
  - `st` with 1 thread and `mt` with 4: hash equal to that of avmdec, both continuously (one
    final drain) and segment by segment (one drain per fragment); as many frames as
    samples, in total and per segment; timestamps equal to the sorted `cts` values, in total and
    per segment. 16 decodes, `check_results.py`: 0 mismatches;
  - kf16 streams: segment 2, reset, then segment 0: timestamps and hash of each segment
    equal to those of the in-order decode;
  - rejection of an `au02` track.
- **Segment with several `moof`** (`src/segment-transcoder.test.ts`, 23 December 2026): hevc.js
  gave wrong timestamps to these segments. Two cases per kf16 stream, real decoder and fake
  encoder:
  - each GOP split into two `moof` + `mdat`, the second without a keyframe: same samples
    as the original segment, same frames, `cts` from 0 to 59, output `tfdt` 0, 16, 32 and 48;
  - two segments in a single buffer (two `moof`, two keyframes): one output segment of
    32 frames, `cts` from 16 to 47.

  No fix was needed. Control mutation: an output `tfdt` shifted by 16
  makes the second case fail.
- **Limit found**: mp4box 2.6.0 reads the `tfdt` only of the first fragment of an instance and
  then chains each `dts` onto the previous sample (`dist/styp-*.mjs`,
  `first_traf_merged`). A wrong `tfdt` in the second `moof` therefore changes nothing, and a gap
  between two `moof` would be closed silently. This is the cause of the wrong `cts` values after
  going backwards: only `reset()` makes a `tfdt` be read again.
- **Non-contiguous segment without `reset()`** (28 December 2026): `FMP4Demuxer.parseSegment`
  reads the `tfdt` of the first `moof` of each segment; if it does not continue from the last
  sample returned, the demuxer starts again from the initialization segment, as after `reset()`.
  Tests: segments 0, 2, 0 then 3 to the decoder, and 0, 2 then 1 to the transcoder, without
  `reset()`: timestamps and frames of each segment in their place (6 cases, red before the fix).
  The decoder does not need to be reset as long as `flush()` closes each segment. Still out of
  reach: a gap between two `moof` of a single buffer, which mp4box always closes.
- **Package**: `npm pack --dry-run` after the build contains `dist/index.js`, `dist/index.d.ts`,
  `LICENSE`, `PATENTS`, `THIRD-PARTY-NOTICES.md` (copied at `prepack`) and the two binaries.
  `dist/` loaded by Node decodes a segment with `st` and `mt`.

## Typed refusals and cropping (23 December 2026)

- **`Av2Error`** (`src/errors.ts`): `code` field among `unsupported-bit-depth` (stream that is
  not 8-bit), `unsupported-chroma-format` (not 4:2:0), `unsupported-dimensions` (odd displayed
  width or height, rejected by `SegmentTranscoder`), `decode-error` (dav2d failure on the data)
  and `invalid-container` (malformed MP4). After an error, `reset()` before decoding
  again. The worker passes the code on, `TranscodeClient` rebuilds the error, and the Shaka
  plugin keeps it in `data[0]` of error 3018. `@av2js/core` and `@av2js/core/client` each embed
  the class: test with `isAv2Error(e)`, not with `instanceof`.
- **Corrupted inputs** (28 December 2026, `src/corrupted.test.ts`): initialization
  segments, media segments and samples truncated, with one bit flipped or with 8 random
  bytes, drawn from a fixed-seed generator, on two streams. Each input returns a
  result or an `Av2Error`, then the intact stream, given again to the same object after
  `reset()`, decodes like avmdec; damaged samples also passed to the `mt` binary. No hang or
  crash observed. Before this work, a malformed MP4 came out as a `TypeError` or `RangeError`
  from mp4box. Two cases to know about: a segment truncated before the end of its `moof` returns
  `null` (mp4box waits for the rest), and damaged timestamps can lead to the refusal "H.264
  chunks out of order", which remains a plain `Error`. Not covered: the worker in a browser.
- **Cropping**: frames come out at the size of the window (`docs/core-wasm.md`). The MP4 track
  written by av2_mux keeps the coded size (1920×1088): `SegmentTranscoder` therefore creates
  the H.264 encoder at the first decoded frame, at its size (1920×1080).
- **Versioned test streams** (`packages/core/fixtures/`, 1 to 3 kB each, 4 synthetic
  frames, `scripts/make_fixtures.py`, AVM `f99503b6`): 1920×1088 cropped to 1920×1080,
  144×112 cropped to 128×96 (four offsets), 10-bit, 4:4:4, 65×49. `fixtures.json` holds
  the avmdec hash of each.
- **Tests** (`src/fixtures.test.ts`, 10 cases): the two cropped streams come out at the size of
  the window with the avmdec hash, with `st` 1 thread and `mt` 4 threads; the transcoder
  configures the encoder and the H.264 track as 1920×1080; one test per refusal checks the type,
  the code and the message; the 65×49 stream decodes like avmdec and is rejected only at
  transcoding; the decoder reused after a refusal and a `reset()`. In Chromium, WebKit and
  Firefox (`tests/e2e/shaka.mjs`, `docs/results/shaka-browser-20261223.jsonl`): the cropped
  stream is displayed at 1920×1080, the 10-bit stream stops Shaka on error 3018 with the message
  of the `Av2Error`.
- **Limits**: the DASH manifest from `scripts/make_dash.py` announces the coded size (1088
  lines), which WebKit rejects on a 1080-line screen (error 4032): the test gives it a
  1088-line screen. An odd window offset is not exercised by any stream.

## Public API (28 December 2026)

What the package exports, and nothing else: `src/public-api.test.ts` fails as soon as a name
is added or disappears. The rest (`av2-sample`, `fmp4-muxer`, `h264-encoder`, `parseInit`,
`codecFromAvcC`) is internal and may change without notice.

**`@av2js/core`** (`dist/index.js`, depends on mp4box and loads the WASM binaries)

| Export | Members |
|---|---|
| `AV2Decoder` | `create(options?)`, `binary`, `threads`, `dav2dVersion`, `memoryPeak`, `memorySize`, `decode(data, timestamp)`, `flush()`, `reset()`, `close()` |
| `FMP4Demuxer` | `new FMP4Demuxer(init)`, `track`, `parseSegment(segment)`, `reset()` |
| `SegmentTranscoder` | `create(init, options?)`, `binary`, `threads`, `timescale`, `transcode(segment)`, `reset()`, `close()` |
| `TranscodeClient` | `new TranscodeClient(workerUrl)`, `init(init, options?)`, `transcode(segment)`, `reset()`, `close()` |
| `Av2Error`, `isAv2Error` | `code`, `message` ("Typed refusals and cropping") |

Types: `Binary`, `DecoderOptions`, `DecodedFrame`, `ColorDescription`, `Av2Track`,
`Av2Sample`, `TranscoderOptions`, `TranscodedSegment`, `WorkerTranscoderOptions`,
`Av2ErrorCode`.

**`@av2js/core/client`** (`dist/transcode-client.js`, no dependency): `TranscodeClient`,
`Av2Error`, `isAv2Error`; types `WorkerTranscoderOptions`, `TranscodedSegment`, `Binary`,
`Av2ErrorCode`.

**`@av2js/core/transcode-worker`** (`dist/transcode-worker.js`): the worker script, to be given
by URL to `TranscodeClient`; it exports nothing, and its message protocol is internal.

Marked `@internal` and removed from the published declarations (`stripInternal`):
`TranscoderOptions.encoderFactory` (injection of an encoder by the tests),
`TranscodeClient.measure` (bench of `demo/transcode.html`) and `TranscodeClient.worker` (log
of `demo/shaka.mjs`). They remain in the JavaScript, which the demos call.

## Not verified here

- Loading of the binaries by a bundler. In a browser: `docs/transcode.md`.
- The decoder's error paths beyond an overwritten sample (corrupted inputs: "Typed refusals and
  cropping").
- A stream with open keyframes (OLK) or RAS: only the unit tests exercise this path.

## Reproduce

The streams are rebuilt from a fresh clone. On 28 December 2026 (Mac M4 Pro, Docker arm64, AVM
`f99503b6`) the IVF streams came out byte for byte identical to those measured here, with the
same avmdec hashes; the MP4 files differ only by the creation and modification times that
`av2_mux` writes (18 bytes). The source clips are downloaded from media.xiph.org (about 540 MB)
and are not redistributed.

```bash
docker build -t av2-bench -f docker/bench.Dockerfile docker
docker build -t av2-node -f docker/node.Dockerfile docker
docker build -t av2-wasm -f docker/wasm.Dockerfile docker
scripts/build_avm.sh                                   # avmenc, avmdec at the commit of the streams
scripts/build_av2_tools.sh                             # av2_mux, av2_demux
scripts/fetch_clips.sh                                 # 60 frames of 4 CTC sequences, SHA-256 checked
scripts/encode_clips.sh                                # the 4 CTC streams, one key frame
scripts/encode_clips.sh 160 5 16                       # kf16 streams (≈ 15 min)
scripts/encode_edge_streams.sh                         # 7 edge streams (docs/kernels-simd128.md)
/usr/bin/python3 -I scripts/mp4_roundtrip.py work/streams/*p_q160*.ivf   # the 8 streams of work/mp4/
scripts/avmdec_ref.sh
scripts/build_core_wasm.sh                             # binaries of packages/core/wasm, checked on every stream
scripts/test_core_js.sh                                # type check, vitest, build, package, check_results
```
