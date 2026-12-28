# Experiment: SIMD128 kernels for Wiener and CDEF (21 December 2026)

Follow-up to `docs/gdf-simd128.md`. Question: how far do AV2's loop filters go in dav2d
WASM with hand-written SIMD128 kernels? These are modifications of dav2d
(BSD-2), first made to measure; the decoder now includes them (`docs/core-wasm.md`).

## In brief

- **Three filters vectorized**: GDF (`gdf_prep`), non-separable Wiener (filtering loop of
  `wiener_multi`), CDEF (`cdef_filter_block`, `cdef_find_dir`). Wiener and CDEF: 8-bit only.
- **Kernels**: ×3.3 to ×5.4 on GDF and CDEF, ×1.6 to ×4.7 on Wiener (the class computation and the
  `ns_wiener_single` variant remain in C).
- **Full decoding, 1 thread**: ×1.26 to ×2.04 over dav2d WASM SIMD. In 1080p, the variant is within
  1% of native NEON dav2d (PedestrianArea) or exceeds it (CrowdRun).
- **Bit-exact**:
  - hashes identical to avmdec on the 4 streams;
  - **random test** C against SIMD (`bench/kernels_fuzz.c`): 2 million cases per filter, 0
    differences;
  - four bugs injected by hand (secondary weight and direction weight of CDEF, rounding and
    centre term of Wiener) are all detected.
- **What dominates now**: motion compensation (30 to 52% of the time), then the
  motion vectors (7 to 16%).

## Full decoding (Node v24.19.0, 1 thread, best of 5 passes, Mac M4 Pro, Docker arm64)

Measurements from the same series (`docs/results/kernels-20261221.jsonl`). The native NEON column
comes from `docs/results/cli-20261221.jsonl` (same machine).

| Stream | dav2d SIMD | + GDF | + GDF, Wiener, CDEF | gain | native NEON 1T |
|---|---|---|---|---|---|
| Johnny 720p | 60.0 | 75.6 | **84.2** | ×1.40 | 103.5 |
| ControlledBurn 720p | 79.6 | 88.0 | **100.2** | ×1.26 | 137.0 |
| PedestrianArea 1080p | 13.9 | 15.9 | **28.4** | ×2.04 | 28.6 |
| CrowdRun 1080p | 9.3 | 12.5 | **16.0** | ×1.72 | 11.7 |

After two later changes (bounds checked in CDEF, Wiener's C loop extracted into a
function), remeasurement: 82.0 / 100.4 / 28.5 / 15.9 fps, i.e. a 3% difference at most.

In native, dav2d has ARM assembly neither for `gdf_prep` nor for Wiener: this is what allows
WASM to exceed it on CrowdRun.

## Kernels alone (self time, V8 profile, `docs/results/kernels-profile-20261221.txt`)

| Kernel | Johnny | ControlledBurn | PedestrianArea | CrowdRun |
|---|---|---|---|---|
| GDF | ×4.4 | ×4.6 | ×4.3 | ×4.5 |
| Wiener (all functions) | ×1.6 | ×2.4 | ×4.7 | ×2.5 |
| `cdef_filter_block` | ×3.9 | ×3.3 | ×4.2 | ×3.8 |
| `cdef_find_dir` | ×4.8 | ×5.4 | ×4.0 | ×4.2 |

Wiener gains little on Johnny and CrowdRun: `ns_wiener_single_y_c` remains there, still in C, and
weighs 9.3 to 9.5% of the variant's profile on these two streams.

## What was done

- **Wiener** (`src/dav2d/src/wasm/wiener_simd128.h`): 8 pixels, i.e. two 4×1 blocks of different
  classes, per iteration. The pairs of taps are interleaved in i16 and passed through
  `i32x4.dot_i16x8_s`, with the coefficients specific to each block. Rounding and `iclip_pixel` are
  done by two saturating narrows.
- **CDEF** (`src/dav2d/src/wasm/cdef_simd128.h`):
  - filter: one row of 8, or two rows of 4, per i16 vector. The padding lanes
    (`INT16_MIN`) are forced to 0 in `constrain`, and the unsigned min and the signed max mirror
    the C's `umin`/`imax`;
  - `cdef_find_dir`: the eight partial sums are built by lane shifts, then the
    weighted sum of squares is computed in modular 32-bit arithmetic, like the C.
- **Test**: `bench/kernels_fuzz.c` includes dav2d's `_tmpl.c` files to call the C and the SIMD on
  the same random inputs (edges, strengths and directions of CDEF; classes, coefficients and masks
  of Wiener), plus extreme blocks for `cdef_find_dir`. Wiener's filtering loop is extracted from
  `wiener_multi` into a function (`wiener_row_c`), so that the test compares the kernel with dav2d's
  C itself. Seed as second argument.

## Edge streams (23 December 2026)

The 4 CTC streams all have a QP of 160 and sizes that are multiples of 8.
`scripts/kernel_coverage.py` compiles an instrumented copy of the decoder (`work/cov/`, never the
shipped binaries) that counts the calls of each kernel by parameters. Full record:
`docs/results/kernel-coverage-20261223.txt`.

| Kernel | Exercised by the 4 CTC streams | Added by the 7 edge streams | Never reached |
|-------|---------------------------|-------------------------------|----------------|
| GDF | scales 5 and 8; blocks 64 wide; 9 edge combinations | blocks 8, 16 and 40 wide, 8 and 40 high; 6 more edge combinations (neighbouring rows already filtered) | image less than one superblock high: the 318×46 stream does not call GDF |
| CDEF | primary strengths 0 to 13, secondary 0, 1, 2, 4; damping 3 to 5; 8 directions; 4×4 and 8×8 blocks | primary strength 14; damping 2 and 6 | primary strength 15; 4×8 block (4:2:2, out of scope) |
| Wiener | rows of 16 blocks; transmitted and pre-trained filters | rows of 2, 4 and 10 blocks | odd number of blocks; skip mask (lossless blocks) |
| `prep_8tap`, `put_bilin` | widths 8 to 64, heights 4 to 64, the three sub-pixel cases, 3 filter types | nothing more | — |

- **Streams** (`scripts/encode_edge_streams.sh`, not published, 4 min): windows of 17 frames cut out
  of the CTC clips by `scripts/crop_y4m.py`, same RA settings as `encode_clips.sh`, AVM `f99503b6`.
  712×476 (QP 160), 1000×562 (QP 110), 642×362 (QP 60), 1916×1076 (QP 235, 2 tiles), 1024×576 (QP
  200, 4 tiles, GDF unit the size of the superblock), 318×46 (QP 160, less than one superblock
  high), 332×204 (QP 160). Stored in `work/streams/` (CTC clips: not versioned). Re-encoded a second
  time, they give the same avmdec hashes.
- **Result**: `scripts/build_core_wasm.sh` decodes the 15 streams of `work/streams` (8 CTC, 7 edge),
  `st` with 1 thread and `mt` with 4, three passes each: 90 measurements, 0 differences from avmdec
  (`docs/results/kernels-edge-20261223.jsonl`, `docs/results/avmdec_ref.jsonl`).
- **What remains out of reach**: on these streams, a Wiener row always has an even number of blocks
  of 4 (the 332-wide stream, i.e. 83 blocks, gives 4 of them at the end of the row and not 3; cause
  not looked for in the code); the skip mask, read from the mask of lossless blocks, stays zero with
  these avmenc settings. These two paths are covered only by the random test
  (`bench/kernels_fuzz.c`), which draws the number of blocks from 1 to 16 and the mask.

## Limits

- Node measurements only. Browsers and iPhone: `docs/mc-simd128.md`.
- 8-bit only for Wiener and CDEF (10-bit keeps the C); bit-exactness verified on 4 streams,
  then 7 edge streams (above), and by the random test, not on the conformance suite.
- The CDEF random test draws the ranges of the AV2 syntax (`obu.c`): primary strength 0 to 15,
  secondary in {0, 1, 2, 4}, damping 2 to 6. The test does not cover the integration into
  `wiener_multi` (row rotation, mask): only the hashes of the 4 streams check it.

## Reproduce

Not reproducible from the public repository yet: `scripts/build_kernels_experiment.sh`,
`scripts/profile_wasm.sh`, `bench/node_bench.mjs` and `bench/profile_compare.py` are not published,
and the streams need tools that are not either (`docs/core-js.md`, "Reproduce").
`scripts/build_core_wasm.sh`, which is published, runs the random test on the 8-bit build of the
decoder. The commands used were:

```bash
scripts/build_kernels_experiment.sh 2000000     # fresh tree + patches, random test, simd-k module, hashes of the 4 streams
docker run --rm -v "$PWD:/r" av2-wasm node /r/bench/node_bench.mjs /r/work/wasm/simd-k \
  /r/work/streams/crowdrun_1080p_q160.ivf 1 5
# kernels alone: profiles compared with those of scripts/profile_wasm.sh
PROFILE=1 scripts/build_kernels_experiment.sh 1000
mkdir -p work/profile-k
docker run --rm -e PROFILE=/r/work/profile-k/crowdrun_1080p_q160.cpuprofile -v "$PWD:/r" \
  av2-wasm node /r/bench/node_bench.mjs /r/work/wasm/simd-k /r/work/streams/crowdrun_1080p_q160.ivf 1 3
/usr/bin/python3 -I bench/profile_compare.py work/profile work/profile-k 'wiener'
```
