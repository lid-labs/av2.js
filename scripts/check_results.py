#!/usr/bin/env python3
"""Contrôle des fichiers de mesure (JSONL du banc CLI et du banc navigateur) :
- chaque mesure a décodé toutes les images annoncées par l'en-tête IVF du flux ;
- chaque empreinte égale celle d'avmdec (work/results/avmdec_ref.jsonl, scripts/avmdec_ref.sh).
Les lignes de la sonde JIT et les variantes sautées sont ignorées ; les échecs sont signalés.
Fichiers Tears of Steel (docs/contenu.md) : les lignes « qualite » et « sha256 » ne décodent rien et
sont ignorées ; une ligne « empreintes » porte la référence avmdec de son flux et deux mesures
dav2d (t1, t4) ; le champ « ivf » donne le flux, relatif à work/, hors de work/streams.

Usage : check_results.py <mesures.jsonl>...   (code de sortie 1 au moindre écart)
"""
import json
import os
import struct
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load(path):
    with open(path) as f:
        return [json.loads(line) for line in f if line.strip()]


def ivf_frames(name, rel=None):
    work = os.path.realpath(os.path.join(ROOT, "work"))
    path = os.path.realpath(os.path.join(work, rel)) if rel else os.path.join(work, "streams", name)
    if not path.startswith(work + os.sep):
        raise ValueError(f"ivf hors de work/ : {rel}")
    with open(path, "rb") as f:
        hdr = f.read(32)
    return struct.unpack_from("<I", hdr, 24)[0]


def main():
    ref = {r["file"]: r["hash"] for r in load(os.path.join(ROOT, "work", "results", "avmdec_ref.jsonl"))}
    bad = checked = 0
    for path in sys.argv[1:]:
        rows = load(path)
        local = {r["file"]: r["avmdec"] for r in rows if r.get("mesure") == "empreintes"}
        flat = []
        for i, r in enumerate(rows, 1):
            if r.get("mesure") in ("qualite", "sha256"):
                continue
            if r.get("mesure") == "empreintes":
                flat += [(i, dict(r[t], ivf=r.get("ivf"))) for t in ("dav2d_t1", "dav2d_t4")]
            else:
                flat.append((i, r))
        for i, r in flat:
            if r.get("probe") or r.get("skipped"):
                continue
            name = os.path.basename(r.get("file") or r.get("stream") or "")
            where = f"{os.path.basename(path)}:{i} {name} {r.get('variant')} t{r.get('threads')}"
            if r.get("ok") is False:
                print(f"ÉCHEC   {where} : {r.get('error')}")
                bad += 1
                continue
            checked += 1
            problems = []
            want, expect = ivf_frames(name, r.get("ivf")), local.get(name, ref.get(name))
            if r["frames"] != want:
                problems.append(f"{r['frames']} images au lieu de {want}")
            if r.get("hash") is not None and r["hash"] != expect:
                problems.append(f"empreinte {r['hash']} au lieu de {expect} (avmdec)")
            if problems:
                print(f"ÉCART   {where} : {' ; '.join(problems)}")
                bad += 1
    print(f"{checked} mesures contrôlées, {bad} écart(s) ou échec(s)")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
