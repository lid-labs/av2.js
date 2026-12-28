#!/usr/bin/env bash
# Browser test of the colour signalling (tests/e2e/colour.mjs) in the Playwright image: the flat
# patches of the BT.601, full range and BT.2020 fixtures, transcoded and played in Chromium, WebKit and
# Firefox, must be shown with the colours they were made from. Results as JSONL in
# docs/results/colour-browser-<date>.jsonl.
#
# Usage: scripts/test_colour_browser.sh
# Needs the built package (scripts/test_core_js.sh).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=mcr.microsoft.com/playwright:v1.64.1-noble
OUT="docs/results/colour-browser-$(date +%Y%m%d).jsonl"
[ -f "$ROOT/packages/core/dist/transcode-worker.js" ] || { echo "package not built: scripts/test_core_js.sh" >&2; exit 1; }

# The playwright package (same version as the image) is installed in the container, outside the
# repository; the npm cache is kept in a named volume.
docker run --rm --ipc=host -v "$ROOT:/r:ro" -v av2js-npm-cache:/root/.npm "$IMAGE" bash -c '
  set -euo pipefail
  mkdir -p /tmp/pw && cd /tmp/pw
  npm init -y >/dev/null && npm install --silent --no-audit --no-fund playwright@1.64.1 >/dev/null
  cp /r/tests/e2e/colour.mjs .
  python3 /r/bench/serve.py 8765 >/tmp/serve.log 2>&1 &
  for _ in $(seq 50); do curl -sf -o /dev/null http://127.0.0.1:8765/demo/transcode.html && break; sleep 0.2; done
  node colour.mjs
' | tee "$ROOT/$OUT"
