import { describe, expect, it } from "vitest";
import { clusterSpeakers, labelsToSegments, majoritySpeaker, spectralEmbedding, speechRegions, speechWindows, speakerAt } from "../src/renderer/model/speakers";

const SR = 16000;
const VOWELS: [number, number][] = [[730, 1090], [270, 2290], [300, 870], [530, 1840], [570, 840]];

/** A synthetic voice: glottal pulses at f0 (with slow vibrato) through three formant resonators, changing vowel every 250 ms. */
function voice(sec: number, f0: number, formantScale: number, seed: number): Float32Array {
  const n = Math.round(sec * SR), x = new Float32Array(n);
  let phase = 0, s = seed;
  for (let i = 0; i < n; i++) {
    const f = f0 * (1 + 0.03 * Math.sin((2 * Math.PI * 5 * i) / SR));
    phase += f / SR;
    if (phase >= 1) { phase -= 1; x[i] = 1; }
    s = (s * 1103515245 + 12345) & 0x7fffffff; x[i]! += ((s / 0x7fffffff) - 0.5) * 0.02;
  }
  const out = new Float32Array(n), seg = Math.round(0.25 * SR);
  for (let start = 0, v = seed % VOWELS.length; start < n; start += seg, v = (v + 2) % VOWELS.length) {
    let y: Float32Array = x.subarray(start, Math.min(n, start + seg)).slice();
    for (const [fc, bw] of [[VOWELS[v]![0] * formantScale, 80], [VOWELS[v]![1] * formantScale, 100], [2600 * formantScale, 150]] as const) {
      const r = Math.exp((-Math.PI * bw) / SR), c = 2 * r * Math.cos((2 * Math.PI * fc) / SR), o = new Float32Array(y.length);
      for (let i = 0; i < y.length; i++) o[i] = y[i]! + c * (o[i - 1] ?? 0) - r * r * (o[i - 2] ?? 0);
      y = o;
    }
    out.set(y, start);
  }
  let pk = 0; for (const v of out) pk = Math.max(pk, Math.abs(v));
  return out.map((v) => (v / pk) * 0.3);
}

function conversation() {
  // [speaker, seconds] with 0.6 s pauses between turns.
  const turns: [number, number][] = [[0, 2.5], [1, 2.0], [0, 1.8], [1, 2.4], [0, 2.2], [1, 1.6]];
  const parts: Float32Array[] = [], truth: { start: number; end: number; speaker: number }[] = [];
  let t = 0.4; parts.push(new Float32Array(Math.round(0.4 * SR)));
  turns.forEach(([sp, sec], i) => {
    parts.push(sp === 0 ? voice(sec, 110, 1.0, 11 + i) : voice(sec, 215, 1.2, 29 + i));
    truth.push({ start: t, end: t + sec, speaker: sp });
    t += sec;
    parts.push(new Float32Array(Math.round(0.6 * SR))); t += 0.6;
  });
  const audio = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { audio.set(p, o); o += p.length; }
  // A little background noise.
  let s = 5; for (let i = 0; i < audio.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; audio[i]! += ((s / 0x7fffffff) - 0.5) * 0.002; }
  return { audio, truth };
}

function detect(audio: Float32Array, speakers?: number) {
  const regions = speechRegions(audio, SR);
  const wins = speechWindows(regions);
  const embs = wins.map((w) => spectralEmbedding(audio.subarray(Math.round(w.start * SR), Math.round(w.end * SR)), SR));
  const labels = clusterSpeakers(embs, { speakers });
  return { regions, labels, segs: labelsToSegments(wins, labels, regions) };
}

describe("speaker detection", () => {
  it("finds speech regions within 0.15 s of the turns", () => {
    const { audio, truth } = conversation();
    const regions = speechRegions(audio, SR);
    expect(regions.length).toBe(truth.length);
    regions.forEach((r, i) => { expect(Math.abs(r.start - truth[i]!.start)).toBeLessThan(0.15); expect(Math.abs(r.end - truth[i]!.end)).toBeLessThan(0.2); });
  });

  it("separates two voices with boundaries within 0.2 s", () => {
    const { audio, truth } = conversation();
    const { labels, segs } = detect(audio);
    expect(new Set(labels).size).toBe(2);
    expect(segs.length).toBe(truth.length);
    segs.forEach((s, i) => {
      expect(s.speaker).toBe(truth[i]!.speaker); // first voice heard is speaker 0
      expect(Math.abs(s.start - truth[i]!.start)).toBeLessThan(0.2);
      expect(Math.abs(s.end - truth[i]!.end)).toBeLessThan(0.2);
    });
    expect(speakerAt(segs, 1.0)).toBe(0);
    expect(majoritySpeaker(segs, 3.0, 4.0)).toBe(1);
  });

  it("keeps one voice as one speaker, and honours a speaker count", () => {
    for (const [f0, sc] of [[110, 1], [180, 1.1], [215, 1.2]] as const) expect(new Set(detect(voice(8, f0, sc, 5)).labels).size).toBe(1);
    const one = voice(6, 120, 1.0, 3);
    const gaps = new Float32Array(one.length + SR);
    gaps.set(one.subarray(0, SR * 3), 0); gaps.set(one.subarray(SR * 3), SR * 3 + SR);
    expect(new Set(detect(gaps).labels).size).toBe(1);
    const { audio } = conversation();
    expect(new Set(detect(audio, 2).labels).size).toBe(2);
    expect(new Set(detect(audio, 1).labels).size).toBe(1);
  });

  it("absorbs flips shorter than half a second", () => {
    const wins = Array.from({ length: 12 }, (_, i) => ({ start: i * 0.25, end: i * 0.25 + 0.5 }));
    const labels = [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0];
    const segs = labelsToSegments(wins, labels, [{ start: 0, end: 3.25 }]);
    expect(segs).toHaveLength(1);
    expect(segs[0]!.speaker).toBe(0);
  });
});
