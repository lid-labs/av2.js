#!/usr/bin/env bash
# Outils d'encapsulation MP4 de l'AV2 (AOMediaCodec/av2-tools, BSD-3-Clause-Clear) : av2_mux et
# av2_demux, construits dans l'image av2-bench (Linux arm64) sous work/av2-tools/build.
# av2-tools récupère libisomedia (MPEGGroup/isobmff) sur une branche mobile : le commit obtenu est
# relevé dans work/av2-tools/ISOBMFF_COMMIT. Leur bitstream_writer.h utilise size_t sans inclure
# <cstddef> (refusé par GCC 12) : on l'impose par -include, sans toucher aux sources.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMMIT=b70de0b92e0a1b8a069ec006528a6bd180e77089   # main du 17/12/2026
SRC="$ROOT/work/av2-tools"

if [ ! -d "$SRC/.git" ]; then
  git clone -q https://github.com/AOMediaCodec/av2-tools.git "$SRC"
fi
git -C "$SRC" fetch -q origin "$COMMIT"
git -C "$SRC" checkout -q "$COMMIT"

docker run --rm -v "$SRC:/src" av2-bench bash -euc '
  cmake -S /src -B /src/build -DCMAKE_BUILD_TYPE=Release -DBUILD_CONTAINER_TOOLS=ON \
    -DCMAKE_CXX_FLAGS="-include cstddef" >/dev/null
  cmake --build /src/build -j"$(nproc)" --target av2_mux av2_demux >/dev/null
  git -C /src/build/_deps/libisomedia-src rev-parse HEAD > /src/ISOBMFF_COMMIT'
echo "av2-tools $COMMIT, libisomedia $(cat "$SRC/ISOBMFF_COMMIT")"
find "$SRC/build" -type f \( -name av2_mux -o -name av2_demux \) -perm -u+x
