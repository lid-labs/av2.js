#!/usr/bin/env bash
# Certificat auto-signé pour servir le banc en https sur le réseau local (iPhone).
# Usage : scripts/make_cert.sh <ip-du-mac>   → work/tls/{cert,key}.pem
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IP="${1:?adresse IP locale du Mac}"
mkdir -p "$ROOT/work/tls"
docker run --rm -v "$ROOT/work/tls:/t" av2-bench openssl req -x509 -newkey rsa:2048 -nodes \
  -days 30 -subj "/CN=av2-js-bench" -addext "subjectAltName=IP:$IP,DNS:localhost" -addext "extendedKeyUsage=serverAuth" \
  -keyout /t/key.pem -out /t/cert.pem
chmod 600 "$ROOT/work/tls/key.pem"
