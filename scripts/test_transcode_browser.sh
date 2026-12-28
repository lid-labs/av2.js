#!/usr/bin/env bash
# Test navigateur du transcodage AV2 → H.264 (tests/e2e/transcode.mjs) dans l'image Playwright,
# Chromium, WebKit et Firefox. Résultats en JSONL dans docs/results/transcode-browser-<date>.jsonl.
#
# Usage : scripts/test_transcode_browser.sh
# Prérequis : paquet construit (scripts/test_core_js.sh), flux kf16 dans work/mp4/
# (docs/core-js.md, "Reproduce").
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=mcr.microsoft.com/playwright:v1.64.1-noble
OUT="docs/results/transcode-browser-$(date +%Y%m%d).jsonl"
[ -f "$ROOT/packages/core/dist/transcode-worker.js" ] || { echo "paquet non construit : scripts/test_core_js.sh" >&2; exit 1; }

# Le paquet playwright (même version que l'image) s'installe dans le conteneur, hors du dépôt ;
# le cache npm est gardé dans un volume nommé.
docker run --rm --ipc=host -v "$ROOT:/r:ro" -v av2js-npm-cache:/root/.npm "$IMAGE" bash -c '
  set -euo pipefail
  mkdir -p /tmp/pw && cd /tmp/pw
  npm init -y >/dev/null && npm install --silent --no-audit --no-fund playwright@1.64.1 >/dev/null
  cp /r/tests/e2e/transcode.mjs .
  python3 /r/bench/serve.py 8765 >/tmp/serve.log 2>&1 &
  for _ in $(seq 50); do curl -sf -o /dev/null http://127.0.0.1:8765/demo/transcode.html && break; sleep 0.2; done
  node transcode.mjs
' | tee "$ROOT/$OUT"
