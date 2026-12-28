/*
 * Expérience av2-js : filtrage de wiener_multi (Wiener non séparable, AV2) en WebAssembly SIMD128.
 * Inclus par looprestoration_tmpl.c, 8 bpc seulement (le 16 bpc garde la boucle C).
 * Traite 8 pixels (deux blocs 4x1 de classes différentes) par itération ; mêmes calculs entiers que
 * la version C, donc bit-exact. Quand bw est impair, les voies 4-7 lisent des octets non écrits
 * du tampon (dans ses bornes) ; elles ne se mêlent pas aux voies 0-3 et leur résultat est jeté.
 */
#include <wasm_simd128.h>

// Coefficients (c0, c1) d'un bloc, entrelacés en i16 : dot_i16x8 avec (d0, d1) donne d0*c0 + d1*c1.
static inline v128_t wn_pair(const int c0, const int c1) {
    return wasm_i32x4_splat((int32_t)((uint32_t)(uint16_t)c0 | ((uint32_t)(uint16_t)c1 << 16)));
}

// Accumule d0*f[i] + d1*f[i+1] : voies 0-3 avec les coefficients du bloc 0, 4-7 avec ceux du bloc 1.
static inline void wn_acc(v128_t acc[2], const v128_t d0, const v128_t d1,
                          const int8_t *f0, const int8_t *f1, const int i0, const int i1)
{
    const v128_t lo = wasm_i16x8_shuffle(d0, d1, 0, 8, 1, 9, 2, 10, 3, 11);
    const v128_t hi = wasm_i16x8_shuffle(d0, d1, 4, 12, 5, 13, 6, 14, 7, 15);
    acc[0] = wasm_i32x4_add(acc[0], wasm_i32x4_dot_i16x8(lo, wn_pair(f0[i0], i1 < 0 ? 0 : f0[i1])));
    acc[1] = wasm_i32x4_add(acc[1], wasm_i32x4_dot_i16x8(hi, wn_pair(f1[i0], i1 < 0 ? 0 : f1[i1])));
}

// a + b pour le tap (dy, dx) symétrique autour de ptrs[4][x].
static inline v128_t wn_tap(uint8_t *const *ptrs, const int x, const int dy, const int dx) {
    return wasm_i16x8_add(wasm_u16x8_load8x8(ptrs[4 + dy] + x + dx),
                          wasm_u16x8_load8x8(ptrs[4 - dy] + x - dx));
}

static void wiener_row_simd128(uint8_t *const dst, uint8_t *const *const ptrs,
                               const uint8_t *const classes, const unsigned skip, const int bw,
                               const int8_t (*const fu)[16], const int8_t (*const fp)[13])
{
    for (int bx = 0; bx < bw; bx += 2) {
        const int x = bx << 2;
        const int two = bx + 1 < bw;
        const int sk0 = (skip >> bx) & 1;
        const int sk1 = two ? (skip >> (bx + 1)) & 1 : 1;
        if (sk0 && sk1) continue;

        const v128_t m = wasm_u16x8_load8x8(ptrs[4] + x);
        const v128_t m2 = wasm_i16x8_shl(m, 1);
        v128_t acc[2];
        if (fu) {
            const int8_t *const f0 = fu[classes[bx]];
            const int8_t *const f1 = fu[classes[two ? bx + 1 : bx]];
            // s = (m << 7) + sum(diff * filter), diff = a + b - 2m
            acc[0] = wasm_i32x4_shl(wasm_u32x4_extend_low_u16x8(m), 7);
            acc[1] = wasm_i32x4_shl(wasm_u32x4_extend_high_u16x8(m), 7);
            for (int i = 0; i < 16; i += 2) {
                const v128_t d0 = wasm_i16x8_sub(wn_tap(ptrs, x, wiener_ns_config_y[i][0],
                                                        wiener_ns_config_y[i][1]), m2);
                const v128_t d1 = wasm_i16x8_sub(wn_tap(ptrs, x, wiener_ns_config_y[i + 1][0],
                                                        wiener_ns_config_y[i + 1][1]), m2);
                wn_acc(acc, d0, d1, f0, f1, i, i + 1);
            }
        } else {
            const int8_t *const f0 = fp[classes[bx]];
            const int8_t *const f1 = fp[classes[two ? bx + 1 : bx]];
            // s = 2m * filter[12] + sum((a + b) * filter)
            acc[0] = acc[1] = wasm_i32x4_splat(0);
            for (int i = 0; i < 12; i += 2) {
                const v128_t d0 = wn_tap(ptrs, x, pc_wiener_config[i][0], pc_wiener_config[i][1]);
                const v128_t d1 = wn_tap(ptrs, x, pc_wiener_config[i + 1][0],
                                         pc_wiener_config[i + 1][1]);
                wn_acc(acc, d0, d1, f0, f1, i, i + 1);
            }
            wn_acc(acc, m2, wasm_i16x8_splat(0), f0, f1, 12, -1);
        }
        // v = (s + 64) >> 7, puis iclip_pixel : les deux rétrécissements saturants bornent à [0, 255].
        const v128_t r = wasm_i32x4_splat(64);
        const v128_t v16 = wasm_i16x8_narrow_i32x4(wasm_i32x4_shr(wasm_i32x4_add(acc[0], r), 7),
                                                   wasm_i32x4_shr(wasm_i32x4_add(acc[1], r), 7));
        const v128_t v8 = wasm_u8x16_narrow_i16x8(v16, v16);
        if (!sk0) wasm_v128_store32_lane(dst + x, v8, 0);
        if (!sk1) wasm_v128_store32_lane(dst + x + 4, v8, 1);
    }
}
