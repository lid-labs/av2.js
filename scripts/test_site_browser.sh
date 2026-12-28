#!/usr/bin/env bash
# Browser test of the website (tests/e2e/site.mjs) in the Playwright image: Chromium, WebKit and
# Firefox open the assembled site and play its live demo, served with the COOP and COEP headers
# and without them (as on GitHub Pages). One JSON line per browser and server, kept in
# docs/results/site-browser-<date>.jsonl.
#
# Usage: scripts/test_site_browser.sh
# Needs: what scripts/build_site.sh needs. The fonts come from Google Fonts: network required.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=mcr.microsoft.com/playwright:v1.64.1-noble
OUT="docs/results/site-browser-$(date +%Y%m%d).jsonl"
TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
"$ROOT/scripts/build_site.sh" >/dev/null

# playwright (same version as the image) is installed in the container, outside the repository;
# the npm cache is kept in a named volume.
# Only what the test reads is mounted: the container has network access and runs npm install.
docker run --rm --ipc=host -v "$ROOT/work/site-web:/r/work/site-web:ro" \
  -v "$ROOT/scripts/serve_site.py:/r/scripts/serve_site.py:ro" \
  -v "$ROOT/tests/e2e/site.mjs:/r/tests/e2e/site.mjs:ro" \
  -v av2js-npm-cache:/root/.npm "$IMAGE" bash -c '
  set -euo pipefail
  mkdir -p /tmp/pw && cd /tmp/pw
  npm init -y >/dev/null && npm install --silent --no-audit --no-fund playwright@1.64.1 >/dev/null
  cp /r/tests/e2e/site.mjs .
  python3 /r/scripts/serve_site.py 8770 >/tmp/serve.log 2>&1 &
  python3 /r/scripts/serve_site.py 8771 --plain >/tmp/serve-plain.log 2>&1 &
  for port in 8770 8771; do
    for _ in $(seq 50); do curl -sf -o /dev/null http://127.0.0.1:$port/ && break; sleep 0.2; done
  done
  node site.mjs
' | tee "$TMP"
# Only a run without a gap replaces the results of the day (pipefail stops the script before)
chmod 644 "$TMP"  # mktemp creates it owner-only
mv "$TMP" "$ROOT/$OUT"
