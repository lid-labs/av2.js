#!/usr/bin/env python3
"""Builds the small test streams versioned under packages/core/fixtures/.

Each stream is a few synthetic frames (gradient, moving block, seeded noise: no third-party
content) encoded by avmenc, decoded by avmdec for the reference fingerprint, and wrapped in
fragmented MP4 by av2_mux. They cover what the CTC clips of work/ never exercise: the refusals
(10-bit, 4:4:4, odd dimensions), the conformance window (cropping) and the colour description
(BT.601, full range, BT.2020) on flat patches. Each colour stream comes with an H.264 reference of the
same patches (x264, same colour description), which the browser test plays next to our output.

Needs the av2-bench image, the Linux build of AVM (../av2-encoder/work/linux/avm-build) and
av2-tools (work/av2-tools, scripts/build_av2_tools.sh). Intermediate files go to work/fixtures/.
Usage: /usr/bin/python3 -I scripts/make_fixtures.py
Writes packages/core/fixtures/<name>.mp4, <name>.h264.mp4 for the colour streams, and
fixtures.json (dimensions, frames, avmdec hash).
"""
import json
import os
import shutil
import struct
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENC_WORK = os.path.realpath(os.path.join(ROOT, "..", "av2-encoder", "work"))
TMP = os.path.join(ROOT, "work", "fixtures")
OUT = os.path.join(ROOT, "packages", "core", "fixtures")
FRAMES = 4

# name: coded width, coded height, bit depth, chroma ("420" or "444"),
# crop = conformance window offsets (left, right, top, bottom) in luma samples, or None
FIXTURES = {
    # The case of the issue: 1080 lines coded as 1088, the 8 bottom lines cropped
    "crop_1920x1088_to_1080": (1920, 1088, 8, "420", (0, 0, 0, 8)),
    # All four offsets, even: 144x112 shown as 128x96
    "crop_144x112_to_128x96": (144, 112, 8, "420", (4, 12, 6, 10)),
    "bitdepth10_64x64": (64, 64, 10, "420", None),
    "yuv444_64x64": (64, 64, 8, "444", None),
    "odd_65x49": (65, 49, 8, "420", None),
}

# Colour fixtures: 384x256, 8-bit 4:2:0, six flat 128x128 patches (3 columns, 2 rows). The patches
# are R'G'B' values converted with the matrix and range the stream declares: a player that
# honours the colour description shows them back, one that assumes BT.709 limited range does not.
# Mid-range values: a wrong conversion is not hidden by clipping.
PATCH = 128
PATCHES = [(200, 50, 50), (50, 200, 50), (50, 50, 200), (40, 40, 40), (200, 200, 200), (220, 220, 40)]
# BT.2020 patches: a browser that manages colours converts them to sRGB, where the patches above
# fall out of gamut and are clipped. These ones stay inside.
SOFT_PATCHES = [(160, 100, 100), (120, 160, 120), (100, 100, 160), (40, 40, 40), (200, 200, 200), (180, 180, 100)]
# name: CICP code points of the primaries, the transfer and the matrix; full range
COLOURS = {
    "colour_bt601_limited": ((6, 6, 6), False),
    "colour_bt709_full": ((1, 1, 1), True),
    # 8-bit SDR in BT.2020: transfer 14 (BT.2020 10-bit) is the curve of BT.709
    "colour_bt2020_limited": ((9, 14, 9), False),
}
# CICP code point: avmenc name, ffmpeg name; for a matrix, Kr and Kb too
PRIMARIES = {1: ("bt709", "bt709"), 6: ("bt601", "smpte170m"), 9: ("bt2020", "bt2020")}
TRANSFER = {1: ("bt709", "bt709"), 6: ("bt601", "smpte170m"), 14: ("bt2020-10bit", "bt2020-10")}
MATRIX = {1: ("bt709", "bt709", 0.2126, 0.0722), 6: ("bt601", "smpte170m", 0.299, 0.114),
          9: ("bt2020ncl", "bt2020nc", 0.2627, 0.0593)}


def ycbcr(rgb, matrix, full):
    _, _, kr, kb = MATRIX[matrix]
    r, g, b = (v / 255 for v in rgb)
    y = kr * r + (1 - kr - kb) * g + kb * b
    pb, pr = (b - y) / (2 * (1 - kb)), (r - y) / (2 * (1 - kr))
    if full:
        return round(255 * y), round(128 + 255 * pb), round(128 + 255 * pr)
    return round(16 + 219 * y), round(128 + 224 * pb), round(128 + 224 * pr)


def write_patches_y4m(path, patches, matrix, full):
    w, h = 3 * PATCH, 2 * PATCH
    values = [ycbcr(rgb, matrix, full) for rgb in patches]
    planes = []
    for c, size in ((0, PATCH), (1, PATCH // 2), (2, PATCH // 2)):
        planes += [b"".join(bytes((v[c],)) * size for v in values[r:r + 3]) * size for r in (0, 3)]
    with open(path, "wb") as f:
        f.write(f"YUV4MPEG2 W{w} H{h} F30:1 Ip A1:1 C420{' XCOLORRANGE=FULL' if full else ''}\n".encode())
        for _ in range(FRAMES):
            f.write(b"FRAME\n" + b"".join(planes))
    return values

def plane(w, h, frame, seed, depth):
    """Gradient plus a moving block plus noise from a fixed LCG: deterministic bytes."""
    peak = (1 << depth) - 1
    state = (seed * 2654435761 + frame * 40503 + 1) & 0xFFFFFFFF
    bx, by = (frame * 5) % max(1, w - 16), (frame * 3) % max(1, h - 16)
    out = bytearray()
    for y in range(h):
        for x in range(w):
            state = (state * 1664525 + 1013904223) & 0xFFFFFFFF
            v = (x * peak // max(1, w - 1) + y * peak // max(1, h - 1)) // 2
            if bx <= x < bx + 16 and by <= y < by + 16:
                v = peak - v
            v = min(peak, max(0, v + ((state >> 24) & 15) - 8))
            out += struct.pack("<H", v) if depth > 8 else bytes((v,))
    return bytes(out)


def write_y4m(path, w, h, depth, chroma):
    tag = "C" + chroma + ("p10" if depth == 10 else "")
    cw, ch = (w, h) if chroma == "444" else ((w + 1) // 2, (h + 1) // 2)
    with open(path, "wb") as f:
        f.write(f"YUV4MPEG2 W{w} H{h} F30:1 Ip A1:1 {tag}\n".encode())
        for n in range(FRAMES):
            f.write(b"FRAME\n")
            f.write(plane(w, h, n, 1, depth))
            f.write(plane(cw, ch, n, 2, depth))
            f.write(plane(cw, ch, n, 3, depth))


def ivf_to_obu(path):
    data = open(path, "rb").read()
    pos, out = struct.unpack_from("<H", data, 6)[0], bytearray()
    while pos < len(data):
        size = struct.unpack_from("<I", data, pos)[0]
        out += data[pos + 12:pos + 12 + size]
        pos += 12 + size
    return bytes(out)


def content_interpretation_obu(path):
    """The content interpretation OBU (type 24) of the first IVF frame, with its size prefix.

    av2_mux moves the colour description to the colr box and drops this OBU, which av2-isobmff
    forbids in samples: the test of the decoder puts it back in front of the frame.
    """
    data = open(path, "rb").read()
    pos = struct.unpack_from("<H", data, 6)[0]
    end = pos + 12 + struct.unpack_from("<I", data, pos)[0]
    pos += 12
    while pos < end:
        size, shift, start = 0, 0, pos
        while True:  # leb128
            size |= (data[pos] & 0x7F) << shift
            shift += 7
            pos += 1
            if not data[pos - 1] & 0x80:
                break
        if (data[pos] >> 2) & 0x1F == 24:
            return data[start:pos + size].hex()
        pos += size
    sys.exit(f"{path}: no content interpretation OBU")


# Runs in av2-bench: $1 name, $2 bit depth, $3 extra avmenc options
CONTAINER = r"""
cc -O2 /r/bench/fnv_file.c -o /tmp/fnv_file
f=/r/work/fixtures/$1
/w/linux/avm-build/avmenc --codec=av2 --ivf --cpu-used=5 --passes=1 --end-usage=q --qp=160 \
  --input-bit-depth=$2 --bit-depth=$2 --threads=1 $3 -o $f.ivf $f.y4m > $f.log 2>&1
/w/linux/avm-build/avmdec --rawvideo -o $f.yuv $f.ivf >> $f.log 2>&1
printf '%s %s\n' "$(/tmp/fnv_file $f.yuv)" "$(stat -c %s $f.yuv)"
"""
# Runs in av2-bench: $1 name, $2 $3 $4 ffmpeg names of the primaries, the transfer and the matrix,
# $5 range (tv or pc), $6 pixel format of the check. The range is given for the input too: without
# it a full range source would be converted to limited range.
REFERENCE = r"""
f=/r/work/fixtures/$1
ffmpeg -hide_banner -loglevel error -y -color_range $5 -i $f.y4m -c:v libx264 -crf 10 -pix_fmt yuv420p \
  -color_primaries $2 -color_trc $3 -colorspace $4 -color_range $5 -bitexact \
  -movflags frag_keyframe+empty_moov+default_base_moof $f.h264.mp4
ffmpeg -hide_banner -loglevel error -y -i $f.h264.mp4 -frames:v 1 -f rawvideo -pix_fmt $6 $f.h264.yuv
"""
MUX = '/r/work/av2-tools/build/apps/av2_mux/av2_mux "$1.obu" -o "$1.mp4" --fps 30/1 --fragmented >/dev/null'


def docker(script, *args):
    return subprocess.run(
        ["docker", "run", "--rm", "-v", f"{ENC_WORK}:/w:ro", "-v", f"{ROOT}:/r", "av2-bench",
         "bash", "-euc", script, "bash", *args], check=True, capture_output=True, text=True).stdout


def main():
    os.makedirs(TMP, exist_ok=True)
    os.makedirs(OUT, exist_ok=True)
    avm = subprocess.run(["git", "-C", os.path.join(ENC_WORK, "avm"), "rev-parse", "HEAD"],
                         check=True, capture_output=True, text=True).stdout.strip()
    index = {}
    def build(name, w, h, depth, chroma, crop, opts, extra):
        base = os.path.join(TMP, name)
        left, right, top, bottom = crop or (0, 0, 0, 0)
        digest, size = docker(CONTAINER, name, str(depth), opts).split()
        dw, dh = w - left - right, h - top - bottom
        cw, ch = (dw, dh) if chroma == "444" else ((dw + 1) // 2, (dh + 1) // 2)
        want = FRAMES * (dw * dh + 2 * cw * ch) * (2 if depth > 8 else 1)
        if int(size) != want:
            sys.exit(f"{name}: avmdec wrote {size} bytes, {want} expected for {dw}x{dh}")
        open(base + ".obu", "wb").write(ivf_to_obu(base + ".ivf"))
        docker(MUX, f"/r/work/fixtures/{name}")
        shutil.copyfile(base + ".mp4", os.path.join(OUT, name + ".mp4"))
        index[name + ".mp4"] = {
            "codedWidth": w, "codedHeight": h, "width": dw, "height": dh, "bitDepth": depth,
            "chroma": chroma, "frames": FRAMES, "avmdec": digest, "avm": avm, **extra,
        }
        print(name, index[name + ".mp4"], os.path.getsize(base + ".mp4"), "bytes")

    for name, (w, h, depth, chroma, crop) in FIXTURES.items():
        write_y4m(os.path.join(TMP, name + ".y4m"), w, h, depth, chroma)
        opts = "--i444" if chroma == "444" else ""
        if crop:
            left, right, top, bottom = crop
            opts += (f" --enable-cropping-window=1 --crop-win-left-offset={left}"
                     f" --crop-win-right-offset={right} --crop-win-top-offset={top}"
                     f" --crop-win-bottom-offset={bottom}")
        build(name, w, h, depth, chroma, crop, opts, {})
    for name, ((primaries, transfer, matrix), full) in COLOURS.items():
        patches = SOFT_PATCHES if primaries == 9 else PATCHES
        values = write_patches_y4m(os.path.join(TMP, name + ".y4m"), patches, matrix, full)
        opts = (f"--color-primaries={PRIMARIES[primaries][0]} --transfer-characteristics={TRANSFER[transfer][0]}"
                f" --matrix-coefficients={MATRIX[matrix][0]}")
        build(name, 3 * PATCH, 2 * PATCH, 8, "420", None, opts, {
            "colour": {"primaries": primaries, "transfer": transfer, "matrix": matrix, "fullRange": full},
            "patches": {"size": PATCH, "columns": 3, "rgb": patches, "ycbcr": values},
        })
        index[name + ".mp4"]["contentInterpretationObu"] = content_interpretation_obu(
            os.path.join(TMP, name + ".ivf"))
        # H.264 reference, checked on the centre of each patch: x264 must have kept the samples
        docker(REFERENCE, name, PRIMARIES[primaries][1], TRANSFER[transfer][1], MATRIX[matrix][1],
               "pc" if full else "tv", "yuvj420p" if full else "yuv420p")
        yuv = open(os.path.join(TMP, name + ".h264.yuv"), "rb").read()
        w, h = 3 * PATCH, 2 * PATCH
        for i, want in enumerate(values):
            x, y = (i % 3) * PATCH + PATCH // 2, (i // 3) * PATCH + PATCH // 2
            c = w * h + (y // 2) * (w // 2) + x // 2
            got = [yuv[y * w + x], yuv[c], yuv[c + (w // 2) * (h // 2)]]
            if any(abs(a - b) > 1 for a, b in zip(got, want)):
                sys.exit(f"{name}: x264 reference patch {i} is {got}, {want} expected")
        shutil.copyfile(os.path.join(TMP, name + ".h264.mp4"), os.path.join(OUT, name + ".h264.mp4"))
        index[name + ".mp4"]["reference"] = name + ".h264.mp4"
    with open(os.path.join(OUT, "fixtures.json"), "w") as f:
        json.dump(index, f, indent=2)
        f.write("\n")


if __name__ == "__main__":
    main()
