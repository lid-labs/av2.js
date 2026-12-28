#!/usr/bin/env bash
# @av2js/shaka-plugin dans Docker (av2-node) : installation, typage, vitest, build, contenu du
# paquet. @av2js/core est construit d'abord (types et client importés par le plugin).
#
# Usage : scripts/test_shaka_plugin.sh
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
docker run --rm -v "$ROOT:/r" -v av2js-pnpm-store:/root/.local/share/pnpm av2-node sh -c '
  set -eu
  pnpm install --frozen-lockfile >/dev/null
  pnpm -C packages/core build >/dev/null
  cd packages/shaka-plugin
  pnpm typecheck
  pnpm test
  pnpm build
  # Paquet : dist/, licence, brevets et notices, sans les tests ; le client du worker reste une dépendance
  pnpm pack --pack-destination /tmp >/dev/null
  files=$(tar -tzf /tmp/av2js-shaka-plugin-*.tgz)
  for f in package/dist/index.js package/dist/index.d.ts package/LICENSE package/PATENTS package/THIRD-PARTY-NOTICES.md package/README.md; do
    echo "$files" | grep -qx "$f" || { echo "paquet : $f manquant" >&2; exit 1; }
  done
  ! echo "$files" | grep -q "test" || { echo "paquet : fichier de test inclus" >&2; exit 1; }
  grep -q "from \"@av2js/core/client\"" dist/index.js || { echo "dist : client du worker copié, il doit rester importé" >&2; exit 1; }
  echo "paquet : $(echo "$files" | wc -l | tr -d " ") fichiers"
'
