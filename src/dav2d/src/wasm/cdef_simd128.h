/*
 * Expérience av2-js : CDEF (cdef_filter_block, cdef_find_dir) en WebAssembly SIMD128, 8 bpc.
 * Inclus par cdef_tmpl.c ; mêmes calculs entiers que la version C, donc bit-exact.
 * Filtre : 8 pixels par vecteur i16 (une ligne en 8 de large, deux lignes en 4 de large).
 */
#include <wasm_simd128.h>

// 8 voies i16 de tmp (stride 12) au décalage off : une ligne (w = 8) ou deux lignes de 4 (w = 4).
static inline v128_t cdef_ld(const int16_t *const t, const int off, const int w) {
    if (w == 8) return wasm_v128_load(t + off);
    return wasm_v128_load64_lane(t + 12 + off, wasm_v128_load64_zero(t + off), 1);
}

static inline v128_t cdef_ld_px(const uint8_t *const p, const ptrdiff_t stride, const int w) {
    if (w == 8) return wasm_u16x8_load8x8(p);
    const v128_t v = wasm_v128_load32_lane(p + stride, wasm_v128_load32_zero(p), 1);
    return wasm_u16x8_extend_low_u8x16(v);
}

// constrain() : voies de remplissage (INT16_MIN) forcées à 0. Le C y arrive par le calcul tant que
// (32768 + px) >> shift >= seuil, vrai pour shift <= 11 (damping AV2 <= 6). Ailleurs |diff| <= 255.
static inline v128_t cdef_constrain(const v128_t p, const v128_t px, const v128_t thr,
                                    const int shift)
{
    const v128_t pad = wasm_i16x8_eq(p, wasm_i16x8_splat(INT16_MIN));
    const v128_t diff = wasm_i16x8_sub(p, px);
    const v128_t adiff = wasm_i16x8_abs(diff);
    const v128_t t = wasm_i16x8_max(wasm_i16x8_sub(thr, wasm_u16x8_shr(adiff, shift)),
                                    wasm_i16x8_splat(0));
    v128_t r = wasm_i16x8_min(adiff, t);
    r = wasm_v128_bitselect(wasm_i16x8_neg(r), r, wasm_i16x8_lt(diff, wasm_i16x8_splat(0)));
    return wasm_v128_andnot(r, pad);
}

// min non signé (le remplissage 0x8000 est ignoré) et max signé (idem), comme umin/imax du C.
static inline void cdef_minmax(v128_t *const mn, v128_t *const mx, const v128_t p) {
    *mn = wasm_u16x8_min(*mn, p);
    *mx = wasm_i16x8_max(*mx, p);
}

static void cdef_filter_simd128(uint8_t *dst, const ptrdiff_t dst_stride, const int16_t *tmp,
                                const int pri_strength, const int sec_strength, const int dir,
                                const int damping, const int w, const int h)
{
    const int rows = w == 8 ? 1 : 2;
    const int pri_tap = 4 - (pri_strength & 1);
    const int pri_shift = imax(0, damping - ulog2(pri_strength | !pri_strength));
    const int sec_shift = sec_strength ? damping - ulog2(sec_strength) : 0;
    const v128_t pthr = wasm_i16x8_splat(pri_strength), sthr = wasm_i16x8_splat(sec_strength);
    assert(pri_shift <= 11 && sec_shift >= 0 && sec_shift <= 11);

    for (int y = 0; y < h; y += rows) {
        const v128_t px = cdef_ld_px(dst, dst_stride, w);
        v128_t sum = wasm_i16x8_splat(0), mn = px, mx = px;
        int pri_tap_k = pri_tap;
        for (int k = 0; k < 2; k++) {
            if (pri_strength) {
                const int off = dav2d_cdef_directions[dir + 2][k];
                const v128_t p0 = cdef_ld(tmp, off, w), p1 = cdef_ld(tmp, -off, w);
                const v128_t c = wasm_i16x8_add(cdef_constrain(p0, px, pthr, pri_shift),
                                                cdef_constrain(p1, px, pthr, pri_shift));
                sum = wasm_i16x8_add(sum, wasm_i16x8_mul(c, wasm_i16x8_splat(pri_tap_k)));
                pri_tap_k = (pri_tap_k & 3) | 2;
                cdef_minmax(&mn, &mx, p0);
                cdef_minmax(&mn, &mx, p1);
            }
            if (sec_strength) {
                const int off2 = dav2d_cdef_directions[dir + 4][k];
                const int off3 = dav2d_cdef_directions[dir + 0][k];
                const v128_t s0 = cdef_ld(tmp, off2, w), s1 = cdef_ld(tmp, -off2, w);
                const v128_t s2 = cdef_ld(tmp, off3, w), s3 = cdef_ld(tmp, -off3, w);
                v128_t c = wasm_i16x8_add(cdef_constrain(s0, px, sthr, sec_shift),
                                          cdef_constrain(s1, px, sthr, sec_shift));
                c = wasm_i16x8_add(c, cdef_constrain(s2, px, sthr, sec_shift));
                c = wasm_i16x8_add(c, cdef_constrain(s3, px, sthr, sec_shift));
                sum = wasm_i16x8_add(sum, k ? c : wasm_i16x8_shl(c, 1));
                cdef_minmax(&mn, &mx, s0);
                cdef_minmax(&mn, &mx, s1);
                cdef_minmax(&mn, &mx, s2);
                cdef_minmax(&mn, &mx, s3);
            }
        }
        // px + ((sum - (sum < 0) + 8) >> 4), borné à [min, max] seulement si les deux passes sont actives
        sum = wasm_i16x8_add(sum, wasm_i16x8_shr(sum, 15));
        v128_t v = wasm_i16x8_add(px, wasm_i16x8_shr(wasm_i16x8_add(sum, wasm_i16x8_splat(8)), 4));
        if (pri_strength && sec_strength)
            v = wasm_i16x8_max(wasm_i16x8_min(v, mx), mn);
        // octet de poids faible, comme la conversion implicite du C vers pixel
        const v128_t b = wasm_i8x16_shuffle(v, v, 0, 2, 4, 6, 8, 10, 12, 14, 0, 2, 4, 6, 8, 10, 12, 14);
        if (w == 8) {
            wasm_v128_store64_lane(dst, b, 0);
        } else {
            wasm_v128_store32_lane(dst, b, 0);
            wasm_v128_store32_lane(dst + dst_stride, b, 1);
        }
        dst += rows * dst_stride;
        tmp += rows * 12;
    }
}

#define cdef_simd_fn(w, h) \
static void cdef_filter_block_##w##x##h##_simd128(pixel *const dst, const ptrdiff_t stride, \
                                                  const pixel (*left)[2], \
                                                  const pixel *const top, \
                                                  const pixel *const bottom, \
                                                  const int pri_strength, const int sec_strength, \
                                                  const int dir, const int damping, \
                                                  const enum CdefEdgeFlags edges) \
{ \
    int16_t tmp_buf[144]; \
    int16_t *const tmp = tmp_buf + 2 * 12 + 2; \
    padding(tmp, 12, dst, stride, left, top, bottom, w, h, edges); \
    cdef_filter_simd128(dst, stride, tmp, pri_strength, sec_strength, dir, damping, w, h); \
}
cdef_simd_fn(4, 4)
cdef_simd_fn(4, 8)
cdef_simd_fn(8, 8)

// Décalage de n voies vers le haut sur la paire (lo, hi) : lo reçoit v[i - n], hi v[8 - n + i].
#define CD_LO(i, n) ((i) >= (n) ? 8 + (i) - (n) : 0)
#define CD_HI(i, n) ((i) < (n) ? 16 - (n) + (i) : 0)
#define CD_ADD(lo, hi, v, n) do { \
    const v128_t z_ = wasm_i16x8_splat(0); \
    lo = wasm_i16x8_add(lo, wasm_i16x8_shuffle(z_, v, CD_LO(0, n), CD_LO(1, n), CD_LO(2, n), \
        CD_LO(3, n), CD_LO(4, n), CD_LO(5, n), CD_LO(6, n), CD_LO(7, n))); \
    hi = wasm_i16x8_add(hi, wasm_i16x8_shuffle(z_, v, CD_HI(0, n), CD_HI(1, n), CD_HI(2, n), \
        CD_HI(3, n), CD_HI(4, n), CD_HI(5, n), CD_HI(6, n), CD_HI(7, n))); \
} while (0)

static inline v128_t cd_rev(const v128_t v) {
    return wasm_i16x8_shuffle(v, v, 7, 6, 5, 4, 3, 2, 1, 0);
}

// Somme pondérée des carrés de 16 voies i16 (lo, hi), en arithmétique 32 bits modulaire comme le C.
static inline unsigned cd_wsum(const v128_t lo, const v128_t hi, const int32_t wt[16]) {
    v128_t acc = wasm_i32x4_splat(0);
    const v128_t q[4] = {
        wasm_i32x4_extend_low_i16x8(lo), wasm_i32x4_extend_high_i16x8(lo),
        wasm_i32x4_extend_low_i16x8(hi), wasm_i32x4_extend_high_i16x8(hi),
    };
    for (int i = 0; i < 4; i++)
        acc = wasm_i32x4_add(acc, wasm_i32x4_mul(wasm_i32x4_mul(q[i], q[i]),
                                                 wasm_v128_load(wt + 4 * i)));
    return (unsigned)(wasm_i32x4_extract_lane(acc, 0) + wasm_i32x4_extract_lane(acc, 1)) +
           (unsigned)(wasm_i32x4_extract_lane(acc, 2) + wasm_i32x4_extract_lane(acc, 3));
}

static int cdef_find_dir_simd128(const pixel *img, const ptrdiff_t stride, unsigned *const var) {
    static const int32_t w_hv[16]   = { 105, 105, 105, 105, 105, 105, 105, 105 };
    static const int32_t w_diag[16] = { 840, 420, 280, 210, 168, 140, 120, 105,
                                        120, 140, 168, 210, 280, 420, 840, 0 };
    static const int32_t w_alt[16]  = { 420, 210, 140, 105, 105, 105, 105, 105, 140, 210, 420 };
    const v128_t z = wasm_i16x8_splat(0);
    v128_t r[8];
    for (int y = 0; y < 8; y++)
        r[y] = wasm_i16x8_sub(wasm_u16x8_load8x8(img + y * stride), wasm_i16x8_splat(128));

    // hv[0][y] : somme de la ligne y (lanes 0-7) ; hv[1][x] : somme des colonnes
    v128_t hv0 = z, hv1 = z;
    // diag[0][y + x], diag[1][7 + y - x] (ligne retournée), alt[0..3] : paires de colonnes ou de lignes
    v128_t d0l = z, d0h = z, d1l = z, d1h = z, a0l = z, a0h = z, a1l = z, a1h = z;
    v128_t a2l = z, a2h = z, a3l = z, a3h = z;
    int16_t hsum[8];
    for (int y = 0; y < 8; y++) {
        hv1 = wasm_i16x8_add(hv1, r[y]);
        v128_t s = wasm_i16x8_add(r[y], wasm_i16x8_shuffle(r[y], r[y], 4, 5, 6, 7, 0, 1, 2, 3));
        s = wasm_i16x8_add(s, wasm_i16x8_shuffle(s, s, 2, 3, 0, 1, 6, 7, 4, 5));
        s = wasm_i16x8_add(s, wasm_i16x8_shuffle(s, s, 1, 0, 3, 2, 5, 4, 7, 6));
        hsum[y] = wasm_i16x8_extract_lane(s, 0);
    }
    hv0 = wasm_v128_load(hsum);

#define CD_ROW(y) do { \
    const v128_t rr_ = cd_rev(r[y]); \
    /* paires de colonnes (x >> 1) en voies 0-3, voies 4-7 nulles */ \
    const v128_t q_ = wasm_i16x8_add(wasm_i16x8_shuffle(r[y], z, 0, 2, 4, 6, 8, 8, 8, 8), \
                                     wasm_i16x8_shuffle(r[y], z, 1, 3, 5, 7, 8, 8, 8, 8)); \
    const v128_t qr_ = wasm_i16x8_shuffle(q_, z, 3, 2, 1, 0, 8, 8, 8, 8); \
    CD_ADD(d0l, d0h, r[y], y); \
    CD_ADD(d1l, d1h, rr_, y); \
    CD_ADD(a0l, a0h, q_, y); \
    CD_ADD(a1l, a1h, qr_, y); \
} while (0)
    CD_ROW(0); CD_ROW(1); CD_ROW(2); CD_ROW(3); CD_ROW(4); CD_ROW(5); CD_ROW(6); CD_ROW(7);
#undef CD_ROW

    // alt[2][3 - (y >> 1) + x] et alt[3][(y >> 1) + x] : paires de lignes R_j
#define CD_PAIR(j) do { \
    const v128_t R_ = wasm_i16x8_add(r[2 * (j)], r[2 * (j) + 1]); \
    CD_ADD(a2l, a2h, R_, 3 - (j)); \
    CD_ADD(a3l, a3h, R_, j); \
} while (0)
    CD_PAIR(0); CD_PAIR(1); CD_PAIR(2); CD_PAIR(3);
#undef CD_PAIR

    unsigned cost[8];
    cost[2] = cd_wsum(hv0, z, w_hv);
    cost[6] = cd_wsum(hv1, z, w_hv);
    cost[0] = cd_wsum(d0l, d0h, w_diag);
    cost[4] = cd_wsum(d1l, d1h, w_diag);
    cost[1] = cd_wsum(a0l, a0h, w_alt);
    cost[3] = cd_wsum(a1l, a1h, w_alt);
    cost[5] = cd_wsum(a2l, a2h, w_alt);
    cost[7] = cd_wsum(a3l, a3h, w_alt);

    int best_dir = 0;
    unsigned best_cost = cost[0];
    for (int n = 1; n < 8; n++) {
        if (cost[n] > best_cost) {
            best_cost = cost[n];
            best_dir = n;
        }
    }
    *var = (best_cost - (cost[best_dir ^ 4])) >> 10;
    return best_dir;
}
