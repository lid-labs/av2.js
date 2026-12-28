#!/usr/bin/env python3
"""Crops an 8-bit 4:2:0 Y4M to a window and to its first N frames.
Usage: crop_y4m.py <source.y4m> <output.y4m> <width> <height> <frames> [x0 y0]
x0 and y0 (default 0) must be even, so that chroma stays aligned. Odd sizes are allowed: the
chroma planes then have (width + 1) / 2 by (height + 1) / 2 samples, as in the Y4M format."""
import re
import sys


def main():
    if len(sys.argv) not in (6, 8):
        sys.exit(__doc__)
    src, dst = sys.argv[1], sys.argv[2]
    w, h, n = (int(v) for v in sys.argv[3:6])
    x0, y0 = (int(v) for v in sys.argv[6:8]) if len(sys.argv) == 8 else (0, 0)
    with open(src, "rb") as f:
        hdr = f.readline().decode("ascii")
        params = hdr.split()[1:]
        sw = int(next(p[1:] for p in params if p[0] == "W"))
        sh = int(next(p[1:] for p in params if p[0] == "H"))
        c = next((p[1:] for p in params if p[0] == "C"), "420jpeg")
        if not hdr.startswith("YUV4MPEG2 ") or not re.fullmatch(r"420(jpeg|mpeg2|paldv)?", c):
            sys.exit(f"{src}: not an 8-bit 4:2:0 Y4M")
        if x0 % 2 or y0 % 2 or min(w, h, n) < 1 or min(x0, y0) < 0 or x0 + w > sw or y0 + h > sh:
            sys.exit(f"window {w}x{h}+{x0}+{y0} does not fit in {sw}x{sh}, or odd offset")
        scw, sch, cw, ch = (sw + 1) // 2, (sh + 1) // 2, (w + 1) // 2, (h + 1) // 2
        keep = " ".join(p for p in params if p[0] not in "WH")
        with open(dst, "wb") as out:
            out.write(f"YUV4MPEG2 W{w} H{h} {keep}\n".encode("ascii"))
            for i in range(n):
                if not f.readline().startswith(b"FRAME"):
                    sys.exit(f"{src}: frame {i} missing")
                out.write(b"FRAME\n")
                for pw, ph, px, py, ow, oh in ((sw, sh, x0, y0, w, h), (scw, sch, x0 // 2, y0 // 2, cw, ch),
                                               (scw, sch, x0 // 2, y0 // 2, cw, ch)):
                    plane = f.read(pw * ph)
                    if len(plane) != pw * ph:
                        sys.exit(f"{src}: frame {i} truncated")
                    for y in range(py, py + oh):
                        out.write(plane[y * pw + px:y * pw + px + ow])


if __name__ == "__main__":
    main()
