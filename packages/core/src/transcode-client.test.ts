/**
 * TranscodeClient on a fake Worker: replies matched by id, errors, buffers
 * copied before transfer, measurement.
 */
import { afterEach, expect, test, vi } from "vitest";
import { Av2Error, isAv2Error, TranscodeClient } from "./transcode-client.js";

interface Sent { msg: Record<string, unknown>; transfer: Transferable[] }

let last: FakeWorker;
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  sent: Sent[] = [];
  terminated = false;
  constructor(readonly url: unknown, readonly opts: unknown) { last = this; }
  postMessage(msg: Record<string, unknown>, transfer: Transferable[]) { this.sent.push({ msg, transfer }); }
  terminate() { this.terminated = true; }
  reply(data: Record<string, unknown>) { this.onmessage?.({ data }); }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function client() {
  vi.stubGlobal("Worker", FakeWorker);
  const c = new TranscodeClient("w.js");
  return { c, w: last };
}

test("module worker, replies matched by id even out of order", async () => {
  const { c, w } = client();
  expect(w.opts).toEqual({ type: "module" });
  const a = c.transcode(Uint8Array.of(1));
  const b = c.transcode(Uint8Array.of(2));
  const [ida, idb] = w.sent.map((s) => s.msg.id);
  w.reply({ type: "segment", id: idb, result: { frames: 2 } });
  w.reply({ type: "segment", id: ida, result: null });
  expect(await a).toBeNull();
  expect(await b).toEqual({ frames: 2 });
});

test("buffer copied before transfer: the caller's one stays intact", async () => {
  const { c, w } = client();
  const data = Uint8Array.of(7, 8, 9);
  const p = c.init(data, { threads: 2 });
  const { msg, transfer } = w.sent[0]!;
  expect(msg).toMatchObject({ type: "init", options: { threads: 2 } });
  expect(transfer).toEqual([msg.init]);
  expect(msg.init).not.toBe(data.buffer);
  expect([...new Uint8Array(msg.init as ArrayBuffer)]).toEqual([7, 8, 9]);
  w.reply({ type: "ready", id: msg.id, binary: "mt", threads: 2 });
  expect(await p).toEqual({ binary: "mt", threads: 2 });
});

test("worker error: only the matching call is rejected", async () => {
  const { c, w } = client();
  const a = c.reset();
  const b = c.reset();
  w.reply({ type: "error", id: w.sent[0]!.msg.id, message: "boum" });
  w.reply({ type: "done", id: w.sent[1]!.msg.id });
  await expect(a).rejects.toThrow("boum");
  await expect(b).resolves.toBeUndefined();
});

test("worker error with a code: rejected as an Av2Error carrying it", async () => {
  const { c, w } = client();
  const p = c.transcode(Uint8Array.of(1));
  w.reply({ type: "error", id: w.sent[0]!.msg.id, message: "AV2 stream is not 4:2:0", code: "unsupported-chroma-format" });
  const error = await p.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(Av2Error);
  expect(isAv2Error(error)).toBe(true);
  expect(error).toMatchObject({ code: "unsupported-chroma-format", message: "AV2 stream is not 4:2:0" });
});

test("worker load failure: pending and later calls rejected", async () => {
  const { c, w } = client();
  const a = c.reset();
  w.onerror?.({ message: "404", preventDefault() {} });
  await expect(a).rejects.toThrow(/404/);
  await expect(c.reset()).rejects.toThrow(/404/);
});

test("init without an answer: rejected after 30 s, worker terminated, later calls rejected (issue #75)", async () => {
  vi.useFakeTimers();
  const { c, w } = client();
  const p = c.init(Uint8Array.of(1));
  const settled = vi.fn();
  p.then(settled, settled);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(settled).not.toHaveBeenCalled();
  expect(w.terminated).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await expect(p).rejects.toThrow("no answer to init after 30 s");
  expect(w.terminated).toBe(true);
  await expect(c.transcode(Uint8Array.of(2))).rejects.toThrow("no answer to init");
});

test("init answered in time: the timer is dropped, the worker stays", async () => {
  vi.useFakeTimers();
  const { c, w } = client();
  const p = c.init(Uint8Array.of(1));
  w.reply({ type: "ready", id: w.sent[0]!.msg.id, binary: "st", threads: 1 });
  expect(await p).toEqual({ binary: "st", threads: 1 });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(w.terminated).toBe(false);
  const next = c.reset();
  w.reply({ type: "done", id: w.sent[1]!.msg.id });
  await expect(next).resolves.toBeUndefined();
});

test("close: worker stopped, pending calls rejected", async () => {
  const { c, w } = client();
  const a = c.reset();
  c.close();
  expect(w.terminated).toBe(true);
  await expect(a).rejects.toThrow(/closed/);
});

test("measure: loops reported, buffers transferred", async () => {
  const { c, w } = client();
  const loops: unknown[] = [];
  const p = c.measure([Uint8Array.of(1), Uint8Array.of(2)], "both", 1, (l) => loops.push(l));
  const { msg, transfer } = w.sent[0]!;
  expect(transfer).toHaveLength(2);
  w.reply({ type: "loop", id: msg.id, loop: 0, frames: 60, ms: 100, codec: "avc1.640020" });
  w.reply({ type: "measured", id: msg.id });
  await p;
  expect(loops).toEqual([{ type: "loop", id: msg.id, loop: 0, frames: 60, ms: 100, codec: "avc1.640020" }]);
});
