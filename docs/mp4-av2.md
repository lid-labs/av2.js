# MP4 encapsulation of AV2 (21 December 2026)

Question: can AV2 be put today into fragmented MP4, the format that Shaka Player reads in DASH?
This is the prerequisite for playing AV2 in Shaka Player.

## In brief

- **Draft specification**: [AOMediaCodec/av2-isobmff](https://github.com/AOMediaCodec/av2-isobmff),
  "AV2 Codec ISO Media File Format Binding". Status `WGD` (working group draft), read at
  commit `5e2d7a346571` of 21 December 2026. It defines:
  - the `av02` brand and sample entry;
  - a CMAF profile;
  - the `codecs` string, for example `av02.0000M`.
- **Tool**: `av2_mux` / `av2_demux` from
  [AOMediaCodec/av2-tools](https://github.com/AOMediaCodec/av2-tools) (BSD-3-Clause-Clear), with
  fragmented MP4 output.
- **Round trip verified on the 4 streams**: IVF → OBU → fragmented MP4 → OBU gives identical
  bytes (`docs/results/mp4-20261221.jsonl`). The MP4 carries the major brand `av02`, the sample
  entry `av02`, and adds about 1.1 kB to the stream.

## Findings

- The test streams have only one keyframe, and `av2_mux` splits at keyframes: we get **a single
  fragment** (`moof`) per file. For DASH in several segments, encoding with a periodic keyframe
  will be needed.
- `av2_mux` does not produce the `codecs` string: it will have to be computed for the manifest.
- av2-tools does not compile with GCC 12: `bitstream_writer.h` uses `size_t` without including
  `<cstddef>`. The script forces it with `-include cstddef`, without modifying their sources.
- The specification and the tool are still moving: versions pinned below.

## Versions

- av2-tools `b70de0b92e0a1b8a069ec006528a6bd180e77089` (17 December 2026)
- libisomedia (MPEGGroup/isobmff, branch `pcm_sniffer` fetched by av2-tools)
  `3b67d63360c61f9b6cc5109cc7d386b29d193c39`
- `av2-bench` image (Debian, arm64): g++ 12.2.0, cmake 3.25.1

## Reproduce

Not reproducible from the public repository alone yet: the `av2-bench` image, in which
`scripts/build_av2_tools.sh` builds the tools, and `scripts/mp4_roundtrip.py` are not published, and
the streams need tools that are not either (`docs/core-js.md`, "Reproduce").

```bash
scripts/build_av2_tools.sh
python3 scripts/mp4_roundtrip.py work/streams/*.ivf   # not published; writes work/mp4/, exits with 1 at the first mismatch
```
