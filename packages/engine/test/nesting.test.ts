import { describe, expect, it } from "vitest";
import type { Clip, MediaClip, Sequence, SequenceClip, SolidClip, Track } from "@apex/contract";
import { buildPlan, type SourceResolver } from "../src/render/plan-builder";
import { Mixer, type PcmProvider } from "../src/audio/mixer";
import type { LutStore } from "../src/render/lut-store";

const F = 705_600_000, SR = 48000, FPS = F / SR;
const z = <T,>(v: T) => ({ value: v });
const tf = () => ({ position: z<[number, number]>([0, 0]), scale: z<[number, number]>([1, 1]), rotation: z(0), anchor: z<[number, number]>([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" as const });
const track = (id: string, kind: "video" | "audio", clips: Clip[]): Track => ({ id, kind, name: id, clips, muted: false, solo: false, locked: false });
const settings = (w = 1920, h = 1080) => ({ width: w, height: h, fps: { num: 30, den: 1 }, sampleRate: SR, audioChannels: 2 as const, colorSpace: "rec709" as const, background: [0, 0, 0, 1] as [number, number, number, number] });
const solid = (id: string, color: [number, number, number, number], start = 0, dur = 10 * F): SolidClip => ({ id, type: "solid", name: id, start, duration: dur, enabled: true, effects: [], fill: z(color), transform: tf() });
const seqClip = (id: string, sequenceId: string, extra: Partial<SequenceClip> = {}): SequenceClip => ({ id, type: "sequence", name: id, start: 0, duration: 10 * F, enabled: true, effects: [], sequenceId, sourceIn: 0, stream: "video", transform: tf(), ...extra });

function resolver(seqs: Sequence[]): SourceResolver {
  return {
    asset: () => undefined, video: () => null, image: () => null, text: () => null, scene: () => null,
    sequence: (id) => seqs.find((s) => s.id === id),
  };
}
const luts = {} as LutStore;

describe("nested sequences (plan)", () => {
  // Nested: V1 red (0..10 s), V2 green from 5 s. Multicam-style.
  const nested: Sequence = { id: "n", name: "Nested", settings: settings(1280, 720), markers: [], audioTracks: [],
    videoTracks: [track("nv1", "video", [solid("red", [1, 0, 0, 1])]), track("nv2", "video", [solid("green", [0, 1, 0, 1], 5 * F)])] };
  const outer = (c: SequenceClip): Sequence => ({ id: "o", name: "Outer", settings: settings(), markers: [], audioTracks: [], videoTracks: [track("v1", "video", [c])] });

  it("renders a nested sequence as one layer holding its own plan", () => {
    const { plan, pending } = buildPlan({ seq: outer(seqClip("c", "n")), t: 6 * F, scale: 0.5, resolve: resolver([nested]), luts });
    expect(pending).toBe(0);
    expect(plan.items).toHaveLength(1);
    const it0 = plan.items[0]!;
    if (it0.kind !== "layer" || it0.layer.source.kind !== "plan") throw new Error("expected a nested plan layer");
    const inner = it0.layer.source.plan;
    // 1280×720 fitted into a 1920×1080 frame at half resolution = 960×540, background transparent.
    expect([inner.width, inner.height]).toEqual([960, 540]);
    expect(inner.background[3]).toBe(0);
    expect(inner.items).toHaveLength(2); // red + green at 6 s
  });

  it("maps time through sourceIn and the clip start", () => {
    const c = seqClip("c", "n", { start: 2 * F, sourceIn: 1 * F }); // outer 2 s = nested 1 s
    const at = (t: number) => { const it0 = buildPlan({ seq: outer(c), t, scale: 0.25, resolve: resolver([nested]), luts }).plan.items[0]!; return it0.kind === "layer" && it0.layer.source.kind === "plan" ? it0.layer.source.plan.items.length : -1; };
    expect(at(5 * F)).toBe(1); // nested 4 s: red only
    expect(at(7 * F)).toBe(2); // nested 6 s: red + green
  });

  it("multicam angle shows only that track", () => {
    for (const [angle, color] of [[0, [1, 0, 0, 1]], [1, [0, 1, 0, 1]]] as const) {
      const it0 = buildPlan({ seq: outer(seqClip("c", "n", { angle })), t: 6 * F, scale: 0.25, resolve: resolver([nested]), luts }).plan.items[0]!;
      if (it0.kind !== "layer" || it0.layer.source.kind !== "plan") throw new Error("expected plan");
      const items = it0.layer.source.plan.items;
      expect(items).toHaveLength(1);
      const l = items[0]!;
      expect(l.kind === "layer" && l.layer.source.kind === "solid" ? l.layer.source.color : null).toEqual(color);
    }
  });

  it("a sequence can't contain itself", () => {
    const self: Sequence = { id: "loop", name: "Loop", settings: settings(), markers: [], audioTracks: [], videoTracks: [track("v1", "video", [solid("bg", [0, 0, 1, 1]), seqClip("me", "loop")])] };
    const { plan } = buildPlan({ seq: self, t: F, scale: 0.25, resolve: resolver([self]), luts });
    expect(plan.items).toHaveLength(1); // only the solid; the self-reference is skipped
  });
});

describe("nested sequences (audio)", () => {
  class RampPcm implements PcmProvider {
    chunkFrames = 4096;
    frames() { return 1_000_000; }
    chunk(_id: string, index: number) {
      const a = new Float32Array(this.chunkFrames * 2);
      for (let i = 0; i < this.chunkFrames; i++) { const f = index * this.chunkFrames + i; a[i * 2] = f + 1; a[i * 2 + 1] = -(f + 1); }
      return a;
    }
  }
  const audio = (startS: number, durS: number, sourceInS: number): MediaClip => ({ id: "m1", type: "media", name: "m1", start: startS * FPS, duration: durS * FPS, enabled: true, effects: [], mediaId: "m", sourceIn: sourceInS * FPS,
    speed: 1, timeInterpolation: "nearest", stream: "audio", audio: { gainDb: z(0), pan: z(0), muted: false } });
  // Nested: an audio clip at nested sample 1000 reading source frame 0.
  const nested: Sequence = { id: "n", name: "N", settings: settings(), markers: [], videoTracks: [], audioTracks: [track("na1", "audio", [audio(1000, 5000, 0)])] };

  it("mixes the nested sequence at the clip's offset, with the clip's gain", () => {
    const m = new Mixer(SR, new RampPcm());
    m.sequence = (id) => (id === "n" ? nested : undefined);
    // Outer clip at sample 48000 showing nested from sample 900 (so nested audio starts 100 samples in), -6 dB.
    const c: SequenceClip = { id: "sc", type: "sequence", name: "sc", start: 48000 * FPS, duration: 10000 * FPS, enabled: true, effects: [], sequenceId: "n", sourceIn: 900 * FPS, stream: "audio", audio: { gainDb: z(-6.0206), pan: z(0), muted: false } };
    const outer: Sequence = { id: "o", name: "O", settings: settings(), markers: [], videoTracks: [], audioTracks: [track("a1", "audio", [c])] };
    const L = new Float32Array(8), R = new Float32Array(8);
    m.render(outer, 48000 + 98, 1, L, R, 8);
    expect(L[0]).toBe(0); expect(L[1]).toBe(0);
    expect(L[2]).toBeCloseTo(0.5, 3); // source frame 0 → value 1, at -6 dB
    expect(L[5]).toBeCloseTo(2, 3);
    expect(R[5]).toBeCloseTo(-2, 3);
  });

  it("ignores a sequence that contains itself", () => {
    const m = new Mixer(SR, new RampPcm());
    const loop: Sequence = { id: "loop", name: "L", settings: settings(), markers: [], videoTracks: [],
      audioTracks: [track("a1", "audio", [{ id: "x", type: "sequence", name: "x", start: 0, duration: 100 * FPS, enabled: true, effects: [], sequenceId: "loop", sourceIn: 0, stream: "audio" }])] };
    m.sequence = () => loop;
    const L = new Float32Array(4), R = new Float32Array(4);
    m.render(loop, 0, 1, L, R, 4);
    expect([...L]).toEqual([0, 0, 0, 0]);
  });
});
