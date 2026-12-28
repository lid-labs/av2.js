// Decoding API of av2.js on top of dav2d, called from JavaScript (WASM binaries of
// scripts/build_core_wasm.sh). Input: timestamped samples; output: compact 8-bit I420
// frames (Y, then U, then V, without padding), in display order, with
// the timestamp of the sample that contained the frame: its cts in MP4, where a sample carries
// one frame (docs/core-wasm.md).
//
// Usage: create; for each sample, send then get_picture until 0; before a key frame
// (closed-GOP segment), drain then get_picture until 0: all pending frames come out,
// including those the next segment would have displayed, hence the closed-GOP boundary.
// reset (dav2d_flush) drops everything: seek, or recovery after an error.
// Negative return codes: dav2d errors (-errno, or DAV2D_EOF if the API calls are mis-sequenced).
// Refused, with a code of our own that JavaScript maps to a typed error (they stay clear of the
// errno range): AV2JS_ERR_BIT_DEPTH for anything but 8-bit (dav2d refuses it first, the binary
// being 8-bit only), AV2JS_ERR_CHROMA for anything but 4:2:0.
// The conformance window (cropping) of the sequence header is applied here: dav2d parses it but
// outputs the whole coded frame, whereas avmdec outputs the window.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <dav2d/dav2d.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#include <unistd.h>
#define EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define EXPORT
#endif

// Bound on the thread count: PTHREAD_POOL_SIZE of the multi-thread binary. Beyond it, emscripten
// would have to create workers on the fly, which a thread blocked in a wait does not allow.
#define AV2JS_MAX_THREADS 8

// Kept in sync with packages/core/src/decoder.ts
#define AV2JS_ERR_BIT_DEPTH (-1001)
#define AV2JS_ERR_CHROMA (-1002)

// dav2d returns ENOPROTOOPT in one place only: a bit depth the build does not include
static int map_error(int r) { return r == DAV2D_ERR(ENOPROTOOPT) ? AV2JS_ERR_BIT_DEPTH : r; }

typedef struct Av2jsDecoder {
    Dav2dContext *c;
    Dav2dData pending;      // sample refused by dav2d (EAGAIN), sent again by get_picture
    int drain;              // 0; 1 requested, not yet passed on (pending first); 2 in progress,
                            // until get_picture's DAV2D_EOF (dav2d refuses any send before)
    uint8_t *frame;         // last output frame, compact I420
    size_t frame_cap;
    int width, height;
    int color;              // colour description of the last picture, packed (av2js_frame_color)
    double timestamp;
} Av2jsDecoder;

// Highest end of the heap seen so far, in bytes from the start of the linear memory: static
// data, stacks and every allocation fit below it, so it is the memory the module really needs
// (docs/memory.md). Sampled at each API call; shared by all the decoders of a module.
static double memory_peak;
static void note_memory(void) {
#ifdef __EMSCRIPTEN__
    const double end = (double)(uintptr_t)sbrk(0);
    if (end > memory_peak) memory_peak = end;
#endif
}
EXPORT double av2js_memory_peak(void) { note_memory(); return memory_peak; }

EXPORT Av2jsDecoder *av2js_decoder_create(int threads) {
    Av2jsDecoder *d = calloc(1, sizeof(*d));
    if (!d) return NULL;
    Dav2dSettings s;
    dav2d_default_settings(&s);
    s.n_threads = threads < 1 ? 1 : threads > AV2JS_MAX_THREADS ? AV2JS_MAX_THREADS : threads;
    if (dav2d_open(&d->c, &s) < 0) { free(d); return NULL; }
    return d;
}

// Copies the sample. timestamp: finite integer (container unit), exact up to 2^53.
// A sample still pending must go through first: call get_picture until 0.
EXPORT int av2js_decoder_send(Av2jsDecoder *d, const uint8_t *buf, int size, double timestamp) {
    if (size <= 0) return DAV2D_ERR(EINVAL);
    if (d->pending.sz || d->drain) return DAV2D_ERR(EAGAIN);
    Dav2dData data = { 0 };
    uint8_t *p = dav2d_data_create(&data, (size_t)size);
    if (!p) return DAV2D_ERR(ENOMEM);
    memcpy(p, buf, (size_t)size);
    data.m.timestamp = (int64_t)timestamp;
    const int r = dav2d_send_data(d->c, &data);   // success: dav2d takes the reference
    if (r == DAV2D_ERR(EAGAIN)) { d->pending = data; return 0; }
    if (r < 0) dav2d_data_unref(&data);
    note_memory();
    return r < 0 ? map_error(r) : 0;
}

EXPORT void av2js_decoder_drain(Av2jsDecoder *d) { if (!d->drain) d->drain = 1; }

static int copy_picture(Av2jsDecoder *d, const Dav2dPicture *pic) {
    if (pic->p.bpc != 8) return AV2JS_ERR_BIT_DEPTH;
    if (pic->p.layout != DAV2D_PIXEL_LAYOUT_I420) return AV2JS_ERR_CHROMA;
    // Conformance window: offsets in luma samples of the largest frame of the sequence, scaled
    // to this frame; chroma starts at half the luma offset (same output as avmdec, checked on
    // packages/core/fixtures/crop_*.mp4).
    int x0 = 0, y0 = 0, w = pic->p.w, h = pic->p.h;
    const Dav2dSequenceHeader *const seq = pic->seq_hdr;
    if (seq->crop.enabled) {
        const uint64_t l = (uint64_t)seq->crop.left * w / seq->max_width;
        const uint64_t r = (uint64_t)seq->crop.right * w / seq->max_width;
        const uint64_t t = (uint64_t)seq->crop.top * h / seq->max_height;
        const uint64_t b = (uint64_t)seq->crop.bottom * h / seq->max_height;
        if (l + r >= (uint64_t)w || t + b >= (uint64_t)h) return DAV2D_ERR(EINVAL);
        x0 = (int)l; y0 = (int)t; w -= (int)(l + r); h -= (int)(t + b);
    }
    const int cw = (w + 1) >> 1, ch = (h + 1) >> 1;
    const size_t need = (size_t)w * h + 2 * (size_t)cw * ch;
    if (need > d->frame_cap) {
        uint8_t *f = realloc(d->frame, need);
        if (!f) return DAV2D_ERR(ENOMEM);
        d->frame = f;
        d->frame_cap = need;
    }
    uint8_t *dst = d->frame;
    const uint8_t *src = (const uint8_t *)pic->data[0] + y0 * pic->stride[0] + x0;
    for (int y = 0; y < h; y++, dst += w, src += pic->stride[0]) memcpy(dst, src, w);
    for (int pl = 1; pl <= 2; pl++) {
        src = (const uint8_t *)pic->data[pl] + (y0 >> 1) * pic->stride[1] + (x0 >> 1);
        for (int y = 0; y < ch; y++, dst += cw, src += pic->stride[1]) memcpy(dst, src, cw);
    }
    d->width = w;
    d->height = h;
    // Colour description of the content interpretation OBU; without one, everything unspecified
    const Dav2dContentInterpretation *const ci = pic->ci;
    d->color = ci && ci->color_description_present
        ? ci->color.pri | ci->color.trc << 8 | ci->color.mtrx << 16 | (ci->color.range ? 1 << 24 : 0)
        : DAV2D_COLOR_PRI_UNKNOWN | DAV2D_TRC_UNKNOWN << 8 | DAV2D_MC_UNKNOWN << 16;
    d->timestamp = (double)pic->m.timestamp;
    return 0;
}

// 1: a frame is ready (av2js_frame_*); 0: nothing for now, or drain finished; < 0.
EXPORT int av2js_decoder_get_picture(Av2jsDecoder *d) {
    for (;;) {
        int refused = 0;   // pending refused again: dav2d must make progress, otherwise we return
        if (d->pending.sz) {
            const int r = dav2d_send_data(d->c, &d->pending);
            if (r < 0 && r != DAV2D_ERR(EAGAIN)) { dav2d_data_unref(&d->pending); return map_error(r); }
            refused = r == DAV2D_ERR(EAGAIN);
        }
        if (!d->pending.sz && d->drain == 1) {
            dav2d_send_data(d->c, NULL);   // dav2d drain mode, which it leaves on its own at DAV2D_EOF
            d->drain = 2;
        }
        Dav2dPicture pic = { 0 };
        const int r = dav2d_get_picture(d->c, &pic);
        if (r == 0) {
            const int e = copy_picture(d, &pic);
            note_memory();   // before the picture goes back to dav2d
            dav2d_picture_unref(&pic);
            return e < 0 ? e : 1;
        }
        if (r == DAV2D_EOF) { d->drain = 0; return 0; }
        if (r != DAV2D_ERR(EAGAIN)) return map_error(r);
        // EAGAIN: loop again if a send remains to be done and dav2d still accepts one
        if (refused) return r;
        if (!d->pending.sz && d->drain != 1) return 0;
    }
}

EXPORT const uint8_t *av2js_frame_data(const Av2jsDecoder *d) { return d->frame; }
EXPORT int av2js_frame_width(const Av2jsDecoder *d) { return d->width; }
EXPORT int av2js_frame_height(const Av2jsDecoder *d) { return d->height; }
EXPORT double av2js_frame_timestamp(const Av2jsDecoder *d) { return d->timestamp; }
// CICP code points (ITU-T H.273) of the last picture: primaries in bits 0-7, transfer in 8-15,
// matrix in 16-23, full range in bit 24. 2 means unspecified.
EXPORT int av2js_frame_color(const Av2jsDecoder *d) { return d->color; }

// Seek or recovery after an error: references, frames and pending sample are dropped.
// After an error, av2js_frame_* still return the previous frame.
EXPORT void av2js_decoder_reset(Av2jsDecoder *d) {
    if (d->pending.sz) dav2d_data_unref(&d->pending);
    d->drain = 0;
    dav2d_flush(d->c);
}

EXPORT void av2js_decoder_destroy(Av2jsDecoder *d) {
    if (!d) return;
    if (d->pending.sz) dav2d_data_unref(&d->pending);
    dav2d_close(&d->c);
    free(d->frame);
    free(d);
}

EXPORT const char *av2js_dav2d_version(void) { return dav2d_version(); }
