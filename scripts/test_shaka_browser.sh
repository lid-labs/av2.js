#!/usr/bin/env bash
# Browser test of the Shaka plugin (tests/e2e/shaka.mjs) in the Playwright image, Chromium,
# WebKit and Firefox. Results as JSONL in docs/results/shaka-browser-<date>.jsonl.
#
# Usage: scripts/test_shaka_browser.sh
# Needs: built packages (scripts/test_core_js.sh, scripts/test_shaka_plugin.sh) and DASH streams
# in work/dash/ (python3 -I scripts/make_dash.py work/mp4/*_kf16.mp4, and the Tears of Steel
# excerpt, docs/content.md). The whole film (work/dash/tos) is optional: if absent, its case is
# skipped and says so. TOS_FULL=1: full playback of the film in Chromium only (12 min).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=mcr.microsoft.com/playwright:v1.64.1-noble
OUT="docs/results/shaka-browser-$(date +%Y%m%d).jsonl"
[ "${TOS_FULL:-0}" = 1 ] && OUT="docs/results/tos-full-browser-$(date +%Y%m%d).jsonl"
# TOS_HEIGHT=800 TOS_BROWSERS=chromium,webkit : one forced representation, peak of the WASM heap
[ -n "${TOS_HEIGHT:-}" ] && [ "${TOS_FULL:-0}" != 1 ] && { echo "TOS_HEIGHT needs TOS_FULL=1: the height only applies to the whole film" >&2; exit 1; }
[ -n "${TOS_HEIGHT:-}" ] && OUT="docs/results/memory-browser-${TOS_HEIGHT}-${TOS_BROWSERS:-chromium}-$(date +%Y%m%d).jsonl"
SKIP_TOS=0; [ -f "$ROOT/work/dash/tos/manifest.mpd" ] || SKIP_TOS=1
[ "$SKIP_TOS" = 1 ] && [ "${TOS_FULL:-0}" = 1 ] && { echo "film missing: docs/content.md, 'Reproduce'" >&2; exit 1; }
[ -f "$ROOT/packages/core/dist/transcode-worker.js" ] || { echo "package not built: scripts/test_core_js.sh" >&2; exit 1; }
[ -f "$ROOT/packages/shaka-plugin/dist/index.js" ] || { echo "plugin not built: scripts/test_shaka_plugin.sh" >&2; exit 1; }
[ -f "$ROOT/work/dash/johnny_720p_q160_kf16/manifest.mpd" ] || { echo "DASH streams missing: scripts/make_dash.py" >&2; exit 1; }
[ -f "$ROOT/work/dash/tos_extrait/manifest.mpd" ] || { echo "Tears of Steel excerpt missing: docs/content.md, 'Reproduce'" >&2; exit 1; }

# Test fixtures as DASH (cropped stream, refused 10-bit stream): a few kB, rebuilt at each run
/usr/bin/python3 -I "$ROOT/scripts/make_dash.py" "$ROOT/packages/core/fixtures/crop_1920x1088_to_1080.mp4" \
  "$ROOT/packages/core/fixtures/bitdepth10_64x64.mp4" >/dev/null

# The playwright package (same version as the image) is installed in the container, outside the
# repository; the npm cache is kept in a named volume.
docker run --rm --ipc=host -e SKIP_TOS="$SKIP_TOS" -e TOS_FULL="${TOS_FULL:-0}" -e TOS_HEIGHT="${TOS_HEIGHT:-}" -e TOS_BROWSERS="${TOS_BROWSERS:-chromium}" -v "$ROOT:/r:ro" -v av2js-npm-cache:/root/.npm "$IMAGE" bash -c '
  set -euo pipefail
  mkdir -p /tmp/pw && cd /tmp/pw
  npm init -y >/dev/null && npm install --silent --no-audit --no-fund playwright@1.64.1 >/dev/null
  cp /r/tests/e2e/shaka.mjs .
  python3 /r/bench/serve.py 8765 >/tmp/serve.log 2>&1 &
  for _ in $(seq 50); do curl -sf -o /dev/null http://127.0.0.1:8765/demo/shaka.html && break; sleep 0.2; done
  node shaka.mjs
' | tee "$ROOT/$OUT"
