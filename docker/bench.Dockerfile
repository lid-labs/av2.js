# Tools for the test streams: builds and runs AVM (avmenc, avmdec) and av2-tools (av2_mux,
# av2_demux), with ffmpeg for the fixtures. Debian 12 (GCC 12), as for the streams of docs/.
FROM debian:bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential ca-certificates cmake ffmpeg git ninja-build openssl perl python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /w
