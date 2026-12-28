#!/usr/bin/env python3
"""Local server of the browser benchmark: serves the benchmark pages, the WASM modules and the
streams with the COOP/COEP headers (required by SharedArrayBuffer, hence by the multi-thread
variant), and records the results POSTed by the benchmark page in work/results/browser.jsonl.

Usage: python3 bench/serve.py [port=8765] [--lan] [--tls]
  --lan  listen on all interfaces (iPhone on the same Wi-Fi) instead of 127.0.0.1
  --tls  https with the certificate of work/tls/ (scripts/make_cert.sh). Required to measure on
         iPhone: over http outside localhost, iOS Safari does not enable the JIT and the page has
         no SharedArrayBuffer.

Only bench/, work/wasm/, work/streams/, for the transcoding demo demo/,
packages/core/{dist,wasm,fixtures}/ and work/mp4/, and for the Shaka demo packages/shaka-plugin/dist/,
work/dash/ and the dist/ of the shaka-player installed by pnpm are served, without directory listings.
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
                                          # transcoding demo (demo/transcode.html)
                                          "demo", os.path.join("packages", "core", "dist"),
                                          os.path.join("packages", "core", "wasm"),
                                          os.path.join("work", "mp4"),
                                          os.path.join("packages", "core", "fixtures"),
                                          # Shaka demo (demo/shaka.html)
                                          os.path.join("packages", "shaka-plugin", "dist"),
                                          os.path.join("work", "dash"))]
# shaka-player: pnpm link to node_modules/.pnpm/shaka-player@<version>/…, served by its real path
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
        # Real path (links resolved); "" if outside the served folders or not a file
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
            self.send_error(415)   # forces a CORS preflight on third-party pages, which we do not answer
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
        # Handshake in the client thread, not in accept(): a silent client blocks nothing
        server.socket = ctx.wrap_socket(server.socket, server_side=True,
                                        do_handshake_on_connect=False)
        scheme = "https"
    print(f"{scheme}://{'localhost' if host == '127.0.0.1' else host}:{port}/bench/", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
