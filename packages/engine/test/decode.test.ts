/**
 * Decode scheduling tests: a real MP4 (ffmpeg-generated, with B-frames) is
 * demuxed with mp4box over range reads from disk; a fake decoder with a reorder
 * buffer stands in for WebCodecs.
 */
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { RangeReader, type FetchLike } from "../src/media/range-reader";
import { Mp4Demuxer, editListOffset, scanTopLevelBoxes } from "../src/media/demux/mp4";
import { VideoSource, type DecoderFactory, type FrameLike } from "../src/media/video-source";
import { HAS_FFMPEG, fixture } from "./helpers";

interface FakeChunk { timestampUs: number; durationUs: number; key: boolean }
class FakeFrame implements FrameLike {
  closed = false;
  constructor(readonly timestamp: number, readonly duration: number) {}
  close(): void { this.closed = true; }
}

const fileFetch = (file: string): FetchLike => async (_url, init) => {
  const size = fs.statSync(file).size;
  const m = /bytes=(\d+)-(\d+)/.exec(init?.headers?.Range ?? "");
  const start = m ? Number(m[1]) : 0;
  const end = m ? Math.min(Number(m[2]), size - 1) : size - 1;
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(end - start + 1);
  fs.readSync(fd, buf, 0, buf.length, start);
  fs.closeSync(fd);
  return {
    ok: true, status: m ? 206 : 200,
    headers: { get: (n: string) => (n.toLowerCase() === "content-range" ? `bytes ${start}-${end}/${size}` : n.toLowerCase() === "content-length" ? String(buf.length) : null) },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
};

/** Decoder that needs `reorder` chunks before emitting, in presentation order. */
function fakeDecoderFactory(reorder = 2, live: FakeFrame[] = []): DecoderFactory<FakeChunk, FakeFrame> {
  return (h) => {
    let pending: FakeChunk[] = [];
    let queue = 0;
    let state: "unconfigured" | "configured" | "closed" = "unconfigured";
    let gen = 0;
    const emit = (c: FakeChunk) => { const f = new FakeFrame(c.timestampUs, c.durationUs); live.push(f); h.output(f); };
    return {
      get decodeQueueSize() { return queue; },
      get state() { return state; },
      configure() { state = "configured"; },
      decode(c) {
        if (state !== "configured") throw new Error("not configured");
        queue++;
        const g = gen;
        setTimeout(() => {
          if (g !== gen) return;
          queue--;
          h.dequeue();
          pending.push(c);
          pending.sort((a, b) => a.timestampUs - b.timestampUs);
          while (pending.length > reorder) emit(pending.shift()!);
        }, 0);
      },
      async flush() { await new Promise((r) => setTimeout(r, 1)); for (const c of pending) emit(c); pending = []; },
      reset() { gen++; pending = []; queue = 0; state = "unconfigured"; },
      close() { gen++; state = "closed"; },
    };
  };
}

const makeChunk = (i: { timestampUs: number; durationUs: number; key: boolean }): FakeChunk => ({ timestampUs: i.timestampUs, durationUs: i.durationUs, key: i.key });

describe.skipIf(!HAS_FFMPEG)("mp4 demux + decode scheduler", () => {
  // 3 s at 30 fps, GOP 15, with B-frames; moov at the END (no faststart).
  const file = () => fixture("bframes.mp4", ["-f", "lavfi", "-i", "testsrc2=s=128x72:r=30:d=3", "-c:v", "libx264", "-g", "15", "-bf", "3", "-pix_fmt", "yuv420p"]);

  const open = async () => {
    const f = file();
    const reader = new RangeReader("file://" + f, fs.statSync(f).size, fileFetch(f), 64 * 1024, 8);
    const d = await Mp4Demuxer.open(reader, makeChunk);
    if (!d) throw new Error("demux failed");
    return d;
  };

  it("finds moov after mdat and builds a full sample table", async () => {
    const f = file();
    const reader = new RangeReader("x", fs.statSync(f).size, fileFetch(f));
    const boxes = await scanTopLevelBoxes(reader);
    expect(boxes.map((b) => b.type)).toEqual(expect.arrayContaining(["ftyp", "moov", "mdat"]));
    const d = await open();
    expect(d.info.codec).toMatch(/^avc1\./);
    expect(d.info.description?.byteLength).toBeGreaterThan(8);
    expect(d.table.pts.length).toBe(90);
    expect(Array.from(d.table.syncs).length).toBe(6);
    expect(d.info.frameDurationUs).toBeCloseTo(33333, -1);
    expect(d.info.durationUs).toBeCloseTo(3_000_000, -4);
    // Presentation starts at 0 after the edit list (B-frame delay removed).
    expect(d.table.pts[d.table.byPts[0]!]).toBe(0);
  });

  it("seeks frame-accurately from the previous keyframe", async () => {
    const d = await open();
    const live: FakeFrame[] = [];
    const src = new VideoSource(d, { codec: d.info.codec }, fakeDecoderFactory(3, live), { maxQueue: 6, maxDecodeQueue: 4, continueWindowUs: 500_000 });
    const target = 1_234_567; // inside frame 37 (37 × 33333 = 1233321)
    const f = await src.seek(target);
    expect(f).not.toBeNull();
    expect(f!.timeUs).toBe(1_233_333);
    expect(src.get(target)?.timeUs).toBe(1_233_333);
    // Frames before the target were decoded but closed immediately.
    expect(live.filter((x) => x.timestamp < 1_233_333 && !x.closed)).toHaveLength(0);
    src.close();
    expect(live.every((x) => x.closed)).toBe(true);
  });

  it("plays forward without restarting and keeps the queue bounded", async () => {
    const d = await open();
    const live: FakeFrame[] = [];
    const src = new VideoSource(d, { codec: d.info.codec }, fakeDecoderFactory(3, live), { maxQueue: 6, maxDecodeQueue: 4, continueWindowUs: 500_000 });
    await src.seek(0);
    const restartsAfterSeek = src.stats.restarts;
    let missing = 0;
    for (let frame = 0; frame < 60; frame++) {
      const t = Math.round(frame * 1e6 / 30) + 10;
      src.request(t, 1);
      for (let tries = 0; tries < 50 && !src.get(t); tries++) await new Promise((r) => setTimeout(r, 1));
      if (!src.get(t)) missing++;
      expect(src.heldFrames).toBeLessThanOrEqual(6 + 4);
    }
    expect(missing).toBe(0);
    expect(src.stats.restarts).toBe(restartsAfterSeek);
    src.close();
  });

  it("restarts on backward and far-forward jumps, holds the last frame at the end", async () => {
    const d = await open();
    const src = new VideoSource(d, { codec: d.info.codec }, fakeDecoderFactory(2), { maxQueue: 6, maxDecodeQueue: 4, continueWindowUs: 300_000 });
    await src.seek(2_000_000);
    const r0 = src.stats.restarts;
    await src.seek(100_000);
    expect(src.stats.restarts).toBe(r0 + 1);
    await src.seek(2_900_000);
    expect(src.stats.restarts).toBe(r0 + 2);
    const end = await src.seek(10_000_000);
    expect(end?.timeUs).toBe(2_966_667);
    src.close();
  });

  it("reads edit lists", () => {
    expect(editListOffset({ edits: [{ segment_duration: 100, media_time: 1024, media_rate_integer: 1, media_rate_fraction: 0 }], timescale: 15360, movie_timescale: 1000 })).toBe(1024);
    expect(editListOffset({ edits: [{ segment_duration: 500, media_time: -1, media_rate_integer: 1, media_rate_fraction: 0 }, { segment_duration: 100, media_time: 0, media_rate_integer: 1, media_rate_fraction: 0 }], timescale: 30000, movie_timescale: 1000 })).toBe(-15000);
    expect(editListOffset({ edits: [], timescale: 1, movie_timescale: 1 })).toBeNull();
  });

  it("keeps decoding when a backwards seek lands during the end-of-stream flush", async () => {
    // Regression: seeking to the last frame starts flush(); a seek back to the start
    // during that flush used to leave no pump running for the new generation (hang).
    const d = await open();
    let slowFlush = true;
    const base = fakeDecoderFactory(2);
    const factory: DecoderFactory<FakeChunk, FakeFrame> = (h) => {
      const dec = base(h);
      let resets = 0;
      return {
        get decodeQueueSize() { return dec.decodeQueueSize; },
        get state() { return dec.state; },
        configure: (c) => dec.configure(c),
        decode: (c) => dec.decode(c),
        reset: () => { resets++; dec.reset(); },
        close: () => dec.close(),
        // Like WebCodecs: reset() during a flush rejects that flush.
        flush: async () => {
          const r0 = resets;
          if (slowFlush) await new Promise((r) => setTimeout(r, 40));
          if (resets !== r0) throw new DOMException("Aborted due to reset", "AbortError");
          return dec.flush();
        },
      };
    };
    const src = new VideoSource(d, { codec: d.info.codec }, factory);
    const fd = d.info.frameDurationUs;
    expect(await src.seek(89 * fd)).not.toBeNull();
    slowFlush = false;
    // Mid-frame target: fd is a rounded µs value, so 3 * fd sits a hair before frame 3.
    const back = await Promise.race([src.seek(3.5 * fd), new Promise<null>((r) => setTimeout(() => r(null), 2000))]);
    expect(back).not.toBeNull();
    expect(Math.round(back!.timeUs / fd)).toBe(3);
    src.close();
  });
});

describe("range reader", () => {
  it("serves reads across block boundaries from cached blocks", async () => {
    const data = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
    let fetches = 0;
    const f: FetchLike = async (_u, init) => {
      fetches++;
      const m = /bytes=(\d+)-(\d+)/.exec(init!.headers!.Range!)!;
      const s = Number(m[1]), e = Math.min(Number(m[2]), 999);
      const b = data.subarray(s, e + 1);
      return { ok: true, status: 206, headers: { get: () => null }, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
    };
    const r = new RangeReader("u", 1000, f, 100, 4);
    const a = await r.read(95, 10);
    expect(Array.from(a)).toEqual(Array.from(data.subarray(95, 105)));
    const before = fetches;
    await r.read(96, 4);
    expect(fetches).toBe(before);
  });
});
