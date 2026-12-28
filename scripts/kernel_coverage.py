#!/usr/bin/env python3
"""Which paths of the SIMD128 kernels do the test streams exercise?

Builds an instrumented copy of the decoder (work/cov/, never the shipped binaries): each kernel
entry counts its calls by parameters (GDF scale, block size and edges; CDEF size, strengths,
damping, direction and edges; Wiener width, filter kind and skip mask; motion compensation size,
subpel case and filter type, with the calls left to the C code). Each stream is then decoded by
tests/decode_ivf.mjs (three passes: counts are about three times those of one decode).

Needs the av2-wasm image. Usage: /usr/bin/python3 -I scripts/kernel_coverage.py <stream.ivf>...
Streams must be under work/. Writes work/results/kernel-coverage.jsonl (one line per stream,
kernel and parameter tuple) and prints, per kernel, the values seen for each parameter.
"""
import json
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COV = os.path.join(ROOT, "work", "cov")
OUT = os.path.join(ROOT, "work", "results", "kernel-coverage.jsonl")

# kernel: names of its four counted parameters ("-" when unused)
KERNELS = {
    "gdf": ("scale", "w", "h", "edges"),
    "cdef": ("size", "pri", "sec", "damping"),
    "cdef_dir": ("dir", "-", "-", "-"),
    "cdef_edges": ("w", "h", "edges", "-"),
    "wiener": ("bw", "user", "pretrained", "skip"),
    "prep": ("w", "h", "subpel", "filter"),
    "prep_c": ("w", "h", "subpel", "filter"),
    "bilin": ("w", "h", "subpel", "-"),
    "bilin_c": ("w", "h", "subpel", "-"),
}

HEADER = """#ifndef AV2JS_COV_H
#define AV2JS_COV_H
void av2js_cov_hit(const char *name, int a, int b, int c, int d);
#define COV(name, a, b, c, d) av2js_cov_hit(name, a, b, c, d)
#endif
"""

# The decoder API with a destroy that dumps the counters first
DECODER = r"""
#define av2js_decoder_destroy av2js_decoder_destroy_real
#include "/r/src/av2js/decoder.c"
#undef av2js_decoder_destroy
#include <stdio.h>

typedef struct { const char *name; int k[4]; unsigned long long n; } Cov;
#define SLOTS 65536
static Cov table[SLOTS];

void av2js_cov_hit(const char *name, int a, int b, int c, int d) {
    unsigned h = 2166136261u;
    for (const char *p = name; *p; p++) h = (h ^ (unsigned char)*p) * 16777619u;
    h ^= (unsigned)a * 73856093u ^ (unsigned)b * 19349663u ^ (unsigned)c * 83492791u ^ (unsigned)d * 2971215073u;
    for (unsigned i = h % SLOTS;; i = (i + 1) % SLOTS) {
        Cov *const e = &table[i];
        if (!e->name) {
            e->name = name; e->k[0] = a; e->k[1] = b; e->k[2] = c; e->k[3] = d; e->n = 1;
            return;
        }
        if (e->k[0] == a && e->k[1] == b && e->k[2] == c && e->k[3] == d && !strcmp(e->name, name)) {
            e->n++;
            return;
        }
    }
}

EXPORT void av2js_decoder_destroy(Av2jsDecoder *d) {
    for (int i = 0; i < SLOTS; i++)
        if (table[i].name)
            fprintf(stderr, "COV %s %d %d %d %d %llu\n", table[i].name, table[i].k[0],
                    table[i].k[1], table[i].k[2], table[i].k[3], table[i].n);
    av2js_decoder_destroy_real(d);
}
"""

SUBPEL = "((mx) ? 1 : 0) | ((my) ? 2 : 0)"
# (file under src/dav2d/src, anchor found exactly once, text put before the anchor)
PATCHES = [
    ("cdef_tmpl.c", '#include "src/wasm/cdef_simd128.h"', '#include "src/wasm/cov.h"\n'),
    ("looprestoration_tmpl.c", '#include "src/wasm/wiener_simd128.h"', '#include "src/wasm/cov.h"\n'),
    ("mc_tmpl.c", '#include "src/wasm/mc_simd128.h"', '#include "src/wasm/cov.h"\n'),
    ("looprestoration_tmpl.c", "    uint16_t grad[2][32][4];\n", '    COV("gdf", scale, w, h, edges);\n'),
    ("wasm/cdef_simd128.h", "    const int pri_tap = 4 - (pri_strength & 1);",
     '    COV("cdef", w * 10 + h, pri_strength, sec_strength, damping); COV("cdef_dir", dir, 0, 0, 0);\n'),
    ("wasm/cdef_simd128.h", "    padding(tmp, 12, dst, stride, left, top, bottom, w, h, edges); \\",
     '    COV("cdef_edges", w, h, edges, 0); \\\n'),
    ("wasm/wiener_simd128.h", "    for (int bx = 0; bx < bw; bx += 2) {\n        const int x = bx << 2;",
     '    COV("wiener", bw, fu ? 1 : 0, fp ? 1 : 0, skip != 0);\n'),
    ("wasm/mc_simd128.h", "    const int8_t *const fh = mx ? dav2d_mc_subpel_filters[filter_type][mx - 1] : NULL;",
     f'    COV("prep", w, h, {SUBPEL}, filter_type);\n'),
    ("wasm/mc_simd128.h", "    const v128_t vmx = wasm_i16x8_splat(mx), vmy = wasm_i16x8_splat(my);",
     f'    COV("bilin", w, h, {SUBPEL}, 0);\n'),
    ("mc_tmpl.c", "    prep_8tap_c(tmp, tmp_stride, src, src_stride, w, h, mx, my, \\\n                type HIGHBD_TAIL_SUFFIX); \\",
     f'    COV("prep_c", w, h, {SUBPEL}, type); \\\n'),
    ("mc_tmpl.c", "    put_bilin_base_c(dst, dst_stride, src, src_stride, w, h, mx, my HIGHBD_TAIL_SUFFIX);\n}",
     f'    COV("bilin_c", w, h, {SUBPEL}, 0);\n'),
]

BUILD = r"""
S=/r/work/cov/dav2d B=/r/work/cov/build
meson setup $B $S --cross-file /r/bench/emscripten-cross.txt --buildtype release \
  --default-library static -Dbitdepths=8 -Denable_asm=false -Denable_tools=false \
  -Denable_tests=false -Dc_args='-O3 -msimd128' -Dc_link_args='-O3 -msimd128' >/dev/null
ninja -C $B >/dev/null
emcc -O3 -msimd128 /r/work/cov/decoder_cov.c -I$S/include -I$B/include -I$B/include/dav2d \
  $B/src/libdav2d.a -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=node -sALLOW_MEMORY_GROWTH=1 \
  -sEXPORTED_FUNCTIONS=_malloc,_free -sEXPORTED_RUNTIME_METHODS=HEAPU8,UTF8ToString \
  -o /r/work/cov/bin/av2js_decoder.mjs
"""


def docker(script, *args):
    return subprocess.run(["docker", "run", "--rm", "-v", f"{ROOT}:/r", "av2-wasm", "bash", "-euc",
                           script, "bash", *args], check=True, capture_output=True, text=True)


def build():
    shutil.rmtree(COV, ignore_errors=True)
    shutil.copytree(os.path.join(ROOT, "src", "dav2d"), os.path.join(COV, "dav2d"))
    os.makedirs(os.path.join(COV, "bin"))
    src = os.path.join(COV, "dav2d", "src")
    with open(os.path.join(src, "wasm", "cov.h"), "w") as f:
        f.write(HEADER)
    for name, anchor, text in PATCHES:
        path = os.path.join(src, name)
        code = open(path).read()
        if code.count(anchor) != 1:
            sys.exit(f"{name}: anchor found {code.count(anchor)} times, 1 expected: {anchor!r}")
        open(path, "w").write(code.replace(anchor, text + anchor))
    with open(os.path.join(COV, "decoder_cov.c"), "w") as f:
        f.write(DECODER)
    docker(BUILD)


def main(streams):
    if not streams:
        sys.exit(__doc__)
    work = os.path.realpath(os.path.join(ROOT, "work"))
    rels = []
    for s in streams:
        real = os.path.realpath(s)
        if not real.startswith(work + os.sep):
            sys.exit(f"{s}: not under work/")
        rels.append(os.path.relpath(real, ROOT))
    build()
    seen = {k: [set(), set(), set(), set()] for k in KERNELS}
    calls = dict.fromkeys(KERNELS, 0)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as out:
        for rel in rels:
            # The path is a positional argument: nothing of the file name is read by bash
            r = docker('node /r/tests/decode_ivf.mjs /r/work/cov/bin "/r/$1" 1', rel)
            for line in r.stderr.splitlines():
                if not line.startswith("COV "):
                    continue
                _, kernel, *nums = line.split()
                *key, n = map(int, nums)
                out.write(json.dumps({"file": os.path.basename(rel), "kernel": kernel, "key": key, "n": n}) + "\n")
                calls[kernel] += n
                for i, v in enumerate(key):
                    seen[kernel][i].add(v)
    for kernel, names in KERNELS.items():
        parts = [f"{n}={sorted(seen[kernel][i])}" for i, n in enumerate(names) if n != "-"]
        print(f"{kernel}: {calls[kernel]} calls; " + "; ".join(parts))


if __name__ == "__main__":
    main(sys.argv[1:])
