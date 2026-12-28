// 32-bit FNV-1a hash of a file, the same as the picture hash of the native benchmark harness (not
// published) over all frames: on a raw .yuv (Y, U, V per frame, visible area), the two agree.
#include <stdint.h>
#include <stdio.h>

int main(int argc, char **argv) {
    if (argc != 2) { fprintf(stderr, "usage: %s <file>\n", argv[0]); return 2; }
    FILE *f = fopen(argv[1], "rb");
    if (!f) { perror(argv[1]); return 2; }
    uint32_t h = 2166136261u;
    unsigned char buf[1 << 16];
    size_t n;
    while ((n = fread(buf, 1, sizeof buf, f)) > 0)
        for (size_t i = 0; i < n; i++) h = (h ^ buf[i]) * 16777619u;
    const int err = ferror(f);
    fclose(f);
    if (err) { perror(argv[1]); return 2; }
    printf("%08x\n", h);
    return 0;
}
