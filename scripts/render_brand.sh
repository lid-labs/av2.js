#!/usr/bin/env bash
# Renders the brand images from the hero of the website: docs/assets/header.png (README banner,
# 1280x520) and site/og-image.png (social preview, 1200x630), both at twice that size in pixels.
# Needs the assembled site (scripts/build_site.sh). Usage: scripts/render_brand.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$ROOT/work/site-web/index.html" ] || { echo "run scripts/build_site.sh first" >&2; exit 1; }
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
cat > "$OUT/shot.mjs" <<'JS'
import { chromium } from "playwright";
const browser = await chromium.launch();
for (const [name, width, height] of [["header", 1280, 520], ["og-image", 1200, 630]]) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  await page.goto("http://127.0.0.1:8770/");
  await page.evaluate(() => document.fonts.ready);
  // The hero alone: no navigation bar, no buttons
  await page.addStyleTag({ content: ".site-nav, .hero a, #codec-status { display: none !important; }" });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `/out/${name}.png`, clip: { x: 0, y: 0, width, height } });
  await page.close();
}
await browser.close();
JS
docker run --rm \
  -v "$ROOT/work/site-web:/r/work/site-web:ro" \
  -v "$ROOT/scripts/serve_site.py:/r/scripts/serve_site.py:ro" \
  -v "$OUT:/out" -v av2js-npm-cache:/root/.npm mcr.microsoft.com/playwright:v1.64.1-noble bash -c '
  set -euo pipefail
  mkdir -p /tmp/pw && cd /tmp/pw
  npm init -y >/dev/null && npm install --silent --no-audit --no-fund playwright@1.64.1 >/dev/null
  cp /out/shot.mjs .
  python3 /r/scripts/serve_site.py 8770 >/tmp/serve.log 2>&1 &
  for _ in $(seq 50); do curl -sf -o /dev/null http://127.0.0.1:8770/ && break; sleep 0.2; done
  node shot.mjs
'
mkdir -p "$ROOT/docs/assets"
cp "$OUT/header.png" "$ROOT/docs/assets/header.png"
cp "$OUT/og-image.png" "$ROOT/site/og-image.png"
