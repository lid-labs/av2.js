/**
 * The public surface of the package (issue #31): the values each entry point exports. A name
 * added or removed here is a change of API: update docs/core-js.md with it.
 */
import { expect, test } from "vitest";

test("@av2js/core exports the documented values only", async () => {
  expect(Object.keys(await import("./index.js")).sort()).toEqual([
    "AV2Decoder",
    "Av2Error",
    "FMP4Demuxer",
    "SegmentTranscoder",
    "TranscodeClient",
    "isAv2Error",
  ]);
});

test("@av2js/core/client exports the documented values only", async () => {
  expect(Object.keys(await import("./transcode-client.js")).sort()).toEqual([
    "Av2Error",
    "TranscodeClient",
    "isAv2Error",
  ]);
});
