#!/usr/bin/env bash
# Browser test of the AV2 → H.264 transcoding (tests/e2e/transcode.mjs) in the Playwright image,
# Chromium, WebKit and Firefox. Results as JSONL in docs/results/transcode-browser-<date>.jsonl.
#
# Usage: scripts/test_transcode_browser.sh
# Needs: built package (scripts/test_core_js.sh), kf16 streams in work/mp4/
# (docs/core-js.md, "Reproduce").
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=mcr.microsoft.com/playwright:v1.64.1-noble
OUT="docs/results/transcode-browser-$(date +%Y%m%d).jsonl"
[ -f "$ROOT/packages/core/dist/transcode-worker.js" ] || { echo "package not built: scripts/test_core_js.sh" >&2; exit 1; }

# The playwright package (same version as the image) is installed in the container, outside the
# repository; the npm cache is kept in a named volume.
docker run --rm --ipc=host -v "$ROOT:/r:ro" -v av2js-npm-cache:/root/.npm "$IMAGE" bash -c '
  set -euo pipefail
  mkdir -p /tmp/pw && cd /tmp/pw
  npm init -y >/dev/null && npm install --silent --no-audit --no-fund playwright@1.64.1 >/dev/null
  cp /r/tests/e2e/transcode.mjs .
  python3 /r/bench/serve.py 8765 >/tmp/serve.log 2>&1 &
  for _ in $(seq 50); do curl -sf -o /dev/null http://127.0.0.1:8765/demo/transcode.html && break; sleep 0.2; done
  node transcode.mjs
' | tee "$ROOT/$OUT"
