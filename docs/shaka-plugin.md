# Shaka Player plugin (22 December 2026)

`@av2js/shaka-plugin` registers a Shaka transmuxer for `video/mp4; codecs="av02…"`: each AV2
segment is transcoded to H.264 in the `@av2js/core` worker (`docs/transcode.md`), then appended
by Shaka to MSE as an H.264 stream. Demo: `demo/shaka.html` (streams of `docs/dash.md`).

## In brief

- **Shaka 5.3.9 plays the 4 test DASH streams to the end**:
  - Playwright's Chromium 156, WebKit 27.2 and Firefox 157;
  - Chrome 159, Firefox 162 and Safari 27.2 on a Mac M4 Pro;
  - Safari 27.2 and Chrome iOS 159 on an iPhone 16;
  - transmuxer active (SourceBuffer `avc1.640028`, never `av02`), 0 errors, 60 frames
    transcoded without loss per stream.
- **Seek** (start at 1.3 s then back to 0): one reset of the transcoder, playback to the end,
  everywhere.
- **Coexistence with another `video/mp4` plugin** (the slot of the hevc.js one, APPLICATION
  priority): verified in the three Playwright browsers.
- **Safari and the iOS browsers counted fewer decoded frames** than the 60 transcoded
  (down to 48 out of 60 in Safari on Mac in 1080p, 38 to 55 on iPhone). No frame is lost:
  Safari's counter lags when it is read at the end of playback
  ("Frames counted by Safari and WebKit").
- **On iPhone, a Safari whose WebCodecs was stuck** first froze playback at the first
  segment, without an error. Restarting Safari was enough. Cause not established ("Ruled out").

## Design choices

Taken from `@hevcjs/shaka-plugin` (MIT, same author): shape of the API
(`registerXTransmuxer(shaka, config)` → handle), refusal of multiplexed audio and video,
init cache. Changes, based on a reading of the Shaka 5.3.10 code and on experiments in the
three Playwright browsers:

- **The AV2 init returns an empty buffer; the first media segment returns `{data, init}`.** The
  avcC only exists after the first encoded chunk. Shaka 5.3 appends `init` then `data`
  (`media_source_engine.js`), and does not append an empty buffer. hevc.js instead encodes a
  black frame at init to obtain the avcC.
- **Same init sent again**: the transcoder stays and the H.264 init already produced is
  returned. A different init (another representation) creates a new transcoder, whose first
  segment carries a new H.264 init.
- **Seek**: if `reference.startTime` deviates by more than 1 ms from the end of the previous
  segment, `reset()` before transcoding. The demuxer and the encoder start again from scratch
  (mp4box gives wrong `cts` values after going backwards, `docs/core-js.md`).
- **Constant advertised `codecs` string: `avc1.640028`.** `convertCodecs` is called before any
  encoding, without the frame size, and the string is also used for `MediaCapabilities`.
  Playwright's Chromium, WebKit and Firefox accept a SourceBuffer declared with a level, or even
  a profile, different from the actual avcC (Playwright's Firefox produces Baseline). The real
  Chrome and Firefox on Mac confirm it.
- **Constructor without side effects, worker created at the first `transmux`.** Shaka creates
  and destroys an instance at each probe (`findTransmuxer`), up to 28 times per load in WebKit.
- **PREFERRED priority, not APPLICATION.** Shaka stores transmuxers under the key "type without
  parameters + priority" (`transmuxer_engine.js`). `video/mp4` in APPLICATION is the slot of
  `@hevcjs/shaka-plugin`: with both registered, one would overwrite the other (hevc.js #447).
  Shaka probes all priorities, from the highest to the lowest, and keeps the first
  transmuxer that accepts the stream. No transmuxer built into Shaka occupies `video/mp4`.
  `unregister()` frees the slot without being able to check who occupies it: Shaka does not
  export `findTransmuxerPlugin` in its compiled build.
- **No transmux in Shaka's worker** (`mediaSource.transmuxWorkerUrl`): the plugin would not be
  registered there. Documented as not supported.
- **No bundler for the demo**: Shaka through a `<script>` tag (npm package), the plugin as a
  module, an import map for `@av2js/core/client`.

**Shaka version**: 5.3.9 for the measurements of this document (the repository moved to 5.4.0 on
28 December 2026). 5.3.10 was released on
22 December 2026 at 11:56 UTC. pnpm's minimum age rule refuses it, and the exception that pnpm then
adds automatically to `pnpm-workspace.yaml` was removed. Between the two versions, only
`streaming_engine.js` changes (an iterator reset after the buffer is emptied, Shaka #11219),
unrelated to the transmux. Peer dependency: `shaka-player >=5.3` (`{data, init}`).

## Measurement environment

- Playwright 1.64.1 (image `mcr.microsoft.com/playwright:v1.64.1-noble`, arm64): Chromium
  156.0.8078.80, WebKit 27.2, Firefox 157.0. Screen and viewport of 1920×1080: at 1280×720,
  Playwright's WebKit classes itself among TVs and refuses the 1080p variant (error 4032).
  Software encoders: the test checks behaviour, not throughput.
- Mac M4 Pro (14 cores), Chrome 159 and Firefox 162 (fresh profiles), Safari 27.2 (window in
  the foreground), `bench/serve.py` on localhost (cross-origin isolation active).
- iPhone 16 (4 cores reported), Safari 27.2 and Chrome iOS 159, temporary static site (https,
  cross-origin isolation active; the script that assembled it is not published), deleted after the
  measurements. Safari announces itself as "iPhone OS 18_7" whereas Chrome iOS reports iOS 27.2.1:
  the system version was not recorded separately.
- Streams: the 4 kf16 streams (AVM, 60 frames, segments of 16, 16, 16 and 12 frames) split by
  `scripts/make_dash.py`. `@av2js/core` and `@av2js/shaka-plugin` as of
  22 December 2026, `mt` binary, 4 threads.

## Method

- **Browser test** (`tests/e2e/shaka.mjs`), per browser:
  - full playback of Johnny and of PedestrianArea: 4 segments transcoded, 60 frames, none
    lost in transcoding, no reset, SourceBuffer `avc1` and never `av02`, one buffered range
    from 0 to the duration of the stream, playback up to `ended`;
  - frames decoded by the browser (`getStats().decodedFrames`): 60 required in Chromium and
    Firefox. Playwright's WebKit counts from 57 to 60 depending on the run, for 60 frames
    transcoded: at least 55 required;
  - PedestrianArea with a fake `video/mp4` plugin in APPLICATION, registered after ours;
  - start at 1.3 s then back to 0: at least one reset, a buffered range that goes up to the
    end, playback up to `ended`.
- **Seek**: a forward seek does not guarantee a reset. Depending on the speed of the browser,
  everything is already buffered, or Shaka has already chained the segments. Going back to 0
  targets segment 1, never loaded, and the seek is discontinuous whatever the buffer. The page
  waits for 0.25 s of playback before seeking. To enforce the start position, Shaka resets the
  position every 100 ms as long as it still equals its origin 0 (`PlayheadMover`,
  `video_wrapper.js`): a seek to 0 earlier than that is undone, as observed in Chromium.
  Settings of the seek case: `bufferingGoal` 0.5 s, `rebufferingGoal` 0.1 s,
  `inaccurateManifestTolerance` 0. With the default setting, Shaka steps back by 2 s when a
  segment does not cover the targeted instant.
- **Real browsers**: `demo/shaka.html?auto=all`, that is the 4 streams, then the seek scenario
  on PedestrianArea. One JSON line per playback, recorded by `bench/serve.py`.

## Results

Browser test, all the runs of 22 December 2026 after the seek scenario was tuned (last
run in `docs/results/shaka-browser-20261222.jsonl`): 12 cases out of 12. Codecs produced:

| Browser | Johnny | PedestrianArea |
|---|---|---|
| Chromium 156 | `avc1.640c20` | `avc1.640c28` |
| WebKit 27.2 (ManagedMediaSource) | `avc1.640c28` | `avc1.640c2a` |
| Firefox 157 (Baseline) | `avc1.42c028` | `avc1.42c02a` |

Seek, segments transcoded (frames): 16, 12, then reset, then 16, 16, 16, 12. These are
segments 3 and 4, then segments 1 to 4: Shaka empties the buffer on the seek and reloads
everything.

Mac M4 Pro (`docs/results/shaka-mac-20261222.jsonl`):

Frames decoded / dropped:

| Stream | Chrome 159 | Firefox 162 | Safari 27.2 |
|---|---|---|---|
| Johnny 720p (1 s) | 60 / 1 | 60 / 0 | 60 / 0 |
| ControlledBurn 720p (2 s) | 60 / 0 | 60 / 0 | 60 / 0 |
| PedestrianArea 1080p (2.4 s) | 60 / 0 | 60 / 0 | 48 / 0 |
| CrowdRun 1080p (1.2 s) | 60 / 1 | 60 / 0 | 56 / 0 |
| PedestrianArea, start 1.3 s then 0 | 70 / 0, 1 reset | 67 / 0, 1 reset | 47 / 0, 1 reset |

iPhone 16, frames decoded / dropped, and transcoding time per segment excluding the first
(`docs/results/shaka-iphone-safari-20261222.jsonl`,
`docs/results/shaka-iphone-crios-20261222.jsonl`):

| Stream | Safari 27.2 | Chrome iOS 159 | Transcoding per segment (Safari) |
|---|---|---|---|
| Johnny 720p (60 fps) | 60 / 0 | 60 / 0 | 116 to 138 ms for 267 ms of video |
| ControlledBurn 720p (30 fps) | 48 / 0 | 54 / 0 | 118 to 127 ms for 533 ms |
| PedestrianArea 1080p (25 fps) | 55 / 0 | 38 / 0 | 276 to 281 ms for 640 ms |
| CrowdRun 1080p (50 fps) | 48 / 0 | 48 / 0 | 470 to 478 ms for 320 ms: not real time |
| PedestrianArea, start 1.3 s then 0 | 66 / 0, 1 reset | 66 / 0, 1 reset | |

The first segment of each stream costs from 250 to 670 ms: it includes the choice of the
encoder and the init of the transcoder. These results are transcribed from the page, without
`bench/serve.py`. The final summary of each run was cut off when pasting.

"Dropped": Shaka's `droppedFrames`, that is the frames that the browser did not
display. No frame was lost in transcoding. In the seek case, the decoded frames
exceed 60 because segments 3 and 4 are decoded twice.

## Ruled out

- **First Safari iOS run**: playback stayed frozen, hourglass on the time bar. The
  steps of the diagnosis (`demo/shaka.html?debug=1`, then a temporary WebCodecs probe, outside
  the repository):
  - the worker and the init of the transcoder respond; the first segment does not come back;
  - AV2 decoding alone holds 145 fps (`demo/transcode.html`, `decode` mode); encoding
    alone returns nothing;
  - in a worker as on the page, any configuration (High or Baseline, `quality` or
    `realtime`): `VideoEncoder.isConfigSupported` does not answer within 4 s, neither do the
    flushes, the queue rises from 1 to 16 without `dequeue`, chunk or error;
  - after restarting Safari, the same probe answers in less than 20 ms everywhere and the demo
    plays everything.

  Safari's tabs share the same media process. Nothing tells whether the stall preceded
  our attempts or came from the first attempt of the demo. Without a maximum delay, playback
  stayed frozen without a message. Since then, the encoder gives up after 5 s (probes) or 10 s
  (queue, flush), and the plugin returns the Shaka error 3018 with the message "WebCodecs
  VideoEncoder gave no answer… restarting the browser may be enough" (`docs/transcode.md`).
  Verified in vitest (fake silent encoder) and in the three Playwright browsers
  (`fail=stall`); not on a Safari iOS actually stuck, since the stall was not reproduced.

  Reproduction attempt (up to 28 December 2026): the stall did not come back on iPhone, Safari 27.2
  (model not recorded on 23 December 2026). Playbacks done since then, all transcoded by WebCodecs:
  5 on 22 December 2026 after the restart, the whole film on 23 December 2026 (17,616 frames,
  `docs/memory.md`), 10 on 27 December 2026 and 8 on 28 December 2026 (measurements of "Frames
  counted by Safari and WebKit"), on 28 December 2026 with the tabs of the previous runs left open.
  None returned `EncoderStalledError`. For lack of a known cause, no test triggers the stall: the
  attempt is limited to these repeated playbacks. On 28 December 2026, one playback stayed frozen
  without an error after an "Out of memory" (`docs/memory.md`, "Allocation failure on iPhone"): a
  different symptom, the worker never requested the WASM binary there, whereas on 22 December 2026
  it responded. If the stall comes back, record: iOS version, open tabs and video applications, time
  since Safari was launched, and the result of `demo/transcode.html` in `encode` mode before any
  restart.

## Frames counted by Safari and WebKit (27 December 2026)

The tables of 22 December 2026 give fewer decoded frames than the 60 transcoded in Safari and on
iPhone. These are miscounted frames, not lost frames.

- **Cause**: Safari does not update `getVideoPlaybackQuality().totalVideoFrames` (read by
  Shaka's `getStats().decodedFrames`) at each frame. Read at the `ended` event, as the demo
  did, it is missing the last frames; it catches up afterwards.
- **Measurement**, Safari 27.2 on Mac M4 Pro, series `auto=all&replay=1&rvfc=0`, 4 runs (2 for
  the last column), counter at the end, then one second later:

  | Stream | At `ended` | 1 s later | Replay, 1 s later | Replay, 3 s later |
  |---|---|---|---|---|
  | Johnny 720p | 60 | 60 | 60 | 60 |
  | ControlledBurn 720p | 60 | 60 | 49 | 60 |
  | PedestrianArea 1080p | 48 | 60 | 60 | 60 |
  | CrowdRun 1080p | 56 to 60 | 60 | 58 or 60 | 60 |

  The replay plays the buffer again from 0, without transcoding: the lag therefore does not
  depend on transcoding. `droppedVideoFrames` is 0 everywhere. One replay out of the two
  measured after the seek stayed at 51 after 3 s.
- **iPhone 16, Safari 27.2, same series, one run** (28 December 2026): ControlledBurn 45 at `ended`,
  60 one second later; Johnny and PedestrianArea 60 at both readings; replays at 60.
- **The code of 22 December 2026, rebuilt for this section, gives the same numbers** (3
  runs: 60, 60, 48, 56 to 58), as do two other revisions (read on screen, not
  recorded): the counter has not changed, neither has playback.
- **`requestVideoFrameCallback` changes the measurement**: as soon as the page registers this
  callback, Safari keeps the counter up to date frame by frame. With it, 60 at `ended` on the
  4 streams, on Mac (27 playbacks) as on iPhone 16 (3 runs), and `presentedFrames` is 60, then
  120 after the replay. It is the browser itself that says it presented the 60 frames. The demo
  now registers it; `rvfc=0` removes it.
- **Playwright's WebKit (Linux)**: its `totalVideoFrames` is not cumulative. It is from 57
  to 60 after playback and the replay adds from −1 to +1 to it, not 60; `presentedFrames` is
  60, then 120. The test therefore keeps its threshold of 55 out of 60 for WebKit and records
  `presented`.
- **A frame-loss criterion** (for example less than 1 % of frames lost) is to be judged on
  `droppedVideoFrames` and on `presentedFrames`, or on `totalVideoFrames` read a few seconds after
  the end, never read at `ended` in Safari.
- Measurements: `docs/results/shaka-frames-20261227.jsonl` (fields `at_end`,
  `one_second_later`, `replay`); `docs/results/shaka-browser-20261227.jsonl` for Playwright.

## Not verified

- **Memory error on iPhone** (`docs/memory.md`, "Allocation failure on iPhone"): in the `rvfc=0` run
  of 28 December 2026, the fourth playback of the page (CrowdRun) failed with Shaka 3018, "Out of
  memory", and the next one stayed stuck without an error. Seen once, cause not established.
  CrowdRun and the seek therefore have no measurement without the callback on iPhone.
- **Cause of the WebCodecs stall in Safari iOS** ("Ruled out"): not reproduced.
- **Browser that decodes AV2 natively**: none today. Shaka should then not go through the transmuxer
  (`needTransmux = forceTransmux || !supported`, `media_source_engine.js`), but this is not verified
  by any test.
- **Coexistence with the real `@hevcjs/shaka-plugin`**: verified with a fake plugin in the same
  slot, not with the package.
- **Representation switch** (ABR): verified only as a forced switch, ABR off,
  on the Tears of Steel excerpt at three resolutions (`switch=1`, `docs/content.md`), in the
  three Playwright browsers: widths 1920, 854 then 1920 on display, 3 AV2 inits,
  a single buffered range, 352 frames transcoded (WebKit counted 350 decoded on one
  run, 352 on another). Not verified:
  the automatic choice of Shaka's ABR, real Safari and Chrome, iPhone.
- **Long playback** (10 minutes, thermal behaviour): not measured here.

## Reproduce

The streams of `work/mp4/` are made as in `docs/core-js.md`, "Reproduce". The Tears of Steel
excerpt cannot be produced from the public repository alone yet (`docs/content.md`, "Reproduce").

```bash
python3 -I scripts/make_dash.py work/mp4/*_kf16.mp4     # DASH streams → work/dash/
# Tears of Steel excerpt (work/dash/tos_extrait): docs/content.md, "Reproduce"
scripts/test_core_js.sh && scripts/test_shaka_plugin.sh  # packages built and tested
scripts/test_shaka_browser.sh                            # Playwright, docs/results/shaka-browser-<date>.jsonl
python3 bench/serve.py 8765                              # then http://localhost:8765/demo/shaka.html?auto=all
```
