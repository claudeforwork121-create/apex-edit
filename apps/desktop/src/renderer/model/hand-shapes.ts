/**
 * Hand shapes: finger poses keyed over a stretch of a saved move. Video capture can't see fingers,
 * so a hand signal is the captured arm plus one of these shapes (fist, point, flat hand…).
 *
 * Fingers are found by name under each hand (thumb, index, middle, ring, pinky/little, joints
 * numbered 1–3 from the knuckle out). Each joint bends about the axis that curls it toward the
 * palm, worked out from the rest pose, so it works on any rig with named fingers.
 */
import type { Quat, RigBone, SourceFrame, Vec3 } from "@apex/contract";
import { quatConj, quatFromAxisAngle, quatMul, quatNormalize, quatSlerp, rotateVec } from "@apex/contract";
import { worldPoses } from "./arma/rtm";

export type Finger = "thumb" | "index" | "middle" | "ring" | "pinky";
export const FINGERS: readonly Finger[] = ["thumb", "index", "middle", "ring", "pinky"];
export type HandSide = "left" | "right";

/** Bend per joint (degrees, knuckle out) for each finger. Negative straightens past rest. */
export type HandShape = Record<Finger, [number, number, number]>;

const FIST: [number, number, number] = [85, 95, 65];
const THUMB_IN: [number, number, number] = [25, 35, 40];
const STRAIGHT: [number, number, number] = [0, 0, 0];

export const HAND_SHAPES: Record<string, { label: string; shape: HandShape }> = {
  flat: { label: "Flat hand (fingers together)", shape: { thumb: STRAIGHT, index: STRAIGHT, middle: STRAIGHT, ring: STRAIGHT, pinky: STRAIGHT } },
  fist: { label: "Fist", shape: { thumb: THUMB_IN, index: FIST, middle: FIST, ring: FIST, pinky: FIST } },
  point: { label: "Point (index out)", shape: { thumb: THUMB_IN, index: STRAIGHT, middle: FIST, ring: FIST, pinky: FIST } },
  two: { label: "Two fingers (index and middle out)", shape: { thumb: THUMB_IN, index: STRAIGHT, middle: STRAIGHT, ring: FIST, pinky: FIST } },
  thumbUp: { label: "Thumb up", shape: { thumb: [-5, 0, 0], index: FIST, middle: FIST, ring: FIST, pinky: FIST } },
  relaxed: { label: "Relaxed", shape: { thumb: [10, 10, 10], index: [18, 25, 15], middle: [22, 28, 18], ring: [26, 30, 20], pinky: [30, 32, 22] } },
};

const FINGER_WORDS: Record<Finger, RegExp> = { thumb: /thumb/, index: /index/, middle: /middle/, ring: /ring/, pinky: /pinky|little/ };

const plain = (n: string) => n.replace(/^.*[|:]/, "").toLowerCase();
const sideOf = (n: string): HandSide | null => {
  const p = plain(n);
  if (/^(left|l[_.\s]|lhand)|[_.\s]l$|\.l$|left/.test(p)) return "left";
  if (/^(right|r[_.\s]|rhand)|[_.\s]r$|\.r$|right/.test(p)) return "right";
  return null;
};

export interface HandRig {
  hand: string;
  /** Finger joints knuckle out (only the numbered ones; metacarpal bones stay as they are). */
  fingers: Partial<Record<Finger, string[]>>;
}

/** Finds each hand and its finger joints by name. */
export function findHands(bones: readonly RigBone[]): Partial<Record<HandSide, HandRig>> {
  const children = new Map<string, RigBone[]>();
  for (const b of bones) if (b.parent) { const a = children.get(b.parent) ?? []; a.push(b); children.set(b.parent, a); }
  const out: Partial<Record<HandSide, HandRig>> = {};
  for (const b of bones) {
    const p = plain(b.name);
    const side = sideOf(b.name);
    if (!side || out[side]) continue;
    if (!/(hand|wrist)$/.test(p.replace(/[_.\s]?[lr]$/, "")) && !/^(left|right)hand$/.test(p)) continue;
    const fingers: Partial<Record<Finger, string[]>> = {};
    const stack = [...(children.get(b.name) ?? [])];
    while (stack.length) {
      const c = stack.shift()!;
      const cp = plain(c.name);
      const f = FINGERS.find((k) => FINGER_WORDS[k].test(cp));
      if (f && /[1-3]\D*$|[1-3](_[lr])?$/.test(cp)) (fingers[f] ??= []).push(c.name);
      stack.push(...(children.get(c.name) ?? []));
    }
    if (Object.keys(fingers).length) out[side] = { hand: b.name, fingers };
  }
  // Knuckle-out order: by depth under the hand.
  const depth = (n: string) => { let d = 0, cur = bones.find((x) => x.name === n); while (cur?.parent) { d++; cur = bones.find((x) => x.name === cur!.parent); } return d; };
  for (const h of Object.values(out)) for (const f of FINGERS) if (h.fingers[f]) h.fingers[f] = h.fingers[f]!.sort((a, b) => depth(a) - depth(b)).slice(0, 3);
  return out;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/**
 * Each finger joint's curl rotation for a given bend, as a local rotation that replaces its rest
 * rotation. The curl axis comes from the rest pose: across the finger, so that bending moves the
 * tip toward the palm.
 */
export function curlAxes(bones: readonly RigBone[], side: HandSide, rig: HandRig): Map<string, Vec3> {
  const rest = worldPoses(bones);
  const at = (n: string) => rest.get(n)!.p;
  const hand = at(rig.hand);
  const base = (f: Finger) => (rig.fingers[f]?.[0] ? at(rig.fingers[f]![0]!) : null);
  const idx = base("index") ?? base("middle"), pky = base("pinky") ?? base("ring");
  const tipDir = norm(sub(base("middle") ?? idx ?? hand, hand));
  const across = idx && pky ? norm(sub(idx, pky)) : null; // pinky → index side
  // Palm side: for a right hand, palm = -(fingers × thumb-side); mirrored for the left.
  const palm: Vec3 | null = across ? norm(cross(tipDir, across)) : null;
  const palmSide: Vec3 = palm ? (side === "right" ? [-palm[0], -palm[1], -palm[2]] : palm) : [0, -1, 0];
  const axes = new Map<string, Vec3>();
  for (const f of FINGERS) {
    const chain = rig.fingers[f] ?? [];
    chain.forEach((j, k) => {
      const next = chain[k + 1];
      const d = next ? norm(sub(at(next), at(j))) : k > 0 ? norm(sub(at(j), at(chain[k - 1]!))) : tipDir;
      // Rotating d about d × palm moves it toward the palm.
      let a = cross(d, palmSide);
      if (Math.hypot(...a) < 1e-6) a = across ?? [1, 0, 0];
      // In the parent's rest frame, so the bend rides along with the hand.
      const parent = bones.find((b) => b.name === j)?.parent;
      const pq: Quat = parent ? rest.get(parent)!.q : [0, 0, 0, 1];
      axes.set(j, rotateVec(quatConj(pq), norm(a)));
    });
  }
  return axes;
}

export interface ShapeKey {
  side: HandSide | "both";
  shape: keyof typeof HAND_SHAPES | HandShape;
  /** Seconds into the move. */
  from: number; to: number;
  /** Ease in and out, seconds. Default 0.12. */
  ease?: number;
}

/** Applies hand shapes to a move's frames. Returns the new frames and which hands were found. */
export function applyHandShapes(move: { bones: RigBone[]; frames: SourceFrame[]; fps: number }, keys: readonly ShapeKey[]): { frames: SourceFrame[]; hands: HandSide[]; missing: HandSide[] } {
  const hands = findHands(move.bones);
  const found = (Object.keys(hands) as HandSide[]);
  const missing: HandSide[] = [];
  const restRot = new Map(move.bones.map((b) => [b.name, quatNormalize(b.rot ?? [0, 0, 0, 1])] as const));
  const frames = move.frames.map((f) => ({ rot: { ...f.rot }, ...(f.hips ? { hips: f.hips } : {}) }));
  for (const key of keys) {
    const sides: HandSide[] = key.side === "both" ? ["left", "right"] : [key.side];
    const shape = typeof key.shape === "string" ? HAND_SHAPES[key.shape]?.shape : key.shape;
    if (!shape) continue;
    const ease = key.ease ?? 0.12;
    for (const s of sides) {
      const rig = hands[s];
      if (!rig) { if (!missing.includes(s)) missing.push(s); continue; }
      const axes = curlAxes(move.bones, s, rig);
      frames.forEach((f, i) => {
        const t = i / (move.fps || 30);
        if (t < key.from - ease || t > key.to + ease) return;
        const w = t < key.from ? (t - (key.from - ease)) / ease : t > key.to ? ((key.to + ease) - t) / ease : 1;
        const sw = Math.max(0, Math.min(1, w)); const smooth = sw * sw * (3 - 2 * sw);
        for (const fg of FINGERS) {
          (rig.fingers[fg] ?? []).forEach((j, k) => {
            const target = quatNormalize(quatMul(quatFromAxisAngle(axes.get(j)!, shape[fg][k] ?? 0), restRot.get(j)!));
            const cur = f.rot[j] ?? restRot.get(j)!;
            f.rot[j] = quatSlerp(cur, target, smooth);
          });
        }
      });
    }
  }
  return { frames, hands: found, missing };
}
