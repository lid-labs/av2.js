#!/usr/bin/env python3
"""Round trip IVF -> OBU -> fragmented MP4 (av2_mux) -> OBU (av2_demux), for each stream.

Checks that the OBU bytes come back identical and reports the structure of the MP4 (brands,
sample entry, number of fragments). The tools run in the av2-bench image
(scripts/build_av2_tools.sh). Usage: python3 scripts/mp4_roundtrip.py <stream.ivf>...
Writes work/mp4/<name>.obu and work/mp4/<name>.mp4 (or under MP4_OUT, a folder of work/); exits
with 1 at the first mismatch.
"""
import json
import os
import struct
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SUB = os.environ.get("MP4_OUT", "mp4")   # relative to work/, mounted as /w in the container
OUT = os.path.join(ROOT, "work", SUB)
BIN = "/w/av2-tools/build/apps"


def ivf_to_obu(path):
    """Concatenates the payloads of the IVF frames (OBUs in the format of section 5)."""
    data = open(path, "rb").read()
    if data[:4] != b"DKIF":
        raise ValueError(f"{path}: not an IVF file")
    pos, frames, out = struct.unpack_from("<H", data, 6)[0], 0, bytearray()
    while pos < len(data):
        size = struct.unpack_from("<I", data, pos)[0]
        out += data[pos + 12:pos + 12 + size]
        pos += 12 + size
        frames += 1
    rate, scale = struct.unpack_from("<II", data, 16)
    return bytes(out), frames, rate, scale


def boxes(data, start=0, end=None):
    """ISOBMFF boxes of one level: list of (type, start of content, end)."""
    end = len(data) if end is None else end
    pos, res = start, []
    while pos + 8 <= end:
        size, kind = struct.unpack_from(">I4s", data, pos)
        hdr = 8
        if size == 1:
            size, hdr = struct.unpack_from(">Q", data, pos + 8)[0], 16
        elif size == 0:
            size = end - pos
        res.append((kind.decode("latin-1"), pos + hdr, pos + size))
        pos += size
    return res


def find(data, path, start=0, end=None):
    """First box at the given path (types separated by /)."""
    for kind, s, e in boxes(data, start, end):
        if kind == path[0]:
            return (s, e) if len(path) == 1 else find(data, path[1:], s, e)
    return None


def main():
    os.makedirs(OUT, exist_ok=True)
    for ivf in sys.argv[1:]:
        name = os.path.splitext(os.path.basename(ivf))[0]
        obu, frames, rate, scale = ivf_to_obu(ivf)
        obu_path, mp4_path = os.path.join(OUT, name + ".obu"), os.path.join(OUT, name + ".mp4")
        open(obu_path, "wb").write(obu)
        # Path and frame rate as positional arguments: bash reads nothing from the file name
        subprocess.run(
            ["docker", "run", "--rm", "-v", f"{ROOT}/work:/w", "av2-bench", "bash", "-euc",
             f'{BIN}/av2_mux/av2_mux "$1.obu" -o "$1.mp4" --fps "$2" --fragmented >/dev/null'
             f' && {BIN}/av2_demux/av2_demux "$1.mp4" -o "$1.demux.obu" >/dev/null',
             "bash", f"/w/{SUB}/{name}", f"{rate}/{scale}"], check=True)
        back = open(os.path.join(OUT, name + ".demux.obu"), "rb").read()
        mp4 = open(mp4_path, "rb").read()
        top = [k for k, _, _ in boxes(mp4)]
        ftyp = find(mp4, ["ftyp"])
        brands = [mp4[i:i + 4].decode("latin-1") for i in range(ftyp[0] + 8, ftyp[1], 4)]
        stsd = find(mp4, ["moov", "trak", "mdia", "minf", "stbl", "stsd"])
        entry = mp4[stsd[0] + 12:stsd[0] + 16].decode("latin-1")
        res = {"file": name, "frames": frames, "obu_bytes": len(obu), "mp4_bytes": len(mp4),
               "major_brand": mp4[ftyp[0]:ftyp[0] + 4].decode("latin-1"), "brands": brands,
               "sample_entry": entry, "moof": top.count("moof"), "identical": back == obu}
        print(json.dumps(res, ensure_ascii=False))
        if back != obu:
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
