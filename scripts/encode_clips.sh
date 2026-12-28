#!/usr/bin/env bash
# Encode les clips de test de work/clips/*.y4m en AV2 avec AVM (configuration RA du harnais CTC),
# pour mesurer des décodeurs sur des flux réalistes qui exercent les outils de l'AV2.
# Réutilise l'image av2-bench et le build Linux d'AVM d'av2-encoder (../av2-encoder/work).
# Usage : scripts/encode_clips.sh [qp] [cpu-used] [intervalle-clé]   (défauts : 160, 5, 65)
# Sortie : work/streams/<clip>_q<qp>.ivf (+ .log), work/streams/AVM_COMMIT. Avec un intervalle
# d'images clés N, <clip>_q<qp>_kfN.ivf : segments indépendants de N images pour le MP4 fragmenté,
# sans réécrire les flux par défaut (65, une seule image clé sur 60 images).
set -euo pipefail

QP="${1:-160}"; CPU="${2:-5}"; KF="${3:-65}"
SUFFIX=""; [[ $KF != 65 ]] && SUFFIX="_kf$KF"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENC_WORK="$(cd "$ROOT/../av2-encoder/work" && pwd)"
mkdir -p "$ROOT/work/streams"

for y4m in "$ROOT"/work/clips/*.y4m; do
  name=$(basename "$y4m" .y4m)
  out="/s/${name}_q${QP}${SUFFIX}.ivf"
  # Paramètres RA de tools/convexhull_framework/src/VideoEncoder.py (CTC 9.0) : sous-GOP de 16,
  # pyramide de hauteur 4, lag 19. 2 tuiles en colonnes à partir de 1080p, comme le CTC (A2).
  tiles=0; [[ $name == *1080p* ]] && tiles=1
  echo "/w/linux/avm-build/avmenc --codec=av2 --ivf --cpu-used=$CPU --passes=1 --end-usage=q \
    --qp=$QP --use-fixed-qp-offsets=1 --deltaq-mode=0 --enable-tpl-model=0 \
    --input-bit-depth=8 --bit-depth=8 --tile-rows=0 --tile-columns=$tiles --threads=2 --row-mt=0 \
    --enable-fwd-kf=0 --enable-keyframe-filtering=0 --enable-intrabc-ext=1 \
    --min-gf-interval=16 --max-gf-interval=16 --gf-min-pyr-height=4 --gf-max-pyr-height=4 \
    --kf-min-dist=$KF --kf-max-dist=$KF --lag-in-frames=19 --auto-alt-ref=1 \
    -o $out /c/$name.y4m > ${out%.ivf}.log 2>&1"
done > "$ROOT/work/streams/encode_jobs.txt"

# Tous les clips en parallèle (2 threads chacun) ; caffeinate empêche la veille du Mac
caffeinate -i docker run --rm --init -i -v "$ENC_WORK:/w:ro" -v "$ROOT/work/clips:/c:ro" \
  -v "$ROOT/work/streams:/s" av2-bench bash -c 'xargs -d "\n" -P 4 -I{} bash -c "{}"' \
  < "$ROOT/work/streams/encode_jobs.txt"
# Commit AVM des flux (source du build Linux d'av2-encoder)
git -C "$ENC_WORK/avm" rev-parse HEAD > "$ROOT/work/streams/AVM_COMMIT"
ls -l "$ROOT"/work/streams/*_q"$QP$SUFFIX".ivf
