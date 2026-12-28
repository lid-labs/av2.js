# Decoder memory: WASM heap peak (23 December 2026)

The `mt` binary reserves 256 MiB up front (`-sINITIAL_MEMORY=268435456`, without growth: growing
a memory shared between threads slows decoding down). The `st` binary grows on
demand. Nothing measured what the decoder really occupies, nor whether Safari iOS tolerates the
reservation.

## What is measured

`av2js_memory_peak()` (`src/av2js/decoder.c`) returns the highest end reached by the heap
(`sbrk(0)`), in bytes from the start of the linear memory: static data, stacks and
all allocations fit below it. The value is sampled at each API call, before
the frame is returned to dav2d. It holds for the module, hence for all the decoders
of a page.

- `AV2Decoder.memoryPeak` and `AV2Decoder.memorySize` (size of the WASM memory);
- `TranscodedSegment.memoryPeak` and `memorySize`, carried by each transcoded segment;
- Shaka demo: `?height=800` forces a representation (ABR off), `?quiet=1` displays only the
  current peak and sends each segment to the server (`work/results/browser.jsonl`).

This is not the memory of the process: the JS heap, the WebCodecs frames and the MSE buffer are
not in it. No API gives the memory of the process on iPhone; on this point, the only
possible observation is that the tab survives.

## Results: whole film (Tears of Steel, 17,616 frames, 12 min 14 s)

Node 24, av2-node image, Mac M4 Pro, segment by segment as a player would
(`tests/memory_peak.mjs`, `docs/results/memory-node-20261223.jsonl`):

| Representation | 1 thread (`st` or `mt`) | `mt` 4 threads | `mt` 8 threads |
|----------------|-------------------------|----------------|----------------|
| 854×356 | 9.2 MiB | 26.8 MiB | 39.6 MiB |
| 1280×534 | 16.6 MiB | 55.6 MiB | 73.5 MiB |
| 1920×800 | 31.4 MiB | 113.1 MiB | 146.9 MiB |

`st` and `mt` with 1 thread give the same peak; the memory of `st` ends at 18, 18 and 31 MiB.

Browsers, full playback through the Shaka plugin, forced representation, 4 threads, `mt`
binary (`docs/results/memory-browser-*-20261223.jsonl`,
`docs/results/memory-iphone-20261223.jsonl`):

| Browser | Representation | Peak | Frames decoded by the browser | Errors |
|------------|----------------|-----|-----------------------------------|---------|
| Chromium 156 (Playwright) | 356p | 27.3 MiB | 17,616 | none |
| Chromium 156 (Playwright) | 534p | 55.2 MiB | 17,616 | none |
| Chromium 156 (Playwright) | 800p | 114.3 MiB | 17,616 | none |
| WebKit 27.2 (Playwright) | 800p | 105.7 MiB | 17,615 | none |
| Firefox 157 (Playwright) | 800p | 93.4 MiB | 17,616 | none |
| Safari 27.2, iPhone (4 cores reported) | 800p | 90.9 MiB | 17,616 | none |

On the iPhone, local server over https (`bench/serve.py 8765 --lan --tls`), the tab held for the
367 segments, without a lost frame; transcoding of a 2 s segment: 520 ms median, 815 ms
at worst. The Mac was playing the film in WebKit and Firefox during this measurement.

## Decision: 256 MiB kept

- The worst measured peak is 146.9 MiB (800p, 8 threads): 256 MiB are enough for this film, with
  109 MiB of margin.
- The reservation does not make the tab close on the measured iPhone, at 800p, over the length of
  the film.
- Reducing the heap would bring nothing measured and would bring the ceiling closer.

The build therefore does not change.

## Allocation failure on iPhone (28 December 2026)

Seen once, iPhone 16, Safari 27.2, `demo/shaka.html?auto=all&replay=1&rvfc=0`: five playbacks
in a row, each with a new Shaka player, hence a new worker and a new `mt` memory of
256 MiB. The tabs of three previous runs had stayed open.

- Playbacks 1 to 3: carried through to the end. Playback 4: Shaka error 3018, "Out of memory".
  Playback 5: no error, no segment, playback frozen.
- **Where the two failures stop** (server log): the worker loads
  `transcode-worker.js` and `av2js_decoder.mjs`, then never requests the `.wasm`, which each
  successful playback requests. In the emscripten module, this order is: creation of the 8 workers
  of the thread pool, then `new WebAssembly.Memory` of 256 MiB shared, then
  download of the `.wasm`. The two failures therefore occur at the creation of the memory.
- **Playback 4**: the allocation throws a `RangeError`, which the worker's init returns to the
  page. This is the intended behavior.
- **Playback 5, cause not established**: at the same point, the worker returned nothing, neither
  a response nor an error event. Not reproduced outside the iPhone.
- **Fix**: `TranscodeClient.init` gives up after 30 s without a response, stops the worker
  and rejects; the Shaka plugin turns it into an error 3018. A normal init responds in less than
  a second once the files are loaded; the margin covers the download of the binary
  (1 MB). Verified in vitest on a silent fake worker, not on an iPhone.
- **What the code does on closing**: `destroy()` of the transmuxer calls
  `TranscodeClient.close()`, which stops the worker, and the demo awaits `player.destroy()`
  between two playbacks. Not measured: the moment when Safari really gives back the 256 MiB of a
  stopped worker, and the weight of the other tabs. The 8 workers of the pool are created before
  the allocation: after a failure, they live until the transcoding worker is stopped.

## Limits

- A single film, 1920×800 at most. The peak grows with the frame size and with the number of
  threads: a larger stream can exceed 256 MiB, and the decoder then stops
  (`Aborted(OOM)`). Only other data point: 143 MiB with 8 threads on a 1080p stream of 60 frames
  (`pedestrian_1080p_q160`, trial outside the repository).
- The peak varies from 93 to 114 MiB depending on the browser, at 800p with 4 threads; cause not
  investigated.
- A single iPhone, model not recorded, a single playback.
- 8-bit only, like the binaries.

## Reproduce

The DASH streams of `work/dash/tos*` cannot be produced from the public repository alone yet
(`docs/content.md`, "Reproduce"). `--tls` needs the certificate of `scripts/make_cert.sh`, which
runs in the `av2-bench` image, not published either.

```bash
scripts/test_core_js.sh                                   # builds packages/core/dist
docker run --rm -v "$PWD:/r" -w /r av2-node node tests/memory_peak.mjs work/dash/tos/tos_800 mt 4
TOS_FULL=1 TOS_HEIGHT=800 TOS_BROWSERS=chromium scripts/test_shaka_browser.sh   # 12 min
python3 bench/serve.py 8765 --lan --tls   # then, on the iPhone:
#   https://<Mac ip>:8765/demo/shaka.html?clip=tos&height=800&quiet=1&auto=1
```
