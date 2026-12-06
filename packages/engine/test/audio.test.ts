import { describe, expect, it } from "vitest";
import type { MediaClip, Sequence, Track } from "@apex/contract";
import { Mixer, type PcmProvider } from "../src/audio/mixer";
import { createProcessor, dbToGain } from "../src/audio/dsp";

const SR = 48000, FPS = 705_600_000 / SR; // 14700 flicks per sample

/** PCM whose left channel holds the frame index (+1) and right the negative. */
class RampPcm implements PcmProvider {
  chunkFrames = 4096;
  constructor(private total: number) {}
  frames() { return this.total; }
  chunk(_id: string, index: number) {
    const a = new Float32Array(this.chunkFrames * 2);
    for (let i = 0; i < this.chunkFrames; i++) { const f = index * this.chunkFrames + i; a[i * 2] = f + 1; a[i * 2 + 1] = -(f + 1); }
    return a;
  }
}

const zero = { value: 0 };
function clip(id: string, startS: number, durS: number, sourceInS: number, extra: Partial<MediaClip> = {}): MediaClip {
  return { id, type: "media", name: id, start: startS * FPS, duration: durS * FPS, enabled: true, effects: [], mediaId: "m", sourceIn: sourceInS * FPS,
    speed: 1, timeInterpolation: "nearest", stream: "audio", audio: { gainDb: zero, pan: zero, muted: false }, ...extra };
}
function seq(clips: MediaClip[], track: Partial<Track> = {}): Sequence {
  return { id: "s", name: "s", settings: { width: 1920, height: 1080, fps: { num: 30, den: 1 }, sampleRate: SR, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] },
    videoTracks: [], audioTracks: [{ id: "a1", kind: "audio", name: "A1", clips, muted: false, solo: false, locked: false, ...track }], markers: [] };
}

describe("audio mixer", () => {
  it("places a clip sample-exactly", () => {
    const m = new Mixer(SR, new RampPcm(1_000_000));
    const s = seq([clip("c", 48000, 1000, 100)]); // starts at timeline sample 48000, source frame 100
    const L = new Float32Array(32), R = new Float32Array(32);
    m.render(s, 47990, 1, L, R, 32);
    for (let k = 0; k < 10; k++) expect(L[k]).toBe(0);
    for (let k = 10; k < 32; k++) { expect(L[k]).toBe(100 + (k - 10) + 1); expect(R[k]).toBe(-(100 + (k - 10) + 1)); }
  });

  it("stops exactly at the clip end", () => {
    const m = new Mixer(SR, new RampPcm(1_000_000));
    const s = seq([clip("c", 0, 50, 0)]);
    const L = new Float32Array(8), R = new Float32Array(8);
    m.render(s, 46, 1, L, R, 8);
    expect([...L]).toEqual([47, 48, 49, 50, 0, 0, 0, 0]);
  });

  it("applies speed, track gain, pan and mute/solo", () => {
    const m = new Mixer(SR, new RampPcm(1_000_000));
    const L = new Float32Array(4), R = new Float32Array(4);
    m.render(seq([clip("c", 0, 100, 0, { speed: 2 })]), 10, 1, L, R, 4);
    expect([...L]).toEqual([21, 23, 25, 27]);
    m.render(seq([clip("c", 0, 100, 0)], { gainDb: -6.0206, pan: 1 }), 0, 1, L, R, 1);
    expect(L[0]).toBeCloseTo(0, 6);
    expect(R[0]).toBeCloseTo(-0.5, 3);
    m.render(seq([clip("c", 0, 100, 0)], { muted: true }), 0, 1, L, R, 1);
    expect(L[0]).toBe(0);
  });

  it("crossfades with equal power across a transition", () => {
    const a = clip("a", 0, 1000, 0);
    const b = clip("b", 1000, 1000, 5000, { transitionIn: { id: "t", type: "audio.crossfade", duration: 200 * FPS, alignment: "center", params: {} } });
    const m = new Mixer(SR, new RampPcm(1_000_000));
    const L = new Float32Array(1), R = new Float32Array(1);
    m.render(seq([a, b]), 1000, 1, L, R, 1); // the cut, progress 0.5
    const g = Math.SQRT1_2;
    expect(L[0]).toBeCloseTo((1000 + 1) * g + (5000 + 1) * g, 2);
    m.render(seq([a, b]), 899, 1, L, R, 1); // before the window: only A
    expect(L[0]).toBeCloseTo(900, 4);
  });
});

describe("audio DSP", () => {
  it("limiter holds the ceiling", () => {
    const p = createProcessor("audio.limiter", SR)!;
    const l = new Float32Array(4800).map((_, i) => Math.sin(i / 10) * 2), r = l.slice();
    p.process(l, r, l.length, { ceiling: -1, release: 50, input: 0 });
    const ceil = dbToGain(-1);
    for (const v of l) expect(Math.abs(v)).toBeLessThanOrEqual(ceil + 1e-6);
  });
  it("EQ boosts low frequencies", () => {
    const p = createProcessor("audio.eq3", SR)!;
    const n = 48000;
    const l = new Float32Array(n).map((_, i) => Math.sin((2 * Math.PI * 60 * i) / SR) * 0.1), r = l.slice();
    p.process(l, r, n, { low: 12, mid: 0, high: 0 });
    let pk = 0; for (let i = n / 2; i < n; i++) pk = Math.max(pk, Math.abs(l[i]!));
    expect(pk).toBeGreaterThan(0.3);
  });
});
