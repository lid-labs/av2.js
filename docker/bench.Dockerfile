# Tools for the test streams: builds and runs AVM (avmenc, avmdec) and av2-tools (av2_mux,
# av2_demux), with ffmpeg for the fixtures. Debian 12 (GCC 12), as for the streams of docs/.
# nasm: asked for by the AVM build on x86-64. The streams of docs/ were made on arm64.
FROM debian:bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential ca-certificates cmake ffmpeg git nasm ninja-build openssl perl python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /w
