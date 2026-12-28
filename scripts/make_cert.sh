#!/usr/bin/env bash
# Self-signed certificate to serve the benchmark over https on the local network (iPhone).
# Usage: scripts/make_cert.sh <mac-ip>   → work/tls/{cert,key}.pem
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IP="${1:?local IP address of the Mac}"
mkdir -p "$ROOT/work/tls"
docker run --rm -v "$ROOT/work/tls:/t" av2-bench openssl req -x509 -newkey rsa:2048 -nodes \
  -days 30 -subj "/CN=av2-js-bench" -addext "subjectAltName=IP:$IP,DNS:localhost" -addext "extendedKeyUsage=serverAuth" \
  -keyout /t/key.pem -out /t/cert.pem
chmod 600 "$ROOT/work/tls/key.pem"
