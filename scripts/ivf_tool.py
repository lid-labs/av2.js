#!/usr/bin/env python3
"""Compte les images d'un IVF AV2 et assemble des IVF encodés par tranches (scripts/encode_tos.sh).

Un paquet IVF d'AVM porte jusqu'à 4 unités temporelles : on compte les images par OBU « temporal
delimiter » (TD), pas par paquet. En-tête d'OBU AV2 (dav2d, src/obu.c) : taille leb128 (en-tête
compris), puis 1 octet : extension (1 bit), type (5), tlayer (2), et 1 octet d'extension s'il y en
a une.

  ivf_tool.py count FICHIER            nombre d'images (TD)
  ivf_tool.py concat SORTIE ENTRÉE...  assemble, dans l'ordre donné

L'assemblage refuse une tranche qui ne s'ouvre pas sur TD, en-tête de séquence et image clé fermée
(CLOSED_LOOP_KF), ou dont l'en-tête de séquence diffère de celui de la première. Il décale les
horodatages de chaque tranche du nombre d'images qui la précèdent et écrit dans l'en-tête IVF le
nombre d'images, comme AVM (SVT-AV2 y met le nombre de paquets ; bench/dav2d_bench.c compare ce
nombre aux images décodées). Les horodatages ne servent qu'à avmdec et dav2d : av2_mux les recalcule.
"""
import struct
import sys

OBU_SEQ_HDR, OBU_TD, OBU_CLOSED_LOOP_KF = 1, 2, 4


def leb128(buf, pos):
    value = 0
    for i in range(8):
        if pos + i >= len(buf):
            raise ValueError("leb128 tronqué")
        byte = buf[pos + i]
        value |= (byte & 0x7F) << (7 * i)
        if not byte & 0x80:
            return value, pos + i + 1
    raise ValueError("leb128 trop long")


def obus(payload):
    """(type, octets de l'OBU entière) pour chaque OBU du paquet."""
    out, pos = [], 0
    while pos < len(payload):
        size, start = leb128(payload, pos)
        end = start + size
        if size == 0 or end > len(payload):
            raise ValueError(f"OBU hors du paquet (octet {pos})")
        out.append(((payload[start] >> 2) & 0x1F, payload[pos:end]))
        pos = end
    return out


def read_ivf(path):
    with open(path, "rb") as f:
        data = f.read()
    if data[:4] != b"DKIF" or len(data) < 32:
        raise ValueError(f"{path} : pas un IVF")
    header_len = struct.unpack_from("<H", data, 6)[0]
    packets, pos = [], header_len
    while pos < len(data):
        if pos + 12 > len(data):
            raise ValueError(f"{path} : en-tête de paquet tronqué")
        size, pts = struct.unpack_from("<IQ", data, pos)
        if pos + 12 + size > len(data):
            raise ValueError(f"{path} : paquet tronqué")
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
            raise ValueError(f"{path} : vide")
        first = [t for t, _ in obus(packets[0][1])]
        if first[:1] != [OBU_TD] or OBU_SEQ_HDR not in first or OBU_CLOSED_LOOP_KF not in first:
            raise ValueError(f"{path} : ne s'ouvre pas sur TD, en-tête de séquence et image clé fermée ({first})")
        seqs = {o for _, p in packets for t, o in obus(p) if t == OBU_SEQ_HDR}
        if seq is None:
            header, seq = h, seqs
        if len(seqs) != 1 or seqs != seq:
            raise ValueError(f"{path} : en-tête de séquence différent de celui de {paths[0]}")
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
        print(f"ivf_tool : {e}", file=sys.stderr)
        sys.exit(1)
