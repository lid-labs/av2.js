# WASM core: copy of dav2d and decoding API (22 December 2026)

What the core contains, how it is verified, what remains.

## Contents

- **`src/dav2d/`**: dav2d `5ecf2ac5bb5e5c343de2ed41fb05d1eeed4760d9`, imported with `git archive`.
  The imported tree was identical to upstream: `git write-tree --prefix=src/dav2d/` and
  `5ecf2ac^{tree}` both gave `32a088fe`. The SIMD128 kernels (`src/dav2d/src/wasm/` and their wiring
  in `cdef_tmpl.c`, `looprestoration_tmpl.c` and `mc_tmpl.c`) were applied on top: an upstream
  update is done on the unmodified import, then they are reapplied.
- **`src/av2js/decoder.c`**: `av2js_decoder_*` API.
  - `create(threads)`: threads clamped to 1..8 (size of the worker pool of the `mt` binary); the
    `st` binary, without threads, accepts only 1.
  - `send(data, size, timestamp)`: copies the sample; finite integer timestamp.
  - `get_picture()`: 1 if a compact 8-bit I420 frame is ready (`av2js_frame_*`), 0 otherwise.
  - `av2js_frame_color()`: color description of the frame, CICP codes in one
    integer: primaries, transfer << 8, matrix << 16, full range << 24; 2 (unspecified)
    everywhere when the stream does not describe it.
  - `drain()`: only before a keyframe (closed-GOP segment). All pending frames
    come out, including those that a following segment without a keyframe would have displayed.
    Any send is rejected (`-EAGAIN`) until the drain is finished.
  - `reset()` (`dav2d_flush`): seek, or recovery after an error.
  - Rejected, with a code specific to the API: 10-bit, which dav2d rejects itself
    (8-bit-only binary), returns `-1001`; 4:4:4, 4:2:2 and 4:0:0 return `-1002`.
  - Cropping window (conformance window): applied by the API. dav2d
    reads it (`src/obu.c:296`) without using it, whereas avmdec outputs the window. The offsets,
    in luma samples of the largest frame of the sequence, are scaled to the
    frame; chroma starts from half the luma offset. Output identical to avmdec on two
    streams (`packages/core/fixtures/crop_*.mp4`, `docs/core-js.md`).
- **`scripts/build_core_wasm.sh`**: two binaries in `work/core/`, copied into
  `packages/core/wasm/` (versioned, difference reported at each build), emscripten
  7.0.5, `-O3 -msimd128`, `-Dbitdepths=8`.
  - `st`: 1 thread, growable memory, usable without COOP/COEP.
  - `mt`: threads (SharedArrayBuffer, pages served with COOP/COEP), pool of 8 workers, 256 MiB
    fixed, same options as the `simd-k-mt` variant measured in
    `docs/mc-simd128.md`.
- **Licenses**: `LICENSE` (MIT), `THIRD-PARTY-NOTICES.md` (BSD-2 of dav2d), `PATENTS` at the
  root (AOMedia patent license, clause 1.2.1 a).

## Verification (22 December 2026, Mac M4 Pro, Docker av2-wasm, Node 24.19.0)

The script chains three steps, each one blocking:

1. **Kernels against dav2d's C** (`bench/kernels_fuzz.c`, on the delivered 8-bit build):
   1,000,000 cases per filter (CDEF, Wiener, motion compensation), 0 mismatches. The GDF kernel
   has no unit test: only the hashes of step 3 verify it.
2. **Build** of the two binaries.
3. **Decoding of the streams of `work/streams` through the API** (`tests/decode_ivf.mjs`): the 4
   CTC streams and the 4 streams with a keyframe every 16 frames (`docs/core-js.md`).
   `st` with 1 thread, `mt` with 4 threads, three passes per decoder.
   - Pass 2: after the drain of pass 1, without a reset; the stream starts again from its
     keyframe. A send during the drain is rejected, as expected.
   - Pass 3: after a reset triggered in the middle of a decode (10 packets sent).
   - 48 decodes, 60 frames each, hash equal to that of avmdec
     (`docs/results/core-20261222.jsonl`, `scripts/check_results.py`: 0 mismatches).
   - Not tested: a sequence of segments without a keyframe at the boundary, and the error
     paths (corrupted packet, pending sample).

## Sizes

| File | Raw | gzip -9 |
|---|---|---|
| `st/av2js_decoder.wasm` | 1,001,567 B | 398,503 B |
| `st/av2js_decoder.mjs` | 8,236 B | 2,979 B |
| `mt/av2js_decoder.wasm` | 1,023,528 B | 408,730 B |
| `mt/av2js_decoder.mjs` | 22,632 B | 6,949 B |

The `st` wasm is within 1% of the 8-bit measurement of `docs/mc-simd128.md` (402,437 B gzip,
bench included).

## Timestamps: what dav2d returns

Each frame comes out, in display order, with the timestamp of the input packet that
contained it. The result therefore depends on how the stream is split into packets.

- **IVF**: a packet groups several frames (60 frames in 32 packets). Frames decoded
  ahead inherit the timestamp of their packet. Recorded on `johnny_720p_q160.ivf`, pts of
  packets 0, 1, 3, 5…: output timestamps `0, 1, 1, 3, 1, 5, 5, 7, 1, 9…`
  (`ts_increasing: false` in the 24 decodes of the CTC streams).
- **MP4**: a sample carries one frame, with its `cts`. Probe of 22 December 2026 on the 4 MP4s of
  `work/mp4/` (temporary probe, mp4box.js 2.5.0, `st` binary): `cts` in decode order
  0, 16, 8, 4, 2, 1, 3, 6, 5, 7, 12, 10…; output timestamps equal to the sorted `cts` values,
  frame by frame, and hashes equal to those of avmdec (`docs/results/core-mp4-ts-20261222.jsonl`).
  Reconstruction used: temporal delimiter in front of each sample, `av2C` in front of the
  keyframe (only one per stream).

Consequence for the demuxer: passing the `cts` of each sample to `send` is enough, the display
time is read back from the frame. Verified on the streams with 4 keyframes, segment by
segment (`docs/core-js.md`).

## Not verified here

- The binaries in a browser (module worker, COOP/COEP): `docs/transcode.md` and
  `docs/shaka-plugin.md`.
- The real memory of the `mt` binary on iPhone (256 MiB reserved up front): measured in
  `docs/memory.md` (peak of 91 MiB at 800p, tab alive for the whole film).
