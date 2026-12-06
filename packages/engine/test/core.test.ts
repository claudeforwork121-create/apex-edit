import { describe, expect, it } from "vitest";
import { FLICKS_PER_SECOND, type Clip, type ClipTransform, type MediaClip, type Sequence, type Track } from "@apex/contract";
import { audioClipsInRange, clipIndexAt, sequenceDuration, sourceTimeAt, trackItemAt, transitionWindow, videoItemsAt } from "../src/core/timeline";
import { apply, evaluateTransform, fitBox, invert, layerToSequence, multiply, outputToLayerUv, rotate } from "../src/core/transform";
import { buildSampleTable, presentationIndexAt, sampleAt, seekPlan, shouldContinue, syncAfter, syncAtOrBefore, type RawSample } from "../src/core/frame-index";
import { LruCache } from "../src/core/frame-cache";
import { AutoQuality } from "../src/core/quality";
import { PlaybackClock, resolvePlayhead } from "../src/core/clock";

const S = FLICKS_PER_SECOND;
const tf = (over: Partial<Record<keyof ClipTransform, unknown>> = {}): ClipTransform => ({
  position: { value: [0, 0] }, scale: { value: [1, 1] }, rotation: { value: 0 }, anchor: { value: [0, 0] },
  crop: { left: { value: 0 }, right: { value: 0 }, top: { value: 0 }, bottom: { value: 0 } },
  opacity: { value: 1 }, blendMode: "normal", ...over,
} as ClipTransform);

const media = (id: string, start: number, duration: number, extra: Partial<MediaClip> = {}): MediaClip => ({
  id, name: id, start, duration, enabled: true, effects: [], type: "media", mediaId: "m1", sourceIn: 0,
  speed: 1, timeInterpolation: "nearest", stream: "video", transform: tf(), ...extra,
});

const track = (clips: Clip[], extra: Partial<Track> = {}): Track => ({ id: "t", kind: "video", name: "V", clips, muted: false, solo: false, locked: false, ...extra });

describe("timeline queries", () => {
  const a = media("a", 0, 2 * S);
  const b = media("b", 2 * S, 2 * S, { transitionIn: { id: "x", type: "dissolve.cross", duration: S, alignment: "center", params: {} } });
  const c = media("c", 5 * S, S);
  const tr = track([a, b, c]);

  it("finds the clip covering a time", () => {
    expect(clipIndexAt(tr.clips, 0)).toBe(0);
    expect(clipIndexAt(tr.clips, 2 * S - 1)).toBe(0);
    expect(clipIndexAt(tr.clips, 2 * S)).toBe(1);
    expect(clipIndexAt(tr.clips, 4.5 * S)).toBe(-1);
  });

  it("computes centred transition windows and progress", () => {
    expect(transitionWindow(b)).toEqual({ start: 1.5 * S, end: 2.5 * S });
    const mid = trackItemAt(tr, 0, 2 * S);
    expect(mid?.kind).toBe("transition");
    if (mid?.kind !== "transition") throw new Error();
    expect(mid.progress).toBeCloseTo(0.5);
    expect(mid.from?.clip.id).toBe("a");
    expect(mid.to.local).toBe(0);
    const before = trackItemAt(tr, 0, 1.6 * S);
    expect(before?.kind).toBe("transition");
    if (before?.kind !== "transition") throw new Error();
    expect(before.to.local).toBe(-0.4 * S); // incoming clip shown before its start (handle)
    expect(trackItemAt(tr, 0, 1.4 * S)?.kind).toBe("clip");
    expect(trackItemAt(tr, 0, 4.5 * S)).toBeNull();
  });

  it("start/end alignment and transitions from nothing", () => {
    const solo = media("s", 10 * S, S, { transitionIn: { id: "y", type: "dissolve.cross", duration: S / 2, alignment: "start", params: {} } });
    const t2 = track([solo]);
    const it0 = trackItemAt(t2, 0, 10 * S + S / 4);
    expect(it0?.kind).toBe("transition");
    if (it0?.kind !== "transition") throw new Error();
    expect(it0.from).toBeNull();
    expect(it0.progress).toBeCloseTo(0.5);
  });

  it("honours mute, solo and disabled clips", () => {
    const seq: Sequence = {
      id: "s", name: "s", markers: [], audioTracks: [],
      settings: { width: 1920, height: 1080, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] },
      videoTracks: [track([media("v1", 0, S)]), track([media("v2", 0, S)], { solo: true }), track([media("v3", 0, S, { enabled: false })], { solo: true })],
    };
    expect(videoItemsAt(seq, 0).map((i) => (i.kind === "clip" ? i.ref.clip.id : "x"))).toEqual(["v2"]);
    expect(sequenceDuration(seq)).toBe(S);
  });

  it("maps timeline to source time with speed", () => {
    const fast = media("f", S, S, { sourceIn: 10 * S, speed: 2 });
    expect(sourceTimeAt(fast, 1.5 * S)).toBe(11 * S);
    const rev = media("r", 0, S, { sourceIn: 5 * S, speed: -1 });
    expect(sourceTimeAt(rev, 0.25 * S)).toBe(4.75 * S);
  });

  it("lists audio clips in a range", () => {
    const seq: Sequence = {
      id: "s", name: "s", markers: [], videoTracks: [],
      settings: { width: 1920, height: 1080, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] },
      audioTracks: [track([media("a1", 0, S), media("a2", 2 * S, S)], { kind: "audio" }), track([media("a3", 0, 3 * S)], { kind: "audio", muted: true })],
    };
    expect(audioClipsInRange(seq, 0.5 * S, 1.5 * S).map((x) => x.clip.id)).toEqual(["a1"]);
    expect(audioClipsInRange(seq, 0, 3 * S).map((x) => x.clip.id)).toEqual(["a1", "a2"]);
  });
});

describe("clip transforms", () => {
  it("fits sources inside the frame", () => {
    expect(fitBox(1920, 1080, 3840, 2160)).toEqual([3840, 2160]);
    expect(fitBox(1080, 1920, 1920, 1080)).toEqual([607.5, 1080]);
  });
  it("inverts matrices", () => {
    const m = multiply(rotate(30), [2, 0, 5, 0, 3, -7, 0, 0, 1]);
    const inv = invert(m)!;
    const [x, y] = apply(m, 0.3, 0.8);
    const [u, v] = apply(inv, x, y);
    expect(u).toBeCloseTo(0.3);
    expect(v).toBeCloseTo(0.8);
  });
  it("places an untransformed full-frame layer exactly on the frame", () => {
    const e = evaluateTransform(tf(), 0);
    const m = layerToSequence(1920, 1080, [1920, 1080], e);
    expect(apply(m, 0, 0)).toEqual([0, 0]);
    expect(apply(m, 1, 1)).toEqual([1920, 1080]);
  });
  it("rotates clockwise around the anchor and maps output pixels back to UV", () => {
    const e = evaluateTransform(tf({ rotation: { value: 90 }, position: { value: [100, 0] } }), 0);
    const m = layerToSequence(1000, 1000, [200, 100], e);
    // Top-left of the box goes to the right side after a clockwise quarter turn.
    const [x, y] = apply(m, 0, 0);
    expect(x).toBeCloseTo(1000 / 2 + 100 + 50);
    expect(y).toBeCloseTo(500 - 100);
    const inv = outputToLayerUv(1000, 1000, 0.5, [200, 100], e)!;
    const [u, v] = apply(inv, x * 0.5, y * 0.5);
    expect(u).toBeCloseTo(0);
    expect(v).toBeCloseTo(0);
  });
  it("evaluates keyframed opacity and clamps crop", () => {
    const e = evaluateTransform(tf({
      opacity: { value: 1, keyframes: [{ id: "a", t: 0, v: 0, interp: "linear" }, { id: "b", t: 100, v: 1, interp: "linear" }] },
      crop: { left: { value: -1 }, right: { value: 2 }, top: { value: 0.25 }, bottom: { value: 0 } },
    }), 50);
    expect(e.opacity).toBeCloseTo(0.5);
    expect(e.crop).toEqual([0, 1, 0.25, 0]);
  });
});

describe("frame index / seek-to-keyframe", () => {
  // IBBP-style stream: decode order I0 P3 B1 B2 P6 B4 B5 | I9 ..., timescale 30, 1 tick per frame.
  const order = [0, 3, 1, 2, 6, 4, 5, 9, 7, 8];
  const samples: RawSample[] = order.map((pts, i) => ({ cts: pts + 2, dts: i, duration: 1, isSync: pts === 0 || pts === 9, offset: i * 100, size: 100 }));
  const table = buildSampleTable(samples, 30, 2);

  it("rebases and sorts presentation order", () => {
    expect(Array.from(table.byPts).map((i) => table.pts[i])).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(Array.from(table.syncs)).toEqual([0, 7]);
  });
  it("finds the frame covering a time (half-tick tolerance)", () => {
    expect(presentationIndexAt(table, 4)).toBe(4);
    expect(presentationIndexAt(table, 4.4)).toBe(4);
    expect(presentationIndexAt(table, 3.6)).toBe(4);
    expect(presentationIndexAt(table, -5)).toBe(0);
    expect(presentationIndexAt(table, 99)).toBe(9);
    expect(sampleAt(table, 5)).toBe(6); // pts 5 is decode index 6
  });
  it("plans exact seeks from the previous sync sample", () => {
    expect(seekPlan(table, 5)).toEqual({ target: 6, from: 0, to: 6 });
    expect(seekPlan(table, 8)).toEqual({ target: 9, from: 7, to: 9 });
    expect(syncAtOrBefore(table, 6)).toBe(0);
    expect(syncAfter(table, 0)).toBe(7);
    expect(syncAfter(table, 7)).toBe(10);
  });
  it("prefers continuing over seeking when no keyframe intervenes", () => {
    expect(shouldContinue(table, 2, 5, 3)).toBe(true);
    expect(shouldContinue(table, 2, 8, 1)).toBe(false); // keyframe at 7 is past the cursor: seek
    expect(shouldContinue(table, 8, 1, 30)).toBe(false); // backwards
  });
});

describe("LRU frame cache", () => {
  it("evicts least recently used by bytes and respects pins", () => {
    const disposed: string[] = [];
    const c = new LruCache<string, string>(300, (v) => disposed.push(v));
    c.set("a", "A", 100); c.set("b", "B", 100); c.set("c", "C", 100);
    c.get("a");
    c.pin("b");
    c.set("d", "D", 100);
    expect(disposed).toEqual(["C"]);
    c.set("e", "E", 150);
    expect(c.has("b")).toBe(true);
    expect(disposed).toEqual(["C", "A", "D"]);
    expect(c.usedBytes).toBe(250);
    c.unpin("b");
    c.setBudget(150);
    expect(c.keys()).toEqual(["e"]);
  });
});

describe("auto preview quality", () => {
  it("drops on late frames and recovers with hysteresis", () => {
    const q = new AutoQuality(8.33);
    let now = 0;
    for (let i = 0; i < 30; i++) q.record({ frameMs: 12, late: true }, (now += 8));
    expect(q.scale).toBe(0.5);
    for (let i = 0; i < 60; i++) q.record({ frameMs: 2, late: false }, (now += 8));
    expect(q.scale).toBe(0.5); // not yet: needs sustained headroom
    for (let i = 0; i < 600; i++) q.record({ frameMs: 2, late: false }, (now += 8));
    expect(q.scale).toBe(1);
  });
});

describe("playback clock", () => {
  it("advances with rate from its time source", () => {
    let ms = 1000;
    const c = new PlaybackClock(() => ms);
    c.set(S, 2);
    ms += 500;
    expect(c.time()).toBe(2 * S);
    c.setSource(() => ms * 10); // switching sources keeps continuity
    expect(c.time()).toBe(2 * S);
  });
  it("wraps loops and stops at ends", () => {
    expect(resolvePlayhead(12, 1, 0, 10, true)).toEqual({ t: 2, ended: false, wrapped: true });
    expect(resolvePlayhead(12, 1, 0, 10, false)).toEqual({ t: 10, ended: true, wrapped: false });
    expect(resolvePlayhead(-3, -1, 0, 10, true)).toEqual({ t: 7, ended: false, wrapped: true });
  });
});
