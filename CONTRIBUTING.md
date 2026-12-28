# Contributing to av2.js

## Development setup

The build and the tests run in Docker images. You need Docker, git and, for some scripts,
`python3` on the host.

```bash
git clone https://github.com/lid-labs/av2.js.git
cd av2.js
docker build -t av2-node -f docker/node.Dockerfile docker   # Node, pnpm: packages and tests
docker build -t av2-wasm -f docker/wasm.Dockerfile docker   # Emscripten: the decoder
```

The WebAssembly decoder is committed in `packages/core/wasm/` (`st` for one thread, `mt` for
threads), so the JavaScript packages build and test without the second image.

### Test streams

The repository versions only small fixtures (`packages/core/fixtures/`). The end-to-end tests
read AV2 streams from `work/`, which git ignores. The "Reproduce" section of
`docs/core-js.md` rebuilds them (AVM reference encoder, about an hour); the Tears of Steel demo
streams of `docs/content.md` cannot be rebuilt from the repository yet.

Without these streams, `pnpm test` runs the unit tests on the fixtures alone, as the continuous
integration does, and reports the corpus tests as skipped. `scripts/test_core_js.sh` sets
`AV2JS_CORPUS=1`: it then fails if a stream is missing.

### Tests

```bash
scripts/test_core_js.sh            # @av2js/core: typecheck, vitest, build, tarball content
scripts/test_shaka_plugin.sh       # @av2js/shaka-plugin: same
scripts/test_shaka_browser.sh      # the Shaka demo in Chromium, Firefox and WebKit (Playwright)
scripts/test_transcode_browser.sh  # the transcoder alone, same three browsers
scripts/test_colour_browser.sh     # colour signalling, same three browsers
scripts/test_site_browser.sh       # the website and its live demo, same three browsers
```

The browser scripts need the packages built by the first two. All but the plugin script write
their results as JSONL under `docs/results/`, named after the day: commit that file only when
the run is a measurement you mean to record.

### Changing the decoder

`src/dav2d/` is a copy of dav2d; the av2.js changes are the SIMD128 kernels in
`src/dav2d/src/wasm/`, their wiring in `cdef_tmpl.c`, `looprestoration_tmpl.c` and `mc_tmpl.c`,
and the API in `src/av2js/`. After any change under `src/`:

```bash
scripts/build_core_wasm.sh
```

It tests the kernels against the C code of dav2d (GDF excepted), rebuilds both binaries, decodes
every stream of `work/streams` and compares the hashes with the reference decoder (avmdec), then
replaces the binaries of `packages/core/wasm/` if they differ. Commit them with your change.

## Rules of the project

- No claim of success without a test or a measurement that was run.
- The decoder is bit-exact with the reference decoder: a change that moves a hash is a bug.
- Measurements go to versioned files under `docs/`, with the date, the machine, the versions
  and the settings.
- Do not copy code from another project without saying so in the pull request, with its
  licence. Third-party code is listed in `THIRD-PARTY-NOTICES.md`.

## Pull requests

1. Create a branch named `<type>/<slug>` (`feat/…`, `fix/…`, `docs/…`).
2. Make small commits, following [Conventional Commits](https://www.conventionalcommits.org/).
3. Run the tests that cover your change and say which ones in the pull request.
4. Add a line to `CHANGELOG.md` for a feature or a fix.
5. Open the pull request against `main`.

## Reporting bugs

Open an issue at https://github.com/lid-labs/av2.js/issues with:

- Steps to reproduce
- Expected and actual behaviour
- Browser, operating system and device
- The stream, or a way to produce it, when the bug depends on one

For a security vulnerability, follow [SECURITY.md](SECURITY.md) instead.
