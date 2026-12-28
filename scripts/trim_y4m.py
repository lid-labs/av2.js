#!/usr/bin/env python3
"""Truncates an 8-bit 4:2:0 Y4M (partially downloaded) to its first N complete frames.
Usage: trim_y4m.py <source.y4m> <output.y4m> <N>
Refuses any other format, and checks every FRAME marker: a corrupted file does not get through."""
import re
import sys


def main():
    src, dst, n = sys.argv[1], sys.argv[2], int(sys.argv[3])
    with open(src, "rb") as f:
        data = f.read()
    hdr_end = data.index(b"\n") + 1
    hdr = data[:hdr_end].decode("ascii")
    if not hdr.startswith("YUV4MPEG2 "):
        sys.exit(f"{src}: not a Y4M")
    params = hdr.split()[1:]
    w = int(next(p[1:] for p in params if p[0] == "W"))
    h = int(next(p[1:] for p in params if p[0] == "H"))
    # Without a C parameter, Y4M means 8-bit 4:2:0; otherwise only C420 (jpeg/mpeg2/paldv) is accepted
    c = next((p[1:] for p in params if p[0] == "C"), "420jpeg")
    if not re.fullmatch(r"420(jpeg|mpeg2|paldv)?", c):
        sys.exit(f"{src}: format C{c} not supported (8-bit 4:2:0 only)")
    fsz = 6 + w * h * 3 // 2
    avail = (len(data) - hdr_end) // fsz
    if avail < n:
        sys.exit(f"{src}: only {avail} frames")
    for i in range(n):
        if data[hdr_end + i * fsz:hdr_end + i * fsz + 6] != b"FRAME\n":
            sys.exit(f"{src}: frame {i} without a FRAME marker (frame parameters not supported)")
    with open(dst, "wb") as f:
        f.write(data[:hdr_end + n * fsz])
    print(dst, hdr.strip(), f"{n} frames")


if __name__ == "__main__":
    main()
