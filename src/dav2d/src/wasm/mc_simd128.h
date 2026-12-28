/*
 * Expérience av2-js : compensation de mouvement (prep_8tap, put_bilin) en WebAssembly SIMD128, 8 bpc.
 * Inclus par mc_tmpl.c. Blocs de largeur multiple de 8 seulement (les autres gardent le C) ;
 * mêmes calculs entiers que la version C, donc bit-exact. Lectures limitées aux pixels que lit le C.
 */
#include <wasm_simd128.h>

// Taps (c0, c1) entrelacés en i16 : dot_i16x8 avec (a, b) donne a*c0 + b*c1 en i32.
static inline v128_t mc_pair(const int c0, const int c1) {
    return wasm_i32x4_splat((int32_t)((uint32_t)(uint16_t)c0 | ((uint32_t)(uint16_t)c1 << 16)));
}

static inline void mc_acc(v128_t acc[2], const v128_t a, const v128_t b, const v128_t c) {
    acc[0] = wasm_i32x4_add(acc[0], wasm_i32x4_dot_i16x8(wasm_i16x8_shuffle(a, b, 0, 8, 1, 9, 2, 10, 3, 11), c));
    acc[1] = wasm_i32x4_add(acc[1], wasm_i32x4_dot_i16x8(wasm_i16x8_shuffle(a, b, 4, 12, 5, 13, 6, 14, 7, 15), c));
}

// (acc + rnd) >> sh, rétréci en i16 (les résultats de prep tiennent en i16, cf. PREP_BIAS = 0).
static inline v128_t mc_rnd(const v128_t acc[2], const int sh) {
    const v128_t r = wasm_i32x4_splat((1 << sh) >> 1);
    return wasm_i16x8_narrow_i32x4(wasm_i32x4_shr(wasm_i32x4_add(acc[0], r), sh),
                                   wasm_i32x4_shr(wasm_i32x4_add(acc[1], r), sh));
}

// Taps F[k0 .. k0+nk-1] sur 8 pixels u8 : le tap k lit p[(k - 3) * step]. Calcul en i16 :
// sur les 90 filtres de dav2d_mc_subpel_filters, somme des taps positifs <= 92 et des négatifs
// >= -28, donc toute somme partielle reste dans [-7140, 23460] (vérifié par bench/kernels_fuzz.c).
static inline v128_t mc_filt_u8(const uint8_t *const p, const ptrdiff_t step, const int8_t *const F,
                                const int k0, const int nk, const int sh)
{
    v128_t acc = wasm_i16x8_splat((1 << sh) >> 1);
    for (int k = k0; k < k0 + nk; k++)
        acc = wasm_i16x8_add(acc, wasm_i16x8_mul(wasm_u16x8_load8x8(p + (k - 3) * step),
                                                 wasm_i16x8_splat(F[k])));
    return wasm_i16x8_shr(acc, sh);
}

// Même chose sur des lignes i16 du tampon intermédiaire (stride 64).
static inline v128_t mc_filt_i16(const int16_t *const p, const int8_t *const F,
                                 const int k0, const int nk, const int sh)
{
    v128_t acc[2] = { wasm_i32x4_splat(0), wasm_i32x4_splat(0) };
    for (int k = k0; k < k0 + nk; k += 2)
        mc_acc(acc, wasm_v128_load(p + (k - 3) * 64), wasm_v128_load(p + (k - 2) * 64),
               mc_pair(F[k], F[k + 1]));
    return mc_rnd(acc, sh);
}

// prep_8tap_c pour w >= 8, filter_type >= 0, mx ou my non nul (8 bpc : bits = 6,
// intermediate_bits = 4, PREP_BIAS = 0). Le filtre horizontal est donc toujours à 8 taps.
static void prep_8tap_simd128(int16_t *tmp, const ptrdiff_t tmp_stride, const uint8_t *src,
                              const ptrdiff_t src_stride, const int w, int h, const int mx,
                              const int my, const int filter_type)
{
    const int8_t *const fh = mx ? dav2d_mc_subpel_filters[filter_type][mx - 1] : NULL;
    const int8_t *const fv = !my ? NULL : h > 4 ? dav2d_mc_subpel_filters[filter_type][my - 1] :
                             dav2d_mc_subpel_filters[3 + (filter_type & 1)][my - 1];
    const int vk0 = h == 4 ? 2 : 0, vnk = h == 4 ? 4 : 8;

    if (fh && fv) {
        int16_t mid[64 * (64 + 7)], *mid_ptr = mid;
        int tmp_h = h + 7;
        if (h == 4) {
            tmp_h -= 4;
            mid_ptr += 64 * 2;
            src -= src_stride;
        } else {
            src -= src_stride * 3;
        }
        do {
            for (int x = 0; x < w; x += 8)
                wasm_v128_store(mid_ptr + x, mc_filt_u8(src + x, 1, fh, 0, 8, 2));
            mid_ptr += 64;
            src += src_stride;
        } while (--tmp_h);
        mid_ptr = mid + 64 * 3;
        do {
            for (int x = 0; x < w; x += 8)
                wasm_v128_store(tmp + x, mc_filt_i16(mid_ptr + x, fv, vk0, vnk, 6));
            mid_ptr += 64;
            tmp += tmp_stride;
        } while (--h);
    } else if (fh) {
        do {
            for (int x = 0; x < w; x += 8)
                wasm_v128_store(tmp + x, mc_filt_u8(src + x, 1, fh, 0, 8, 2));
            tmp += tmp_stride;
            src += src_stride;
        } while (--h);
    } else {
        do {
            for (int x = 0; x < w; x += 8)
                wasm_v128_store(tmp + x, mc_filt_u8(src + x, src_stride, fv, vk0, vnk, 2));
            tmp += tmp_stride;
            src += src_stride;
        } while (--h);
    }
}

// 16 * a + m * (b - a) sur 8 voies i16 (|m| <= 30 : tient en i16).
static inline v128_t mc_bilin(const v128_t a, const v128_t b, const v128_t m) {
    return wasm_i16x8_add(wasm_i16x8_shl(a, 4), wasm_i16x8_mul(m, wasm_i16x8_sub(b, a)));
}

static inline void mc_store_u8(uint8_t *const dst, const v128_t v16) {
    wasm_v128_store64_lane(dst, wasm_u8x16_narrow_i16x8(v16, v16), 0);
}

// put_bilin_c pour w multiple de 8, mx ou my non nul (8 bpc, intermediate_bits = 4).
static void put_bilin_simd128(uint8_t *dst, const ptrdiff_t dst_stride, const uint8_t *src,
                              const ptrdiff_t src_stride, const int w, int h, const int mx,
                              const int my)
{
    const v128_t vmx = wasm_i16x8_splat(mx), vmy = wasm_i16x8_splat(my);
    const v128_t r8 = wasm_i16x8_splat(8);
    if (mx && my) {
        int16_t mid[64 * (64 + 7)], *mid_ptr = mid;
        int tmp_h = h + 1;
        do {
            for (int x = 0; x < w; x += 8)
                wasm_v128_store(mid_ptr + x, mc_bilin(wasm_u16x8_load8x8(src + x),
                                                      wasm_u16x8_load8x8(src + x + 1), vmx));
            mid_ptr += 64;
            src += src_stride;
        } while (--tmp_h);
        // (16 * m0 + my * (m1 - m0) + 128) >> 8 en i32 : 16 * m0 dépasse i16
        const v128_t c = mc_pair(16, my), r = wasm_i32x4_splat(128);
        mid_ptr = mid;
        do {
            for (int x = 0; x < w; x += 8) {
                const v128_t m0 = wasm_v128_load(mid_ptr + x);
                const v128_t d = wasm_i16x8_sub(wasm_v128_load(mid_ptr + 64 + x), m0);
                v128_t acc[2] = { r, r };
                mc_acc(acc, m0, d, c);
                mc_store_u8(dst + x, wasm_i16x8_narrow_i32x4(wasm_i32x4_shr(acc[0], 8),
                                                              wasm_i32x4_shr(acc[1], 8)));
            }
            mid_ptr += 64;
            dst += dst_stride;
        } while (--h);
    } else if (mx) {
        do {
            for (int x = 0; x < w; x += 8) {
                const v128_t px = mc_bilin(wasm_u16x8_load8x8(src + x),
                                           wasm_u16x8_load8x8(src + x + 1), vmx);
                mc_store_u8(dst + x, wasm_i16x8_shr(wasm_i16x8_add(px, r8), 4));
            }
            dst += dst_stride;
            src += src_stride;
        } while (--h);
    } else {
        do {
            for (int x = 0; x < w; x += 8) {
                const v128_t px = mc_bilin(wasm_u16x8_load8x8(src + x),
                                           wasm_u16x8_load8x8(src + src_stride + x), vmy);
                mc_store_u8(dst + x, wasm_i16x8_shr(wasm_i16x8_add(px, r8), 4));
            }
            dst += dst_stride;
            src += src_stride;
        } while (--h);
    }
}
