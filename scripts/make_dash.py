#!/usr/bin/env python3
"""Découpe un MP4 fragmenté AV2 (sortie d'av2_mux) en flux DASH : init.mp4, seg-<n>.m4s (une
paire moof + mdat par segment) et manifest.mpd (SegmentTemplate + SegmentTimeline, durées lues
dans les fragments).

Usage : python3 -I scripts/make_dash.py <entrée.mp4>... [--out work/dash]
        → <out>/<nom sans .mp4>/{init.mp4,seg-1.m4s,…,manifest.mpd}, une représentation chacun
        python3 -I scripts/make_dash.py --ladder <nom> <entrée.mp4>... [--out work/dash]
        → <out>/<nom>/{<rep>/init.mp4,<rep>/seg-<n>.m4s,manifest.mpd} : un AdaptationSet, une
          représentation par entrée (<rep> = nom de l'entrée), segments alignés exigés (mêmes
          tfdt et durées, même timescale) pour que l'ABR puisse changer à chaque segment

La chaîne `codecs` suit le brouillon av2-isobmff (« Codecs Parameter String », commit
5e2d7a346571) : av02.<VERSION><unused><max_profile_idc><max_level_idx><max_tier>. Les max_*
sont tirés de l'unique en-tête de séquence de l'av2C (docs/decisions.md).
"""
import os
import re
import struct
import sys
from xml.sax.saxutils import quoteattr

OBU_SEQUENCE_HEADER = 1
B32 = "0123456789ABCDEFGHIJKLMNOPQRSTUV"


def boxes(buf, start, end):
    """(type, début, fin, début du contenu) des boîtes entre start et end."""
    out = []
    pos = start
    while pos + 8 <= end:
        size, kind = struct.unpack(">I4s", buf[pos:pos + 8])
        head = 8
        if size == 1:
            size = struct.unpack(">Q", buf[pos + 8:pos + 16])[0]
            head = 16
        elif size == 0:
            size = end - pos
        if size < head or pos + size > end:
            raise ValueError(f"boîte {kind!r} tronquée à l'octet {pos}")
        out.append((kind.decode("latin-1"), pos, pos + size, pos + head))
        pos += size
    if pos != end:
        raise ValueError(f"octets en trop à l'octet {pos}")
    return out


def child(buf, box, kind, skip=0):
    """Première boîte `kind` dans `box`, après `skip` octets de contenu (version et drapeaux…)."""
    for c in boxes(buf, box[3] + skip, box[2]):
        if c[0] == kind:
            return c
    raise ValueError(f"{kind} absente de {box[0]}")


class Bits:
    def __init__(self, data):
        self.data = data
        self.pos = 0

    def bit(self):
        if self.pos >= len(self.data) * 8:
            raise ValueError("en-tête de séquence tronqué")
        b = (self.data[self.pos >> 3] >> (7 - (self.pos & 7))) & 1
        self.pos += 1
        return b

    def bits(self, n):
        v = 0
        for _ in range(n):
            v = (v << 1) | self.bit()
        return v

    def uvlc(self):
        # Même lecture que dav2d_get_vlc (src/dav2d/src/getbits.c)
        zeros = 0
        while not self.bit():
            zeros += 1
            if zeros == 32:
                raise ValueError("uvlc trop long")
        return (1 << zeros) - 1 + self.bits(zeros)


def leb128(buf, pos):
    value = 0
    for i in range(8):
        b = buf[pos + i]
        value |= (b & 0x7F) << (7 * i)
        if not b & 0x80:
            return value, pos + i + 1
    raise ValueError("leb128 trop long")


def codecs_from_av2c(av2c):
    """Chaîne codecs depuis la charge utile de la boîte av2C (sans son en-tête de boîte)."""
    if len(av2c) < 2 or av2c[0] >> 4 != 0:
        raise ValueError("av2C absente ou de VERSION non nulle")
    count = av2c[1] + 1
    pos = 2
    seq = []
    for _ in range(count):
        size, pos = leb128(av2c, pos)
        obu = av2c[pos:pos + size]
        if len(obu) != size or size == 0:
            raise ValueError("OBU de configuration tronquée")
        pos += size
        header = 2 if obu[0] & 0x80 else 1
        if (obu[0] >> 2) & 0x1F == OBU_SEQUENCE_HEADER:
            seq.append(obu[header:])
    # Plusieurs en-têtes (multistream) : le « max » du brouillon n'est pas un maximum
    # numérique (exemple max-ptl-example) ; non pris en charge
    if len(seq) != 1:
        raise ValueError(f"{len(seq)} en-têtes de séquence dans l'av2C, un seul pris en charge")
    # Ordre des champs : dav2d src/obu.c parse_seq_hdr, AVM av2_write_sequence_header_obu
    b = Bits(seq[0])
    b.uvlc()                       # seq_header_id
    profile = b.bits(5)            # seq_profile_idc
    single_picture = b.bit()       # single_picture_header_flag
    level = b.bits(5)              # seq_level_idx
    tier = b.bit() if level >= 4 and not single_picture else 0   # 4 = niveau 4.0
    return f"av02.00{B32[profile]}{B32[level]}{'H' if tier else 'M'}"


def track_info(buf, moov):
    """(timescale, largeur, hauteur, av2C, durée par défaut du trex) de l'unique piste."""
    traks = [b for b in boxes(buf, moov[3], moov[2]) if b[0] == "trak"]
    if len(traks) != 1:
        raise ValueError(f"{len(traks)} pistes, une seule prise en charge")
    mdia = child(buf, traks[0], "mdia")
    mdhd = child(buf, mdia, "mdhd")
    version = buf[mdhd[3]]
    timescale = struct.unpack(">I", buf[mdhd[3] + (20 if version else 12):][:4])[0]
    stbl = child(buf, child(buf, mdia, "minf"), "stbl")
    stsd = child(buf, stbl, "stsd")
    entries = boxes(buf, stsd[3] + 8, stsd[2])
    if len(entries) != 1 or entries[0][0] != "av02":
        raise ValueError("entrée d'échantillon av02 attendue, seule")
    entry = entries[0]
    width, height = struct.unpack(">HH", buf[entry[3] + 24:entry[3] + 28])
    av2c = child(buf, entry, "av2C", skip=78)
    trex_duration = 0
    mvex = [b for b in boxes(buf, moov[3], moov[2]) if b[0] == "mvex"]
    if mvex:
        trex = child(buf, mvex[0], "trex")
        trex_duration = struct.unpack(">I", buf[trex[3] + 12:trex[3] + 16])[0]
    return timescale, width, height, bytes(buf[av2c[3]:av2c[2]]), trex_duration


def fragment_times(buf, moof, trex_duration):
    """(tfdt, durée totale, nombre d'échantillons) du fragment."""
    traf = child(buf, moof, "traf")
    tfhd = child(buf, traf, "tfhd")
    flags = struct.unpack(">I", buf[tfhd[3]:tfhd[3] + 4])[0] & 0xFFFFFF
    p = tfhd[3] + 8                # version/drapeaux, track_ID
    if flags & 0x01:
        p += 8                     # base_data_offset
    if flags & 0x02:
        p += 4                     # sample_description_index
    default = struct.unpack(">I", buf[p:p + 4])[0] if flags & 0x08 else trex_duration
    tfdt = child(buf, traf, "tfdt")
    version = buf[tfdt[3]]
    base = struct.unpack(">Q" if version else ">I", buf[tfdt[3] + 4:tfdt[3] + (12 if version else 8)])[0]
    trun = child(buf, traf, "trun")
    tflags = struct.unpack(">I", buf[trun[3]:trun[3] + 4])[0] & 0xFFFFFF
    count = struct.unpack(">I", buf[trun[3] + 4:trun[3] + 8])[0]
    p = trun[3] + 8 + (4 if tflags & 0x01 else 0) + (4 if tflags & 0x04 else 0)
    per = sum(4 for f in (0x100, 0x200, 0x400, 0x800) if tflags & f)
    # Un trun forgé annoncerait jusqu'à 2^32 échantillons : la boîte doit pouvoir les contenir
    if count * per > trun[2] - p or count == 0:
        raise ValueError(f"trun incohérent ({count} échantillons)")
    total = 0
    for _ in range(count):
        if tflags & 0x100:
            total += struct.unpack(">I", buf[p:p + 4])[0]
        else:
            if not default:
                raise ValueError("durée d'échantillon absente (ni trun, ni tfhd, ni trex)")
            total += default
        p += per
    return base, total, count


def safe_name(name):
    # Le nom va dans le chemin de sortie et dans le manifeste XML : caractères sûrs seulement
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name) or "--" in name:
        raise ValueError(f"nom de flux refusé : {name!r} (lettres, chiffres, . _ -)")
    return name


def split(path, out):
    """Écrit init.mp4 et seg-<n>.m4s dans out ; rend ce qu'il faut au manifeste."""
    buf = open(path, "rb").read()
    top = boxes(buf, 0, len(buf))
    kinds = [b[0] for b in top]
    first = kinds.index("moof")
    if kinds[:first] != ["ftyp", "moov"] and kinds[:first] != ["ftyp", "free", "moov"]:
        raise ValueError(f"début inattendu : {kinds[:first]}")
    moov = top[kinds.index("moov")]
    timescale, width, height, av2c, trex_duration = track_info(buf, moov)
    rest = top[first:]
    if len(rest) % 2 or any(a[0] != "moof" or b[0] != "mdat" for a, b in zip(rest[::2], rest[1::2])):
        raise ValueError("paires moof + mdat attendues après le moov")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "init.mp4"), "wb") as f:
        f.write(buf[:top[first][1]])   # tout ce qui précède le premier moof
    timeline = []
    peak = 0
    frames = 0
    for n, (moof, mdat) in enumerate(zip(rest[::2], rest[1::2]), start=1):
        base, duration, count = fragment_times(buf, moof, trex_duration)
        if timeline and base != timeline[-1][0] + timeline[-1][1]:
            raise ValueError(f"segment {n} non contigu ({base} après {timeline[-1]})")
        timeline.append((base, duration))
        frames += count
        size = mdat[2] - moof[1]
        peak = max(peak, size * 8 * timescale // duration)
        with open(os.path.join(out, f"seg-{n}.m4s"), "wb") as f:
            f.write(buf[moof[1]:mdat[2]])
    total = timeline[-1][0] + timeline[-1][1] - timeline[0][0]
    fps = f"{frames * timescale // total}" if frames * timescale % total == 0 else f"{frames * timescale}/{total}"
    return {"timescale": timescale, "width": width, "height": height, "codecs": codecs_from_av2c(av2c),
            "timeline": timeline, "peak": peak, "frames": frames, "fps": fps, "seconds": total / timescale}


def representation(rid, r, indent):
    pad = " " * indent
    return (f'{pad}<Representation id={quoteattr(rid)} codecs="{r["codecs"]}" bandwidth="{r["peak"]}"\n'
            f'{pad}                width="{r["width"]}" height="{r["height"]}" frameRate="{r["fps"]}"')


def template(timescale, timeline, init, media, indent):
    pad = " " * indent
    s = "\n".join(
        f'{pad}  <S t="{t}" d="{d}"/>' if i == 0 else f'{pad}  <S d="{d}"/>'
        for i, (t, d) in enumerate(timeline))
    return f"""{pad}<SegmentTemplate timescale="{timescale}" initialization="{init}"
{pad}                 media="{media}" startNumber="1">
{pad}  <SegmentTimeline>
{s}
{pad}  </SegmentTimeline>
{pad}</SegmentTemplate>"""


def mpd(source, seconds, body):
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!-- Produit par scripts/make_dash.py depuis {source.replace("--", "- -")} -->
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-live:2011"
     type="static" mediaPresentationDuration="PT{seconds:.3f}S" minBufferTime="PT2S">
  <Period id="0" start="PT0S">
    <AdaptationSet id="0" contentType="video" mimeType="video/mp4" segmentAlignment="true">
{body}
    </AdaptationSet>
  </Period>
</MPD>
"""


def make_dash(path, out_root):
    name = safe_name(os.path.splitext(os.path.basename(path))[0])
    out = os.path.join(out_root, name)
    r = split(path, out)
    body = (representation(name, r, 6) + ">\n"
            + template(r["timescale"], r["timeline"], "init.mp4", "seg-$Number$.m4s", 8)
            + "\n      </Representation>")
    with open(os.path.join(out, "manifest.mpd"), "w") as f:
        f.write(mpd(os.path.basename(path), r["seconds"], body))
    return {"file": os.path.basename(path), "codecs": r["codecs"], "segments": len(r["timeline"]),
            "frames": r["frames"], "seconds": round(r["seconds"], 3), "width": r["width"], "height": r["height"]}


def make_ladder(name, paths, out_root):
    out = os.path.join(out_root, safe_name(name))
    reps = []
    for path in paths:
        rid = safe_name(os.path.splitext(os.path.basename(path))[0])
        reps.append((rid, split(path, os.path.join(out, rid))))
    ref = reps[0][1]
    for rid, r in reps[1:]:
        if r["timescale"] != ref["timescale"] or r["timeline"] != ref["timeline"]:
            raise ValueError(f"{rid} : segments non alignés sur ceux de {reps[0][0]}")
    reps.sort(key=lambda x: x[1]["peak"])
    # Segments alignés : un seul gabarit, au niveau de l'AdaptationSet
    body = (template(ref["timescale"], ref["timeline"], "$RepresentationID$/init.mp4",
                     "$RepresentationID$/seg-$Number$.m4s", 6) + "\n"
            + "\n".join(representation(rid, r, 6) + "/>" for rid, r in reps))
    with open(os.path.join(out, "manifest.mpd"), "w") as f:
        f.write(mpd(", ".join(os.path.basename(p) for p in paths), ref["seconds"], body))
    return {"ladder": name, "segments": len(ref["timeline"]), "frames": ref["frames"],
            "seconds": round(ref["seconds"], 3),
            "representations": [{"id": rid, "codecs": r["codecs"], "width": r["width"], "height": r["height"],
                                 "bandwidth": r["peak"]} for rid, r in reps]}


def main(argv):
    out = "work/dash"
    if "--out" in argv:
        i = argv.index("--out")
        out = argv[i + 1]
        argv = argv[:i] + argv[i + 2:]
    if not argv:
        sys.exit(__doc__)
    import json
    if argv[0] == "--ladder":
        if len(argv) < 4:
            sys.exit(__doc__)
        print(json.dumps(make_ladder(argv[1], argv[2:], out), ensure_ascii=False))
        return
    for path in argv:
        print(json.dumps(make_dash(path, out), ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1:])
