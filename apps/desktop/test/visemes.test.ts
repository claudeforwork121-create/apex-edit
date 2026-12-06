import { describe, expect, it } from "vitest";
import { analyzeVisemes, gateCurves, morphCurves, speakerGate, visemeRig, VISEMES, type Viseme, type VisemeFrameInfo } from "../src/renderer/model/visemes";

const SR = 16000, FPS = 60;

/** Formant-synthesised vowel: 120 Hz glottal pulses through resonators at F1, F2 and F3. */
function vowel(f1: number, f2: number, sec: number, amp = 0.3): Float32Array {
  const n = Math.round(sec * SR), x = new Float32Array(n);
  for (let i = 0; i < n; i += Math.round(SR / 120)) x[i] = 1;
  let y = x;
  for (const [f, bw] of [[f1, 90], [f2, 110], [2700, 160]] as const) {
    const r = Math.exp((-Math.PI * bw) / SR), c = 2 * r * Math.cos((2 * Math.PI * f) / SR), r2 = r * r;
    const o = new Float32Array(n);
    for (let i = 0; i < n; i++) o[i] = y[i]! + c * (o[i - 1] ?? 0) - r2 * (o[i - 2] ?? 0);
    y = o;
  }
  let peak = 0; for (const v of y) peak = Math.max(peak, Math.abs(v));
  return y.map((v) => (v / peak) * amp);
}
/** Deterministic noise, high-passed (an "s") or a short broadband burst (a "b"/"p" release). */
function noise(sec: number, amp: number, highpass: boolean): Float32Array {
  const n = Math.round(sec * SR), y = new Float32Array(n);
  let s = 12345, prev = 0, hp = 0;
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const w = (s / 0x7fffffff) * 2 - 1;
    hp = highpass ? 0.93 * (hp + w - prev) : w; prev = w;
    y[i] = hp * amp;
  }
  return y;
}
const silence = (sec: number) => new Float32Array(Math.round(sec * SR));
function concat(parts: [string, Float32Array][]): { audio: Float32Array; marks: { label: string; from: number; to: number }[] } {
  const total = parts.reduce((n, [, p]) => n + p.length, 0), audio = new Float32Array(total), marks: { label: string; from: number; to: number }[] = [];
  let o = 0;
  for (const [label, p] of parts) { audio.set(p, o); marks.push({ label, from: o / SR, to: (o + p.length) / SR }); o += p.length; }
  return { audio, marks };
}

const { audio, marks } = concat([
  ["sil", silence(0.3)],
  ["aa", vowel(760, 1300, 0.35)],
  ["closure", silence(0.07)],
  ["burst", noise(0.012, 0.5, false)],
  ["U", vowel(340, 780, 0.35)],
  ["I", vowel(300, 2300, 0.35)],
  ["SS", noise(0.22, 0.35, true)],
  ["O", vowel(520, 920, 0.35)],
  ["E", vowel(550, 1850, 0.35)],
  ["end", silence(0.3)],
]);

describe("spectral visemes", () => {
  const info: VisemeFrameInfo[] = [];
  const track = analyzeVisemes(audio, SR, FPS, info);
  const frameAt = (sec: number) => Math.max(0, Math.round(sec * FPS - 512 / SR / 2 * FPS));
  const dominant = (sec: number): Viseme => {
    const f = frameAt(sec);
    return VISEMES.reduce((best, v) => (track[v][f]! > track[best][f]! ? v : best), VISEMES[0]);
  };
  const mid = (label: string) => { const m = marks.find((x) => x.label === label)!; return (m.from + m.to) / 2 + 0.05; };

  it("finds the formants of each vowel", () => {
    for (const [label, f1, f2] of [["aa", 760, 1300], ["I", 300, 2300], ["U", 340, 780], ["O", 520, 920], ["E", 550, 1850]] as const) {
      const i = info[frameAt(mid(label))]!;
      expect(Math.abs(i.f1 - f1), `${label} F1 ${i.f1}`).toBeLessThan(110);
      expect(Math.abs(i.f2 - f2), `${label} F2 ${i.f2}`).toBeLessThan(220);
    }
  });

  it("picks the right mouth shape for each vowel, s and silence", () => {
    for (const label of ["aa", "U", "I", "O", "E", "SS"] as const) expect(dominant(mid(label)), label).toBe(label);
    expect(dominant(0.15)).toBe("sil");
    expect(dominant(mid("end") + 0.1)).toBe("sil");
  });

  it("closes the lips before a burst (m/b/p)", () => {
    const m = marks.find((x) => x.label === "closure")!;
    let maxPP = 0;
    for (let f = Math.floor(m.from * FPS); f <= Math.ceil(m.to * FPS) + 1; f++) maxPP = Math.max(maxPP, track.PP[f] ?? 0);
    expect(maxPP).toBeGreaterThan(0.4);
    // ...but not in the long pause at the start.
    expect(track.PP[frameAt(0.15)]).toBeLessThan(0.05);
  });

  it("maps visemes onto Oculus/RPM, VRM and ARKit rigs", () => {
    const rpm = visemeRig(["viseme_sil", "viseme_PP", "viseme_FF", "viseme_SS", "viseme_aa", "viseme_E", "viseme_I", "viseme_O", "viseme_U", "eyeBlinkLeft"]);
    expect(rpm?.family).toBe("visemes");
    expect(rpm!.shapes.get("O")![0]![0]).toBe("viseme_O");
    const vrm = visemeRig(["Fcl_MTH_A", "Fcl_MTH_I", "Fcl_MTH_U", "Fcl_MTH_E", "Fcl_MTH_O", "Fcl_EYE_Close"]);
    expect(vrm?.family).toBe("visemes");
    const ark = visemeRig(["jawOpen", "mouthFunnel", "mouthPucker", "mouthClose", "mouthSmileLeft", "mouthSmileRight", "mouthStretchLeft", "mouthStretchRight", "mouthPressLeft", "mouthPressRight", "mouthRollLower"]);
    expect(ark?.family).toBe("arkit");
    const curves = morphCurves(track, ark!);
    const at = (name: string, label: string) => curves.get(name)![frameAt(mid(label))]!;
    expect(at("mouthPucker", "U")).toBeGreaterThan(at("mouthPucker", "aa") + 0.2);
    expect(at("jawOpen", "aa")).toBeGreaterThan(at("jawOpen", "I") + 0.2);
    // Only an open-mouth shape: no viseme rig (the amplitude lip-sync handles it).
    expect(visemeRig(["jawOpen", "eyeBlinkLeft"])).toBeNull();
  });
});

describe("lip-sync per speaker", () => {
  const F = 705_600_000;
  // Speaker 0 says "aa" for 0.3–0.65 s; speaker 1 says "oo" for 0.65–1.0 s (from the clip built above).
  const segs = [{ start: 0.3 * F, end: 0.65 * F, speaker: 0 }, { start: 0.65 * F, end: 1.1 * F, speaker: 1 }];
  const track = analyzeVisemes(audio, SR, FPS);
  const ark = visemeRig(["jawOpen", "mouthFunnel", "mouthPucker", "mouthClose"])!;
  const frameSrc = (i: number) => (i / FPS + 0.016) * F;

  it("keeps only the chosen speaker's lines, with soft edges", () => {
    const g = speakerGate(segs, 0, track.aa.length, frameSrc, FPS);
    expect(g[Math.round(0.45 * FPS)]).toBeCloseTo(1, 5);
    expect(g[Math.round(0.85 * FPS)]).toBeCloseTo(0, 5);
    const edge = Math.round(0.65 * FPS);
    expect(g[edge]!).toBeGreaterThan(0.05); expect(g[edge]!).toBeLessThan(0.95); // eases, no snap
  });

  it("each character mouths only their own words", () => {
    const peakIn = (c: Float32Array, a: number, b: number) => { let m = 0; for (let i = Math.round(a * FPS); i < Math.round(b * FPS); i++) m = Math.max(m, c[i] ?? 0); return m; };
    const mine = morphCurves(track, ark); gateCurves(mine, speakerGate(segs, 0, track.aa.length, frameSrc, FPS));
    const theirs = morphCurves(track, ark); gateCurves(theirs, speakerGate(segs, 1, track.aa.length, frameSrc, FPS));
    expect(peakIn(mine.get("jawOpen")!, 0.35, 0.6)).toBeGreaterThan(0.3);
    expect(peakIn(mine.get("jawOpen")!, 0.75, 1.0)).toBeLessThan(0.02);
    expect(peakIn(theirs.get("mouthPucker")!, 0.75, 1.0)).toBeGreaterThan(0.3);
    expect(peakIn(theirs.get("jawOpen")!, 0.35, 0.55)).toBeLessThan(0.02); // clear of the 60 ms fade into their line
  });
});

