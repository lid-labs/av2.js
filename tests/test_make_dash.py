"""Tests of scripts/make_dash.py: codecs string (hand-built OBUs and 4 kf16 streams),
byte-for-byte round trip, manifest.

python3 -I -m unittest discover -s tests -p 'test_*.py'
"""
import glob
import os
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import make_dash  # noqa: E402

NS = {"d": "urn:mpeg:dash:schema:mpd:2011"}


def av2c(*obus):
    """av2C payload: VERSION 0, then the OBUs (leb128 size on one byte)."""
    out = bytearray([0, len(obus) - 1])
    for obu in obus:
        out += bytes([len(obu)]) + obu
    return bytes(out)


def seq_header(bits):
    """Sequence header OBU (type 1, no extension) whose payload starts with `bits`."""
    bits += "1" + "0" * (-(len(bits) + 1) % 8)   # stop bit, padding
    payload = int(bits, 2).to_bytes(len(bits) // 8, "big")
    return bytes([1 << 2]) + payload


class Codecs(unittest.TestCase):
    def test_niveau_sous_4_sans_tier(self):
        # id 0 ("1"), profile 0, single picture 0, level 3: no tier bit
        self.assertEqual(make_dash.codecs_from_av2c(av2c(seq_header("1" + "00000" + "0" + "00011"))), "av02.0003M")

    def test_niveau_4_tier_haut(self):
        self.assertEqual(make_dash.codecs_from_av2c(av2c(seq_header("1" + "00000" + "0" + "00100" + "1"))), "av02.0004H")

    def test_image_unique_sans_tier(self):
        # The bit after the level is not the tier when single_picture_header_flag is 1
        self.assertEqual(make_dash.codecs_from_av2c(av2c(seq_header("1" + "00000" + "1" + "01010" + "1"))), "av02.000AM")

    def test_base32_et_identifiant_uvlc(self):
        # id 3 ("00100"), profile 31, level 31, tier 1
        self.assertEqual(make_dash.codecs_from_av2c(av2c(seq_header("00100" + "11111" + "0" + "11111" + "1"))), "av02.00VVH")

    def test_autre_obu_ignoree_et_extension(self):
        other = bytes([2 << 2, 0])                         # type 2 OBU, no extension
        with_ext = bytes([0x80 | (1 << 2), 0x1F]) + seq_header("1" + "00001" + "0" + "00110" + "0")[1:]
        self.assertEqual(make_dash.codecs_from_av2c(av2c(other, with_ext)), "av02.0016M")

    def test_refus(self):
        with self.assertRaises(ValueError):
            make_dash.codecs_from_av2c(av2c(bytes([2 << 2, 0])))          # no header
        h = seq_header("1" + "00000" + "0" + "00011")
        with self.assertRaises(ValueError):
            make_dash.codecs_from_av2c(av2c(h, h))                         # two headers
        with self.assertRaises(ValueError):
            make_dash.codecs_from_av2c(bytes([0x10, 0]) + av2c(h)[2:])     # VERSION 1


# Values read by hand from the av2C independently of the script, before it was written (22 December 2026)
EXPECTED = {
    "controlledburn_720p_q160_kf16.mp4": ("av02.0003M", 2.0),
    "crowdrun_1080p_q160_kf16.mp4": ("av02.0005M", 1.2),
    "johnny_720p_q160_kf16.mp4": ("av02.0004M", 1.0),
    "pedestrian_1080p_q160_kf16.mp4": ("av02.0004M", 2.4),
}


class Streams(unittest.TestCase):
    def test_nom_refuse(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "a--b.mp4")
            open(path, "wb").write(open(glob.glob(os.path.join(ROOT, "work", "mp4", "*_kf16.mp4"))[0], "rb").read())
            with self.assertRaisesRegex(ValueError, "stream name"):
                make_dash.make_dash(path, d)

    def test_flux_kf16(self):
        files = sorted(glob.glob(os.path.join(ROOT, "work", "mp4", "*_kf16.mp4")))
        self.assertEqual([os.path.basename(f) for f in files], sorted(EXPECTED), "kf16 streams missing from work/mp4")
        with tempfile.TemporaryDirectory() as out:
            for path in files:
                with self.subTest(os.path.basename(path)):
                    info = make_dash.make_dash(path, out)
                    codecs, seconds = EXPECTED[info["file"]]
                    self.assertEqual((info["codecs"], info["seconds"], info["segments"], info["frames"]),
                                     (codecs, seconds, 4, 60))
                    d = os.path.join(out, os.path.basename(path)[:-4])
                    # Round trip: init + segments = original MP4, byte for byte
                    parts = ["init.mp4"] + [f"seg-{n}.m4s" for n in range(1, 5)]
                    joined = b"".join(open(os.path.join(d, p), "rb").read() for p in parts)
                    self.assertEqual(joined, open(path, "rb").read())
                    # Manifest: codecs, contiguous timeline, total duration
                    mpd = ET.parse(os.path.join(d, "manifest.mpd")).getroot()
                    rep = mpd.find(".//d:Representation", NS)
                    self.assertEqual(rep.get("codecs"), codecs)
                    tmpl = rep.find("d:SegmentTemplate", NS)
                    ts = int(tmpl.get("timescale"))
                    s = tmpl.findall("d:SegmentTimeline/d:S", NS)
                    self.assertEqual(s[0].get("t"), "0")
                    self.assertAlmostEqual(sum(int(x.get("d")) for x in s) / ts, seconds)
                    self.assertEqual(mpd.get("mediaPresentationDuration"), f"PT{seconds:.3f}S")

    def test_echelle_alignee(self):
        """Two copies of one MP4: one AdaptationSet, a shared template, segments per representation."""
        src = os.path.join(ROOT, "work", "mp4", "johnny_720p_q160_kf16.mp4")
        if not os.path.exists(src):
            self.skipTest("work/mp4 absent")
        with tempfile.TemporaryDirectory() as d:
            paths = []
            for name in ("bas.mp4", "haut.mp4"):
                paths.append(os.path.join(d, name))
                with open(src, "rb") as a, open(paths[-1], "wb") as b:
                    b.write(a.read())
            info = make_dash.make_ladder("echelle", paths, os.path.join(d, "out"))
            self.assertEqual([r["id"] for r in info["representations"]], ["bas", "haut"])
            out = os.path.join(d, "out", "echelle")
            for rid in ("bas", "haut"):
                parts = ["init.mp4"] + [f"seg-{n}.m4s" for n in range(1, 5)]
                joined = b""
                for p in parts:
                    with open(os.path.join(out, rid, p), "rb") as f:
                        joined += f.read()
                with open(src, "rb") as f:
                    self.assertEqual(joined, f.read())
            mpd = ET.parse(os.path.join(out, "manifest.mpd")).getroot()
            sets = mpd.findall(".//d:AdaptationSet", NS)
            self.assertEqual(len(sets), 1)
            tmpl = sets[0].find("d:SegmentTemplate", NS)
            self.assertEqual(tmpl.get("media"), "$RepresentationID$/seg-$Number$.m4s")
            self.assertEqual(len(tmpl.findall("d:SegmentTimeline/d:S", NS)), 4)
            self.assertEqual([r.get("id") for r in sets[0].findall("d:Representation", NS)], ["bas", "haut"])

    def test_echelle_non_alignee_refusee(self):
        a = os.path.join(ROOT, "work", "mp4", "johnny_720p_q160_kf16.mp4")
        b = os.path.join(ROOT, "work", "mp4", "pedestrian_1080p_q160_kf16.mp4")
        if not (os.path.exists(a) and os.path.exists(b)):
            self.skipTest("work/mp4 absent")
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(ValueError, "not aligned"):
                make_dash.make_ladder("echelle", [a, b], d)


if __name__ == "__main__":
    unittest.main()
