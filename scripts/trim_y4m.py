#!/usr/bin/env python3
"""Tronque un Y4M 8 bits 4:2:0 (téléchargé partiellement) à ses N premières images complètes.
Usage : trim_y4m.py <source.y4m> <sortie.y4m> <N>
Refuse tout autre format, et vérifie chaque marqueur FRAME : un fichier corrompu ne passe pas."""
import re
import sys


def main():
    src, dst, n = sys.argv[1], sys.argv[2], int(sys.argv[3])
    with open(src, "rb") as f:
        data = f.read()
    hdr_end = data.index(b"\n") + 1
    hdr = data[:hdr_end].decode("ascii")
    if not hdr.startswith("YUV4MPEG2 "):
        sys.exit(f"{src} : pas un Y4M")
    params = hdr.split()[1:]
    w = int(next(p[1:] for p in params if p[0] == "W"))
    h = int(next(p[1:] for p in params if p[0] == "H"))
    # Sans paramètre C, le format Y4M vaut 4:2:0 8 bits ; sinon seul C420 (jpeg/mpeg2/paldv) passe
    c = next((p[1:] for p in params if p[0] == "C"), "420jpeg")
    if not re.fullmatch(r"420(jpeg|mpeg2|paldv)?", c):
        sys.exit(f"{src} : format C{c} non pris en charge (8 bits 4:2:0 seulement)")
    fsz = 6 + w * h * 3 // 2
    avail = (len(data) - hdr_end) // fsz
    if avail < n:
        sys.exit(f"{src} : {avail} images seulement")
    for i in range(n):
        if data[hdr_end + i * fsz:hdr_end + i * fsz + 6] != b"FRAME\n":
            sys.exit(f"{src} : image {i} sans marqueur FRAME (paramètres de trame non pris en charge)")
    with open(dst, "wb") as f:
        f.write(data[:hdr_end + n * fsz])
    print(dst, hdr.strip(), f"{n} images")


if __name__ == "__main__":
    main()
