#!/usr/bin/env bash
# Empreinte de référence de chaque flux : sortie d'avmdec (décodeur de référence AVM, build Linux
# d'av2-encoder) en YUV brut, passée par la même FNV-1a que le banc (bench/fnv_file.c).
# Sortie : work/results/avmdec_ref.jsonl, lu par scripts/check_results.py
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENC_WORK="$(cd "$ROOT/../av2-encoder/work" && pwd)"
OUT="$ROOT/work/results/avmdec_ref.jsonl"
mkdir -p "$ROOT/work/results"

# shellcheck disable=SC2016  # script du conteneur, développé dans le conteneur
caffeinate -i docker run --rm -v "$ENC_WORK:/w:ro" -v "$ROOT:/r" av2-bench bash -euo pipefail -c '
  cc -O2 /r/bench/fnv_file.c -o /tmp/fnv_file
  rev=$(cat /r/work/streams/AVM_COMMIT)
  for s in /r/work/streams/*_q*.ivf; do
    /w/linux/avm-build/avmdec --rawvideo -o /tmp/out.yuv "$s" >/dev/null 2>&1
    printf "{\"file\":\"%s\",\"decoder\":\"avmdec\",\"avm\":\"%s\",\"hash\":\"%s\",\"yuv_bytes\":%s}\n" \
      "$(basename "$s")" "$rev" "$(/tmp/fnv_file /tmp/out.yuv)" "$(stat -c %s /tmp/out.yuv)"
  done' > "$OUT"
cat "$OUT"
