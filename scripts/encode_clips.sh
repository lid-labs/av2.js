#!/usr/bin/env bash
# Encodes the test clips of work/clips/*.y4m to AV2 with AVM (RA configuration of the CTC harness),
# to measure decoders on realistic streams that exercise the AV2 tools.
# Needs the av2-bench image and AVM built by scripts/build_avm.sh (work/linux/avm-build).
# Usage: scripts/encode_clips.sh [qp] [cpu-used] [key-interval]   (defaults: 160, 5, 65)
# Output: work/streams/<clip>_q<qp>.ivf (+ .log), work/streams/AVM_COMMIT. With a key frame
# interval N, <clip>_q<qp>_kfN.ivf: independent segments of N frames for fragmented MP4,
# without overwriting the default streams (65, a single key frame over 60 frames).
set -euo pipefail

QP="${1:-160}"; CPU="${2:-5}"; KF="${3:-65}"
SUFFIX=""; [[ $KF != 65 ]] && SUFFIX="_kf$KF"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENC_WORK="$ROOT/work"
# caffeinate keeps a Mac awake during a long run; elsewhere the command runs as is
awake() { if command -v caffeinate >/dev/null; then caffeinate -i "$@"; else "$@"; fi; }
mkdir -p "$ROOT/work/streams"

for y4m in "$ROOT"/work/clips/*.y4m; do
  name=$(basename "$y4m" .y4m)
  out="/s/${name}_q${QP}${SUFFIX}.ivf"
  # RA parameters of tools/convexhull_framework/src/VideoEncoder.py (CTC 9.0): sub-GOP of 16,
  # pyramid of height 4, lag 19. 2 tile columns from 1080p up, like the CTC (A2).
  tiles=0; [[ $name == *1080p* ]] && tiles=1
  echo "/w/linux/avm-build/avmenc --codec=av2 --ivf --cpu-used=$CPU --passes=1 --end-usage=q \
    --qp=$QP --use-fixed-qp-offsets=1 --deltaq-mode=0 --enable-tpl-model=0 \
    --input-bit-depth=8 --bit-depth=8 --tile-rows=0 --tile-columns=$tiles --threads=2 --row-mt=0 \
    --enable-fwd-kf=0 --enable-keyframe-filtering=0 --enable-intrabc-ext=1 \
    --min-gf-interval=16 --max-gf-interval=16 --gf-min-pyr-height=4 --gf-max-pyr-height=4 \
    --kf-min-dist=$KF --kf-max-dist=$KF --lag-in-frames=19 --auto-alt-ref=1 \
    -o $out /c/$name.y4m > ${out%.ivf}.log 2>&1"
done > "$ROOT/work/streams/encode_jobs.txt"

# All clips in parallel (2 threads each)
awake docker run --rm --init -i -v "$ENC_WORK:/w:ro" -v "$ROOT/work/clips:/c:ro" \
  -v "$ROOT/work/streams:/s" av2-bench bash -c 'xargs -d "\n" -P 4 -I{} bash -c "{}"' \
  < "$ROOT/work/streams/encode_jobs.txt"
# AVM commit of the streams
git -C "$ENC_WORK/avm" rev-parse HEAD > "$ROOT/work/streams/AVM_COMMIT"
ls -l "$ROOT"/work/streams/*_q"$QP$SUFFIX".ivf
