#!/usr/bin/env bash
# Downloads the first N frames of 4 sequences of the AOM common test conditions
# (media.xiph.org, aomctc) with range requests, then trims them to N whole frames.
# Output: work/clips/<name>.y4m. With N = 60 the clips must match bench/clips.sha256.
# Usage: scripts/fetch_clips.sh [N=60]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
N="${1:-60}"
B=https://media.xiph.org/video/aomctc/test_set
mkdir -p "$ROOT/work/clips"
cd "$ROOT/work/clips"

# $1 local name, $2 remote path, $3 bytes of one 8-bit 4:2:0 frame (w*h*3/2)
get() {
  curl -fsS -r 0-$(( 200 + N * (6 + $3) )) -o "$1.part" "$B/$2"
  /usr/bin/python3 -I "$ROOT/scripts/trim_y4m.py" "$1.part" "$1.y4m" "$N"
  rm "$1.part"
}
get johnny_720p a3_720p/Johnny_1280x720_60.y4m 1382400
get controlledburn_720p a3_720p/ControlledBurn_1280x720p30_420.y4m 1382400
get crowdrun_1080p a2_2k/CrowdRun_1920x1080p50.y4m 3110400
get pedestrian_1080p a2_2k/PedestrianArea_1920x1080p25.y4m 3110400
if [ "$N" = 60 ]; then shasum -a 256 -c "$ROOT/bench/clips.sha256"; fi
