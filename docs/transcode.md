# AV2 → H.264 transcoding (22 December 2026)

`@av2js/core` transcodes an AV2 fMP4 segment into an H.264 fMP4 segment playable by MSE: demux,
WASM decoding, WebCodecs encoding frame by frame, mux. All of it runs in a module worker
(`dist/transcode-worker.js`). Demonstration and measurement page: `demo/transcode.html`.

## In brief

- **Threshold reached**: 30 fps sustained for 30 s in 720p on iPhone. Measured: 130 and
  118 fps for the full chain (minimum per loop 127 and 110).
- **1080p on iPhone**: PedestrianArea 47 fps, for a 25 fps stream; CrowdRun 28 fps, below
  the stream's frame rate (50 fps): not real time, but above the 24 or 25 fps of an
  ordinary broadcast, with little margin.
- **On iPhone, the bottleneck is AV2 decoding**: the H.264 encoder holds 135 to 237 fps, and the
  full chain follows decoding alone (CrowdRun: 29.9 for decoding alone, 28.0 for the chain).
- **Mac M4 Pro**: full chain between 44 (CrowdRun, Firefox) and 200 fps (Johnny, Chrome).
- **Playback verified** in Playwright's Chromium, WebKit (ManagedMediaSource) and Firefox:
  60 frames, none lost, a single buffered range, playback to the end, seek with reset.
- **Playback not verified on a real iPhone**: the iPhone measurement does not play the video
  ("Not verified").

## Design choices

Taken from hevc.js (MIT, same author): level chosen from the size, 0.1 bit per pixel,
`avc` format, latency mode probed by an empty flush (hevc.js #406), fMP4 muxer (video
part). Changes:

- **`quality` before `realtime`**: in `realtime`, Chrome Mac loses frames without an error when
  the bitrate is tight (hevc.js #442). Measured here: every browser took `quality`.
- **B-frame probe**: 6 grey frames encoded; if the chunks come out of order, fallback
  to Baseline (`avc1.42e0xx`). Playwright's Firefox (Linux) switches to Baseline; Chrome, Safari,
  Firefox Mac and iPhone stay in High.
- **A chunk finds its frame by the timestamp**, not by its rank: a frame lost by
  the encoder lengthens the previous one, the segment keeps its duration (hevc.js #442). Chunks
  out of order: error.
- **New encoder per segment**, key frame first; H.264 initialization segment taken from
  the avcC of the first chunk, rebuilt if it changes. The `codecs` string comes from the avcC,
  not from the configuration: Chrome asks for `avc1.640028` and produces `avc1.640020` in 720p.
- **Waiting for `dequeue`** when the encoder queue exceeds 1: decoding and encoding
  overlap, memory stays bounded.
- **Maximum delay on every wait for WebCodecs**: 5 s for the probes (`isConfigSupported`,
  empty flush, B-frames), 10 s for the queue and the flush of a segment; beyond that,
  `EncoderStalledError` ("restarting the browser may be enough"). A Safari iOS 27.2 was seen
  with an inert WebCodecs, without an error, until it was restarted (`docs/shaka-plugin.md`,
  "Ruled out"). A blocked probe stops the choice: the other configurations are not
  tried, they would not answer any better.
- **Timestamps**: the sample's timestamp comes out of the decoder on the frame
  (`docs/core-wasm.md`), converted to µs for the VideoFrame; duration up to the next frame, the
  last one up to the end of the segment; same timescale as the source.
- **Color**: the source's description (primaries, transfer, matrix, range)
  is passed on to the H.264 output; see "Color" below. Without a description, BT.709 limited
  range.
- Odd dimensions refused (`Av2Error`, code `unsupported-dimensions`, `docs/core-js.md`).
- **Packaging**: two tsup configurations; mp4box is bundled in the worker only
  (`THIRD-PARTY-NOTICES.md`, BSD-3), `dist/index.js` imports it without bundling it.

## Color (23 and 24 December 2026)

- **Reading**: the av2-isobmff draft forbids the content description OBU in the
  samples; `av2_mux` removes it and writes a `colr` box (nclx) in the `av02` entry.
  `parseInit` reads this box (`Av2Track.color`), which takes precedence. For a raw stream, the
  decoder exposes the description read in the stream (`DecodedFrame.color`,
  `av2js_frame_color()`).
- **Codes passed on**: primaries 1, 5, 6, 9; transfer 1, 6, 13, 14; matrix 1, 5, 6, 9
  (excluding PQ and HLG, specific to 10 bits, which the decoder refuses). Any other code,
  "unspecified" included, becomes BT.709. The range is kept.
- **BT.2020 in 8 bits** (28 December 2026): primaries and matrix 9, transfer 14. The `colr`
  box and the VUI receive these codes as they are; the `VideoFrame` receives `"bt2020"`,
  `"bt2020-ncl"` and, for transfer 14, `"bt709"` (same curve, the only name WebCodecs gives
  it). These names are in the WebCodecs specification, not in TypeScript's DOM
  types; Chromium 156, WebKit 27.2 and Firefox 157 accept them. Fixture
  `colour_bt2020_limited.mp4`, with less saturated flat patches: Chromium converts BT.2020 to
  sRGB, where the flat patches of the two other fixtures fall outside the gamut and are
  clipped, which amplifies the coding error (difference 11 with them, although the signalling
  is correct; measurement not kept). Before the
  fix, the stream came out labelled BT.709: difference 33 in Chromium, 7 in WebKit, 3 in
  Firefox, which therefore does not distinguish this case with these flat patches.
- **Writing, three places**: `colorSpace` of the `VideoFrame`, `colr` box of the `avc1`
  entry, and `video_signal_type` of the VUI of the SPSs (`src/avc-color.ts`), in the avcC and in
  the key frames. Measured with Playwright 1.64.1:

  | Encoder | Color VUI written by the encoder | SPS repeated in the key frames |
  |---|---|---|
  | Chromium 156 | yes, from the `colorSpace` | no |
  | WebKit 27.2 (Linux) | no | yes |
  | Firefox 157 (Linux) | no | yes |

  With `colr` and `colorSpace` alone, Firefox read the BT.601 stream as BT.709 (difference 23
  out of 255) and the full-range stream as limited range (difference 18). The VUI rewritten in
  the avcC alone changed nothing: the decoder takes the SPS of the key frame. An SPS that the
  rewrite cannot follow (quantization matrices, unknown profile) is left as it is; this is the
  case of the SPS of Firefox 157's avcC, whose header byte is doubled.
- **Test criterion** (`scripts/test_colour_browser.sh`): six flat patches, read on a canvas
  after transcoding, then the same flat patches in a reference H.264 (x264, same description,
  `packages/core/fixtures/colour_*.h264.mp4`) played in the same page. Maximum difference
  between the two, tolerance 6:

  | Browser | BT.601 limited range | BT.709 full range | BT.2020 limited range (28 December 2026) |
  |---|---|---|---|
  | Chromium 156 | 5 | 3 | 6 |
  | WebKit 27.2 (Linux) | 6 | 3 | 6 |
  | Firefox 157 | 0 | 0 | 0 |
  | Safari 27.2 (Mac M4 Pro, `auto=patches`) | 3 | 2 | not measured |

  Results: `docs/results/colour-browser-20261224.jsonl`, `colour-browser-20261228.jsonl`,
  `colour-safari-20261223.jsonl`.
  The comparison with the original R'G'B' values (`worst_source`) is not used as a criterion:
  Safari manages colors (differences of 27 and 9, the same for the reference), and Playwright's
  WebKit reads full range as limited range, x264 reference included (difference 14).
- **Mutation**: color forced to "unspecified" in the transcoder, 5 cases out of 6 turn red
  (differences of 17 to 23). The sixth, WebKit Linux in full range, cannot turn red.
- **Not verified**: iPhone; Chrome and Firefox outside Playwright; a stream whose description
  changes in the middle of the track.

## Measurement environment

- Code: the same for all browsers, except that Safari Mac and iPhone have, in addition, the codec
  recorded in the measurements (no change to the measured path). dav2d `5ecf2ac`, Emscripten 7.0.5,
  `mt` binary with 4 threads, `crossOriginIsolated` true.
- Streams: the 4 `*_q160_kf16.mp4` streams (key frame every 16 frames, segments of 16, 16, 16
  and 12 frames; 60 frames: Johnny 60 fps, ControlledBurn 30, PedestrianArea 25, CrowdRun 50,
  according to the fragment durations read by `scripts/make_dash.py`).
- Mac M4 Pro, macOS 27.2.1, localhost (`bench/serve.py`): Chrome 159, Firefox 162, Safari 27.2.
- iPhone 16, iOS 27.2.1, Chrome iOS 159 (WebKit engine, like every iOS browser; the user agent says
  `CriOS`). Temporary static site over https (the script that assembled it is not published),
  deleted after the measurement: the streams have no verified distribution licence. Results copied
  from the page.
- Results: `docs/results/transcode-20261222.jsonl` (48 lines).

## Method

`demo/transcode.html?auto=all`, in a new worker per measurement, for each stream and each mode:

- **decode**: demux and decoding alone;
- **encode**: encoding alone of frames decoded in advance, segment by segment (upper bound: the
  processor is not decoding at the same time);
- **both**: `SegmentTranscoder.transcode`, the figure that decides real time.

Loops over the 4 segments for 30 s; the first pass (compilation, choice of the encoder)
is set aside and recorded separately (`first_ms`). `fps`: frames over total time of the
following loops; `fps_min`: the slowest loop.

**Window in the foreground, machine idle.** Measured on 22 December 2026 on Chrome Mac: window
covered, Johnny in decoding alone drops from 267 to 71 fps; brought back to the foreground,
272.7. Two series skewed for this reason or by another browser measuring at the same time
are ruled out ("Ruled out").

## Results (fps, 30 s per measurement)

Full chain, minimum per loop in parentheses:

| Stream | Chrome Mac | Firefox Mac | Safari Mac | iPhone 16 |
|------|-----------:|------------:|-----------:|----------:|
| Johnny 720p | 200.2 (185.3) | 152.5 (127.8) | 182.2 (180.5) | 129.7 (126.7) |
| ControlledBurn 720p | 189.4 (175.7) | 125.7 (119.4) | 176.2 (170.7) | 117.7 (110.2) |
| PedestrianArea 1080p | 104.5 (99.8) | 63.7 (60.9) | 99.7 (98.0) | 46.6 (44.4) |
| CrowdRun 1080p | 69.4 (68.5) | 44.4 (44.1) | 65.5 (64.8) | 28.0 (27.2) |

Decoding alone / encoding alone:

| Stream | Chrome Mac | Firefox Mac | Safari Mac | iPhone 16 |
|------|-----------:|------------:|-----------:|----------:|
| Johnny 720p | 267 / 289 | 225 / 254 | 271 / 279 | 164 / 237 |
| ControlledBurn 720p | 274 / 283 | 227 / 196 | 274 / 274 | 152 / 235 |
| PedestrianArea 1080p | 127 / 170 | 112 / 100 | 127 / 169 | 51 / 139 |
| CrowdRun 1080p | 77 / 162 | 69 / 92 | 73 / 161 | 30 / 135 |

- **Comparison with a decoder-only bench** (22 December 2026, 4 threads, same kernels, not
  published): decoding alone matches it (Chrome CrowdRun 76.8 against 79.2; iPhone 29.9 against 30.7
  in Chrome iOS). An estimate made before this measurement put CrowdRun 1080p on iPhone at about 21
  fps, with the whole hevc.js path (15 ms per frame) added to decoding; measured: 28.0. Encoding
  costs less, and partly overlaps with decoding.
- **Firefox Mac**: the H.264 encoder is slower in 1080p (92 to 100 fps against 160 to 170 for
  Chrome and Safari), hence a lower full chain.
- **First pass** (4 segments, new worker, choice of the encoder included): 1.0 to 1.3 times an
  ordinary loop for the full chain (Chrome Johnny 373 ms against 300; iPhone CrowdRun 2,147 against
  2,143). No tenfold slowdown on the first segment; loading the WASM module is not counted in it
  (done at `init`).
- **Codecs produced** (avcC): levels 3.1 to 4.2 chosen by the encoder (`avc1.64001f` to
  `avc1.64002a`), different from the requested level.

## Ruled out

- **Chrome Mac, first series (12:17 to 12:37)**: CrowdRun full chain at 9.2 fps,
  4 loops. Not reproduced: 69.4 on CrowdRun alone for 30 s, then 69.4 in a complete
  series. Most likely cause, not proven: window covered (see "Method").
- **13:46 to 13:56**: a Chrome 158 was measuring the same page during the Firefox series; both
  series are ruled out.
- **14:07**: short Chrome trial, window covered (decoding 71 fps).

## Not verified

- **Playback on a real iPhone**: the iPhone measurement transcodes without playing. Playback
  through ManagedMediaSource is verified only in Playwright's WebKit (Linux).
- **Safari iOS** itself: measurement made in Chrome iOS, same engine.
- **Frames lost by the encoder on a real device**: the playback page counts the missing
  chunks (`dropped`), but the measurement reads only 4 segments per stream; the 6 Playwright
  playbacks and the 2 playbacks in Chrome Mac lost none.
- **Visual quality of the H.264 at 0.1 bit per pixel**: not measured.
- **Long measurements**: 30 s per measurement, no playback of several minutes; the heating of
  an iPhone over a long playback is not measured.

## Reproduce

The streams of `work/mp4/` cannot be produced from the public repository alone yet
(`docs/core-js.md`, "Reproduce").

```bash
scripts/test_core_js.sh                 # Node tests (53), build, package
scripts/test_transcode_browser.sh       # Chromium, WebKit, Firefox (Playwright 1.64.1, Docker)
scripts/test_colour_browser.sh          # color: flat patches against H.264 reference, same browsers
python3 bench/serve.py                  # then http://localhost:8765/demo/transcode.html?auto=all
```

Safari: `demo/transcode.html?file=fixtures/colour_bt709_full.mp4&auto=patches&threads=1`.

Page parameters: `file`, `mode` (`decode`, `encode`, `both`), `seconds` (default 30),
`threads` (default 4), `binary` (`st`, `mt`). When served by `bench/serve.py`, each line also
goes into `work/results/browser.jsonl`.
