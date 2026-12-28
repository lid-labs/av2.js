#!/usr/bin/env bash
# Tests of @av2js/core (packages/core) in the av2-node image: type check, vitest (unit and end to
# end on work/mp4), build, content of the npm package. The end-to-end decodes are recorded in
# docs/results/core-js-<date>.jsonl, checked by scripts/check_results.py.
# Needs: docker build -t av2-node -f docker/node.Dockerfile docker; streams and MP4 of work/
# (docs/core-js.md, "Reproduce").
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RESULTS="docs/results/core-js-$(date +%Y%m%d).jsonl"
rm -f "$ROOT/$RESULTS"

docker run --rm -v "$ROOT:/r" -v av2js-pnpm-store:/pnpm-store -e AV2JS_RESULTS="/r/$RESULTS" -e AV2JS_CORPUS=1 \
  av2-node bash -euo pipefail -c '
  pnpm install --frozen-lockfile --store-dir /pnpm-store >/dev/null
  cd packages/core
  pnpm typecheck
  pnpm test
  pnpm build >/dev/null
  # Package: dist (worker included), declarations, licences (copied at prepack) and both binaries
  npm pack --dry-run --json 2>/dev/null > /tmp/pack.json
  node -e "
    const files = JSON.parse(require(\"fs\").readFileSync(\"/tmp/pack.json\"))[0].files.map((f) => f.path);
    const want = [\"dist/index.js\", \"dist/index.d.ts\", \"dist/transcode-worker.js\", \"dist/transcode-client.js\", \"dist/transcode-client.d.ts\", \"LICENSE\", \"PATENTS\", \"THIRD-PARTY-NOTICES.md\", \"README.md\",
      \"wasm/st/av2js_decoder.mjs\", \"wasm/st/av2js_decoder.wasm\", \"wasm/mt/av2js_decoder.mjs\", \"wasm/mt/av2js_decoder.wasm\"];
    const missing = want.filter((f) => !files.includes(f));
    if (missing.length) { console.error(\"missing from the package:\", missing); process.exit(1); }
    console.log(\"package:\", files.length, \"files, including\", want.join(\", \"));"'

/usr/bin/python3 -I "$ROOT/scripts/check_results.py" "$ROOT/$RESULTS"
streams=("$ROOT"/work/mp4/*.mp4)
want=$(( ${#streams[@]} * 2 ))   # MP4 × binaries
[ "$(wc -l < "$ROOT/$RESULTS")" -eq "$want" ] || { echo "$RESULTS: $want lines expected" >&2; exit 1; }
echo "$RESULTS: $want decodes"
