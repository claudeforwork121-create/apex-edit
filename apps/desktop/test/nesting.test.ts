import { describe, expect, it } from "vitest";
import type { MediaClip, Project, SequenceClip } from "@apex/contract";
import { newProject, clipsForAsset } from "../src/renderer/model/factory";
import { createMulticam, cutToAngle, multicamAt, nestClips } from "../src/renderer/model/nesting";
import { onsetEnvelope, syncOffset } from "../src/renderer/model/av-sync";

const F = 705_600_000, FRAME = F / 30;
const asset = (id: string, sec: number) => ({ id, kind: "video" as const, name: id, path: `/x/${id}.mp4`, sizeBytes: 1, duration: sec * F, importedAt: "",
  video: { width: 1920, height: 1080, fps: { num: 30, den: 1 }, codec: "h264", pixelFormat: "yuv420p", hasAlpha: false, rotation: 0 }, audio: { sampleRate: 48000, channels: 2, codec: "aac" } });

function project(): { p: Project; ids: { v: string; a: string }[] } {
  const p = newProject();
  const s = p.sequences[0]!;
  while (s.videoTracks.length < 3) s.videoTracks.push({ ...structuredClone(s.videoTracks[0]!), id: `v${s.videoTracks.length}`, clips: [] });
  while (s.audioTracks.length < 3) s.audioTracks.push({ ...structuredClone(s.audioTracks[0]!), id: `a${s.audioTracks.length}`, clips: [] });
  const ids: { v: string; a: string }[] = [];
  ["camA", "camB", "camC"].forEach((n, i) => {
    const a = asset(n, 20);
    p.media.push(a as never);
    const { video, audio } = clipsForAsset(a as never, (2 + i) * F); // staggered starts
    s.videoTracks[i]!.clips.push(video!);
    s.audioTracks[i]!.clips.push(audio!);
    ids.push({ v: video!.id, a: audio!.id });
  });
  return { p, ids };
}

describe("nesting", () => {
  it("moves a selection into a new sequence and leaves a linked nested pair", () => {
    const { p, ids } = project();
    const s = p.sequences[0]!;
    const sel = new Set([ids[0]!.v, ids[0]!.a, ids[1]!.v, ids[1]!.a]);
    const nid = nestClips(p, s.id, sel, "Shot 1")!;
    const n = p.sequences.find((q) => q.id === nid)!;
    expect(n.name).toBe("Shot 1");
    expect(n.videoTracks[0]!.clips[0]!.start).toBe(0); // earliest clip starts at 0
    expect(n.videoTracks[1]!.clips[0]!.start).toBe(F); // relative timing kept
    const v = s.videoTracks[0]!.clips.find((c) => c.type === "sequence") as SequenceClip;
    const a = s.audioTracks[0]!.clips.find((c) => c.type === "sequence") as SequenceClip;
    expect(v.stream).toBe("video"); expect(a.stream).toBe("audio");
    expect(v.linkGroup).toBeDefined(); expect(v.linkGroup).toBe(a.linkGroup);
    expect(v.start).toBe(2 * F); expect(v.duration).toBe(21 * F); // 2 s → 23 s
    expect(s.videoTracks[1]!.clips).toHaveLength(0); // camB moved out
    expect(s.videoTracks[2]!.clips).toHaveLength(1); // camC untouched
  });
});

describe("multicam", () => {
  it("stacks cameras one per track, keeps the first camera's sound, shows angle 1", () => {
    const { p, ids } = project();
    const s = p.sequences[0]!;
    const sel = new Set(ids.flatMap((x) => [x.v, x.a]));
    const mid = createMulticam(p, s.id, sel)!;
    const mc = p.sequences.find((q) => q.id === mid)!;
    expect(mc.multicam).toBe(true);
    expect(mc.videoTracks.map((t) => t.name)).toEqual(["camA", "camB", "camC"]);
    expect(mc.videoTracks.map((t) => t.clips[0]!.start)).toEqual([0, F, 2 * F]);
    expect(mc.audioTracks.map((t) => t.muted)).toEqual([false, true, true]);
    const v = s.videoTracks[0]!.clips[0] as SequenceClip;
    expect(v.type).toBe("sequence"); expect(v.angle).toBe(0);
    expect(s.videoTracks[1]!.clips).toHaveLength(0);
  });

  it("uses audio-sync offsets when given", () => {
    const { p, ids } = project();
    const s = p.sequences[0]!;
    const off = new Map([[ids[0]!.v, 0], [ids[1]!.v, -1.5], [ids[2]!.v, 0.25]]);
    const mid = createMulticam(p, s.id, new Set(ids.flatMap((x) => [x.v, x.a])), off);
    const mc = p.sequences.find((q) => q.id === mid)!;
    // Earliest (-1.5 s) becomes 0.
    expect(mc.videoTracks.map((t) => t.clips[0]!.start / F)).toEqual([1.5, 0, 1.75]);
    expect(mc.audioTracks[1]!.clips[0]!.start / F).toBe(0); // sound moves with its camera
  });

  it("cuts between angles at the playhead; sound stays one clip", () => {
    const { p, ids } = project();
    const s = p.sequences[0]!;
    createMulticam(p, s.id, new Set(ids.flatMap((x) => [x.v, x.a])));
    expect(multicamAt(p, s, 5 * F)?.angles).toEqual(["camA", "camB", "camC"]);
    expect(cutToAngle(p, s.id, 6 * F, 1, FRAME)).toBe("cut");
    expect(cutToAngle(p, s.id, 9 * F, 2, FRAME)).toBe("cut");
    expect(cutToAngle(p, s.id, 9 * F, 2, FRAME)).toBe("same");
    expect(cutToAngle(p, s.id, 2 * F, 2, FRAME)).toBe("switched"); // at the first frame: just switch
    expect(cutToAngle(p, s.id, 7 * F, 5, FRAME)).toBeNull(); // no angle 6
    const vids = s.videoTracks[0]!.clips as SequenceClip[];
    expect(vids.map((c) => [c.start / F, c.angle, c.sourceIn / F])).toEqual([[2, 2, 0], [6, 1, 4], [9, 2, 7]]);
    expect(new Set(vids.map((c) => c.linkGroup)).size).toBe(1); // all linked to the sound
    expect(s.audioTracks[0]!.clips).toHaveLength(1);
  });
});

describe("audio sync", () => {
  it("finds the offset between two recordings of the same claps", () => {
    const SR = 8000;
    const claps = [0.7, 1.9, 2.4, 3.8, 5.1, 6.6, 7.2];
    const record = (startAt: number, len: number, noise: number, seed: number) => {
      const x = new Float32Array(Math.round(len * SR));
      let s = seed;
      for (let i = 0; i < x.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; x[i] = ((s / 0x7fffffff) * 2 - 1) * noise; }
      for (const c of claps) { const at = Math.round((c - startAt) * SR); for (let k = 0; k < 400; k++) if (at + k >= 0 && at + k < x.length) x[at + k] = x[at + k]! + Math.exp(-k / 80) * Math.sin(k * 1.3); }
      return x;
    };
    // Camera B started recording 1.25 s after A, so each clap happens 1.25 s earlier in B's file.
    const a = record(0, 9, 0.01, 1), b = record(1.25, 8, 0.02, 7);
    const { offset, score } = syncOffset(onsetEnvelope(a, SR), onsetEnvelope(b, SR));
    expect(offset).toBeCloseTo(1.25, 1);
    expect(score).toBeGreaterThan(0.3);
  });
});
