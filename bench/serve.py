#!/usr/bin/env python3
"""Serveur local du banc navigateur : sert les pages du banc, les modules WASM et les flux avec
les en-têtes COOP/COEP (requis par SharedArrayBuffer, donc par la variante multi-thread), et
consigne les résultats POSTés par bench/index.html dans work/results/browser.jsonl.

Usage : python3 bench/serve.py [port=8765] [--lan] [--tls]
  --lan  écoute sur toutes les interfaces (iPhone sur le même Wi-Fi) au lieu de 127.0.0.1
  --tls  https avec le certificat de work/tls/ (scripts/make_cert.sh). Obligatoire pour mesurer
         sur iPhone : en http hors localhost, Safari iOS n'active pas le JIT (docs/seuil.md) et
         la page n'a pas SharedArrayBuffer.

Seuls bench/, work/wasm/, work/streams/, pour la démo de transcodage demo/,
packages/core/{dist,wasm,fixtures}/ et work/mp4/, et pour la démo Shaka packages/shaka-plugin/dist/,
work/dash/ et le dist/ de shaka-player installé par pnpm sont servis, sans liste de répertoires.
"""
import datetime
import http.server
import json
import os
import sys
import threading

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RESULTS = os.path.join(ROOT, "work", "results", "browser.jsonl")
SERVED = [os.path.join(ROOT, d) for d in ("bench", os.path.join("work", "wasm"),
                                          os.path.join("work", "streams"),
                                          # démo de transcodage (demo/transcode.html)
                                          "demo", os.path.join("packages", "core", "dist"),
                                          os.path.join("packages", "core", "wasm"),
                                          os.path.join("work", "mp4"),
                                          os.path.join("packages", "core", "fixtures"),
                                          # démo Shaka (demo/shaka.html)
                                          os.path.join("packages", "shaka-plugin", "dist"),
                                          os.path.join("work", "dash"))]
# shaka-player : lien pnpm vers node_modules/.pnpm/shaka-player@<version>/…, servi par son chemin réel
SERVED.append(os.path.realpath(os.path.join(ROOT, "packages", "shaka-plugin", "node_modules",
                                            "shaka-player", "dist")))
MAX_POST = 65536
LOCK = threading.Lock()


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def guess_type(self, path):
        if path.endswith((".mjs", ".js")):
            return "text/javascript"
        if path.endswith(".wasm"):
            return "application/wasm"
        if path.endswith(".mpd"):
            return "application/dash+xml"
        if path.endswith(".m4s"):
            return "video/iso.segment"
        return super().guess_type(path)

    def translate_path(self, path):
        # Chemin réel (liens résolus) ; "" si hors des dossiers servis ou pas un fichier
        real = os.path.realpath(super().translate_path(path))
        if os.path.isdir(real):
            real = os.path.join(real, "index.html")
        if not any(real.startswith(d + os.sep) for d in SERVED) or not os.path.isfile(real):
            return ""
        return real

    def send_head(self):
        if not self.translate_path(self.path):
            self.send_error(404)
            return None
        return super().send_head()

    def list_directory(self, path):
        self.send_error(404)
        return None

    def do_POST(self):
        if self.path != "/results":
            self.send_error(404)
            return
        if self.headers.get("content-type", "").split(";")[0].strip() != "application/json":
            self.send_error(415)   # impose un preflight CORS aux pages tierces, qu'on ne sert pas
            return
        try:
            length = int(self.headers.get("content-length", ""))
        except ValueError:
            self.send_error(411)
            return
        if not 0 < length <= MAX_POST:
            self.send_error(413)
            return
        try:
            rec = json.loads(self.rfile.read(length))
        except ValueError:
            self.send_error(400)
            return
        if not isinstance(rec, dict):
            self.send_error(400)
            return
        rec["received"] = datetime.datetime.now().isoformat(timespec="seconds")
        with LOCK:
            os.makedirs(os.path.dirname(RESULTS), exist_ok=True)
            with open(RESULTS, "a") as f:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        self.send_response(204)
        self.end_headers()


def main():
    flags = {a for a in sys.argv[1:] if a.startswith("--")}
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if flags - {"--lan", "--tls"} or len(args) > 1:
        sys.exit(__doc__)
    port = int(args[0]) if args else 8765
    host = "0.0.0.0" if "--lan" in flags else "127.0.0.1"
    server = http.server.ThreadingHTTPServer((host, port), Handler)
    scheme = "http"
    if "--tls" in flags:
        import ssl
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls = os.path.join(ROOT, "work", "tls")
        ctx.load_cert_chain(os.path.join(tls, "cert.pem"), os.path.join(tls, "key.pem"))
        # Poignée de main dans le thread du client, pas dans accept() : un client muet ne bloque rien
        server.socket = ctx.wrap_socket(server.socket, server_side=True,
                                        do_handshake_on_connect=False)
        scheme = "https"
    print(f"{scheme}://{'localhost' if host == '127.0.0.1' else host}:{port}/bench/", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
