#!/usr/bin/env bash
# Streams for the paths of the SIMD128 kernels that the CTC streams of encode_clips.sh never
# reach (scripts/kernel_coverage.py, docs/kernels-simd128.md): frame sizes that are not multiples
# of 64 nor of 8 (one with an odd count of 4-pixel columns), a frame smaller than a superblock, low and high QPs, tiles with GDF units of the
# superblock size. Windows of 17 frames (one key frame, one sub-GOP of 16) cropped from the clips
# of work/clips (scripts/fetch_clips.sh), encoded with the same RA settings as encode_clips.sh.
# Output: work/streams/<name>.ivf (+ .log), picked up by avmdec_ref.sh and build_core_wasm.sh.
# Usage: scripts/encode_edge_streams.sh   (about 4 minutes on a Mac M4 Pro)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENC_WORK="$ROOT/work"   # AVM built by scripts/build_avm.sh
# caffeinate keeps a Mac awake during a long run; elsewhere the command runs as is
awake() { if command -v caffeinate >/dev/null; then caffeinate -i "$@"; else "$@"; fi; }
CLIPS="$ROOT/work/clips-edge"
mkdir -p "$ROOT/work/streams" "$CLIPS"

# name | source clip | width height x0 y0 | qp | extra avmenc options
STREAMS=(
  "johnny_712x476_q160|johnny_720p|712 476 280 120|160|"
  "crowdrun_1000x562_q110|crowdrun_1080p|1000 562 400 200|110|"
  "crowdrun_642x362_q60|crowdrun_1080p|642 362 640 360|60|"
  "pedestrian_1916x1076_q235|pedestrian_1080p|1916 1076 0 0|235|--tile-columns=1"
  "pedestrian_1024x576_q200_tiles|pedestrian_1080p|1024 576 448 252|200|--tile-columns=1 --tile-rows=1 --gdf-unit-matches-sb=1"
  "controlledburn_318x46_q160|controlledburn_720p|318 46 480 300|160|"
  "johnny_332x204_q160|johnny_720p|332 204 400 200|160|"
)

for s in "${STREAMS[@]}"; do
  IFS='|' read -r name clip window qp extra <<< "$s"
  # shellcheck disable=SC2086  # window: four integers
  /usr/bin/python3 -I "$ROOT/scripts/crop_y4m.py" "$ROOT/work/clips/$clip.y4m" "$CLIPS/$name.y4m" ${window% * *} 17 ${window#* * }
  echo "/w/linux/avm-build/avmenc --codec=av2 --ivf --cpu-used=5 --passes=1 --end-usage=q \
    --qp=$qp --use-fixed-qp-offsets=1 --deltaq-mode=0 --enable-tpl-model=0 \
    --input-bit-depth=8 --bit-depth=8 --threads=2 --row-mt=0 \
    --enable-fwd-kf=0 --enable-keyframe-filtering=0 --enable-intrabc-ext=1 \
    --min-gf-interval=16 --max-gf-interval=16 --gf-min-pyr-height=4 --gf-max-pyr-height=4 \
    --kf-min-dist=65 --kf-max-dist=65 --lag-in-frames=19 --auto-alt-ref=1 $extra \
    -o /s/$name.ivf /c/$name.y4m > /s/$name.log 2>&1"
done > "$ROOT/work/streams/encode_edge_jobs.txt"

awake docker run --rm --init -i -v "$ENC_WORK:/w:ro" -v "$CLIPS:/c:ro" \
  -v "$ROOT/work/streams:/s" av2-bench bash -c 'xargs -d "\n" -P 4 -I{} bash -c "{}"' \
  < "$ROOT/work/streams/encode_edge_jobs.txt"
for s in "${STREAMS[@]}"; do ls -l "$ROOT/work/streams/${s%%|*}.ivf"; done
