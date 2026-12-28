/**
 * Public API of `@av2js/core`, documented in docs/core-js.md. What is not exported here is
 * internal and may change without notice; public-api.test.ts holds the list.
 */
export { AV2Decoder } from "./decoder.js";
export type { Binary, ColorDescription, DecodedFrame, DecoderOptions } from "./decoder.js";
export { FMP4Demuxer } from "./fmp4-demuxer.js";
export type { Av2Sample, Av2Track } from "./fmp4-demuxer.js";
export { SegmentTranscoder } from "./segment-transcoder.js";
export type { TranscodedSegment, TranscoderOptions } from "./segment-transcoder.js";
export { TranscodeClient } from "./transcode-client.js";
export type { WorkerTranscoderOptions } from "./transcode-client.js";
export { Av2Error, isAv2Error } from "./errors.js";
export type { Av2ErrorCode } from "./errors.js";
