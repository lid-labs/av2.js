# Changelog

All notable changes to this project are documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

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
