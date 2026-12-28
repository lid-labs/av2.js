#!/usr/bin/env bash
# Tests de @av2js/core (packages/core) dans l'image av2-node : typage, vitest (unitaires et bout
# en bout sur work/mp4), build, contenu du paquet npm. Les décodages bout en bout sont consignés
# dans docs/results/core-js-<date>.jsonl, contrôlé par scripts/check_results.py.
# Prérequis : docker build -t av2-node -f docker/node.Dockerfile docker ; flux et MP4 de work/
# (docs/core-js.md, "Reproduce").
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RESULTS="docs/results/core-js-$(date +%Y%m%d).jsonl"
rm -f "$ROOT/$RESULTS"

docker run --rm -v "$ROOT:/r" -v av2js-pnpm-store:/pnpm-store -e AV2JS_RESULTS="/r/$RESULTS" \
  av2-node bash -euo pipefail -c '
  pnpm install --frozen-lockfile --store-dir /pnpm-store >/dev/null
  cd packages/core
  pnpm typecheck
  pnpm test
  pnpm build >/dev/null
  # Paquet : dist (worker compris), déclarations, licences (copiées au prepack) et les deux binaires
  npm pack --dry-run --json 2>/dev/null > /tmp/pack.json
  node -e "
    const files = JSON.parse(require(\"fs\").readFileSync(\"/tmp/pack.json\"))[0].files.map((f) => f.path);
    const want = [\"dist/index.js\", \"dist/index.d.ts\", \"dist/transcode-worker.js\", \"dist/transcode-client.js\", \"dist/transcode-client.d.ts\", \"LICENSE\", \"PATENTS\", \"THIRD-PARTY-NOTICES.md\", \"README.md\",
      \"wasm/st/av2js_decoder.mjs\", \"wasm/st/av2js_decoder.wasm\", \"wasm/mt/av2js_decoder.mjs\", \"wasm/mt/av2js_decoder.wasm\"];
    const missing = want.filter((f) => !files.includes(f));
    if (missing.length) { console.error(\"absents du paquet :\", missing); process.exit(1); }
    console.log(\"paquet :\", files.length, \"fichiers, dont\", want.join(\", \"));"'

/usr/bin/python3 -I "$ROOT/scripts/check_results.py" "$ROOT/$RESULTS"
streams=("$ROOT"/work/mp4/*.mp4)
want=$(( ${#streams[@]} * 2 ))   # MP4 × binaires
[ "$(wc -l < "$ROOT/$RESULTS")" -eq "$want" ] || { echo "$RESULTS : $want lignes attendues" >&2; exit 1; }
echo "$RESULTS : $want décodages"
