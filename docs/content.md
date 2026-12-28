# Demo content: Tears of Steel

Measurements of 22 December 2026 (excerpt) and 23 December 2026 (film), Mac M4 Pro 14 cores, 24 GB;
Docker VM 10 CPUs, 10 GB; image `av2-bench` (ffmpeg 5.1.9, gcc 12). Raw results:
`docs/results/tos-calib-20261222.jsonl` (calibration), `docs/results/tos-verif-20261222.jsonl`
(verification excerpt), `docs/results/tos-film-20261223.jsonl` (whole film).

Of the scripts named below, `scripts/ivf_tool.py`, `scripts/make_dash.py` and
`scripts/test_shaka_browser.sh` are in the public repository; the others are not published, nor is
the `av2-bench` image.

## Source and licence

- Frames: https://media.xiph.org/tearsofsteel/tearsofsteel-1080-png/ , 17,620 PNG RGB 8-bit
  1920×800, 24 fps, verified by the `SHA256SUMS.txt` of the same folder (`scripts/fetch_tos.sh`).
  About 2.5 MB per frame, that is about 44 GB for the film: source of the excerpt only.
- Whole film: https://media.xiph.org/tearsofsteel/tears_of_steel_1080p.webm , 571,346,576
  bytes, VP8 1920×800, 24 fps, 17,620 frames, about 6.2 Mbit/s (`scripts/fetch_tos_webm.sh`).
  No published hash covers it (the `SHA1SUMS.txt` of the folder does not either): the SHA-256
  pinned in the script is that of the file downloaded on 23 December 2026, trust on first
  download.
- Licence: Creative Commons Attribution 3.0. Credit displayed in the demo:
  "(CC) Blender Foundation | mango.blender.org".
- Not covered by the licence: the logos (Blender Foundation, partners), and the image rights of
  the actors. No sound: the licence of the soundtrack is not established.

## Pipeline

1. `scripts/fetch_tos.sh <first> <last>`: PNGs in `work/tos/png/`.
2. `scripts/encode_tos.sh svt <first> <last> <name>`:
   - common conversion (`scripts/tos_convert.sh`): lanczos, RGB → YUV 4:2:0 BT.709 limited
     range, 24 fps; verified on flat colours by `scripts/test_tos_color.sh` (pure red
     gives Y = 63; it would give 81 in BT.601, the default matrix of swscale);
   - SVT-AV2 v0.1-rc2 (commit `498b20ac`, `scripts/build_svtav2.sh`): `--keyint 48
     --irefresh-type 2` (closed GOPs of 2 s), `--lp 2`, `--tile-columns 1` in 800p (0 otherwise);
   - one pass per height: SVT-AV2 chooses the CfL filter of the sequence header from the
     first frame (`av2_set_downsample_filter_options`), and two chunks encoded separately
     would not have the same header. AVM does the same by default; `--select-adaptive-ds=0`
     fixes the filter, and the AVM fallback then encodes in chunks of 48 frames, assembled by
     `scripts/ivf_tool.py concat`.
3. `scripts/quality_tos.sh <name>`: PSNR and SSIM (ffmpeg, Y, U, V average weighted 4:1:1)
   against the same conversion of the PNGs, time and peak memory of the encoder.
4. `scripts/check_tos.sh <name>`: hash of the avmdec output (AVM `f99503b`, libavm 1.0.0
   + 1 commit) against native dav2d with 1 and 4 threads, and number of frames.
5. Fragmented MP4 (`av2_mux`, round trip `scripts/mp4_roundtrip.py`), then
   `scripts/make_dash.py --ladder`: one `AdaptationSet`, three representations, aligned
   segments required.

## Choice of the encoder

534p, excerpt 7441–7536 (96 frames), wall-clock time per frame with 2 threads:

| Encoder | Setting | kbit/s | PSNR (dB) | SSIM | s/frame |
|----------|---------|-------:|----------:|-----:|------:|
| AVM preset 5 | QP 130 | 534 | 43.34 | 0.9762 | 3.79 |
| AVM preset 5 | QP 160 | 218 | 40.69 | 0.9640 | 2.49 |
| AVM preset 5 | QP 190 | 91 | 37.31 | 0.9407 | 1.75 |
| SVT-AV2 preset 5 | CRF 120 | 789 | 44.11 | 0.9793 | 0.20 |
| SVT-AV2 preset 5 | CRF 150 | 338 | 41.88 | 0.9705 | 0.19 |
| SVT-AV2 preset 5 | CRF 180 | 150 | 39.11 | 0.9554 | 0.17 |
| SVT-AV2 preset 3 | CRF 120 | 780 | 44.22 | 0.9797 | 0.38 |
| SVT-AV2 preset 3 | CRF 150 | 332 | 42.07 | 0.9715 | 0.42 |
| SVT-AV2 preset 3 | CRF 180 | 148 | 39.39 | 0.9573 | 0.40 |

At equal PSNR (log-linear interpolation between two points), SVT-AV2 preset 5 needs about 10 %
more bitrate than AVM preset 5, for 10 to 20 times less time. Selected: **SVT-AV2**, which
passes the decoding verification (below); preset 3, slightly better than 5 for a time
that remains short on the whole film. AVM remains the fallback.

## Calibration per height

SVT-AV2 preset 3, excerpts of 96 frames: 5377 (action), 7441 (dialogue), 17329 (end of the film).
kbit/s / PSNR (dB):

| Height | CRF | 5377 | 7441 | 17329 |
|---------|----:|-----:|-----:|------:|
| 800 | 110 | 2195 / 43.53 | 1620 / 42.93 | 2935 / 41.46 |
| 800 | 130 | 1305 / 42.76 | 899 / 42.32 | 1048 / 40.53 |
| 800 | 150 | 757 / 41.58 | 500 / 41.43 | 607 / 39.89 |
| 356 | 110 | 887 / 44.46 | 622 / 45.01 | 610 / 42.51 |
| 356 | 130 | 557 / 42.80 | 378 / 43.47 | 420 / 41.62 |
| 356 | 150 | 325 / 40.45 | 212 / 41.40 | 258 / 40.01 |

In 800p, going from CRF 130 to 110 costs 1.7 to 2.8 times the bitrate for less than 1 dB.
Selected: **800p CRF 120, 534p CRF 130, 356p CRF 140** (defaults of `encode_tos.sh svt`), that
is a ladder of about 1 Mbit/s, 0.5 and 0.25 on the verification excerpt, below the initial
indicative targets (2, 1 and 0.5 Mbit/s) with a PSNR of 42 to 44 dB.

## Verification excerpt

Frames 7441–7792: 352 frames, 7 complete GOPs and a last one of 16 frames, 8 DASH segments
(`work/dash/tos_extrait`).

| Height | kbit/s | Heaviest segment (bandwidth) | PSNR (dB) | SSIM | s/frame (encoding) | SVT memory (MB) |
|---------|-------:|----------------------------:|----------:|-----:|-----------------:|-----------------:|
| 800 | 1012 | 1,680,264 | 42.32 | 0.9593 | 0.56 | 1086 |
| 534 | 502 | 821,904 | 43.89 | 0.9774 | 0.36 | 593 |
| 356 | 243 | 405,888 | 43.19 | 0.9807 | 0.18 | 377 |

- **Hashes**: avmdec = native dav2d (1 and 4 threads) = dav2d WASM under Node (`simd` and
  `simd-mt` variants of `scripts/bench_cli.sh`), 352 frames, for the three heights.
- **MP4 round trip**: identical OBU bytes for the three heights. Codecs `av02.0004M`,
  `av02.0003M`, `av02.0002M`.
- **Decoding speed**, fps, best of 3 runs:

  | Height | native 1 thread | native 4 threads | WASM Node 1 thread | WASM Node 4 threads | avmdec (s) |
  |---------|---------------:|----------------:|-------------------:|--------------------:|-----------:|
  | 800 | 52.3 | 196.8 | 32.7 | 111.0 | 13.3 |
  | 534 | 114.9 | 398.5 | 73.2 | 219.1 | 6.0 |
  | 356 | 192.6 | 590.7 | 136.8 | 362.7 | 3.5 |

- **Playback** (`scripts/test_shaka_browser.sh`, case `tos_extrait`, `switch=1`): ABR off, the
  highest representation, the lowest at 3 s, the highest at 8 s. In Playwright's Chromium,
  WebKit and Firefox: displayed widths 1920, 854 then 1920 (Firefox first reports 24 px,
  before the first frame), 3 AV2 inits received by the transmuxer, a single buffered range from
  0 to 14.667 s, 352 frames transcoded, no error. The automatic choice of the ABR is not
  tested.

The heaviest segment of the excerpt is the last one, of 16 frames (0.667 s): its key frame
weighs on a duration three times shorter than the others, hence a `bandwidth` of 1.7 times the
average bitrate.

SHA-256 hashes of the IVFs: in `docs/results/tos-verif-20261222.jsonl`.

## Whole film

Source: the VP8 WebM (above), not the PNGs.

### Characterisation of the WebM

Measurements against the PNGs, luma PSNR, 20 points of the film (frames 500 to 17,500 every
1000, plus 7441, 7600 and 7792):

- **Alignment**: frame n of the WebM (counted from 0) is PNG n + 1, at each of the 20 points;
  the offsets from −2 to +2 all give less.
- **Matrix**: the VP8 is in BT.601 limited range, without signalling it. Frame 1500: 44.61 dB
  read as BT.601, 36.70 read as BT.709, about 28 in full range; same order at frames 7441
  (43.32 against 39.12) and 12,500 (37.29 against 36.02). `scripts/tos_convert.sh` therefore
  converts with `colormatrix=bt601:bt709`, which stays in 4:2:0 (frame 1500: 44.22 dB; 44.06
  with `colorspace`, 40.81 with an RGB pass through swscale). `scripts/test_tos_color.sh`
  verifies it on BT.601 flat colours; without the conversion, red comes out at Y = 81 and the
  test fails.
- **Fidelity**: from 36 to 45 dB depending on the point, read as BT.709 before conversion; it
  also varies from one frame to the next (after conversion: 1500: 44.2 dB, 1501: 36.5,
  1502: 34.3).

### What the compressed source costs

Excerpt 7441–7792 encoded twice with the same settings, from the PNGs (`verif`) and
from the WebM (`verif_webm`); PSNR (dB) / SSIM:

| Height | From PNG: kbit/s | against PNG | against WebM | From WebM: kbit/s | against PNG | against WebM |
|---------|-----:|-----------:|------------:|-----:|-----------:|------------:|
| 800 | 1012 | 42.32 / 0.9593 | 45.04 / 0.9832 | 1169 | 41.91 / 0.9566 | 45.95 / 0.9853 |
| 534 | 502 | 43.89 / 0.9774 | 44.62 / 0.9838 | 504 | 43.49 / 0.9757 | 44.93 / 0.9844 |
| 356 | 243 | 43.19 / 0.9807 | 43.33 / 0.9827 | 242 | 42.96 / 0.9797 | 43.40 / 0.9827 |

- Against the PNGs, encoding from the WebM costs from 0.2 to 0.4 dB, and 16 % more bitrate in
  800p: the encoder spends bits on the defects of the VP8.
- Against the WebM, the same stream gains up to 4 dB in 800p (45.95 against 41.91): the figures
  of the film, measured against the WebM for lack of PNGs, cannot be compared with those of the
  excerpt measured against the PNGs.

### Results

17,616 frames (1 to 17,616, 734 s): the last 4 frames would form a short segment whose
`bandwidth` would inflate the manifest. 367 segments of 2 s per height (`work/dash/tos`). The
three heights encoded in parallel, 3 h 30 in total.

| Height | kbit/s | PSNR against WebM (dB) | SSIM | Encoding (s) | s/frame | SVT memory (MB) |
|---------|-------:|----------------------:|-----:|-------------:|------:|-----------------:|
| 800 | 2898 | 44.48 | 0.9869 | 12,626 | 0.72 | 1527 |
| 534 | 1073 | 42.67 | 0.9842 | 7,442 | 0.42 | 807 |
| 356 | 459 | 40.69 | 0.9799 | 4,010 | 0.23 | 503 |

Wall-clock times with the three encodings in parallel, each decoding the WebM: slower per frame
than the excerpt (0.56 s/frame in 800p).

- **Bitrate per segment** (kbit/s, segments of 2 s): the average hides a very busy scene around
  9 min 50 (segments 296 to 307), which sets the `bandwidth` of the manifest.

  | Height | Average | Median | 90 % | 99 % | Heaviest (bandwidth, seg. 299) |
  |---------|--------:|--------:|-----:|-----:|------------------------------------:|
  | 800 | 2898 | 2068 | 5495 | 14,193 | 16,514 |
  | 534 | 1073 | 852 | 1886 | 4497 | 5361 |
  | 356 | 459 | 389 | 787 | 1538 | 1705 |

  Shaka's automatic choice starts from these `bandwidth` values: it only takes 800p above 17.4
  Mbit/s estimated (16.5 / 0.95, default `bandwidthDowngradeTarget` of `simple_abr_manager.js`,
  Shaka 5.3.9), 534p from 5.6. Kept as is: the demo shows AV2 decoding, not the ABR. This
  `bandwidth` complies with ISO/IEC 23009-1 with a `minBufferTime` of 2 s; the average would not. To
  open up 800p, the bitrate would have to be capped at encoding.
- **Hashes**: avmdec = native dav2d (1 and 4 threads), 17,616 frames, for the three
  heights; dav2d WASM under Node too, except in 800p 4 threads (below).
- **MP4 round trip**: identical OBU bytes for the three heights, 367 fragments each.
- **Decoding speed**, fps, one run:

  | Height | native 1 thread | native 4 threads | WASM Node 1 thread | WASM Node 4 threads | avmdec (s) |
  |---------|---------------:|----------------:|-------------------:|--------------------:|-----------:|
  | 800 | 37.2 | 138.7 | 25.3 | not measured | 877 |
  | 534 | 67.2 | 247.0 | 50.7 | 171.4 | 475 |
  | 356 | 130.7 | 447.7 | 104.1 | 309.7 | 251 |

  The film decodes more slowly than the excerpt (52 fps in 800p 1 thread), being busier on
  average. WASM 800p 4 threads: `bench/node_bench.mjs` copies the whole stream (266 MB) into
  the heap of the `simd-mt` variant, fixed at 256 MB, and stops (`Aborted(OOM)`). The player
  only receives segments: the limit is that of the bench.
- **Playback** (`scripts/test_shaka_browser.sh`, case `tos`, `start=720`): ABR active, start at
  720 s, playback to the end in Playwright's Chromium, WebKit and Firefox, no error;
  the ABR starts from a width of 854 or 1280 and goes up to 1920 (local server). Full playback
  of the film in Chromium (`TOS_FULL=1`): 367 segments, 17,616 frames transcoded and decoded,
  none lost, no error; the ABR starts from 1280 and goes up to 1920. The buffer ends as one
  range from 694 to 734 s: Shaka frees what falls more than 30 s behind playback
  (`bufferBehind`).

SHA-256 of the IVFs, the MP4s and the WebM: in `docs/results/tos-film-20261223.jsonl`.

## Reproduce

Not reproducible from the public repository yet, for lack of the scripts listed as not published at
the top of this document, of the `av2-bench` image and of the AVM build. The commands used were:

```bash
scripts/build_svtav2.sh
scripts/fetch_tos.sh 7441 7792
JOBS=3 scripts/encode_tos.sh svt 7441 7792 verif
scripts/quality_tos.sh verif
scripts/check_tos.sh verif
MP4_OUT=tos/enc/verif/mp4 python3 -I scripts/mp4_roundtrip.py work/tos/enc/verif/tos_{800,534,356}.ivf
D=work/tos/enc/verif/mp4
python3 -I scripts/make_dash.py --ladder tos_extrait $D/tos_356.mp4 $D/tos_534.mp4 $D/tos_800.mp4
scripts/test_tos_color.sh
scripts/test_shaka_browser.sh        # then http://localhost:8765/demo/shaka.html?clip=tos_extrait&switch=1

# Whole film (WebM, about 3 h 30 of encoding)
scripts/fetch_tos_webm.sh
TOS_SRC=webm JOBS=3 scripts/encode_tos.sh svt 1 17616 film
scripts/quality_tos.sh film          # against the WebM (src=webm in params.txt); REF=png for an excerpt
scripts/check_tos.sh film
MP4_OUT=tos/enc/film/mp4 python3 -I scripts/mp4_roundtrip.py work/tos/enc/film/tos_{800,534,356}.ivf
D=work/tos/enc/film/mp4
python3 -I scripts/make_dash.py --ladder tos $D/tos_356.mp4 $D/tos_534.mp4 $D/tos_800.mp4
TOS_SRC=webm JOBS=3 scripts/encode_tos.sh svt 7441 7792 verif_webm
REF=png scripts/quality_tos.sh verif_webm && REF=webm scripts/quality_tos.sh verif_webm
TOS_FULL=1 scripts/test_shaka_browser.sh   # full playback in Chromium; demo: clip=tos
```
