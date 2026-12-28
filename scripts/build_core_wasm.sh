#!/usr/bin/env bash
# Binaires WASM du cœur d'av2.js : la copie de dav2d (src/dav2d, noyaux SIMD128 compris), en
# 8 bits seul, et l'API src/av2js/decoder.c. Étapes, chacune bloquante :
#   1. test de bit-exactitude des noyaux contre le C de dav2d (bench/kernels_fuzz.c, N cas) ;
#   2. work/core/st (1 thread, mémoire extensible : sans COOP/COEP) et work/core/mt (threads,
#      SharedArrayBuffer : pages servies avec COOP/COEP) ;
#   3. décodage de chaque flux de work/streams par l'API (tests/decode_ivf.mjs, trois passes :
#      après vidange, après reset), st en 1 thread et mt en 4, empreintes comparées à avmdec
#      (scripts/check_results.py) ;
#   4. comparaison aux binaires versionnés de packages/core/wasm (sha256), remplacés s'ils
#      diffèrent : un code C modifié sans recompilation se voit au premier build.
# GDF n'a pas de test unitaire : il n'est vérifié que par les empreintes de l'étape 3.
# Tailles brutes et gzip -9 affichées en fin. Prérequis : image Docker av2-wasm, flux de
# work/streams (scripts/encode_clips.sh) et empreintes avmdec (scripts/avmdec_ref.sh).
# Usage : scripts/build_core_wasm.sh [N=1000000]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/work/core"
N="${1:-1000000}"
[[ $N =~ ^[1-9][0-9]*$ ]] || { echo "N doit être un entier positif : $N" >&2; exit 2; }
STREAMS=("$ROOT"/work/streams/*.ivf)
[ -f "${STREAMS[0]}" ] || { echo "aucun flux dans work/streams" >&2; exit 1; }

rm -rf "$OUT"
# Les fonctions av2js_* sont exportées par EMSCRIPTEN_KEEPALIVE (src/av2js/decoder.c)
LINK="-sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node -sEXPORTED_FUNCTIONS=_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,UTF8ToString"
for v in st mt; do
  if [ "$v" = st ]; then
    flags="-O3 -msimd128"; link="$LINK -sALLOW_MEMORY_GROWTH=1"
  else   # croissance + threads : lent, taille fixe (mêmes options que simd-k-mt, mesuré à l'étape 0)
    flags="-O3 -msimd128 -pthread"; link="$LINK -pthread -sPTHREAD_POOL_SIZE=8 -sINITIAL_MEMORY=268435456"
  fi
  mkdir -p "$OUT/$v"
  docker run --rm -v "$ROOT:/r" -v "$ROOT/src:/r/src:ro" av2-wasm bash -euc "
    S=/r/src/dav2d B=/r/work/core/build-$v
    meson setup \$B \$S --cross-file /r/bench/emscripten-cross.txt --buildtype release \
      --default-library static -Dbitdepths=8 -Denable_asm=false -Denable_tools=false \
      -Denable_tests=false -Dc_args='$flags' -Dc_link_args='$flags' >/dev/null
    ninja -C \$B >/dev/null
    if [ $v = st ]; then
      emcc -O3 -msimd128 -I\$S -I\$S/include -I\$B -I\$B/include -I\$B/include/dav2d \
        /r/bench/kernels_fuzz.c \$B/src/libdav2d.a -o /tmp/kernels_fuzz.js
      node /tmp/kernels_fuzz.js $N
    fi
    emcc $flags /r/src/av2js/decoder.c -I\$S/include -I\$B/include -I\$B/include/dav2d \
      \$B/src/libdav2d.a $link -o /r/work/core/$v/av2js_decoder.mjs
    emcc --version | head -1 > /r/work/core/$v/EMCC_VERSION"
done

CHECK="$OUT/decode.jsonl"
docker run --rm -v "$ROOT:/r" av2-wasm bash -euc '
  for s in /r/work/streams/*.ivf; do
    node /r/tests/decode_ivf.mjs /r/work/core/st "$s" 1
    node /r/tests/decode_ivf.mjs /r/work/core/mt "$s" 4
  done' > "$CHECK"
/usr/bin/python3 -I "$ROOT/scripts/check_results.py" "$CHECK"
want=$(( ${#STREAMS[@]} * 2 * 3 ))   # flux × binaires × passes
[ "$(wc -l < "$CHECK")" -eq "$want" ] || { echo "$CHECK : $want lignes attendues" >&2; exit 1; }

PKG="$ROOT/packages/core/wasm"
for v in st mt; do
  for f in av2js_decoder.mjs av2js_decoder.wasm EMCC_VERSION; do
    if ! cmp -s "$OUT/$v/$f" "$PKG/$v/$f"; then
      mkdir -p "$PKG/$v" && cp "$OUT/$v/$f" "$PKG/$v/$f"
      echo "MIS À JOUR packages/core/wasm/$v/$f : à commiter avec le code qui l'a produit"
    fi
  done
done
(cd "$PKG" && shasum -a 256 ./*/*)

for f in "$OUT"/st/av2js_decoder.{mjs,wasm} "$OUT"/mt/av2js_decoder.{mjs,wasm}; do
  printf '%-40s %9d o brut %9d o gzip -9\n' "${f#"$ROOT"/}" "$(wc -c < "$f")" "$(gzip -9 -c "$f" | wc -c)"
done
