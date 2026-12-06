/**
 * Spectral visemes for lip-sync. Speech is cut into short overlapping windows
 * (60 per second); each window's spectrum gives:
 *  - loudness → how open the mouth is,
 *  - the first two formants (F1, F2) → which vowel shape (ah, eh, ee, oh, oo),
 *  - hiss in the top band → s/sh or f/v,
 *  - a short silence right before a sharp onset → closed lips (m, b, p).
 * The result drives whatever mouth shapes the model has: Oculus / Ready Player
 * Me visemes, VRM vowels, Character Creator visemes, or ARKit blend shapes.
 */
import type { ModelObject, Flicks } from "@apex/contract";
import { findMorph, applyMorphTracks } from "./posing";

export const VISEMES = ["sil", "PP", "FF", "SS", "aa", "E", "I", "O", "U"] as const;
export type Viseme = (typeof VISEMES)[number];
export type VisemeTrack = Record<Viseme, Float32Array>;

/* --------------------------------- FFT --------------------------------- */

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci, ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti; re[a] = re[a]! + tr; im[a] = im[a]! + ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/* ------------------------------ analysis ------------------------------ */

/** Vowel prototypes (F1, F2 in Hz), adult average. */
const VOWELS: [Viseme, number, number][] = [["aa", 760, 1300], ["E", 550, 1850], ["I", 320, 2300], ["O", 520, 920], ["U", 340, 780]];
const bark = (f: number) => 13 * Math.atan(0.00076 * f) + 3.5 * Math.atan((f / 7500) ** 2);

export interface VisemeFrameInfo { energy: number; f1: number; f2: number; hiss: number }

/**
 * Per-frame viseme weights (0..1) at `fps` frames per second.
 * `info` (optional) receives the raw per-frame measurements for tests and debugging.
 */
export function analyzeVisemes(samples: Float32Array, sampleRate: number, fps = 60, info?: VisemeFrameInfo[]): VisemeTrack {
  const N = 512;
  const hop = sampleRate / fps;
  const frames = Math.max(0, Math.floor((samples.length - N) / hop) + 1);
  const out = Object.fromEntries(VISEMES.map((v) => [v, new Float32Array(frames)])) as VisemeTrack;
  if (!frames) return out;
  const hann = new Float64Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
  const binHz = sampleRate / N;
  const bin = (hz: number) => Math.max(1, Math.min(N / 2 - 1, Math.round(hz / binHz)));
  const re = new Float64Array(N), im = new Float64Array(N);
  const energy = new Float64Array(frames), f1s = new Float64Array(frames), f2s = new Float64Array(frames), hiss = new Float64Array(frames), voiced = new Float64Array(frames);
  const env = new Float64Array(N / 2);
  for (let f = 0; f < frames; f++) {
    const o = Math.floor(f * hop);
    let e = 0;
    for (let i = 0; i < N; i++) { const x = samples[o + i]! * hann[i]!; re[i] = x; im[i] = 0; e += x * x; }
    energy[f] = Math.sqrt(e / N);
    fft(re, im);
    const mag = (k: number) => Math.hypot(re[k]!, im[k]!);
    // Band energies: voiced (80 Hz–1 kHz), formant (1–3 kHz), hiss (3.5–7.5 kHz).
    let lo = 0, hi = 0, tot = 0;
    for (let k = 1; k < N / 2; k++) {
      const m2 = mag(k) ** 2, hz = k * binHz;
      tot += m2;
      if (hz >= 80 && hz < 1000) lo += m2;
      else if (hz >= 3500 && hz < Math.min(7500, sampleRate / 2)) hi += m2;
    }
    hiss[f] = tot > 0 ? hi / tot : 0;
    voiced[f] = tot > 0 ? lo / tot : 0;
    // Smoothed log spectrum (spectral envelope) for formant picking.
    for (let k = 0; k < N / 2; k++) env[k] = Math.log(1e-9 + mag(k));
    const sm = new Float64Array(N / 2), r = Math.max(2, Math.round(160 / binHz));
    for (let k = 0; k < N / 2; k++) { let s = 0, c = 0; for (let j = Math.max(0, k - r); j <= Math.min(N / 2 - 1, k + r); j++) { s += env[j]!; c++; } sm[k] = s / c; }
    const peak = (a: number, b: number) => { let best = bin(a); for (let k = bin(a); k <= bin(b); k++) if (sm[k]! > sm[best]!) best = k; return best * binHz; };
    const f1 = peak(250, 1000);
    const f2 = peak(Math.max(f1 + 300, 700), 2800);
    f1s[f] = f1; f2s[f] = f2;
    info?.push({ energy: energy[f]!, f1, f2, hiss: hiss[f]! });
  }
  // Loudness normalised to the loud end, with a noise gate.
  // Reference level from voiced frames only: a loud "s" mustn't make vowels look quiet.
  const voicedE = Array.from(energy).filter((_, f) => hiss[f]! < 0.35);
  const sorted = Float64Array.from(voicedE.length > frames * 0.1 ? voicedE : Array.from(energy)).sort();
  const loud = sorted[Math.floor(sorted.length * 0.95)] || 1e-9;
  const gate = loud * 0.1;
  const open = new Float64Array(frames);
  for (let f = 0; f < frames; f++) open[f] = energy[f]! < gate ? 0 : Math.min(1, (energy[f]! - gate) / Math.max(1e-9, loud - gate)) ** 0.7;

  const raw = Object.fromEntries(VISEMES.map((v) => [v, new Float64Array(frames)])) as Record<Viseme, Float64Array>;
  for (let f = 0; f < frames; f++) {
    if (open[f]! <= 0) { raw.sil[f] = 1; continue; }
    if (hiss[f]! > 0.35 && voiced[f]! < 0.35) {
      // Fricative: strong concentrated hiss = s/sh/z (teeth together, lips spread); weak = f/v (lower lip to teeth).
      // "s" is far louder than "f" (roughly -12 dB vs -25 dB below the vowels).
      if (energy[f]! > loud * 0.15 && hiss[f]! > 0.45) raw.SS[f] = 1; else raw.FF[f] = 1;
      continue;
    }
    // Vowel: soft nearest-prototype in Bark space.
    const b1 = bark(f1s[f]!), b2 = bark(f2s[f]!);
    let sum = 0;
    const w = VOWELS.map(([, p1, p2]) => { const d2 = (b1 - bark(p1)) ** 2 + 0.5 * (b2 - bark(p2)) ** 2; const x = Math.exp(-d2 / 1.2); sum += x; return x; });
    VOWELS.forEach(([v], i) => { raw[v][f] = sum > 0 ? w[i]! / sum : 0; });
  }
  // Lip closures (m, b, p): a short dip (under ~150 ms) between loud speech, with a quick rise after it.
  // The dip need not be silent: an "m" keeps humming through closed lips.
  const maxDip = Math.round(fps * 0.15), before = Math.round(fps * 0.12), after = 3;
  for (let f = 0; f < frames; ) {
    if (energy[f]! >= loud * 0.3) { f++; continue; }
    let g = f;
    while (g < frames && energy[g]! < loud * 0.3) g++;
    const len = g - f;
    let loudBefore = false, loudAfter = false;
    for (let k = Math.max(0, f - before); k < f; k++) if (energy[k]! > loud * 0.5) loudBefore = true;
    for (let k = g; k < Math.min(frames, g + after); k++) if (energy[k]! > loud * 0.5) loudAfter = true;
    if (len <= maxDip && loudBefore && loudAfter) for (let k = f; k < g; k++) { for (const v of VISEMES) raw[v][k] = 0; raw.PP[k] = 1; }
    f = g;
  }
  // Coarticulation: the mouth moves toward each shape quickly and leaves it more slowly.
  for (const v of VISEMES) {
    let s = 0;
    const src = raw[v], dst = out[v];
    for (let f = 0; f < frames; f++) {
      s += (src[f]! - s) * (src[f]! > s ? 0.55 : 0.28);
      dst[f] = s;
    }
  }
  // Vowel shapes scale with how open the mouth is.
  for (const [v] of VOWELS) for (let f = 0; f < frames; f++) out[v][f] = out[v][f]! * Math.max(0.15, open[f]!);
  return out;
}

/* ------------------------------ rig mapping ------------------------------ */

type Recipe = [names: string[], weight: number][];
/** For each viseme, which blend shapes to drive (first name found wins), per rig family. */
const DIRECT: Record<Viseme, string[]> = {
  sil: ["viseme_sil", "V_None"],
  PP: ["viseme_PP", "V_Explosive", "vrc.v_pp", "MBP"],
  FF: ["viseme_FF", "V_Dental_Lip", "vrc.v_ff", "FV"],
  SS: ["viseme_SS", "V_Tight", "vrc.v_ss", "S"],
  aa: ["viseme_aa", "V_Open", "vrc.v_aa", "aa", "A", "Fcl_MTH_A", "MTH_A"],
  E: ["viseme_E", "V_Wide", "vrc.v_e", "ee", "E", "Fcl_MTH_E", "MTH_E"],
  I: ["viseme_I", "V_Affricate", "vrc.v_ih", "ih", "I", "Fcl_MTH_I", "MTH_I"],
  O: ["viseme_O", "V_Tight_O", "vrc.v_oh", "oh", "O", "Fcl_MTH_O", "MTH_O"],
  U: ["viseme_U", "V_Lip_Open", "vrc.v_ou", "ou", "U", "Fcl_MTH_U", "MTH_U"],
};
const ARKIT: Record<Viseme, Recipe> = {
  sil: [],
  PP: [[["mouthClose"], 0.55], [["mouthPressLeft"], 0.5], [["mouthPressRight"], 0.5]],
  FF: [[["mouthRollLower"], 0.65], [["mouthUpperUpLeft"], 0.25], [["mouthUpperUpRight"], 0.25], [["jawOpen"], 0.08]],
  SS: [[["mouthStretchLeft"], 0.45], [["mouthStretchRight"], 0.45], [["mouthSmileLeft"], 0.2], [["mouthSmileRight"], 0.2], [["jawOpen"], 0.06]],
  aa: [[["jawOpen"], 0.7], [["mouthLowerDownLeft"], 0.3], [["mouthLowerDownRight"], 0.3]],
  E: [[["jawOpen"], 0.38], [["mouthStretchLeft"], 0.4], [["mouthStretchRight"], 0.4], [["mouthUpperUpLeft"], 0.15], [["mouthUpperUpRight"], 0.15]],
  I: [[["jawOpen"], 0.18], [["mouthSmileLeft"], 0.4], [["mouthSmileRight"], 0.4], [["mouthStretchLeft"], 0.3], [["mouthStretchRight"], 0.3]],
  O: [[["jawOpen"], 0.42], [["mouthFunnel"], 0.75]],
  U: [[["jawOpen"], 0.14], [["mouthPucker"], 0.9], [["mouthFunnel"], 0.3]],
};

/** ARKit names come as "mouthSmileLeft" or "mouthSmile_L" (Face Cap, some exporters). */
const arkitAliases = (n: string): string[] => {
  const m = /^(.*)(Left|Right)$/.exec(n);
  return m ? [n, `${m[1]}_${m[2]![0]}`, `${m[1]}${m[2]![0]}`] : [n];
};

export interface VisemeRig { family: "visemes" | "arkit"; shapes: Map<Viseme, [morph: string, weight: number][]> }

/** How to show visemes on this model, or null if it only has an open-mouth shape (use the amplitude lip-sync). */
export function visemeRig(morphs: string[]): VisemeRig | null {
  const direct = new Map<Viseme, [string, number][]>();
  for (const v of VISEMES) { const m = findMorph(morphs, ...DIRECT[v]); if (m) direct.set(v, [[m, 1]]); }
  const vowels = (["aa", "E", "I", "O", "U"] as Viseme[]).filter((v) => direct.has(v)).length;
  if (vowels >= 3) return { family: "visemes", shapes: direct };
  const ark = new Map<Viseme, [string, number][]>();
  for (const v of VISEMES) {
    const list: [string, number][] = [];
    for (const [names, w] of ARKIT[v]) { const m = findMorph(morphs, ...names.flatMap(arkitAliases)); if (m && !list.some(([x]) => x === m)) list.push([m, w]); }
    if (list.length) ark.set(v, list);
  }
  const hasRound = ark.has("O") && ark.get("O")!.some(([m]) => /funnel/i.test(m)) || ark.has("U") && ark.get("U")!.some(([m]) => /pucker/i.test(m));
  if (ark.has("aa") && hasRound) return { family: "arkit", shapes: ark };
  return null;
}

/** Per-morph weight curves (0..1 per frame) for a rig from viseme weights. */
export function morphCurves(track: VisemeTrack, rig: VisemeRig): Map<string, Float32Array> {
  const frames = track.aa.length;
  const out = new Map<string, Float32Array>();
  for (const [v, list] of rig.shapes) for (const [m, w] of list) {
    const c = out.get(m) ?? new Float32Array(frames);
    for (let f = 0; f < frames; f++) c[f] = Math.min(1, c[f]! + track[v][f]! * w);
    out.set(m, c);
  }
  // Silence is the rest pose for every rig: don't key "sil" shapes up from nothing.
  return out;
}

/** Key the viseme curves onto the model. `toScene(frame)` maps an analysis frame to scene time (or null). */
export function applyVisemes(o: ModelObject, curves: Map<string, Float32Array>, toScene: (frame: number) => Flicks | null): number {
  return applyMorphTracks(o, curves, toScene);
}

/**
 * Gate for one speaker: 1 while `speaker` is talking, 0 otherwise, with ~60 ms soft edges so
 * the mouth eases shut instead of snapping. `frameSource(i)` gives frame i's source time (flicks);
 * segments are in the asset's source time (MediaAsset.speakers).
 */
export function speakerGate(segments: { start: Flicks; end: Flicks; speaker: number }[], speaker: number, frames: number, frameSource: (i: number) => Flicks, fps = 60): Float32Array {
  const g = new Float32Array(frames);
  const mine = segments.filter((s) => s.speaker === speaker).sort((a, b) => a.start - b.start);
  let k = 0;
  for (let i = 0; i < frames; i++) {
    const t = frameSource(i);
    while (k < mine.length && mine[k]!.end < t) k++;
    const s = mine[k];
    g[i] = s && t >= s.start && t <= s.end ? 1 : 0;
  }
  // Soften the edges.
  const r = Math.max(1, Math.round(fps * 0.06)), out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) { let sum = 0, n = 0; for (let j = i - r; j <= i + r; j++) if (j >= 0 && j < frames) { sum += g[j]!; n++; } out[i] = sum / n; }
  return out;
}

/** Multiply every curve by a gate (in place). */
export function gateCurves(curves: Map<string, Float32Array>, gate: Float32Array): void {
  for (const c of curves.values()) for (let i = 0; i < c.length; i++) c[i] = c[i]! * (gate[i] ?? 0);
}
