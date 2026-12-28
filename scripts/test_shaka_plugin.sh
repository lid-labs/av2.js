#!/usr/bin/env bash
# @av2js/shaka-plugin in Docker (av2-node): install, type check, vitest, build, content of the
# package. @av2js/core is built first (types and client imported by the plugin).
#
# Usage: scripts/test_shaka_plugin.sh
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
  # Package: dist/, licence, patents and notices, without the tests; the worker client stays a dependency
  pnpm pack --pack-destination /tmp >/dev/null
  files=$(tar -tzf /tmp/av2js-shaka-plugin-*.tgz)
  for f in package/dist/index.js package/dist/index.d.ts package/LICENSE package/PATENTS package/THIRD-PARTY-NOTICES.md package/README.md; do
    echo "$files" | grep -qx "$f" || { echo "package: $f missing" >&2; exit 1; }
  done
  ! echo "$files" | grep -q "test" || { echo "package: test file included" >&2; exit 1; }
  grep -q "from \"@av2js/core/client\"" dist/index.js || { echo "dist: worker client copied, it must stay imported" >&2; exit 1; }
  echo "package: $(echo "$files" | wc -l | tr -d " ") files"
'
