# Experiment: motion compensation in SIMD128, and measurement on iPhone (21 December 2026)

Follow-up to `docs/kernels-simd128.md`. Questions:
- how much does motion compensation in SIMD128 bring;
- are the gains measured under Node found again in the browsers and on iPhone?

These are modifications of dav2d (BSD-2), first made to measure; the decoder now includes them
(`docs/core-wasm.md`).

## In brief

- **1080p at 30 fps passes on iPhone 16** with 4 threads: 64 fps on PedestrianArea and 37 fps
  on CrowdRun. dav2d compiled as is to WASM does 29 and 16 fps. With 1 thread, without
  the COOP/COEP header, PedestrianArea reaches 27.8 fps.
- **Same gains in all the engines measured**: ×1.36 to ×2.22 with 1 thread and ×1.23 to ×2.29 with 4
  threads, in Safari iOS, Chrome, Firefox and Node.
- **Added here**:
  - `prep_8tap` (width ≥ 8);
  - `put_bilin` (width a multiple of 8);
  - `ns_wiener_single`, which reuses the kernel of `wiener_multi`.

  With GDF, Wiener and CDEF (previous documents), all these kernels form the `simd-k` variant, and
  `simd-k-mt` in its multi-threaded version.
- **Bit-exact**:
  - hashes identical to avmdec on the 4 streams, for all the engines (134 browser measurements
    and 16 Node measurements checked, 0 differences);
  - `bench/kernels_fuzz.c`, 0 differences: 2 million cases for CDEF and for Wiener, 2 million
    split between `prep_8tap` and `put_bilin`. The single filter (classes at 0) and the
    out-of-block writes of `prep_8tap` are tested too.
- **Size**: 494 kB gzip. In 8-bit only, 402 kB gzip, at equal speed. With `-Oz`, 297 kB gzip,
  but 35 to 39% slower.

## Browsers (frames per second, best of 3 passes)

The raw results of this section are not published.

`d` = dav2d WASM SIMD as is, `k` = with our kernels. 1T = 1 thread, 4T = 4 threads.

**iPhone 16, Safari iOS 27.2, https** (`hardwareConcurrency` = 4)

| Stream | d 1T | k 1T | d 4T | k 4T |
|---|---|---|---|---|
| Johnny 720p | 57.2 | **96.4** | 115.1 | **182.0** |
| ControlledBurn 720p | 73.1 | **105.6** | 148.1 | **202.2** |
| PedestrianArea 1080p | 12.7 | **27.8** | 29.4 | **64.1** |
| CrowdRun 1080p | 8.0 | **16.7** | 16.3 | **37.4** |

**Mac M4 Pro, Chrome 158, http://localhost**

| Stream | d 1T | k 1T | d 4T | k 4T |
|---|---|---|---|---|
| Johnny 720p | 67.8 | **114.5** | 188.0 | **270.3** |
| ControlledBurn 720p | 85.4 | **122.0** | 231.7 | **301.6** |
| PedestrianArea 1080p | 15.8 | **34.7** | 60.9 | **129.8** |
| CrowdRun 1080p | 10.3 | **20.8** | 39.6 | **78.8** |

**Mac M4 Pro, Firefox 162, http://localhost**

| Stream | d 1T | k 1T | d 4T | k 4T |
|---|---|---|---|---|
| Johnny 720p | 61.4 | **101.3** | 159.0 | **225.7** |
| ControlledBurn 720p | 80.4 | **109.5** | 202.3 | **251.6** |
| PedestrianArea 1080p | 14.9 | **31.7** | 56.2 | **115.6** |
| CrowdRun 1080p | 9.6 | **19.1** | 36.9 | **71.2** |

Safari macOS was not measured with these variants that day.

**Pitfall**: on the Mac, served over https from the local IP with the self-signed certificate, the
multi-threaded variants fail in Chrome (16 out of 16) and in Firefox (2 attempts), for dav2d as is
as well as for our kernels. Over http://localhost, they pass. Safari iOS does not have this problem.
The exact cause is not established.

## Node (v24.19.0, Mac M4 Pro, Docker arm64, best of 5 passes, `docs/results/mc-20261221.jsonl`)

| Stream | d 1T | k 1T | d 4T | k 4T | native NEON 1T | native NEON 4T |
|---|---|---|---|---|---|---|
| Johnny 720p | 60.0 | **101.9** | 164.4 | **229.6** | 103.5 | 341.5 |
| ControlledBurn 720p | 77.7 | **110.4** | 208.4 | **255.8** | 137.0 | 450.7 |
| PedestrianArea 1080p | 13.8 | **30.6** | 53.5 | **116.0** | 28.6 | 110.3 |
| CrowdRun 1080p | 9.2 | **18.9** | 36.2 | **70.7** | 11.7 | 44.1 |

Native: `docs/results/cli-20261221.jsonl`, same machine. In 1080p, the WASM variant exceeds native
NEON dav2d, with 1 as with 4 threads; dav2d has no ARM assembly for GDF nor for Wiener. In 720p,
native dav2d stays ahead, clearly so with 4 threads.

## Module size (`simd-k` variant, 1 thread)

| Build | .wasm | gzip -9 | speed |
|---|---|---|---|
| 8 and 10/12 bits, `-O3` | 1,320,295 B | 493,899 B | reference |
| 8-bit only (`-Dbitdepths=8`), `-O3` | 1,002,010 B | 402,437 B | identical to within 1% |
| 8 and 10/12 bits, `-Oz` | 745,985 B | 343,022 B | not measured |
| 8-bit only, `-Oz` | 616,700 B | 296,735 B | 35 to 39% slower |

Speeds recorded under Node on Johnny, PedestrianArea and CrowdRun, identical hashes. For
reference: 336 kB and about 115 kB gzip for the hevc.js decoder, according to its README.

## What was done

- **`prep_8tap`** (`src/dav2d/src/wasm/mc_simd128.h`): separable filter, horizontal pass in i16.
  Over the 90 filters of `dav2d_mc_subpel_filters`, the sum of the positive taps is at most 92 and
  that of the negative ones at least −28. Any partial sum over 8-bit pixels therefore stays within
  [−7140, 23460]. The random test verifies this bound on the table. The vertical pass over the
  intermediate buffer is done in i32 (`dot_i16x8`). Blocks of width 4 remain in C.
- **`put_bilin`**: in i16; the vertical pass of the mixed case goes to i32, because 16 × m0
  overflows i16.
- **Dispatch**: `prep_8tap_c` and `put_bilin_base_c` remain the original C, which the test compares
  with the kernels.

## Limits

- 4 streams, 8-bit, a single QP for the speed measurements; 7 edge streams at other QPs and sizes
  for bit-exactness (`docs/kernels-simd128.md`, "Edge streams"). No measurement of thermal behaviour
  over several minutes. Decoding only, without display.
- Still in C: prediction of blocks of width 4, temporal motion vectors
  (`load_tmvs_refs`), optical flow (`opfl_refine_mv`).

## Reproduce

Not reproducible from the public repository yet: `scripts/build_kernels_experiment.sh` and the bench
page (`/bench/`) are not published, the streams need tools that are not either (`docs/core-js.md`,
"Reproduce"), and the certificate for `--tls` (`scripts/make_cert.sh`) is made in the `av2-bench`
image, not published. The commands used were:

```bash
scripts/build_kernels_experiment.sh 2000000   # fresh tree + 3 patches, random test, simd-k and simd-k-mt, hashes
python3 bench/serve.py 8765                   # Mac: http://localhost:8765/bench/
python3 bench/serve.py 8766 --lan --tls       # iPhone: https://<Mac IP>:8766/bench/
```
