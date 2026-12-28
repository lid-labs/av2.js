# Changelog

All notable changes to this project are documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed

- The website is served from https://av2js.dev; the README files link to it.

## [0.1.0] - 2026-12-28

### Added

- `@av2js/core`: AV2 decoder (dav2d compiled to WebAssembly, single- and multi-threaded builds,
  SIMD128 kernels), fragmented MP4 demuxer, AV2 to H.264 segment transcoder on WebCodecs, worker
  and client.
- `@av2js/shaka-plugin`: Shaka Player transmuxer that plays AV2 DASH streams through the
  transcoder.
- Demo pages, browser tests (Chromium, WebKit, Firefox) and the website sources.
- README with banner, scope, how it works, browser requirements, performance and verification;
  `ROADMAP.md`, `CODE_OF_CONDUCT.md`; keywords, author and bug tracker in the package manifests;
  Tears of Steel in the third-party notices; social preview image of the website.
- Continuous integration (type check, unit tests on the fixtures, build) and Dependabot. The tests
  on the unversioned streams run only with `AV2JS_CORPUS=1`, set by `scripts/test_core_js.sh`.
- Website deployed to GitHub Pages by a workflow; the Tears of Steel excerpt of its demo is
  versioned under `site/streams/`.
- Test streams rebuilt from the repository alone: `docker/bench.Dockerfile`, `scripts/build_avm.sh`,
  `scripts/fetch_clips.sh`, `scripts/encode_edge_streams.sh`, `scripts/mp4_roundtrip.py`.
