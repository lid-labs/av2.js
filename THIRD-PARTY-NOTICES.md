# Third-party component notices

av2.js is under the MIT licence (`LICENSE`), except for the components below, which keep
their licence. These notices accompany the source code and any binary built from it.

## dav2d

- **Where**: `src/dav2d/`, compiled into the WASM binaries (`scripts/build_core_wasm.sh`).
- **Origin**: https://code.videolan.org/videolan/dav2d, commit
  `5ecf2ac5bb5e5c343de2ed41fb05d1eeed4760d9`, imported as is (tree identical to upstream).
- **av2.js modifications**: WebAssembly SIMD128 kernels (`src/dav2d/src/wasm/`) and their
  hook-up in `cdef_tmpl.c`, `looprestoration_tmpl.c` and `mc_tmpl.c`. They are distributed
  under the same BSD-2 licence as dav2d.
- **Licence**: BSD 2-Clause, full text below (copy of `src/dav2d/COPYING`).

```
Copyright © 2018-2026, VideoLAN and dav2d authors
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Emscripten and musl

The WASM binaries (`packages/core/wasm/`) embed the Emscripten 7.0.5 runtime (the `.mjs`
file and part of the `.wasm`) and the musl libc it provides. Both are under the MIT licence,
texts below (copies of Emscripten's `LICENSE` and `system/lib/libc/musl/COPYRIGHT`).
Emscripten is also available under the University of Illinois/NCSA licence. The other embedded
parts require no notice in a binary: dlmalloc is in the public domain, and
compiler-rt is under Apache 2.0 with the LLVM exception for compiled code.

```
Copyright (c) 2010-2014 Emscripten authors, see AUTHORS file.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

```
Copyright © 2005-2020 Rich Felker, et al.

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## mp4box.js

- **Where**: npm dependency of `@av2js/core` (`mp4box`, version 2.6.0 in the lockfile), included
  as is in `packages/core/dist/transcode-worker.js`; `dist/index.js` imports it without
  including it.
- **Licence**: BSD 3-Clause, text below (copy of the npm package's `LICENSE`).

```
Copyright (c) 2012. Telecom ParisTech/TSI/MM/GPAC Cyril Concolato
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:
    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above copyright
      notice, this list of conditions and the following disclaimer in the
      documentation and/or other materials provided with the distribution.
    * Neither the name of the copyright holder nor the
      names of its contributors may be used to endorse or promote products
      derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL <COPYRIGHT HOLDER> BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Shaka Player

- **Where**: peer dependency of `@av2js/shaka-plugin` (`shaka-player >=5.3`), neither included
  nor copied in the packages. Only the site assembled by `scripts/build_site.sh` ships a copy
  of it (`vendor/shaka-player/shaka-player.compiled.js`, the version pinned in
  `packages/shaka-plugin/package.json`), with its
  `LICENSE` alongside. The npm package has no NOTICE file.
- **Licence**: Apache License 2.0, https://www.apache.org/licenses/LICENSE-2.0 (full text
  in the npm package's `LICENSE`).

## Tailwind CSS

- **Where**: `site/tailwind.css`, the utility classes the website uses (not in the npm packages).
- **Origin**: output of Tailwind CSS v3.4.19 (https://tailwindcss.com), purged; its reset
  includes parts of modern-normalize (MIT, Sindre Sorhus).
- **Licence**: MIT, Copyright (c) Tailwind Labs, Inc.
  https://github.com/tailwindlabs/tailwindcss/blob/v3.4.19/LICENSE

## Tears of Steel

- **Where**: the excerpt played by the demo of the website (`streams/tos_extrait` in the site
  assembled by `scripts/build_site.sh`), versioned under `site/streams/tos_extrait`; not in the
  npm packages.
- **Origin**: Tears of Steel, (CC) Blender Foundation | mango.blender.org, re-encoded to AV2 at
  three resolutions, without sound.
- **Licence**: Creative Commons Attribution 3.0, https://creativecommons.org/licenses/by/3.0/

## AOMedia patent licence

dav2d implements the AV2 format of the Alliance for Open Media, covered by the Alliance for Open
Media Patent License 1.0. Its text is shipped at the root (`PATENTS`, copy of
`src/dav2d/doc/PATENTS`), as its clause 1.2.1 requires for sources and binaries.
