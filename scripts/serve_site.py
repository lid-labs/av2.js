#!/usr/bin/env python3
"""Serves the assembled website (work/site-web/, scripts/build_site.sh) on localhost with the
COOP and COEP headers the multi-threaded decoder needs.

Usage: python3 scripts/serve_site.py [port=8770] [--plain]
  --plain  no COOP and COEP headers, as on GitHub Pages: the site then isolates itself with its
           service worker (site/coi.js)
"""
import functools
import http.server
import os
import sys

PLAIN = "--plain" in sys.argv
SITE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "work", "site-web")


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".mjs": "text/javascript", ".wasm": "application/wasm",
                      ".mpd": "application/dash+xml"}

    def end_headers(self):
        if not PLAIN:
            self.send_header("Cross-Origin-Opener-Policy", "same-origin")
            self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    ports = [a for a in sys.argv[1:] if a != "--plain"]
    port = int(ports[0]) if ports else 8770
    if not os.path.isfile(os.path.join(SITE, "index.html")):
        sys.exit("work/site-web is missing: run scripts/build_site.sh")
    handler = functools.partial(Handler, directory=SITE)
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
        print(f"http://127.0.0.1:{port}/")
        server.serve_forever()
