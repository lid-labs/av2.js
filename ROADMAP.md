# Roadmap

av2.js is in pre-release. This page says what is planned, in the order it is likely to happen.
Nothing here is a promise of a date.

## Towards v0.1.0

- Publish `@av2js/core` and `@av2js/shaka-plugin` on npm.
- Put the website and its live demo online at https://av2js.dev.
- Continuous integration on the versioned fixtures, so that every pull request is tested.
- Test streams that anyone can rebuild or download: today the end-to-end tests read streams
  that the repository does not version.

## After

- 10-bit streams, then chroma formats other than 4:2:0. Both are refused with a typed error
  today.
- Audio and video multiplexed in one representation.
- A test of the cohabitation with the hevc.js Shaka plugin using the real package (tested with
  a stand-in plugin so far).
- Other players, once the Shaka Player plugin has been used outside the project.

## Not planned

- A native-speed decoder: where a browser decodes AV2 itself, the plugin stays out of the way.
- Encoding AV2 in the browser.

Ideas and requests are welcome in the
[discussions](https://github.com/lid-labs/av2.js/discussions).
