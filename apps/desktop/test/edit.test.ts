import { describe, it, expect } from "vitest";
import { produce } from "immer";
import { secondsToFlicks as s, type Sequence, type MediaClip } from "@apex/contract";
import { newSequence, clipsForAsset } from "../src/renderer/model/factory";
import { placeClip, splitAt, deleteClips, moveClips, trimClip, carve, setAnimatable, toggleAnimated, expandLinked, snap, closeGapAt, setClipSpeed } from "../src/renderer/model/edit";
import type { MediaAsset } from "@apex/contract";

const asset = (dur: number, audio = true): MediaAsset => ({
  id: "m1", kind: "video", name: "clip.mp4", path: "/x/clip.mp4", sizeBytes: 1, duration: s(dur), importedAt: "",
  video: { codec: "h264", width: 3840, height: 2160, fps: { num: 120, den: 1 }, pixelFormat: "yuv420p", bitDepth: 8 },
  ...(audio ? { audio: { codec: "aac", sampleRate: 48000, channels: 2 } } : {}),
});

function seqWith(...starts: [number, number][]): Sequence {
  return produce(newSequence(), (d) => {
    for (const [start, dur] of starts) {
      const v = clipsForAsset(asset(dur, false), s(start)).video!;
      placeClip(d.videoTracks[0]!, v);
    }
  });
}
const v1 = (q: Sequence) => q.videoTracks[0]!.clips.map((c) => [c.start / s(1), c.duration / s(1)]);

describe("edit operations", () => {
  it("places linked video+audio from a video asset", () => {
    const { video, audio } = clipsForAsset(asset(10), 0);
    expect(video?.linkGroup).toBeDefined();
    expect(video?.linkGroup).toBe(audio?.linkGroup);
  });

  it("overwrite carves underlying clips", () => {
    let q = seqWith([0, 10]);
    q = produce(q, (d) => placeClip(d.videoTracks[0]!, clipsForAsset(asset(2, false), s(4)).video!));
    expect(v1(q)).toEqual([[0, 4], [4, 2], [6, 4]]);
    const right = q.videoTracks[0]!.clips[2] as MediaClip;
    expect(right.sourceIn).toBe(s(6));
  });

  it("insert pushes later clips", () => {
    let q = seqWith([0, 10]);
    q = produce(q, (d) => placeClip(d.videoTracks[0]!, clipsForAsset(asset(2, false), s(4)).video!, "insert"));
    expect(v1(q)).toEqual([[0, 4], [4, 2], [6, 6]]);
  });

  it("splits at playhead keeping source continuity", () => {
    let q = seqWith([0, 10]);
    q = produce(q, (d) => { splitAt(d, s(3)); });
    expect(v1(q)).toEqual([[0, 3], [3, 7]]);
    expect((q.videoTracks[0]!.clips[1] as MediaClip).sourceIn).toBe(s(3));
  });

  it("split keeps linked halves linked pairwise", () => {
    let q = produce(newSequence(), (d) => {
      const { video, audio } = clipsForAsset(asset(10), 0);
      placeClip(d.videoTracks[0]!, video!); placeClip(d.audioTracks[0]!, audio!);
    });
    q = produce(q, (d) => { splitAt(d, s(5)); });
    const [vl, vr] = q.videoTracks[0]!.clips; const [al, ar] = q.audioTracks[0]!.clips;
    expect(vl!.linkGroup).toBe(al!.linkGroup);
    expect(vr!.linkGroup).toBe(ar!.linkGroup);
    expect(vl!.linkGroup).not.toBe(vr!.linkGroup);
    expect(expandLinked(q, [vr!.id]).has(ar!.id)).toBe(true);
  });

  it("ripple delete closes the gap", () => {
    let q = seqWith([0, 2], [2, 3], [5, 4]);
    const id = q.videoTracks[0]!.clips[1]!.id;
    q = produce(q, (d) => deleteClips(d, new Set([id]), true));
    expect(v1(q)).toEqual([[0, 2], [2, 4]]);
  });

  it("move overwrites destination and clamps at zero", () => {
    let q = seqWith([0, 4], [6, 4]);
    const id = q.videoTracks[0]!.clips[1]!.id;
    q = produce(q, (d) => moveClips(d, new Set([id]), -s(3)));
    expect(v1(q)).toEqual([[0, 3], [3, 4]]);
    q = produce(q, (d) => moveClips(d, new Set([id]), -s(100)));
    expect(v1(q)[0]).toEqual([0, 4]);
  });

  it("trim respects media length and neighbours", () => {
    let q = seqWith([0, 5], [5, 5]);
    const [a, b] = q.videoTracks[0]!.clips;
    q = produce(q, (d) => trimClip(d, a!.id, "end", s(3), 1, asset(5, false)));
    expect(v1(q)[0]).toEqual([0, 5]); // blocked by neighbour and media end
    q = produce(q, (d) => trimClip(d, b!.id, "start", s(2), 1, asset(5, false)));
    expect(v1(q)[1]).toEqual([7, 3]);
    q = produce(q, (d) => trimClip(d, b!.id, "start", -s(10), 1, asset(5, false)));
    expect(v1(q)[1]).toEqual([5, 5]); // can't extend before source start
  });

  it("ripple trim end shifts later clips", () => {
    let q = seqWith([0, 5], [5, 5]);
    const a = q.videoTracks[0]!.clips[0]!;
    q = produce(q, (d) => trimClip(d, a.id, "end", -s(2), 1, asset(5, false), "ripple"));
    expect(v1(q)).toEqual([[0, 3], [3, 5]]);
  });

  it("carve fully inside one clip splits it", () => {
    let q = seqWith([0, 10]);
    q = produce(q, (d) => carve(d.videoTracks[0]!, s(2), s(3)));
    expect(v1(q)).toEqual([[0, 2], [3, 7]]);
  });

  it("closes gaps", () => {
    let q = seqWith([0, 2], [5, 2]);
    q = produce(q, (d) => closeGapAt(d.videoTracks[0]!, s(3)));
    expect(v1(q)).toEqual([[0, 2], [2, 2]]);
  });

  it("speed change rescales duration", () => {
    let q = seqWith([0, 4]);
    const id = q.videoTracks[0]!.clips[0]!.id;
    q = produce(q, (d) => setClipSpeed(d, id, 2, asset(10, false), true));
    expect(v1(q)).toEqual([[0, 2]]);
  });

  it("keyframes: autoKey adds, stopwatch toggles", () => {
    const a = produce({ value: 0 } as { value: number; keyframes?: { id: string; t: number; v: number; interp: "bezier" }[] }, (d) => {
      setAnimatable(d, 0, 5, false, 1);
    });
    expect(a.value).toBe(5);
    const b = produce(a, (d) => { toggleAnimated(d, 0); setAnimatable(d, 100, 10, false, 1); });
    expect(b.keyframes?.length).toBe(2);
  });

  it("snaps within threshold", () => {
    expect(snap(103, [0, 100, 200], 5)).toEqual({ t: 100, snapped: true });
    expect(snap(150, [0, 100, 200], 5)).toEqual({ t: 150, snapped: false });
  });
});

import { formatCombo } from "../src/renderer/shortcuts";
describe("shortcut labels", () => {
  it("formats every combo including the plus key", () => {
    expect(formatCombo("+")).toBe("+");
    expect(formatCombo("ctrl+shift+z")).toBe("Ctrl+Shift+Z");
    expect(formatCombo(" ")).toBe("Space");
    expect(formatCombo("shift+arrowleft")).toBe("Shift+Arrowleft");
  });
});

import { hexToColor, colorToHex } from "../src/renderer/ui/common";
describe("colour pickers use sRGB while project colours are linear", () => {
  it("round-trips and linearises mid grey", () => {
    expect(colorToHex(hexToColor("#808080"))).toBe("#808080");
    expect(hexToColor("#808080")[0]).toBeCloseTo(0.2158, 3);
    expect(colorToHex([1, 1, 1, 1])).toBe("#ffffff");
  });
});

import { TITLE_TEMPLATES } from "../src/renderer/model/templates";
import { defaultSequenceSettings } from "../src/renderer/model/factory";
describe("title templates", () => {
  it("every template builds clips whose keyframes sit inside the clip", () => {
    const s = defaultSequenceSettings();
    for (const tpl of TITLE_TEMPLATES) {
      const clips = tpl.build(s.fps.num * 1000, s);
      expect(clips.length).toBeGreaterThan(0);
      for (const c of clips) {
        expect(c.duration).toBeGreaterThan(0);
        const visit = (v: unknown) => {
          if (!v || typeof v !== "object") return;
          const a = v as { keyframes?: { t: number }[] };
          if (Array.isArray(a.keyframes)) for (const k of a.keyframes) { expect(k.t).toBeGreaterThanOrEqual(0); expect(k.t).toBeLessThanOrEqual(c.duration); }
          else for (const x of Object.values(v as Record<string, unknown>)) visit(x);
        };
        visit(c);
      }
    }
  });
});
