"""Tests of scripts/ivf_tool.py: counting by OBU, assembling chunks (hand-built IVFs, and a
real kf16 stream cut at its key frames if present in work/streams).

python3 -I -m unittest discover -s tests -p 'test_*.py'
"""
import os
import struct
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import ivf_tool  # noqa: E402

TD, SEQ, KF, OLK, TG = 2, 1, 4, 5, 7


def obu(kind, payload=b"\x00"):
    body = bytes([kind << 2]) + payload
    return bytes([len(body)]) + body


def ivf(path, packets):
    """packets: list of (pts, bytes)."""
    head = bytearray(b"DKIF" + struct.pack("<HH4sHHIIII", 0, 32, b"AV02", 64, 48, 24, 1, 0, 0))
    with open(path, "wb") as f:
        f.write(head)
        for pts, p in packets:
            f.write(struct.pack("<IQ", len(p), pts) + p)


def chunk(seq=b"\x11", frames=3):
    """Chunk: 1st packet TD+SEQ+KF, then a packet of 2 temporal units, etc."""
    packets = [(0, obu(TD) + obu(SEQ, seq) + obu(KF))]
    for i in range(1, frames):
        packets.append((i, obu(TD) + obu(TG)))
    return packets


class IvfToolTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)

    def path(self, name):
        return os.path.join(self.dir.name, name)

    def test_count_par_td_et_non_par_paquet(self):
        # A packet of 3 temporal units, as AVM produces them
        ivf(self.path("a.ivf"), [(0, obu(TD) + obu(SEQ) + obu(KF)), (1, obu(TD) + obu(TG) + obu(TD) + obu(TG) + obu(TD) + obu(TG))])
        self.assertEqual(ivf_tool.count(self.path("a.ivf")), 4)

    def test_concat_decale_horodatages_et_ecrit_le_nombre_d_images(self):
        ivf(self.path("a.ivf"), chunk(frames=3))
        # Chunk with a packet carrying 2 temporal units: 3 frames in 2 packets
        ivf(self.path("b.ivf"), [(0, obu(TD) + obu(SEQ, b"\x11") + obu(KF)), (1, obu(TD) + obu(TG) + obu(TD) + obu(TG))])
        n = ivf_tool.concat(self.path("o.ivf"), [self.path("a.ivf"), self.path("b.ivf")])
        self.assertEqual(n, 6)
        header, packets = ivf_tool.read_ivf(self.path("o.ivf"))
        self.assertEqual([p for p, _ in packets], [0, 1, 2, 3, 4])
        self.assertEqual(struct.unpack_from("<I", header, 24)[0], 6)
        self.assertEqual(ivf_tool.count(self.path("o.ivf")), 6)

    def test_concat_refuse_tranche_sans_image_cle_fermee(self):
        ivf(self.path("a.ivf"), chunk())
        ivf(self.path("b.ivf"), [(0, obu(TD) + obu(SEQ) + obu(OLK))])
        with self.assertRaisesRegex(ValueError, "image clé fermée"):
            ivf_tool.concat(self.path("o.ivf"), [self.path("a.ivf"), self.path("b.ivf")])

    def test_concat_refuse_en_tete_de_sequence_different(self):
        ivf(self.path("a.ivf"), chunk(seq=b"\x11"))
        ivf(self.path("b.ivf"), chunk(seq=b"\x12"))
        with self.assertRaisesRegex(ValueError, "en-tête de séquence différent"):
            ivf_tool.concat(self.path("o.ivf"), [self.path("a.ivf"), self.path("b.ivf")])

    def test_paquet_tronque_refuse(self):
        ivf(self.path("a.ivf"), chunk())
        with open(self.path("a.ivf"), "rb") as f:
            data = f.read()
        with open(self.path("t.ivf"), "wb") as f:
            f.write(data[:-1])
        with self.assertRaisesRegex(ValueError, "tronqué"):
            ivf_tool.count(self.path("t.ivf"))

    def test_vrai_flux_coupe_aux_images_cles_puis_reassemble(self):
        src = os.path.join(ROOT, "work/streams/pedestrian_1080p_q160_kf16.ivf")
        if not os.path.exists(src):
            self.skipTest("work/streams absent")
        header, packets = ivf_tool.read_ivf(src)
        cuts = [i for i, (_, p) in enumerate(packets) if ivf_tool.OBU_CLOSED_LOOP_KF in [t for t, _ in ivf_tool.obus(p)]]
        self.assertGreater(len(cuts), 1)
        parts, offset = [], 0
        for k, a in enumerate(cuts):
            b = cuts[k + 1] if k + 1 < len(cuts) else len(packets)
            name = self.path(f"c{k}.ivf")
            # Timestamps reset to zero in each chunk, like chunked encoding
            base = packets[a][0]
            ivf(name, [(pts - base, p) for pts, p in packets[a:b]])
            parts.append(name)
        n = ivf_tool.concat(self.path("o.ivf"), parts)
        self.assertEqual(n, ivf_tool.count(src))
        _, back = ivf_tool.read_ivf(self.path("o.ivf"))
        self.assertEqual([p for _, p in back], [p for _, p in packets])
        self.assertEqual([t for t, _ in back], [t for t, _ in packets])


if __name__ == "__main__":
    unittest.main()
