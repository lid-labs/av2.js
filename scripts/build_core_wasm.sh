#!/usr/bin/env bash
# WASM binaries of the av2.js core: the copy of dav2d (src/dav2d, SIMD128 kernels included), 8-bit
# only, and the API src/av2js/decoder.c. Steps, each one blocking:
#   1. bit-exactness test of the kernels against the C of dav2d (bench/kernels_fuzz.c, N cases);
#   2. work/core/st (1 thread, growable memory: no COOP/COEP) and work/core/mt (threads,
#      SharedArrayBuffer: pages served with COOP/COEP);
#   3. decoding of each stream of work/streams through the API (tests/decode_ivf.mjs, three
#      passes: after a drain, after a reset), st with 1 thread and mt with 4, hashes compared with
#      avmdec (scripts/check_results.py);
#   4. comparison with the versioned binaries of packages/core/wasm (sha256), replaced if they
#      differ: C code changed without recompiling shows at the first build.
# GDF has no unit test: it is only checked by the hashes of step 3.
# Raw and gzip -9 sizes printed at the end. Needs: av2-wasm Docker image, streams of
# work/streams (scripts/encode_clips.sh) and avmdec hashes (scripts/avmdec_ref.sh).
# Usage: scripts/build_core_wasm.sh [N=1000000]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/work/core"
N="${1:-1000000}"
[[ $N =~ ^[1-9][0-9]*$ ]] || { echo "N must be a positive integer: $N" >&2; exit 2; }
STREAMS=("$ROOT"/work/streams/*.ivf)
[ -f "${STREAMS[0]}" ] || { echo "no stream in work/streams" >&2; exit 1; }

rm -rf "$OUT"
# The av2js_* functions are exported by EMSCRIPTEN_KEEPALIVE (src/av2js/decoder.c)
LINK="-sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node -sEXPORTED_FUNCTIONS=_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,UTF8ToString"
for v in st mt; do
  if [ "$v" = st ]; then
    flags="-O3 -msimd128"; link="$LINK -sALLOW_MEMORY_GROWTH=1"
  else   # growth + threads: slow, hence a fixed size (measured)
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
want=$(( ${#STREAMS[@]} * 2 * 3 ))   # streams × binaries × passes
[ "$(wc -l < "$CHECK")" -eq "$want" ] || { echo "$CHECK: $want lines expected" >&2; exit 1; }

PKG="$ROOT/packages/core/wasm"
for v in st mt; do
  for f in av2js_decoder.mjs av2js_decoder.wasm EMCC_VERSION; do
    if ! cmp -s "$OUT/$v/$f" "$PKG/$v/$f"; then
      mkdir -p "$PKG/$v" && cp "$OUT/$v/$f" "$PKG/$v/$f"
      echo "UPDATED packages/core/wasm/$v/$f: commit it with the code that produced it"
    fi
  done
done
(cd "$PKG" && shasum -a 256 ./*/*)

for f in "$OUT"/st/av2js_decoder.{mjs,wasm} "$OUT"/mt/av2js_decoder.{mjs,wasm}; do
  printf '%-40s %9d bytes raw %9d bytes gzip -9\n' "${f#"$ROOT"/}" "$(wc -c < "$f")" "$(gzip -9 -c "$f" | wc -c)"
done
