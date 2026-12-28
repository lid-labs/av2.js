# Roadmap

av2.js is at v0.1.0. This page says what is planned, in the order it is likely to happen.
Nothing here is a promise of a date.

## Next

- Serve the website from https://av2js.dev (it is online at https://lid-labs.github.io/av2.js/).
- Demo streams (Tears of Steel) that anyone can rebuild: the scripts that encoded them are not
  published yet.
- Browser tests in the continuous integration, which today runs the unit tests alone.

## After

- 10-bit streams, then chroma formats other than 4:2:0. Both are refused with a typed error
  today.
- Audio and video multiplexed in one representation.
- A test of the cohabitation with the hevc.js Shaka plugin using the real package (tested with
  a stand-in plugin so far).
- Other players, once the Shaka Player plugin has been used outside the project.

## Not planned

- Replacing a browser's own AV2 decoder: av2.js is for the browsers that do not have one.
- Encoding AV2 in the browser.

Ideas and requests are welcome in the
[discussions](https://github.com/lid-labs/av2.js/discussions).
