# Security policy

av2.js parses untrusted input: fragmented MP4 segments and AV2 bitstreams fetched from the
network, decoded by C code compiled to WebAssembly. Reports about that surface are welcome.

## Supported versions

No version is published yet. Until v0.1.0, fixes land on `main`; after it, on the latest
release.

## Reporting a vulnerability

**Do not open a public GitHub issue for a security vulnerability.**

Use one of these channels:

1. **GitHub Security Advisories** (preferred):
   [report a vulnerability](https://github.com/lid-labs/av2.js/security/advisories/new)
2. **Email**: contact@developpement.ai (Lion informatique et Développement, LID)

### What to include

- Description of the vulnerability
- Steps to reproduce, with the stream or segment that triggers it if there is one
- Affected version or commit, browser and operating system
- Potential impact

### Response timeline

- **Acknowledgment**: within 48 hours
- **Initial assessment**: within 1 week
- **Fix**: depends on severity, typically within 2 weeks for critical issues

## Scope

This policy covers:

- `@av2js/core`: the WebAssembly AV2 decoder and its bindings, the fragmented MP4 demuxer, the
  AV2 → H.264 segment transcoder and its worker
- `@av2js/shaka-plugin`: the Shaka Player transmuxer
- The changes av2.js makes to its copy of dav2d (the SIMD128 kernels of `src/dav2d/src/wasm/`
  and their wiring) and the decoding API in `src/av2js/`

A vulnerability in dav2d itself, outside those changes, is best reported to
[its maintainers](https://code.videolan.org/videolan/dav2d) as well (see
`THIRD-PARTY-NOTICES.md`).
