/*
 * Test de bit-exactitude des noyaux SIMD128 (8 bpc) contre le C de dav2d, sur entrées aléatoires.
 * Compilé dans l'arbre dav2d patché (scripts/build_kernels_experiment.sh) : il inclut les fichiers
 * _tmpl.c pour atteindre leurs fonctions statiques. Sortie non nulle au premier écart.
 * Usage : kernels_fuzz [cas par filtre, défaut 1000000] [graine].
 * L'édition de liens tient parce que l'archive libdav2d.a n'est sollicitée que pour les tables :
 * ses propres dav2d_*_dsp_init_8bpc, redéfinis ici par les _tmpl.c inclus, ne sont pas tirés.
 */
#ifndef __wasm_simd128__
#error "compiler avec -msimd128 : le test compare le C aux noyaux SIMD128"
#endif
#define BITDEPTH 8
#include "src/cdef_tmpl.c"
#include "src/looprestoration_tmpl.c"
#include "src/mc_tmpl.c"
#include <errno.h>
#include <stdio.h>

static uint32_t rng;
static uint32_t rnd(void) { rng ^= rng << 13; rng ^= rng >> 17; rng ^= rng << 5; return rng; }

// Pixels « réalistes » : aplats bruités et contours francs, pour traverser toutes les branches.
static uint8_t px(const int base) {
    const int r = rnd() & 15;
    return (uint8_t)(r < 2 ? rnd() & 255 : iclip(base + (int)(rnd() % 9) - 4, 0, 255));
}

// cdef_find_dir sur des blocs extrêmes : uniformes à 0 et 255, et motifs purs par direction.
static int test_find_dir_fixed(const Dav2dCdefDSPContext *const c) {
    uint8_t blk[8 * 8];
    for (int k = 0; k < 2 + 8 * 2; k++) {
        for (int y = 0; y < 8; y++)
            for (int x = 0; x < 8; x++) {
                const int d = (k - 2) >> 1, hi = (k - 2) & 1 ? 255 : 128;
                const int line = d == 0 ? y : d == 1 ? x : d == 2 ? x + y : d == 3 ? x - y + 8 :
                                 d == 4 ? (x >> 1) + y : d == 5 ? x + (y >> 1) :
                                 d == 6 ? (x >> 1) - y + 8 : x - (y >> 1) + 8;
                blk[y * 8 + x] = k == 0 ? 0 : k == 1 ? 255 : (line & 1) ? hi : 0;
            }
        unsigned va, vb;
        const int ra = cdef_find_dir_c(blk, 8, &va), rb = c->dir(blk, 8, &vb);
        if (ra != rb || va != vb) {
            printf("cdef_find_dir bloc fixe %d : %d/%u contre %d/%u\n", k, ra, va, rb, vb);
            return 1;
        }
    }
    return 0;
}

static int test_cdef(const int iters) {
    static const int dims[3][2] = { { 8, 8 }, { 4, 8 }, { 4, 4 } };
    Dav2dCdefDSPContext c;
    bitfn(dav2d_cdef_dsp_init)(&c);
    if (test_find_dir_fixed(&c)) return 1;
    for (int it = 0; it < iters; it++) {
        const int t = rnd() % 3, w = dims[t][0], h = dims[t][1];
        uint8_t a[16 * 16], b[16 * 16], top[2 * 16], bot[2 * 16], left[8][2];
        const int base = rnd() & 255;
        for (int i = 0; i < 256; i++) a[i] = b[i] = px(base);
        for (int i = 0; i < 32; i++) { top[i] = px(base); bot[i] = px(base); }
        for (int i = 0; i < 8; i++) { left[i][0] = px(base); left[i][1] = px(base); }
        int pri = rnd() % 16, sec = (const int[]){ 0, 1, 2, 4 }[rnd() & 3];
        if (!pri && !sec) pri = 1 + rnd() % 15;
        const int dir = rnd() & 7, damping = 3 + rnd() % 4 - (rnd() & 1);
        const int edges = rnd() & 15;
        uint8_t *const da = a + 2 * 16 + 4, *const db = b + 2 * 16 + 4;
        cdef_filter_block_c(da, 16, left, top + 4, bot + 4, pri, sec, dir, damping, w, h, edges);
        c.fb[t](db, 16, left, top + 4, bot + 4, pri, sec, dir, damping, edges);
        if (memcmp(a, b, sizeof(a))) {
            printf("cdef_filter %dx%d pri %d sec %d dir %d damping %d edges %d : écart\n",
                   w, h, pri, sec, dir, damping, edges);
            return 1;
        }
        unsigned va, vb;
        const int ra = cdef_find_dir_c(a, 16, &va), rb = c.dir(a, 16, &vb);
        if (ra != rb || va != vb) {
            printf("cdef_find_dir : %d/%u contre %d/%u\n", ra, va, rb, vb);
            return 1;
        }
    }
    printf("cdef : %d cas, 0 écart\n", iters);
    return 0;
}

static int test_wiener(const int iters) {
    static uint8_t rows[12][REST_UNIT_STRIDE];
    int8_t fu[32][16], fp[32][13];
    uint8_t classes[16];
    for (int it = 0; it < iters; it++) {
        const int bw = 1 + rnd() % 16, base = rnd() & 255;
        uint8_t *ptrs[12];
        for (int y = 0; y < 12; y++) {
            for (int x = 0; x < REST_UNIT_STRIDE; x++) rows[y][x] = px(base);
            ptrs[y] = rows[y] + 6;
        }
        for (int c = 0; c < 32; c++) {
            for (int i = 0; i < 16; i++) fu[c][i] = (int8_t)rnd();
            for (int i = 0; i < 13; i++) fp[c][i] = (int8_t)rnd();
        }
        // classes toutes à 0 une fois sur 4 : c'est l'appel de ns_wiener_single_y_c
        const int single = !(rnd() & 3);
        for (int i = 0; i < 16; i++) classes[i] = single ? 0 : rnd() & 31;
        const unsigned skip = rnd() & (rnd() & 1 ? 0 : 0xffff);
        const int user = rnd() & 1;
        uint8_t a[64], b[64];
        for (int i = 0; i < 64; i++) a[i] = b[i] = (uint8_t)rnd();
        wiener_row_c(a, (pixel *const *)ptrs, classes, skip, bw, user ? fu : NULL,
                     user ? NULL : fp);
        wiener_row_simd128(b, ptrs, classes, skip, bw, user ? fu : NULL, user ? NULL : fp);
        if (memcmp(a, b, sizeof(a))) {
            printf("wiener bw %d user %d skip %x : écart\n", bw, user, skip);
            return 1;
        }
    }
    printf("wiener : %d cas, 0 écart\n", iters);
    return 0;
}

static long arg(const char *const s, const long min, const long max, const char *const name) {
    char *end;
    errno = 0;
    const long v = strtol(s, &end, 10);
    if (errno || end == s || *end || v < min || v > max) {
        fprintf(stderr, "%s invalide : %s\n", name, s);
        exit(2);
    }
    return v;
}

// prep_8tap (w >= 8) et put_bilin (w multiple de 8) : noyau SIMD contre le C d'origine.
static int test_mc(const int iters) {
    // borne supposée par mc_filt_u8 : sommes partielles 8 bits dans l'intervalle i16
    for (int t = 0; t < 6; t++)
        for (int f = 0; f < 15; f++) {
            int pos = 0, neg = 0;
            for (int k = 0; k < 8; k++) {
                const int c = dav2d_mc_subpel_filters[t][f][k];
                if (c > 0) pos += c; else neg += c;
            }
            if (255 * pos + 2 > INT16_MAX || 255 * neg < INT16_MIN) {
                printf("filtre %d/%d : somme hors i16\n", t, f);
                return 1;
            }
        }
    static const int ws[] = { 8, 16, 32, 64 }, hs[] = { 4, 8, 16, 32, 64 };
    static const int bws[] = { 8, 16, 24, 32, 64 }, bhs[] = { 2, 4, 8, 16, 24, 32, 64 };
    enum { S = 80 };
    static uint8_t src[S * S];
    static int16_t ta[64 * 64], tb[64 * 64];
    static uint8_t da[64 * 64], db[64 * 64];
    int n_prep = 0, n_bilin = 0;
    for (int it = 0; it < iters; it++) {
        const int base = rnd() & 255;
        for (int i = 0; i < S * S; i++) src[i] = px(base);
        const uint8_t *const s0 = src + 4 * S + 4;
        int mx = rnd() % 16, my = rnd() % 16;
        if (!mx && !my) mx = 1 + rnd() % 15;
        if (rnd() & 1) {
            const int w = ws[rnd() % 4], h = hs[rnd() % 5], ft = rnd() % 3;
            // tampons entiers comparés : une écriture hors du bloc est aussi un écart
            memset(ta, 0x5a, sizeof(ta));
            memset(tb, 0x5a, sizeof(tb));
            prep_8tap_c(ta, 64, s0, S, w, h, mx, my, ft);
            prep_8tap_simd128(tb, 64, s0, S, w, h, mx, my, ft);
            n_prep++;
            if (memcmp(ta, tb, sizeof(ta))) {
                printf("prep_8tap %dx%d mx %d my %d type %d : écart\n", w, h, mx, my, ft);
                return 1;
            }
        } else {
            const int w = bws[rnd() % 5], h = bhs[rnd() % 7];
            // jusqu'à 30 : put_bilin_clamp_c passe mx << 1
            if (rnd() & 1) { mx = (mx & 15) * 2; my = (my & 15) * 2; }
            memset(da, 0, sizeof(da));
            memset(db, 0, sizeof(db));
            put_bilin_base_c(da, 64, s0, S, w, h, mx, my);
            put_bilin_simd128(db, 64, s0, S, w, h, mx, my);
            n_bilin++;
            if (memcmp(da, db, sizeof(da))) {
                printf("put_bilin %dx%d mx %d my %d : écart\n", w, h, mx, my);
                return 1;
            }
        }
    }
    printf("prep_8tap : %d cas, put_bilin : %d cas, 0 écart\n", n_prep, n_bilin);
    return 0;
}

int main(int argc, char **argv) {
    const int n = argc > 1 ? (int)arg(argv[1], 1, 1000000000, "nombre de cas") : 1000000;
    rng = argc > 2 ? (uint32_t)arg(argv[2], 1, 0x7fffffff, "graine") : 0x9e3779b9;
    printf("graine %u\n", rng);
    return test_cdef(n) | test_wiener(n) | test_mc(n);
}
