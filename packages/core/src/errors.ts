/**
 * Typed errors of av2.js. `code` tells a stream the decoder refuses from a failure:
 * - `unsupported-bit-depth`: the stream is not 8-bit (the binaries are built 8-bit only);
 * - `unsupported-chroma-format`: the stream is not 4:2:0;
 * - `unsupported-dimensions`: the displayed picture has an odd width or height;
 * - `decode-error`: dav2d failed on the data (corrupted or truncated stream);
 * - `invalid-container`: the MP4 is malformed (init or media segment); `reset()` the demuxer or
 *   the transcoder before the next segment.
 *
 * `@av2js/core` and `@av2js/core/client` each bundle this class, and an error that crossed the
 * worker boundary is rebuilt by the client: test with `isAv2Error`, not `instanceof`.
 */
export type Av2ErrorCode =
  | "unsupported-bit-depth"
  | "unsupported-chroma-format"
  | "unsupported-dimensions"
  | "decode-error"
  | "invalid-container";

export class Av2Error extends Error {
  override readonly name = "Av2Error";

  constructor(
    readonly code: Av2ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function isAv2Error(error: unknown): error is Av2Error {
  return error instanceof Error && error.name === "Av2Error" && typeof (error as Av2Error).code === "string";
}
