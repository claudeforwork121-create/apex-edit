/**
 * Character animation helpers: bone posing state, mirroring, pose copy/paste,
 * facial expression presets, audio-driven lip-sync and body-language presets.
 * Everything writes ordinary keyframes on ModelObject.poses / ModelObject.morphs.
 */
import { create } from "zustand";
import type { Animatable, Flicks, Keyframe, ModelObject, Transform3D, Vec3 } from "@apex/contract";
import { evaluate, secondsToFlicks, constant } from "@apex/contract";
import { newId } from "./factory";
import { setAnimatable } from "./edit";

/* ------------------------------- state ------------------------------- */

interface PosingState {
  /** Model object being posed (bone mode in the viewport), or null. */
  objectId: string | null;
  bone: string | null;
  clipboard: Record<string, Vec3> | null;
  set: (p: Partial<PosingState>) => void;
}
export const usePosing = create<PosingState>()((set) => ({ objectId: null, bone: null, clipboard: null, set: (p) => set(p) }));

/* ------------------------------- bones ------------------------------- */

export const emptyPose = (): Transform3D => ({ position: constant<Vec3>([0, 0, 0]), rotation: constant<Vec3>([0, 0, 0]), scale: constant<Vec3>([1, 1, 1]) });

/** Pose entry for a bone, created on demand. */
export function poseOf(o: ModelObject, bone: string): Transform3D {
  return (o.poses[bone] ??= emptyPose());
}

/** Write a bone rotation at time t (keyframes when animated or auto-key). */
export function setBoneRotation(o: ModelObject, bone: string, t: Flicks, rot: Vec3, autoKey: boolean, tol: Flicks): void {
  setAnimatable(poseOf(o, bone).rotation, t, rot, autoKey, tol);
}

const SIDE_PAIRS: [RegExp, string][] = [
  [/left/g, "right"], [/right/g, "left"], [/Left/g, "Right"], [/Right/g, "Left"], [/LEFT/g, "RIGHT"], [/RIGHT/g, "LEFT"],
];
/** Bone name without rig prefixes and exporter suffixes ("mixamorig_LeftHand_013" → "LeftHand"). */
export const canonicalBone = (name: string): string => name.replace(/^(mixamorig\d*[:_]|armature[|:]|bip0?1[ _])/i, "").replace(/(_\d+)+$/, "");

/** Name of the bone on the other side (Left↔Right, _L↔_R, .L↔.R, L_↔R_), or null. */
export function mirrorName(name: string, all: string[]): string | null {
  const cands: string[] = [];
  for (const [re, to] of SIDE_PAIRS) if (re.test(name)) { re.lastIndex = 0; cands.push(name.replace(re, to)); }
  const sfx = /([._ -])([LlRr])$/.exec(name);
  if (sfx) cands.push(name.slice(0, -1) + ({ L: "R", R: "L", l: "r", r: "l" } as Record<string, string>)[sfx[2]!]);
  const pfx = /^([LlRr])([._ -])/.exec(name);
  if (pfx) cands.push(({ L: "R", R: "L", l: "r", r: "l" } as Record<string, string>)[pfx[1]!] + name.slice(1));
  // Separator-free suffix inside a word: "Thumb1_L" handled above; "HandL" → "HandR".
  const tail = /^(.*[a-z0-9])([LR])$/.exec(name);
  if (tail) cands.push(tail[1] + (tail[2] === "L" ? "R" : "L"));
  for (const c of cands) if (c !== name && all.includes(c)) return c;
  // Exporters add per-bone numbers (Sketchfab: "..._013" vs "..._037"): compare canonical names.
  const canon = canonicalBone(name);
  if (canon !== name) {
    const other = mirrorName(canon, all.map(canonicalBone));
    if (other) return all.find((b) => canonicalBone(b) === other && b !== name) ?? null;
  }
  return null;
}

/** Mirrored local rotation for the opposite bone (symmetric rigs: keep X, negate Y and Z). */
export const mirrorRotation = (r: Vec3): Vec3 => [r[0], -r[1], -r[2]];

/** Current pose of every overridden bone at time t. */
export function capturePose(o: ModelObject, t: Flicks): Record<string, Vec3> {
  const out: Record<string, Vec3> = {};
  for (const [b, tr] of Object.entries(o.poses)) out[b] = evaluate(tr.rotation, t) as Vec3;
  return out;
}

/** Key every overridden bone at t (locks the whole pose in place). */
export function keyWholePose(o: ModelObject, t: Flicks, tol: Flicks): number {
  let n = 0;
  for (const tr of Object.values(o.poses)) { setAnimatable(tr.rotation, t, evaluate(tr.rotation, t) as Vec3, true, tol); n++; }
  return n;
}

/* ------------------------------- face ------------------------------- */

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Find a morph target by any of the given names (ARKit, VRM, Daz/CC, generic), case- and separator-insensitive. */
export function findMorph(morphs: string[], ...names: string[]): string | null {
  const map = new Map(morphs.map((m) => [norm(m), m]));
  for (const n of names) {
    const hit = map.get(norm(n));
    if (hit) return hit;
  }
  // Prefix-insensitive match ("Fcl_MTH_A", "head_jawOpen", "blendShape1.jawOpen").
  for (const n of names) {
    const k = norm(n);
    const hit = morphs.find((m) => norm(m).endsWith(k) && k.length >= 3);
    if (hit) return hit;
  }
  return null;
}

/** Expression presets: weights keyed by alternative morph names; the first name the model has wins. */
export const EXPRESSIONS: { id: string; label: string; weights: [string[], number][] }[] = [
  { id: "neutral", label: "Neutral", weights: [] },
  { id: "smile", label: "Smile", weights: [[["mouthSmileLeft", "Mouth_Smile_L", "Smile_Left", "happy", "Joy"], 0.85], [["mouthSmileRight", "Mouth_Smile_R", "Smile_Right"], 0.85], [["cheekSquintLeft", "CheekPuff_Left"], 0.25], [["cheekSquintRight", "CheekPuff_Right"], 0.25], [["eyeSquintLeft", "Squint_Left"], 0.3], [["eyeSquintRight", "Squint_Right"], 0.3]] },
  { id: "smug", label: "Smug", weights: [[["mouthSmileLeft", "Mouth_Smile_L", "Smile_Left", "relaxed", "fun"], 0.7], [["browDownRight", "Brow_Drop_R", "BrowsDown_Right"], 0.5], [["eyeSquintRight", "Squint_Right"], 0.45], [["mouthPressLeft", "Midmouth_Left"], 0.3], [["mouthPressRight"], 0.3]] },
  { id: "angry", label: "Angry", weights: [[["browDownLeft", "Brow_Drop_L", "BrowsDown_Left", "angry"], 1], [["browDownRight", "Brow_Drop_R", "BrowsDown_Right"], 1], [["BrowsIn_Left"], 0.6], [["BrowsIn_Right"], 0.6], [["noseSneerLeft", "NoseScrunch_Left"], 0.5], [["noseSneerRight", "NoseScrunch_Right"], 0.5], [["mouthFrownLeft", "Mouth_Frown_L", "Frown_Left"], 0.45], [["mouthFrownRight", "Mouth_Frown_R", "Frown_Right"], 0.45], [["jawForward", "JawForeward"], 0.2], [["eyeSquintLeft", "Squint_Left"], 0.4], [["eyeSquintRight", "Squint_Right"], 0.4]] },
  { id: "sad", label: "Sad", weights: [[["browInnerUp", "Brow_Raise_Inner_L", "BrowsIn_Left", "sad", "sorrow"], 0.85], [["BrowsIn_Right"], 0.85], [["BrowsOuterLower_Left"], 0.6], [["BrowsOuterLower_Right"], 0.6], [["mouthFrownLeft", "Mouth_Frown_L", "Frown_Left"], 0.7], [["mouthFrownRight", "Mouth_Frown_R", "Frown_Right"], 0.7], [["mouthPucker", "LowerLipOut"], 0.25], [["eyeLookDownLeft"], 0.3], [["eyeLookDownRight"], 0.3]] },
  { id: "surprised", label: "Surprised", weights: [[["browInnerUp", "BrowsUp_Left", "surprised"], 1], [["browOuterUpLeft", "BrowsUp_Right"], 1], [["browOuterUpRight"], 1], [["eyeWideLeft", "EyesWide_Left"], 1], [["eyeWideRight", "EyesWide_Right"], 1], [["jawOpen", "Jaw_Down", "mouthOpen", "aa", "A"], 0.45]] },
  { id: "shocked", label: "Shocked", weights: [[["jawOpen", "Jaw_Down", "mouthOpen", "aa", "A", "surprised"], 0.9], [["MouthOpen"], 0.5], [["eyeWideLeft", "EyesWide_Left"], 1], [["eyeWideRight", "EyesWide_Right"], 1], [["browInnerUp", "BrowsUp_Left"], 0.9], [["BrowsUp_Right"], 0.9], [["mouthStretchLeft"], 0.4], [["mouthStretchRight"], 0.4]] },
  { id: "blink", label: "Blink", weights: [[["eyeBlinkLeft", "Eye_Blink_L", "Blink_Left", "blink", "blinkLeft"], 1], [["eyeBlinkRight", "Eye_Blink_R", "Blink_Right", "blinkRight"], 1]] },
];

/** Key a facial expression at t (other face morphs the preset doesn't use go to 0). Returns morphs written. */
export function applyExpression(o: ModelObject, morphs: string[], id: string, t: Flicks, tol: Flicks): number {
  const p = EXPRESSIONS.find((e) => e.id === id);
  if (!p) return 0;
  o.morphs ??= {};
  const targets = new Map<string, number>();
  for (const [names, w] of p.weights) { const m = findMorph(morphs, ...names); if (m) targets.set(m, Math.max(targets.get(m) ?? 0, w)); }
  // Everything already animated on the face resets unless the preset sets it.
  for (const name of Object.keys(o.morphs)) if (!targets.has(name)) targets.set(name, 0);
  for (const [name, w] of targets) {
    // A shape keyed for the first time starts from rest, not from this value held backwards.
    // Ease in over a quarter second rather than drifting from the start of the scene.
    if (!o.morphs[name]) { const t0 = Math.max(0, t - secondsToFlicks(0.25)); o.morphs[name] = t0 > tol ? { value: 0, keyframes: [{ id: newId(), t: t0, v: 0, interp: "bezier" }] } : constant(0); }
    setAnimatable(o.morphs[name]!, t, w, true, tol);
  }
  return targets.size;
}

/* ------------------------------- lip-sync ------------------------------- */

export type LipSyncTarget = { kind: "morph"; name: string; secondary?: string | null } | { kind: "jaw"; bone: string } | { kind: "head"; bone: string };

/** Best way to show speech on this model: a mouth/jaw blend shape, a jaw bone, or (masked characters) head motion. */
export function lipSyncTarget(morphs: string[], bones: string[]): LipSyncTarget | null {
  const open = findMorph(morphs, "jawOpen", "mouthOpen", "viseme_aa", "aa", "A", "Mouth_Open", "MTH_A", "Fcl_MTH_A", "vrc.v_aa", "Jaw_Open");
  if (open) return { kind: "morph", name: open, secondary: findMorph(morphs, "viseme_O", "mouthFunnel", "oh", "O", "ou", "Fcl_MTH_O", "vrc.v_oh", "Jaw_Down") };
  const jaw = bones.find((b) => /jaw/i.test(canonicalBone(b)));
  if (jaw) return { kind: "jaw", bone: jaw };
  const head = bones.find((b) => /^head$/i.test(canonicalBone(b))) ?? bones.find((b) => /head(?!.*(end|top))/i.test(canonicalBone(b)));
  return head ? { kind: "head", bone: head } : null;
}

/**
 * Speech envelope (0..1 per bucket) from waveform peaks (min/max pairs):
 * peak magnitude, normalised to the loud end, gated, and smoothed with a fast
 * attack / slower release like a real mouth.
 */
export function speechEnvelope(peaks: Float32Array): Float32Array {
  const n = peaks.length >> 1, raw = new Float32Array(n);
  for (let i = 0; i < n; i++) raw[i] = Math.max(Math.abs(peaks[2 * i]!), Math.abs(peaks[2 * i + 1]!));
  const sorted = Float32Array.from(raw).sort();
  const loud = sorted[Math.floor(sorted.length * 0.95)] || 1, gate = loud * 0.12;
  const out = new Float32Array(n);
  let v = 0;
  for (let i = 0; i < n; i++) {
    const x = raw[i]! < gate ? 0 : Math.min(1, (raw[i]! - gate) / Math.max(1e-6, loud - gate));
    v = x > v ? v + (x - v) * 0.75 : v + (x - v) * 0.35;
    out[i] = v;
  }
  return out;
}

/**
 * Lip-sync keys from an envelope. `toScene(i)` maps bucket i to scene time
 * (or null outside the scene). Keys are thinned where the mouth barely moves.
 */
export function applyLipSync(o: ModelObject, target: LipSyncTarget, env: Float32Array, toScene: (i: number) => Flicks | null): number {
  type K = { t: Flicks; v: number };
  const keys: K[] = [];
  let last: K | null = null, skipped: K | null = null;
  for (let i = 0; i < env.length; i++) {
    const t = toScene(i);
    if (t === null) continue;
    const v = Math.pow(env[i]!, 0.7);
    if (last && Math.abs(v - last.v) < 0.04 && i + 1 < env.length) { skipped = { t, v }; continue; }
    // Hold through the skipped stretch so the mouth doesn't drift open before a syllable.
    if (skipped && last && skipped.t > last.t) keys.push({ t: skipped.t, v: last.v });
    skipped = null;
    keys.push((last = { t, v }));
  }
  if (!keys.length) return 0;
  const span: [Flicks, Flicks] = [keys[0]!.t, keys[keys.length - 1]!.t];
  const merge = <T extends number | Vec3>(a: Animatable<T>, ks: { t: Flicks; v: T }[]) => {
    // Bracket the speech with the shape's own value so it doesn't leak before or after.
    const rest = (a.keyframes?.length ? evaluate(a, span[0]) : a.value) as T;
    const restAfter = (a.keyframes?.length ? evaluate(a, span[1]) : a.value) as T;
    const kept = (a.keyframes ?? []).filter((k) => k.t < span[0] - 1 || k.t > span[1] + 1);
    if (!kept.some((k) => k.t < span[0])) kept.push({ id: newId(), t: Math.max(0, span[0] - 1), v: rest, interp: "linear" } as Keyframe<T>);
    if (!kept.some((k) => k.t > span[1])) kept.push({ id: newId(), t: span[1] + 1, v: restAfter, interp: "linear" } as Keyframe<T>);
    a.keyframes = [...kept, ...ks.map((k) => ({ id: newId(), t: k.t, v: k.v, interp: "linear" }) as Keyframe<T>)].sort((x, y) => x.t - y.t);
  };
  if (target.kind === "morph") {
    o.morphs ??= {};
    merge((o.morphs[target.name] ??= constant(0)), keys.map((k) => ({ t: k.t, v: Math.min(1, k.v * 0.85) })));
    // Rounder lips on sustained sounds: secondary shape follows a slow average of the envelope.
    if (target.secondary) {
      let s = 0;
      merge((o.morphs[target.secondary] ??= constant(0)), keys.map((k) => { s = s * 0.8 + k.v * 0.2; return { t: k.t, v: Math.min(0.6, s * 0.5) }; }));
    }
  } else if (target.kind === "jaw") {
    merge(poseOf(o, target.bone).rotation, keys.map((k) => ({ t: k.t, v: [k.v * 18, 0, 0] as Vec3 })));
  } else {
    // Masked character: small speech-synced nods so the viewer reads who's talking.
    let s = 0;
    merge(poseOf(o, target.bone).rotation, keys.map((k) => { s = s * 0.7 + k.v * 0.3; return { t: k.t, v: [-(k.v - s) * 6 - s * 2, 0, (k.v - s) * 2] as Vec3 }; }));
  }
  return keys.length;
}

/**
 * Key several blend-shape curves (0..1 per analysis frame) at once, bracketing the
 * speech with each shape's own value and thinning keys where it barely moves.
 */
export function applyMorphTracks(o: ModelObject, tracks: Map<string, Float32Array>, toScene: (i: number) => Flicks | null): number {
  o.morphs ??= {};
  let total = 0;
  for (const [name, curve] of tracks) {
    const keys: { t: Flicks; v: number }[] = [];
    let last: { t: Flicks; v: number } | null = null, skipped: { t: Flicks; v: number } | null = null;
    for (let i = 0; i < curve.length; i++) {
      const t = toScene(i);
      if (t === null) continue;
      const v = Math.round(curve[i]! * 1000) / 1000;
      if (last && Math.abs(v - last.v) < 0.03 && i + 1 < curve.length) { skipped = { t, v }; continue; }
      if (skipped && last && skipped.t > last.t) keys.push({ t: skipped.t, v: last.v });
      skipped = null;
      keys.push((last = { t, v }));
    }
    if (!keys.length) continue;
    const a = (o.morphs[name] ??= constant(0));
    const span: [Flicks, Flicks] = [keys[0]!.t, keys[keys.length - 1]!.t];
    const rest = a.keyframes?.length ? evaluate(a, span[0]) : a.value;
    const restAfter = a.keyframes?.length ? evaluate(a, span[1]) : a.value;
    const kept = (a.keyframes ?? []).filter((k) => k.t < span[0] - 1 || k.t > span[1] + 1);
    if (!kept.some((k) => k.t < span[0])) kept.push({ id: newId(), t: Math.max(0, span[0] - 1), v: rest, interp: "linear" });
    if (!kept.some((k) => k.t > span[1])) kept.push({ id: newId(), t: span[1] + 1, v: restAfter, interp: "linear" });
    a.keyframes = [...kept, ...keys.map((k) => ({ id: newId(), t: k.t, v: k.v, interp: "linear" as const }))].sort((x, y) => x.t - y.t);
    total += keys.length;
  }
  return total;
}

/* ------------------------------- body language ------------------------------- */

export interface BodyPreset { id: string; label: string; seconds: number }
export const BODY_PRESETS: BodyPreset[] = [
  { id: "nod", label: "Nod yes", seconds: 1.2 },
  { id: "shake", label: "Shake head no", seconds: 1.4 },
  { id: "tilt", label: "Curious head tilt", seconds: 1.5 },
  { id: "shrug", label: "Shrug", seconds: 1.4 },
  { id: "talk", label: "Talking gestures", seconds: 4 },
  { id: "point", label: "Point forward (right arm)", seconds: 1.6 },
  { id: "lookAround", label: "Look around", seconds: 3 },
];

const pick = (bones: string[], ...res: RegExp[]) => { for (const re of res) { const b = bones.find((x) => re.test(canonicalBone(x))); if (b) return b; } return null; };

/** Adds keyframes for a body-language gesture starting at t. Returns bones touched. */
export function applyBodyPreset(o: ModelObject, bones: string[], id: string, t: Flicks): number {
  const S = (s: number) => t + secondsToFlicks(s);
  const head = pick(bones, /^head$/i, /head(?!.*(end|top))/i), neck = pick(bones, /^neck$/i, /neck/i);
  const spine = pick(bones, /^(spine2|chest|upperchest|spine1)$/i, /chest/i, /spine/i);
  const lSh = pick(bones, /^(left_?shoulder|leftshoulder|shoulder[._]?l|l[._]?shoulder|clavicle[._]?l)$/i), rSh = pick(bones, /^(right_?shoulder|rightshoulder|shoulder[._]?r|r[._]?shoulder|clavicle[._]?r)$/i);
  const lArm = pick(bones, /^(left_?arm|leftarm|upperarm[._]?l|l[._]?upperarm)$/i), rArm = pick(bones, /^(right_?arm|rightarm|upperarm[._]?r|r[._]?upperarm)$/i);
  const rFore = pick(bones, /^(right_?(fore)?arm|rightforearm|right_?elbow|forearm[._]?r|lowerarm[._]?r)$/i);
  const touched = new Set<string>();
  const keys = (bone: string | null, ks: [number, Vec3][]) => {
    if (!bone) return;
    const rot = poseOf(o, bone).rotation;
    const base = evaluate(rot, t) as Vec3;
    const a = S(0), b = S(ks[ks.length - 1]![0]);
    const kept = (rot.keyframes ?? []).filter((k) => k.t < a - 1 || k.t > b + 1);
    rot.keyframes = [...kept, ...ks.map(([s, v]) => ({ id: newId(), t: S(s), v: [base[0] + v[0], base[1] + v[1], base[2] + v[2]] as Vec3, interp: "bezier" as const }))].sort((x, y) => x.t - y.t);
    touched.add(bone);
  };
  switch (id) {
    case "nod": keys(head, [[0, [0, 0, 0]], [0.25, [14, 0, 0]], [0.5, [-3, 0, 0]], [0.75, [10, 0, 0]], [1.2, [0, 0, 0]]]); keys(neck, [[0, [0, 0, 0]], [0.25, [5, 0, 0]], [0.75, [4, 0, 0]], [1.2, [0, 0, 0]]]); break;
    case "shake": keys(head, [[0, [0, 0, 0]], [0.25, [0, 18, 0]], [0.55, [0, -18, 0]], [0.85, [0, 12, 0]], [1.1, [0, -6, 0]], [1.4, [0, 0, 0]]]); break;
    case "tilt": keys(head, [[0, [0, 0, 0]], [0.45, [-4, 6, 16]], [1.1, [-4, 6, 16]], [1.5, [0, 0, 0]]]); break;
    case "shrug":
      keys(lSh, [[0, [0, 0, 0]], [0.35, [0, 0, 14]], [0.9, [0, 0, 14]], [1.4, [0, 0, 0]]]);
      keys(rSh, [[0, [0, 0, 0]], [0.35, [0, 0, -14]], [0.9, [0, 0, -14]], [1.4, [0, 0, 0]]]);
      keys(head, [[0, [0, 0, 0]], [0.35, [-5, 0, 6]], [0.9, [-5, 0, 6]], [1.4, [0, 0, 0]]]);
      break;
    case "talk": {
      const beats = [0, 0.6, 1.1, 1.8, 2.4, 3.0, 3.5, 4.0];
      keys(head, beats.map((s, i) => [s, i === 0 || i === beats.length - 1 ? [0, 0, 0] : [(i % 2 ? 6 : -2), (i % 3 - 1) * 6, (i % 2 ? -3 : 3)]] as [number, Vec3]));
      keys(spine, beats.map((s, i) => [s, i === 0 || i === beats.length - 1 ? [0, 0, 0] : [(i % 2 ? 2 : -1), (i % 3 - 1) * 4, 0]] as [number, Vec3]));
      keys(rArm, beats.map((s, i) => [s, i === 0 || i === beats.length - 1 ? [0, 0, 0] : [(i % 2 ? -10 : 4), (i % 2 ? 8 : -4), (i % 2 ? 12 : 4)]] as [number, Vec3]));
      keys(lArm, beats.map((s, i) => [s, i === 0 || i === beats.length - 1 ? [0, 0, 0] : [(i % 2 ? 3 : -8), (i % 2 ? 4 : -6), (i % 2 ? -4 : -10)]] as [number, Vec3]));
      break;
    }
    case "point": keys(rArm, [[0, [0, 0, 0]], [0.4, [-60, 10, 40]], [1.2, [-60, 10, 40]], [1.6, [0, 0, 0]]]); keys(rFore, [[0, [0, 0, 0]], [0.4, [0, 0, 10]], [1.2, [0, 0, 10]], [1.6, [0, 0, 0]]]); keys(head, [[0, [0, 0, 0]], [0.4, [0, -10, 0]], [1.2, [0, -10, 0]], [1.6, [0, 0, 0]]]); break;
    case "lookAround": keys(head, [[0, [0, 0, 0]], [0.7, [0, 35, 0]], [1.3, [0, 35, 0]], [2.0, [0, -35, 0]], [2.5, [0, -35, 0]], [3.0, [0, 0, 0]]]); keys(neck, [[0, [0, 0, 0]], [0.7, [0, 12, 0]], [2.0, [0, -12, 0]], [3.0, [0, 0, 0]]]); break;
  }
  return touched.size;
}
