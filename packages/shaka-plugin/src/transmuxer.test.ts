/**
 * Av2Transmuxer and registerAv2Transmuxer, without a browser: fake worker client, fake
 * TransmuxerEngine that stores plugins like Shaka 5.3.10 (type without parameters + priority).
 */
import { expect, test } from "vitest";
import { Av2Error, isAv2Error } from "@av2js/core/client";
import type { TranscodedSegment } from "@av2js/core/client";
import { AV2_MIME_TYPE, Av2Transmuxer, DECLARED_CODECS, registerAv2Transmuxer } from "./index.js";

const MIME = 'video/mp4; codecs="av02.0004M"';

class FakeClient {
  calls: string[] = [];
  inits = 0;
  closed = false;
  fail: string | Error | null = null;
  async init(init: Uint8Array) {
    this.calls.push(`init:${init.length}`);
    // The first segment after each init carries the H.264 init, like SegmentTranscoder
    this.inits++;
    this.pendingInit = true;
    return { binary: "mt" as const, threads: 4 };
  }
  private pendingInit = false;
  async transcode(segment: Uint8Array): Promise<TranscodedSegment | null> {
    this.calls.push(`segment:${segment[0]}`);
    if (this.fail) throw typeof this.fail === "string" ? new Error(this.fail) : this.fail;
    if (segment[0] === 0) return null;
    const init = this.pendingInit ? Uint8Array.of(0xaa, this.inits) : null;
    this.pendingInit = false;
    return { init, codec: "avc1.640c20", segment: Uint8Array.of(0xbb, segment[0]!), frames: 16, dropped: 0, memoryPeak: 0, memorySize: 0, decodeMs: 1, totalMs: 2 };
  }
  async reset() {
    this.calls.push("reset");
  }
  close() {
    this.closed = true;
  }
}

function setup() {
  const clients: FakeClient[] = [];
  const urls: unknown[] = [];
  const t = new Av2Transmuxer(MIME, { workerUrl: "w.js", threads: 4 }, (url) => {
    urls.push(url);
    const c = new FakeClient();
    clients.push(c);
    return c;
  });
  return { t, clients, urls };
}

const ref = (startTime: number, endTime: number) => ({ startTime, endTime });

test("isSupported and convertCodecs: AV2 video only, constant H.264 codecs", () => {
  const { t } = setup();
  expect(t.isSupported(MIME)).toBe(true);
  expect(t.isSupported(MIME, "video")).toBe(true);
  expect(t.isSupported("video/mp4; codecs=av02.0005M")).toBe(true);
  expect(t.isSupported(MIME, "audio")).toBe(false);
  expect(t.isSupported('video/mp4; codecs="av02.0004M,mp4a.40.2"')).toBe(false);
  expect(t.isSupported('video/mp4; codecs="hvc1.1.6.L93.B0"')).toBe(false);
  expect(t.isSupported('video/webm; codecs="av02.0004M"')).toBe(false);
  expect(t.convertCodecs("video", MIME)).toBe(`video/mp4; codecs="${DECLARED_CODECS}"`);
  expect(t.convertCodecs("video", 'video/mp4; codecs="avc1.640028"')).toBe('video/mp4; codecs="avc1.640028"');
  expect(t.getOriginalMimeType()).toBe(MIME);
});

test("constructor and probes have no effect: no worker before the first transmux", () => {
  const { t, clients } = setup();
  t.isSupported(MIME);
  t.convertCodecs("video", MIME);
  t.destroy();
  expect(clients).toHaveLength(0);
});

test("init → empty buffer; first media → {data, init}; next ones → media only", async () => {
  const { t, clients, urls } = setup();
  expect(await t.transmux(Uint8Array.of(1, 2, 3), null, null)).toEqual(new Uint8Array(0));
  expect(urls).toEqual(["w.js"]);
  expect(await t.transmux(Uint8Array.of(5), null, ref(0, 1))).toEqual({ data: Uint8Array.of(0xbb, 5), init: Uint8Array.of(0xaa, 1) });
  expect(await t.transmux(Uint8Array.of(6), null, ref(1, 2))).toEqual(Uint8Array.of(0xbb, 6));
  expect(clients[0]!.calls).toEqual(["init:3", "segment:5", "segment:6"]);
});

test("ArrayBuffer and offset view accepted", async () => {
  const { t, clients } = setup();
  await t.transmux(Uint8Array.of(1, 2).buffer, null, null);
  const big = Uint8Array.of(9, 9, 7, 9);
  await t.transmux(big.subarray(2, 3), null, ref(0, 1));
  expect(clients[0]!.calls).toEqual(["init:2", "segment:7"]);
});

test("seek: reset beyond a 1 ms gap, not below", async () => {
  const { t, clients } = setup();
  await t.transmux(Uint8Array.of(1), null, null);
  await t.transmux(Uint8Array.of(5), null, ref(0, 0.64));
  await t.transmux(Uint8Array.of(6), null, ref(0.6405, 1.28)); // Shaka rounding: contiguous
  await t.transmux(Uint8Array.of(7), null, ref(0, 0.64)); // back to the start
  await t.transmux(Uint8Array.of(8), null, ref(1.92, 2.4)); // forward seek
  expect(clients[0]!.calls).toEqual(["init:1", "segment:5", "segment:6", "reset", "segment:7", "reset", "segment:8"]);
});

test("same init sent again: transcoder kept, already produced H.264 init returned", async () => {
  const { t, clients } = setup();
  await t.transmux(Uint8Array.of(1, 2), null, null);
  // Before any segment: nothing to return yet
  expect(await t.transmux(Uint8Array.of(1, 2), null, null)).toEqual(new Uint8Array(0));
  await t.transmux(Uint8Array.of(5), null, ref(0, 1));
  const again = await t.transmux(Uint8Array.of(1, 2), null, null);
  expect(again).toEqual(Uint8Array.of(0xaa, 1));
  expect(clients).toHaveLength(1);
  expect(clients[0]!.calls).toEqual(["init:2", "segment:5"]);
});

test("different init (other representation): new transcoder, H.264 init emitted again", async () => {
  const { t, clients } = setup();
  await t.transmux(Uint8Array.of(1), null, null);
  await t.transmux(Uint8Array.of(5), null, ref(0, 1));
  await t.transmux(Uint8Array.of(2, 2), null, null);
  // First segment after the change: no reset, the init follows
  expect(await t.transmux(Uint8Array.of(6), null, ref(1, 2))).toEqual({ data: Uint8Array.of(0xbb, 6), init: Uint8Array.of(0xaa, 2) });
  expect(clients).toHaveLength(1);
  expect(clients[0]!.calls).toEqual(["init:1", "segment:5", "init:2", "segment:6"]);
});

test("segment with no frame: empty buffer (Shaka does not append it)", async () => {
  const { t } = setup();
  await t.transmux(Uint8Array.of(1), null, null);
  expect(await t.transmux(Uint8Array.of(0), null, ref(0, 1))).toEqual(new Uint8Array(0));
});

test("errors: media before init, worker error passed up", async () => {
  const { t, clients } = setup();
  await expect(t.transmux(Uint8Array.of(5), null, ref(0, 1))).rejects.toThrow(/before the init segment/);
  await t.transmux(Uint8Array.of(1), null, null);
  clients[0]!.fail = "out of order";
  await expect(t.transmux(Uint8Array.of(5), null, ref(0, 1))).rejects.toThrow("out of order");
});

test("destroy closes the worker", async () => {
  const { t, clients } = setup();
  await t.transmux(Uint8Array.of(1), null, null);
  t.destroy();
  expect(clients[0]!.closed).toBe(true);
});

/** Stores plugins like Shaka 5.3.10: key = type without parameters + priority. */
function fakeShaka() {
  const map = new Map<string, () => unknown>();
  const key = (mime: string, p: number) => `${mime.toLowerCase().split(";")[0]}-${p}`;
  const PluginPriority = { FALLBACK: 1, PREFERRED_SECONDARY: 2, PREFERRED: 3, APPLICATION: 4 };
  const engine = {
    PluginPriority,
    registerTransmuxer: (m: string, f: () => unknown, p: number) => void map.set(key(m, p), f),
    unregisterTransmuxer: (m: string, p: number) => void map.delete(key(m, p)),
    // Like findTransmuxer: from the highest priority to the lowest, first one that accepts
    find(mime: string) {
      for (const p of [4, 3, 2, 1]) {
        const f = map.get(key(mime, p));
        const t = f?.() as { isSupported(m: string): boolean } | undefined;
        if (t?.isSupported(mime)) return t;
      }
      return null;
    },
  };
  return { shaka: { transmuxer: { TransmuxerEngine: engine } }, engine, map };
}

class HevcLike {
  isSupported(m: string) {
    return /codecs="?(hev1|hvc1)/.test(m);
  }
}

test("registration: video/mp4 at PREFERRED, coexists with a video/mp4 plugin at APPLICATION", () => {
  const { shaka, engine, map } = fakeShaka();
  // Before and after: the order changes nothing, the slots differ
  engine.registerTransmuxer('video/mp4; codecs="hvc1"', () => new HevcLike(), 4);
  const h = registerAv2Transmuxer(shaka, { workerUrl: "w.js" });
  expect(h.priority).toBe(3);
  expect([...map.keys()].sort()).toEqual(["video/mp4-3", "video/mp4-4"]);
  expect(engine.find(MIME)).toBeInstanceOf(Av2Transmuxer);
  expect(engine.find('video/mp4; codecs="hvc1.1.6.L93.B0"')).toBeInstanceOf(HevcLike);
  h.unregister();
  expect(engine.find(MIME)).toBeNull();
  expect(engine.find('video/mp4; codecs="hvc1.1.6.L93.B0"')).toBeInstanceOf(HevcLike);
});

test("registration: chosen priority, registered type, configuration errors", () => {
  const { shaka, map } = fakeShaka();
  const h = registerAv2Transmuxer(shaka, { workerUrl: "w.js", priority: 2 });
  expect([...map.keys()]).toEqual(["video/mp4-2"]);
  expect(AV2_MIME_TYPE).toBe('video/mp4; codecs="av02"');
  h.unregister();
  expect(map.size).toBe(0);
  expect(() => registerAv2Transmuxer({} as never, { workerUrl: "w.js" })).toThrow(/TransmuxerEngine/);
  expect(() => registerAv2Transmuxer(shaka, {} as never)).toThrow(/workerUrl/);
});

test("transcoding failure: critical Shaka error 3018, original error in data[0]", async () => {
  const { shaka, engine } = fakeShaka();
  class ShakaError {
    data: unknown[];
    constructor(readonly severity: number, readonly category: number, readonly code: number, ...data: unknown[]) {
      this.data = data;
    }
    static Severity = { RECOVERABLE: 1, CRITICAL: 2 };
    static Category = { MEDIA: 3 };
    static Code = { TRANSMUXING_FAILED: 3018 };
  }
  const client = new FakeClient();
  registerAv2Transmuxer({ ...shaka, util: { Error: ShakaError } }, { workerUrl: "w.js", createClient: () => client });
  const t = engine.find(MIME) as Av2Transmuxer;
  await t.transmux(Uint8Array.of(1), null, null);
  client.fail = "WebCodecs VideoEncoder gave no answer for 10 s";
  const e = (await t.transmux(Uint8Array.of(2), null, ref(0, 1)).catch((x: unknown) => x)) as ShakaError;
  expect(e).toBeInstanceOf(ShakaError);
  expect([e.severity, e.category, e.code]).toEqual([2, 3, 3018]);
  expect((e.data[0] as Error).message).toMatch(/no answer for 10 s/);

  // A refused stream: the Av2Error of the worker stays in data[0], with its code
  client.fail = new Av2Error("unsupported-bit-depth", "AV2 stream is not 8-bit: only 8-bit streams are supported");
  const refused = (await t.transmux(Uint8Array.of(3), null, ref(1, 2)).catch((x: unknown) => x)) as ShakaError;
  expect(refused.code).toBe(3018);
  expect(isAv2Error(refused.data[0])).toBe(true);
  expect(refused.data[0]).toMatchObject({ code: "unsupported-bit-depth", message: expect.stringContaining("8-bit") });
});

test("without shaka.util.Error (fake shaka): the error is passed up as is", async () => {
  const { t, clients } = setup();
  await t.transmux(Uint8Array.of(1), null, null);
  clients[0]!.fail = "boom";
  await expect(t.transmux(Uint8Array.of(2), null, ref(0, 1))).rejects.toThrow(/^boom$/);
});
