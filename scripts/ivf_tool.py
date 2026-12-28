#!/usr/bin/env python3
"""Counts the frames of an AV2 IVF and concatenates IVF files encoded in chunks.

An AVM IVF packet carries up to 4 temporal units: frames are counted by "temporal delimiter" (TD)
OBUs, not by packets. AV2 OBU header (dav2d, src/obu.c): leb128 size (header included), then
1 byte: extension (1 bit), type (5), tlayer (2), and 1 extension byte if there is one.

  ivf_tool.py count FILE              number of frames (TD)
  ivf_tool.py concat OUTPUT INPUT...  concatenates, in the given order

Concatenation refuses a chunk that does not open with TD, sequence header and closed key frame
(CLOSED_LOOP_KF), or whose sequence header differs from that of the first one. It shifts the
timestamps of each chunk by the number of frames before it and writes the number of frames in the
IVF header, like AVM (SVT-AV2 puts the number of packets there; the native benchmark harness, not
published, compares this number with the decoded frames). The timestamps are only used by avmdec
and dav2d: av2_mux recomputes them.
"""
import struct
import sys

OBU_SEQ_HDR, OBU_TD, OBU_CLOSED_LOOP_KF = 1, 2, 4


def leb128(buf, pos):
    value = 0
    for i in range(8):
        if pos + i >= len(buf):
            raise ValueError("truncated leb128")
        byte = buf[pos + i]
        value |= (byte & 0x7F) << (7 * i)
        if not byte & 0x80:
            return value, pos + i + 1
    raise ValueError("leb128 too long")


def obus(payload):
    """(type, bytes of the whole OBU) for each OBU of the packet."""
    out, pos = [], 0
    while pos < len(payload):
        size, start = leb128(payload, pos)
        end = start + size
        if size == 0 or end > len(payload):
            raise ValueError(f"OBU overruns the packet (byte {pos})")
        out.append(((payload[start] >> 2) & 0x1F, payload[pos:end]))
        pos = end
    return out


def read_ivf(path):
    with open(path, "rb") as f:
        data = f.read()
    if data[:4] != b"DKIF" or len(data) < 32:
        raise ValueError(f"{path}: not an IVF")
    header_len = struct.unpack_from("<H", data, 6)[0]
    packets, pos = [], header_len
    while pos < len(data):
        if pos + 12 > len(data):
            raise ValueError(f"{path}: truncated packet header")
        size, pts = struct.unpack_from("<IQ", data, pos)
        if pos + 12 + size > len(data):
            raise ValueError(f"{path}: truncated packet")
        packets.append((pts, data[pos + 12:pos + 12 + size]))
        pos += 12 + size
    return data[:header_len], packets


def count(path):
    _, packets = read_ivf(path)
    return sum(t == OBU_TD for _, p in packets for t, _ in obus(p))


def concat(out_path, paths):
    header, result, offset, seq = None, [], 0, None
    for path in paths:
        h, packets = read_ivf(path)
        if not packets:
            raise ValueError(f"{path}: empty")
        first = [t for t, _ in obus(packets[0][1])]
        if first[:1] != [OBU_TD] or OBU_SEQ_HDR not in first or OBU_CLOSED_LOOP_KF not in first:
            raise ValueError(f"{path}: does not open with TD, sequence header and closed key frame ({first})")
        seqs = {o for _, p in packets for t, o in obus(p) if t == OBU_SEQ_HDR}
        if seq is None:
            header, seq = h, seqs
        if len(seqs) != 1 or seqs != seq:
            raise ValueError(f"{path}: sequence header differs from that of {paths[0]}")
        result += [(pts + offset, p) for pts, p in packets]
        offset += sum(t == OBU_TD for _, p in packets for t, _ in obus(p))
    header = bytearray(header)
    struct.pack_into("<I", header, 24, offset)
    with open(out_path, "wb") as f:
        f.write(header)
        for pts, p in result:
            f.write(struct.pack("<IQ", len(p), pts) + p)
    return offset


def main(argv):
    if len(argv) >= 2 and argv[0] == "count":
        print(count(argv[1]))
    elif len(argv) >= 3 and argv[0] == "concat":
        print(concat(argv[1], argv[2:]))
    else:
        print(__doc__, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except ValueError as e:
        print(f"ivf_tool: {e}", file=sys.stderr)
        sys.exit(1)
