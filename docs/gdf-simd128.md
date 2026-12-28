# Experiment: a hand-written SIMD128 kernel for GDF (21 December 2026)

Question: does a hand-written WebAssembly SIMD128 kernel clearly beat dav2d's C compiled
by emscripten, on one of the heaviest stages of decoding? This is the hypothesis on
which the interest of av2.js in terms of speed rests.

## In brief

- **`gdf_prep` kernel: ×4.4 to ×4.7** faster than dav2d's automatically vectorized C
  (absolute time measured by V8 profile, same stream, same number of decodes).
- **Full decoding: ×1.11 to ×1.34** with this kernel alone, depending on the share of GDF in the
  stream.
- **Bit-exact**: hash identical to avmdec on the 4 streams (`scripts/check_results.py`).
- This is only one kernel among the big items (Wiener, CDEF, motion compensation remain in C).

## What was done

`gdf_prep` (AV2's GDF filter) computes for each pixel 12 clamped sums of differences with its
neighbours, weights them, quantizes three indices and reads an error table. The kernel
(`src/dav2d/src/wasm/gdf_simd128.h`) processes 8 pixels per
iteration:
- pixels normalized to 10 bits, so clamped sums + offset 32256 fit in i16;
- pairwise products and sums with `i32x4.dot_i16x8_s` (two products and their sum per lane);
- swaps depending on the class of the block through `v128.bitselect`;
- quantization in i32, lane-by-lane read of the error table (no gather in SIMD128).

The change to dav2d only plugs the kernel into `gdf_prep_c` (`#ifdef __wasm_simd128__`); the
rest of the function (backup lines, gradients, classes) is unchanged. It is a
modification of dav2d (BSD-2), first made to measure; the decoder now includes it
(`docs/core-wasm.md`).

## Results

### Full decoding, Node v24.19.0 (V8), Mac M4 Pro, 1 thread (`docs/results/gdf-20261221.jsonl`)

| Stream | dav2d WASM SIMD | + GDF kernel | gain |
|---|---|---|---|
| Johnny 720p | 61.0 fps | 76.7 fps | ×1.26 |
| ControlledBurn 720p | 80.7 | 89.4 | ×1.11 |
| PedestrianArea 1080p | 14.0 | 16.2 | ×1.16 |
| CrowdRun 1080p | 9.5 | 12.7 | ×1.34 |

5 passes, best time. A first series (previous harness) gave the same gains.

### Kernel alone (`docs/results/gdf-kernel-20261221.txt`)

Self time of `gdf_prep` and of its line backup functions (inlined in the
C version, separate in the SIMD version), over 4 full decodes of each stream:

| Stream | C (emscripten) | hand-written SIMD128 | gain |
|---|---|---|---|
| Johnny 720p | 1071 ms | 241 ms | ×4.4 |
| ControlledBurn 720p | 404 ms | 85 ms | ×4.7 |
| PedestrianArea 1080p | 3007 ms | 685 ms | ×4.4 |
| CrowdRun 1080p | 8285 ms | 1874 ms | ×4.4 |

## Limits

- Bit-exactness originally verified on 4 8-bit streams. Since 23 December 2026, 7 edge streams
  are added to them, with no difference from avmdec (`docs/kernels-simd128.md`, "Edge streams"):
  scales 5 and 8 were already exercised by the 4 streams, not blocks less than 64 wide.
  10-bit remains out of scope (8-bit binary). The AV2 conformance suite remains to be passed.
- Measured under V8 only; not in Safari macOS nor on iPhone. Browsers and iPhone, with all the
  kernels: `docs/mc-simd128.md`.
- A single kernel. The gain on Wiener, CDEF and motion compensation is measured in
  `docs/kernels-simd128.md` and `docs/mc-simd128.md`.

## Reproduce

Not reproducible from the public repository yet: `scripts/build_gdf_experiment.sh`,
`scripts/profile_wasm.sh`, `bench/node_bench.mjs` and `bench/profile_compare.py` are not published,
and the streams need tools that are not either (`docs/core-js.md`, "Reproduce"). The commands used
were:

```bash
scripts/build_gdf_experiment.sh             # copy of dav2d + patch → work/wasm/simd-gdf
# full decoding, hashes checked
docker run --rm -v "$PWD:/r" av2-wasm node /r/bench/node_bench.mjs /r/work/wasm/simd-gdf \
  /r/work/streams/crowdrun_1080p_q160.ivf 1 5
# kernel alone: profiles of the GDF variant, compared with those of scripts/profile_wasm.sh
PROFILE=1 scripts/build_gdf_experiment.sh       # relinks with the function names
mkdir -p work/profile-gdf
docker run --rm -e PROFILE=/r/work/profile-gdf/crowdrun_1080p_q160.cpuprofile -v "$PWD:/r" \
  av2-wasm node /r/bench/node_bench.mjs /r/work/wasm/simd-gdf /r/work/streams/crowdrun_1080p_q160.ivf 1 3
/usr/bin/python3 -I bench/profile_compare.py work/profile work/profile-gdf 'gdf_prep|gdf_row|gdf_backup'
```
