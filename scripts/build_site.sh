#!/usr/bin/env bash
# Assembles the website (site/) with what its live player needs into work/site-web/, a static
# site for any host that sets the COOP and COEP headers:
#   /                      the pages of site/
#   /av2js/core/           dist/ and wasm/ of @av2js/core (the worker loads ../wasm/)
#   /av2js/shaka-plugin/   dist/ of the plugin
#   /vendor/shaka-player/  Shaka Player (Apache-2.0) with its licence
#   /streams/tos_extrait/  the Tears of Steel excerpt (CC-BY 3.0, docs/content.md)
#
# Usage: scripts/build_site.sh, then python3 scripts/serve_site.py to look at it.
# Needs: built packages (scripts/test_core_js.sh, scripts/test_shaka_plugin.sh) and the excerpt
# in work/dash/tos_extrait (docs/content.md, "Reproduce").
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SITE="$ROOT/work/site-web"
CORE="$ROOT/packages/core"
PLUGIN="$ROOT/packages/shaka-plugin"
SHAKA="$PLUGIN/node_modules/shaka-player"
[ -f "$CORE/dist/transcode-worker.js" ] || { echo "core not built: scripts/test_core_js.sh" >&2; exit 1; }
[ -f "$PLUGIN/dist/index.js" ] || { echo "plugin not built: scripts/test_shaka_plugin.sh" >&2; exit 1; }
[ -f "$ROOT/work/dash/tos_extrait/manifest.mpd" ] || { echo "Tears of Steel excerpt missing: docs/content.md, 'Reproduce'" >&2; exit 1; }

rm -rf "$SITE"
mkdir -p "$SITE/av2js/core/dist" "$SITE/av2js/shaka-plugin/dist" "$SITE/vendor/shaka-player" "$SITE/streams"
cp -R "$ROOT/site/." "$SITE/"
cp "$CORE/dist/transcode-worker.js" "$CORE/dist/transcode-client.js" "$SITE/av2js/core/dist/"
for b in st mt; do
  mkdir -p "$SITE/av2js/core/wasm/$b"
  cp "$CORE/wasm/$b/"{av2js_decoder.mjs,av2js_decoder.wasm} "$SITE/av2js/core/wasm/$b/"
done
cp "$PLUGIN/dist/index.js" "$SITE/av2js/shaka-plugin/dist/"
cp "$SHAKA/dist/shaka-player.compiled.js" "$SHAKA/LICENSE" "$SITE/vendor/shaka-player/"
cp "$ROOT/LICENSE" "$ROOT/PATENTS" "$ROOT/THIRD-PARTY-NOTICES.md" "$SITE/av2js/"
cp -R "$ROOT/work/dash/tos_extrait" "$SITE/streams/"
# Whole folders were copied: no hidden file (.DS_Store, editor backup, .env) goes to the host
find "$SITE" -name '.*' -type f -delete

du -sh "$SITE"
