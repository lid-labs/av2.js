#!/usr/bin/env bash
# Fetches AVM, the AV2 reference software (AOMediaCodec/avm, BSD-3-Clause-Clear), at the commit
# the test streams were made with, and builds avmenc and avmdec in the av2-bench image.
# Needs: docker build -t av2-bench -f docker/bench.Dockerfile docker
# Usage: scripts/build_avm.sh [commit]
# Output: work/avm (sources), work/linux/avm-build (binaries)
set -euo pipefail

COMMIT="${1:-f99503b6fa8041aa1fefe374bd11169e9e0910a0}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/work/avm"

# Shallow fetch of one commit: the history is about 34,000 commits
if [ ! -d "$SRC/.git" ]; then
  git init -q "$SRC"
  git -C "$SRC" remote add origin https://github.com/AOMediaCodec/avm.git
fi
git -C "$SRC" fetch -q --depth 1 origin "$COMMIT"
git -C "$SRC" checkout -q FETCH_HEAD

docker run --rm -v "$ROOT/work:/w" av2-bench bash -euc '
  cmake -S /w/avm -B /w/linux/avm-build -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DENABLE_TESTS=0 -DENABLE_DOCS=0 >/dev/null
  ninja -C /w/linux/avm-build avmenc avmdec >/dev/null'
echo "AVM $(git -C "$SRC" rev-parse HEAD)"
ls -l "$ROOT/work/linux/avm-build/avmenc" "$ROOT/work/linux/avm-build/avmdec"
