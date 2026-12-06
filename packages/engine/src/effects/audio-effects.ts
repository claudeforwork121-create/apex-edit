/** Audio effect descriptors (DSP lives in src/audio/dsp.ts and runs in the mixer). */
import type { EffectDescriptor, ParamDescriptor } from "@apex/contract";

const num = (key: string, label: string, def: number, min: number, max: number, extra: Partial<ParamDescriptor> = {}): ParamDescriptor =>
  ({ key, label, type: "number", default: def, min, max, animatable: true, ...extra });
const db = (key: string, label: string, def: number, min = -24, max = 24, extra: Partial<ParamDescriptor> = {}) => num(key, label, def, min, max, { unit: "dB", step: 0.1, ...extra });
const hz = (key: string, label: string, def: number, extra: Partial<ParamDescriptor> = {}) => num(key, label, def, 20, 20000, { unit: "Hz", step: 1, ...extra });

export const AUDIO_EFFECTS: EffectDescriptor[] = [
  { type: "audio.eq3", label: "3-Band EQ", category: "Audio", appliesTo: ["audio"], params: [db("low", "Low", 0), db("mid", "Mid", 0), db("high", "High", 0)] },
  { type: "audio.compressor", label: "Compressor", category: "Audio", appliesTo: ["audio"], params: [
    db("threshold", "Threshold", -18, -60, 0), num("ratio", "Ratio", 4, 1, 20, { step: 0.1 }),
    num("attack", "Attack", 10, 0.1, 200, { unit: "ms" }), num("release", "Release", 100, 5, 2000, { unit: "ms" }),
    db("makeup", "Makeup gain", 0, 0, 24), db("knee", "Knee", 6, 0, 24),
  ] },
  { type: "audio.parametric-eq", label: "Parametric EQ", category: "Audio", appliesTo: ["audio"], description: "Low cut, two bells, high shelf.", params: [
    hz("lowCut", "Low cut", 20, { group: "Low cut" }),
    hz("f1", "Bell 1 frequency", 250, { group: "Bell 1" }), db("g1", "Bell 1 gain", 0, -24, 24, { group: "Bell 1" }), num("q1", "Bell 1 Q", 1, 0.1, 10, { step: 0.01, group: "Bell 1" }),
    hz("f2", "Bell 2 frequency", 2500, { group: "Bell 2" }), db("g2", "Bell 2 gain", 0, -24, 24, { group: "Bell 2" }), num("q2", "Bell 2 Q", 1, 0.1, 10, { step: 0.01, group: "Bell 2" }),
    hz("highShelf", "High shelf frequency", 8000, { group: "High shelf" }), db("highGain", "High shelf gain", 0, -24, 24, { group: "High shelf" }),
  ] },
  { type: "audio.limiter", label: "Limiter", category: "Audio", appliesTo: ["audio"], description: "Look-ahead brickwall limiter.", params: [
    db("ceiling", "Ceiling", -1, -24, 0), num("release", "Release", 50, 1, 1000, { unit: "ms" }), db("input", "Input gain", 0, 0, 24),
  ] },
  { type: "audio.reverb", label: "Reverb", category: "Audio", appliesTo: ["audio"], params: [
    num("mix", "Mix", 25, 0, 100, { unit: "%" }), num("room", "Room size", 60, 0, 100, { unit: "%" }),
    num("damping", "Damping", 50, 0, 100, { unit: "%" }), num("preDelay", "Pre-delay", 20, 0, 200, { unit: "ms" }), num("width", "Width", 100, 0, 100, { unit: "%" }),
  ] },
  { type: "audio.denoise", label: "De-noise", category: "Audio", appliesTo: ["audio"], description: "Downward expander that learns the noise floor and pulls hiss and room tone down between words.", params: [
    num("reduction", "Reduction", 12, 0, 40, { unit: "dB" }), num("sensitivity", "Sensitivity", 50, 0, 100, { unit: "%" }),
  ] },
  { type: "audio.gain", label: "Gain", category: "Audio", appliesTo: ["audio"], params: [db("gain", "Gain", 0, -60, 24)] },
  { type: "audio.delay", label: "Delay", category: "Audio", appliesTo: ["audio"], params: [
    num("time", "Time", 250, 1, 2000, { unit: "ms" }), num("feedback", "Feedback", 30, 0, 95, { unit: "%" }), num("mix", "Mix", 25, 0, 100, { unit: "%" }),
  ] },
];

export const AUDIO_EFFECT_MAP = new Map(AUDIO_EFFECTS.map((e) => [e.type, e]));
