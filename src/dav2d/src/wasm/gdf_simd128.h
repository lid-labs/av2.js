/*
 * Expérience av2-js : boucle par pixel de gdf_prep en WebAssembly SIMD128.
 * Inclus par looprestoration_tmpl.c (8 et 16 bpc : les lignes sont déjà normalisées en 10 bits).
 * Traite 8 pixels par itération ; mêmes calculs entiers que la version C, donc bit-exact.
 */
#include <wasm_simd128.h>

// gdf_sum() sur 8 voies i16 : |a-m| et |b-m| bornés à alpha, somme bornée à [-512, 511] + 32256.
// a-m tient dans [-1023, 1023] : borner alpha à 1023 rend le splat i16 sûr sans changer le résultat.
static inline v128_t gdf_sum_simd(v128_t a, v128_t b, const int alpha, const v128_t m) {
    const int al = alpha > 1023 ? 1023 : alpha;
    const v128_t hi = wasm_i16x8_splat(al), lo = wasm_i16x8_splat(-al);
    a = wasm_i16x8_min(wasm_i16x8_max(wasm_i16x8_sub(a, m), lo), hi);
    b = wasm_i16x8_min(wasm_i16x8_max(wasm_i16x8_sub(b, m), lo), hi);
    v128_t s = wasm_i16x8_add(a, b);
    s = wasm_i16x8_min(wasm_i16x8_max(s, wasm_i16x8_splat(-512)), wasm_i16x8_splat(511));
    return wasm_i16x8_add(s, wasm_i16x8_splat(32256));
}

// Paire (s0, s1) entrelacée par pixel : un dot_i16x8 avec (w0, w1) donne s0*w0 + s1*w1 en i32.
typedef struct { v128_t lo, hi; } GdfPair;
static inline GdfPair gdf_pair(const v128_t s0, const v128_t s1) {
    return (GdfPair) {
        wasm_i16x8_shuffle(s0, s1, 0, 8, 1, 9, 2, 10, 3, 11),
        wasm_i16x8_shuffle(s0, s1, 4, 12, 5, 13, 6, 14, 7, 15),
    };
}
static inline void gdf_acc(v128_t acc[2], const GdfPair p, const int w0, const int w1) {
    const v128_t w = wasm_i32x4_splat((int32_t)((uint32_t)(uint16_t)w0 |
                                                ((uint32_t)(uint16_t)w1 << 16)));
    acc[0] = wasm_i32x4_add(acc[0], wasm_i32x4_dot_i16x8(p.lo, w));
    acc[1] = wasm_i32x4_add(acc[1], wasm_i32x4_dot_i16x8(p.hi, w));
}

// Échange (a0 <-> b0, a1 <-> b1) sur les voies du masque : SWAP_PAIR_IF_CLS vectorisé.
#define GDF_SWAP(mask, a0, a1, b0, b1) do {                     \
        const v128_t t0 = wasm_v128_bitselect(b0, a0, mask);    \
        b0 = wasm_v128_bitselect(a0, b0, mask); a0 = t0;        \
        const v128_t t1 = wasm_v128_bitselect(b1, a1, mask);    \
        b1 = wasm_v128_bitselect(a1, b1, mask); a1 = t1;        \
    } while (0)

// Quantifie un accumulateur i32 : apply_sign((|v*scale| + 2^14) >> 15), borné, + scale.
static inline v128_t gdf_quant(const v128_t acc, const int scale) {
    const v128_t v = wasm_i32x4_mul(acc, wasm_i32x4_splat(scale));
    const v128_t r = wasm_u32x4_shr(wasm_i32x4_add(wasm_i32x4_abs(v), wasm_i32x4_splat(1 << 14)), 15);
    v128_t s = wasm_v128_bitselect(wasm_i32x4_neg(r), r, wasm_i32x4_lt(v, wasm_i32x4_splat(0)));
    s = wasm_i32x4_min(wasm_i32x4_max(s, wasm_i32x4_splat(-scale)), wasm_i32x4_splat(scale - 1));
    return wasm_i32x4_add(s, wasm_i32x4_splat(scale));
}

static void gdf_row_simd128(int8_t *const dst, const uint16_t *const *const ptrs,
                            const uint8_t *const cls, const int32_t *const bias,
                            const Dav2dGdfParams *const params, const int w, const int scale)
{
#define LD(r, off) wasm_v128_load(&ptrs[r][x + (off)])
    const v128_t one = wasm_i16x8_splat(1), two = wasm_i16x8_splat(2);
    for (int x = 0; x < w; x += 8) {
        const int x1 = x >> 1;
        // Classe par paire de pixels, étendue aux 8 voies
        const v128_t c = wasm_i16x8_make(cls[x1], cls[x1], cls[x1 + 1], cls[x1 + 1],
                                         cls[x1 + 2], cls[x1 + 2], cls[x1 + 3], cls[x1 + 3]);
        const v128_t m1 = wasm_i16x8_eq(wasm_v128_and(c, one), one);
        const v128_t m2 = wasm_i16x8_eq(wasm_v128_and(c, two), two);

        v128_t acc0[2] = { wasm_i32x4_splat(params->bias[0]), wasm_i32x4_splat(params->bias[0]) };
        v128_t acc1[2] = { wasm_i32x4_splat(params->bias[1]), wasm_i32x4_splat(params->bias[1]) };
        v128_t acc2[2] = {
            wasm_i32x4_make(bias[x1], bias[x1], bias[x1 + 1], bias[x1 + 1]),
            wasm_i32x4_make(bias[x1 + 2], bias[x1 + 2], bias[x1 + 3], bias[x1 + 3]),
        };
        const v128_t m = LD(6, 0);

        // { 1, 0 }, { 0, 1 } .. { 6, 0 }, { 0, 6 }
        for (int k = 0; k < 6; k++) {
            v128_t above = LD(5 - k, 0), below = LD(7 + k, 0);
            v128_t left = LD(6, -k - 1), right = LD(6, k + 1);
            GDF_SWAP(m1, above, below, left, right);
            const GdfPair p = gdf_pair(gdf_sum_simd(above, below, params->alpha[k][0], m),
                                       gdf_sum_simd(left, right, params->alpha[k][1], m));
            if (k < 2) {
                gdf_acc(acc0, p, params->weight1[k * 3 + 0][0], params->weight1[k * 3 + 0][1]);
                gdf_acc(acc1, p, params->weight1[k * 3 + 1][0], params->weight1[k * 3 + 1][1]);
                gdf_acc(acc2, p, params->weight1[k * 3 + 2][0], params->weight1[k * 3 + 2][1]);
            } else {
                gdf_acc(acc0, p, params->weight2[0][k - 2], 0);
                gdf_acc(acc1, p, 0, params->weight2[1][k - 2]);
                if (k == 2)
                    gdf_acc(acc2, p, params->weight1[6][0], params->weight1[6][1]);
            }
        }

        // { 1, 1 }, { 1, -1 }
        {
            v128_t tl = LD(5, -1), br = LD(7, 1), tr = LD(5, 1), bl = LD(7, -1);
            GDF_SWAP(m2, tl, br, tr, bl);
            const GdfPair p = gdf_pair(gdf_sum_simd(tl, br, params->alpha[6][0], m),
                                       gdf_sum_simd(tr, bl, params->alpha[6][1], m));
            gdf_acc(acc0, p, params->weight3[0][0], params->weight3[0][1]);
            gdf_acc(acc1, p, params->weight3[1][0], params->weight3[1][1]);
        }

        // { 1, 2 }, { 1, -2 }, { 2, 1 }, { 2, -1 } : échanges dans l'ordre de la version C
        {
            v128_t ttl = LD(4, -1), bbr = LD(8, 1), tll = LD(5, -2), brr = LD(7, 2);
            v128_t ttr = LD(4, 1), bbl = LD(8, -1), trr = LD(5, 2), bll = LD(7, -2);
            GDF_SWAP(m1, ttl, bbr, tll, brr);
            GDF_SWAP(m1, ttr, bbl, trr, bll);
            GDF_SWAP(m2, ttl, bbr, ttr, bbl);
            GDF_SWAP(m2, tll, brr, trr, bll);
            gdf_acc(acc0, gdf_pair(gdf_sum_simd(ttl, bbr, params->alpha[7][0], m),
                                   gdf_sum_simd(ttr, bbl, params->alpha[7][1], m)),
                    params->weight4[0][0], params->weight4[0][1]);
            gdf_acc(acc1, gdf_pair(gdf_sum_simd(tll, brr, params->alpha[8][0], m),
                                   gdf_sum_simd(trr, bll, params->alpha[8][1], m)),
                    params->weight4[1][0], params->weight4[1][1]);
        }

        // full_idx = (q0 * 2s + q1) * 2s + q2, puis table d'erreur (lecture scalaire par voie)
        const v128_t s2 = wasm_i32x4_splat(scale * 2);
        for (int h = 0; h < 2; h++) {
            const v128_t idx = wasm_i32x4_add(
                wasm_i32x4_mul(wasm_i32x4_add(wasm_i32x4_mul(gdf_quant(acc0[h], scale), s2),
                                              gdf_quant(acc1[h], scale)), s2),
                gdf_quant(acc2[h], scale));
            int8_t *const d = dst + x + h * 4;
            d[0] = params->error_lut[wasm_i32x4_extract_lane(idx, 0)];
            d[1] = params->error_lut[wasm_i32x4_extract_lane(idx, 1)];
            d[2] = params->error_lut[wasm_i32x4_extract_lane(idx, 2)];
            d[3] = params->error_lut[wasm_i32x4_extract_lane(idx, 3)];
        }
    }
#undef LD
}
#undef GDF_SWAP
