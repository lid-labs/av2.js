#!/usr/bin/env python3
"""Checks the measurement files (JSONL of the CLI benchmark and of the browser benchmark):
- each measurement decoded all the frames announced by the IVF header of the stream;
- each hash equals that of avmdec (work/results/avmdec_ref.jsonl, scripts/avmdec_ref.sh).
The lines of the JIT probe and the skipped variants are ignored; failures are reported.
Tears of Steel files (docs/content.md): the "qualite" and "sha256" lines decode nothing and are
ignored; an "empreintes" line carries the avmdec reference of its stream and two dav2d measurements
(t1, t4); the "ivf" field gives the stream, relative to work/, outside work/streams.

Usage: check_results.py <measurements.jsonl>...   (exit code 1 on any discrepancy)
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
        raise ValueError(f"ivf outside work/: {rel}")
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
                print(f"FAILURE  {where}: {r.get('error')}")
                bad += 1
                continue
            checked += 1
            problems = []
            want, expect = ivf_frames(name, r.get("ivf")), local.get(name, ref.get(name))
            if r["frames"] != want:
                problems.append(f"{r['frames']} frames instead of {want}")
            if r.get("hash") is not None and r["hash"] != expect:
                problems.append(f"hash {r['hash']} instead of {expect} (avmdec)")
            if problems:
                print(f"MISMATCH {where}: {'; '.join(problems)}")
                bad += 1
    print(f"{checked} measurements checked, {bad} mismatch(es) or failure(s)")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
