/**
 * Whole-body motions for humanoid rigs: sitting down cross-legged, standing up from it, and
 * speech-driven arm and hand gestures.
 *
 * Poses are written as limb *directions* in body space (+Z forward, +Y up, +X the character's
 * left) and solved onto the rig with forward kinematics: each bone is turned from where its rest
 * pose points to where the pose wants it, the smallest turn that gets there. That works on any
 * skeleton whose bone names we can map (Mixamo, Ready Player Me, Unreal, VRM), whatever its local
 * axes, because it uses the rest rotations and positions recorded at import. The hips are then
 * placed so the feet (or the seat) touch the floor and nothing sinks below it.
 */
import * as THREE from "three";
import { mapHumanoid, type Role } from "@apex/contract";
import type { Flicks, Keyframe, ModelObject, Vec3 } from "@apex/contract";
import { evaluate, secondsToFlicks } from "@apex/contract";
import { newId } from "./factory";
import { canonicalBone, poseOf } from "./posing";

export type BoneInfo = { name: string; parent?: string; pos?: Vec3; rot?: [number, number, number, number] };
type Side = "l" | "r";
const SIDES: Side[] = ["l", "r"];

/* ---------------- skeleton ---------------- */

const ALIASES: Record<string, RegExp> = {
  hips: /^(hips|pelvis|j_bip_c_hips)$/i,
  spine: /^(spine|spine_01|j_bip_c_spine)$/i, spine1: /^(spine1|spine_02|chest|j_bip_c_chest)$/i, spine2: /^(spine2|spine_03|upperchest|j_bip_c_upperchest)$/i,
  neck: /^(neck|neck_01|j_bip_c_neck)$/i, head: /^(head|j_bip_c_head)$/i,
  lUpLeg: /^(leftupleg|thigh_l|j_bip_l_upperleg|upperleg_?l|l_?upperleg)$/i, lLeg: /^(leftleg|calf_l|j_bip_l_lowerleg|lowerleg_?l|l_?lowerleg)$/i, lFoot: /^(leftfoot|foot_l|j_bip_l_foot)$/i, lToe: /^(lefttoebase|ball_l|j_bip_l_toebase)$/i,
  rUpLeg: /^(rightupleg|thigh_r|j_bip_r_upperleg|upperleg_?r|r_?upperleg)$/i, rLeg: /^(rightleg|calf_r|j_bip_r_lowerleg|lowerleg_?r|r_?lowerleg)$/i, rFoot: /^(rightfoot|foot_r|j_bip_r_foot)$/i, rToe: /^(righttoebase|ball_r|j_bip_r_toebase)$/i,
  lArm: /^(leftarm|upperarm_l|j_bip_l_upperarm)$/i, lForeArm: /^(leftforearm|lowerarm_l|j_bip_l_lowerarm)$/i, lHand: /^(lefthand|hand_l|j_bip_l_hand)$/i,
  rArm: /^(rightarm|upperarm_r|j_bip_r_upperarm)$/i, rForeArm: /^(rightforearm|lowerarm_r|j_bip_r_lowerarm)$/i, rHand: /^(righthand|hand_r|j_bip_r_hand)$/i,
};

interface Bone { name: string; parent: string | null; pos: THREE.Vector3; rot: THREE.Quaternion; children: string[] }

export class Skeleton {
  readonly bones = new Map<string, Bone>();
  readonly key: Record<string, string> = {};
  /** Rotation from the rig's root frame into body space (Y up). */
  readonly frame = new THREE.Quaternion();
  constructor(list: BoneInfo[]) {
    for (const b of list) this.bones.set(b.name, { name: b.name, parent: b.parent ?? null, pos: new THREE.Vector3(...(b.pos ?? [0, 0, 0])), rot: b.rot ? new THREE.Quaternion(...b.rot) : new THREE.Quaternion(), children: [] });
    for (const b of this.bones.values()) if (b.parent) this.bones.get(b.parent)?.children.push(b.name);
    for (const [k, re] of Object.entries(ALIASES)) { const hit = list.find((b) => re.test(canonicalBone(b.name))); if (hit) this.key[k] = hit.name; }
    // Anything the names above missed: the shared humanoid mapping (Unreal, Biped, Blender, joint-named Halo/BVH rigs).
    const m = mapHumanoid(list.map((b) => b.name));
    if (m) {
      const from: Record<string, Role | undefined> = { hips: "hips", spine: "spine", spine2: m.chest !== m.spine ? "chest" : undefined, neck: "neck", head: "head",
        lUpLeg: "thighL", lLeg: "shinL", lFoot: "footL", lToe: "toeL", rUpLeg: "thighR", rLeg: "shinR", rFoot: "footR", rToe: "toeR",
        lArm: "upperArmL", lForeArm: "foreArmL", lHand: "handL", rArm: "upperArmR", rForeArm: "foreArmR", rHand: "handR" };
      const missingCore = this.missing().length > 0;
      for (const [k, r] of Object.entries(from)) if (r && m[r] && (missingCore || !this.key[k])) this.key[k] = m[r]!;
    }
    const hips = this.key.hips ? this.bones.get(this.key.hips) : undefined;
    if (hips && hips.pos.lengthSq() > 0 && Math.abs(hips.pos.y) < Math.max(Math.abs(hips.pos.x), Math.abs(hips.pos.z))) this.frame.setFromUnitVectors(hips.pos.clone().normalize(), new THREE.Vector3(0, 1, 0));
  }
  missing(): string[] {
    const need = ["hips", "spine", "lUpLeg", "lLeg", "lFoot", "rUpLeg", "rLeg", "rFoot", "lArm", "lForeArm", "lHand", "rArm", "rForeArm", "rHand"];
    return need.filter((k) => !this.key[k]);
  }
  hasRest(): boolean { return [...this.bones.values()].some((b) => b.pos.lengthSq() > 0); }
  /** Bones from the root down, so parents are solved before children. */
  order(): string[] {
    const out: string[] = []; const visit = (n: string) => { out.push(n); for (const c of this.bones.get(n)?.children ?? []) visit(c); };
    for (const b of this.bones.values()) if (!b.parent || !this.bones.has(b.parent)) visit(b.name);
    return out;
  }
  childToward(name: string, prefer?: string): Bone | undefined {
    const b = this.bones.get(name); if (!b) return;
    if (prefer && b.children.includes(prefer)) return this.bones.get(prefer);
    // Longest child = the next bone in the limb (fingers, twist and helper bones are shorter).
    return b.children.map((c) => this.bones.get(c)!).sort((x, y) => y.pos.length() - x.pos.length())[0];
  }
  len(a: string | undefined): number { const c = a ? this.childToward(a) : undefined; return c ? c.pos.length() : 0; }
}

/* ---------------- forward kinematics ---------------- */

export interface Aim {
  /** Body-space direction each bone should point (towards its child). */
  dirs: Record<string, THREE.Vector3>;
  /** Extra hips offset in body space (rig units), added after placing on the floor. */
  hipsShift?: THREE.Vector3;
  contact: "feet" | "seat";
  /** Pelvis height when seated, as a fraction of standing hip height. */
  seat?: number;
  /** Keep the lower foot exactly where it stood (x and z), for moves that stay in place. */
  plant?: "l" | "r";
}

export interface Solved { offsets: Map<string, Vec3>; hips: Vec3; joints: Map<string, THREE.Vector3> }

/** Turn each aimed bone from its rest direction to its target; returns Euler XYZ offsets (degrees). */
export function solve(sk: Skeleton, aim: Aim): Solved {
  const W = new Map<string, THREE.Quaternion>(); const P = new Map<string, THREE.Vector3>(); const offsets = new Map<string, Vec3>();
  const prefer: Record<string, string | undefined> = {};
  for (const s of SIDES) { prefer[sk.key[`${s}UpLeg`]!] = sk.key[`${s}Leg`]; prefer[sk.key[`${s}Leg`]!] = sk.key[`${s}Foot`]; prefer[sk.key[`${s}Foot`]!] = sk.key[`${s}Toe`]; prefer[sk.key[`${s}Arm`]!] = sk.key[`${s}ForeArm`]; prefer[sk.key[`${s}ForeArm`]!] = sk.key[`${s}Hand`]; }
  const rootFrame = sk.frame.clone();
  for (const n of sk.order()) {
    const b = sk.bones.get(n)!;
    const pw = b.parent && W.has(b.parent) ? W.get(b.parent)! : rootFrame;
    const pp = b.parent && P.has(b.parent) ? P.get(b.parent)! : new THREE.Vector3();
    const base = pw.clone().multiply(b.rot);
    let O = new THREE.Quaternion();
    const want = aim.dirs[n];
    const child = want ? sk.childToward(n, prefer[n]) : undefined;
    if (want && child && child.pos.lengthSq() > 1e-12) {
      const cur = child.pos.clone().normalize().applyQuaternion(base);
      const Q = new THREE.Quaternion().setFromUnitVectors(cur, want.clone().normalize());
      O = base.clone().invert().multiply(Q).multiply(base);
      const e = new THREE.Euler().setFromQuaternion(O, "XYZ");
      offsets.set(n, [e.x / (Math.PI / 180), e.y / (Math.PI / 180), e.z / (Math.PI / 180)]);
    }
    W.set(n, base.clone().multiply(O));
    P.set(n, pp.clone().add(b.pos.clone().applyQuaternion(pw)));
  }
  // Floor contact. Feet: the lower ankle back at its standing height. Seat: pelvis near the floor.
  const rest = restJoints(sk);
  const y = (k: string) => P.get(sk.key[k]!)?.y ?? 0;
  const restAnkle = Math.min(rest.get(sk.key.lFoot!)!.y, rest.get(sk.key.rFoot!)!.y);
  const hipsRest = rest.get(sk.key.hips!)!;
  let dy = aim.contact === "feet" ? restAnkle - Math.min(y("lFoot"), y("rFoot")) : hipsRest.y * (aim.seat ?? 0.19) - y("hips");
  // Never let a joint (knee, ankle, toe, hand) go under the floor: keep a joint-radius margin.
  const margin = hipsRest.y * 0.065; // limbs are ~6 % of hip height thick
  // Ankles need their standing height (shoe soles can be thick); other joints a limb's radius.
  let need = 0;
  const req = (k: string, h: number) => { const n = sk.key[k]; if (n && P.has(n)) need = Math.max(need, h - (P.get(n)!.y + dy)); };
  for (const k of ["lLeg", "rLeg", "lToe", "rToe", "lHand", "rHand"]) req(k, margin);
  for (const k of ["lFoot", "rFoot"]) req(k, Math.max(margin, restAnkle));
  // Fingertips: past the wrist along the forearm, about two-thirds of a forearm.
  for (const sd of SIDES) { const h = P.get(sk.key[`${sd}Hand`]!), f = P.get(sk.key[`${sd}ForeArm`]!); if (h && f) need = Math.max(need, margin * 0.5 - (h.y + (h.y - f.y) * 0.7 + dy)); }
  // Heels: behind the ankle along the foot, lowest when the toes point up (lying on the back).
  for (const sd of SIDES) { const a = P.get(sk.key[`${sd}Foot`]!), t = sk.key[`${sd}Toe`] ? P.get(sk.key[`${sd}Toe`]!) : undefined; if (a && t) need = Math.max(need, margin - (a.y + (a.y - t.y) * 0.45 + dy)); }
  if (need > 0) dy += need;
  // Feet planted: keep the feet over the spot they stood on (no sliding).
  let dz = 0, dx = 0;
  if (aim.plant) {
    const f = aim.plant === "l" ? sk.key.lFoot! : sk.key.rFoot!; const r0 = rest.get(f)!, p0 = P.get(f)!;
    dx = r0.x - p0.x; dz = r0.z - p0.z;
  } else if (aim.contact === "feet") { const fz = (y2: string) => P.get(sk.key[y2]!)!.z; dz = (rest.get(sk.key.lFoot!)!.z + rest.get(sk.key.rFoot!)!.z) / 2 - (fz("lFoot") + fz("rFoot")) / 2; }
  const shift = new THREE.Vector3(dx, dy, dz).add(aim.hipsShift ?? new THREE.Vector3());
  for (const p of P.values()) p.add(shift);
  // Hips offset is in the hips' parent space.
  const inParent = shift.clone().applyQuaternion(rootFrame.clone().invert());
  return { offsets, hips: [inParent.x, inParent.y, inParent.z], joints: P };
}

const restCache = new WeakMap<Skeleton, Map<string, THREE.Vector3>>();
export function restJoints(sk: Skeleton): Map<string, THREE.Vector3> {
  const c = restCache.get(sk); if (c) return c;
  const W = new Map<string, THREE.Quaternion>(), P = new Map<string, THREE.Vector3>();
  for (const n of sk.order()) {
    const b = sk.bones.get(n)!; const pw = b.parent && W.has(b.parent) ? W.get(b.parent)! : sk.frame; const pp = b.parent && P.has(b.parent) ? P.get(b.parent)! : new THREE.Vector3();
    W.set(n, pw.clone().multiply(b.rot)); P.set(n, pp.clone().add(b.pos.clone().applyQuaternion(pw)));
  }
  restCache.set(sk, P); return P;
}

/* ---------------- poses ---------------- */

export const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).normalize();
/** Mirror a left-side direction to the right. */
export const M = (v: THREE.Vector3) => new THREE.Vector3(-v.x, v.y, v.z);
/** Direction from angles: `down`/`up` pitch and `out` sideways, degrees. */
export const fromAngles = (pitchFromDown: number, out: number, base: "down" | "up" = "down") => {
  const p = (pitchFromDown * Math.PI) / 180, o = (out * Math.PI) / 180;
  const v = base === "down" ? new THREE.Vector3(0, -Math.cos(p), Math.sin(p)) : new THREE.Vector3(0, Math.cos(p), Math.sin(p));
  return v.applyAxisAngle(new THREE.Vector3(0, 0, 1), base === "down" ? o : -o).normalize();
};

export interface PoseSpec {
  lean: number; head: number;
  /** Sideways lean of the spine, degrees (+ = toward the character's left). */
  tilt?: number;
  thigh: THREE.Vector3; shin: THREE.Vector3; foot: THREE.Vector3;
  thighR?: THREE.Vector3; shinR?: THREE.Vector3; footR?: THREE.Vector3;
  arm: THREE.Vector3; fore: THREE.Vector3; hand: THREE.Vector3;
  armR?: THREE.Vector3; foreR?: THREE.Vector3; handR?: THREE.Vector3;
  contact: "feet" | "seat"; shift?: [number, number, number]; seat?: number;
}

export function aimOf(sk: Skeleton, p: PoseSpec): Aim {
  const d: Record<string, THREE.Vector3> = {};
  const set = (k: string, v: THREE.Vector3) => { const n = sk.key[k]; if (n) d[n] = v; };
  const up = fromAngles(p.lean, 0, "up");
  const tl = p.tilt ?? 0;
  for (const k of ["spine", "spine1", "spine2"]) { const f = k === "spine" ? 0.4 : k === "spine1" ? 0.75 : 1; set(k, fromAngles(p.lean * f, tl * f, "up")); }
  set("neck", fromAngles(p.lean * 0.6 + p.head * 0.3, tl * 0.8, "up")); set("head", fromAngles(p.lean * 0.5 + p.head, tl * 0.6, "up"));
  void up;
  set("lUpLeg", p.thigh); set("lLeg", p.shin); set("lFoot", p.foot);
  set("rUpLeg", p.thighR ?? M(p.thigh)); set("rLeg", p.shinR ?? M(p.shin)); set("rFoot", p.footR ?? M(p.foot));
  set("lArm", p.arm); set("lForeArm", p.fore); set("lHand", p.hand);
  set("rArm", p.armR ?? M(p.arm)); set("rForeArm", p.foreR ?? M(p.fore)); set("rHand", p.handR ?? M(p.hand));
  return { dirs: d, contact: p.contact, ...(p.seat ? { seat: p.seat } : {}), ...(p.shift ? { hipsShift: new THREE.Vector3(...p.shift) } : {}) };
}

export const FLAT_FOOT = V(0, -0.25, 1);
export const ARMS_DOWN = { arm: fromAngles(6, 12), fore: fromAngles(14, 8), hand: fromAngles(16, 6) };

export const POSES: Record<string, PoseSpec> = {
  stand: { lean: 0, head: 0, thigh: V(0.02, -1, 0), shin: V(0.02, -1, 0), foot: FLAT_FOOT, ...ARMS_DOWN, contact: "feet" },
  crossLegged: {
    lean: 4, head: 4, contact: "seat",
    // Knees out and forward, shins crossing in front (left in front of right), soles turned up.
    thigh: V(0.75, -0.12, 0.65), shin: V(-0.9, -0.15, 0.25), foot: V(-0.4, 0.35, 0.85),
    thighR: V(-0.72, -0.1, 0.68), shinR: V(0.92, -0.2, 0.18), footR: V(0.4, 0.35, 0.85),
    // Hands resting on the knees.
    arm: V(0.3, -0.85, 0.45), fore: V(0.25, -0.55, 0.8), hand: V(0.2, -0.7, 0.7),
  },
  plant: { // uncrossed: soles on the floor in front, knees up, hands on the floor beside the hips
    lean: 24, head: -10, contact: "seat", seat: 0.23,
    thigh: V(0.2, 0.72, 0.68), shin: V(0.04, -1, -0.22), foot: FLAT_FOOT,
    arm: V(0.35, -0.9, -0.25), fore: V(0.15, -1, -0.1), hand: V(0.1, -0.6, 0.8),
  },
  squat: { // weight forward over the feet, arms out front for balance
    lean: 38, head: -18, contact: "feet",
    thigh: V(0.18, -0.25, 1), shin: V(0.05, -1, -0.4), foot: FLAT_FOOT,
    arm: V(0.15, -0.35, 1), fore: V(0.05, -0.2, 1), hand: V(0, -0.3, 1),
  },
  rise: {
    lean: 18, head: -6, contact: "feet",
    thigh: V(0.06, -0.8, 0.6), shin: V(0.02, -1, -0.45), foot: FLAT_FOOT,
    arm: V(0.15, -0.75, 0.6), fore: V(0.05, -0.6, 0.8), hand: V(0, -0.7, 0.7),
  },
};

/* ---------------- keyframes ---------------- */

export type Keys = Map<string, { rot: [number, Vec3][]; pos?: [number, Vec3][] }>;

export function addSolved(keys: Keys, sk: Skeleton, s: number, sol: Solved, withHips = true): void {
  for (const [n, v] of sol.offsets) { const e = keys.get(n) ?? { rot: [] }; e.rot.push([s, v]); keys.set(n, e); }
  if (withHips) { const h = sk.key.hips!; const e = keys.get(h) ?? { rot: [] }; (e.pos ??= []).push([s, sol.hips]); if (!sol.offsets.has(h)) e.rot.push([s, [0, 0, 0]]); keys.set(h, e); }
}

export function writeKeys(o: ModelObject, keys: Keys, t: Flicks, interp: "bezier" | "linear"): number {
  let n = 0;
  for (const [bone, e] of keys) {
    const pose = poseOf(o, bone);
    for (const [kind, ks] of [["rotation", e.rot], ["position", e.pos]] as const) {
      if (!ks?.length) continue;
      const a = pose[kind]; const start = t + secondsToFlicks(ks[0]![0]), end = t + secondsToFlicks(ks[ks.length - 1]![0]);
      const kept = (a.keyframes ?? []).filter((k) => k.t < start - 1 || k.t > end + 1);
      a.keyframes = [...kept, ...ks.map(([s, v]) => ({ id: newId(), t: t + secondsToFlicks(s), v, interp }) as Keyframe<Vec3>)].sort((x, y) => x.t - y.t);
      if (a.keyframes.length === 1) a.value = a.keyframes[0]!.v;
      n += ks.length;
    }
  }
  return n;
}

export const FULL_BODY: { id: string; label: string; seconds: number }[] = [
  { id: "standUpCrossLegged", label: "Stand up from cross-legged", seconds: 3.4 },
  { id: "sitDownCrossLegged", label: "Sit down cross-legged", seconds: 3.2 },
  { id: "sitCrossLegged", label: "Sit cross-legged (hold)", seconds: 0 },
  { id: "stand", label: "Stand, arms at sides", seconds: 0 },
];

export function rigError(sk: Skeleton): string | null {
  const miss = sk.missing();
  if (miss.length > 8) return "Full-body motions need a humanoid skeleton (Mixamo, Ready Player Me, Unreal or VRM bone names).";
  if (miss.length) return `This skeleton has no ${miss.slice(0, 3).join(", ")} bone${miss.length > 1 ? "s" : ""} for full-body motions.`;
  if (!sk.hasRest()) return "Re-import this model to use full-body motions (older imports didn't record its rest pose).";
  return null;
}

/** Keyframe a whole-body motion starting at t. Returns keys written, or an error message. */
export function applyFullBody(o: ModelObject, bones: BoneInfo[], id: string, t: Flicks): number | { error: string } {
  const sk = new Skeleton(bones); const err = rigError(sk); if (err) return { error: err };
  const seqs: Record<string, [number, string][]> = {
    standUpCrossLegged: [[0, "crossLegged"], [0.9, "plant"], [1.8, "squat"], [2.6, "rise"], [3.4, "stand"]],
    sitDownCrossLegged: [[0, "stand"], [0.8, "rise"], [1.6, "squat"], [2.4, "plant"], [3.2, "crossLegged"]],
    sitCrossLegged: [[0, "crossLegged"]], stand: [[0, "stand"]],
  };
  const seq = seqs[id]; if (!seq) return { error: `Unknown motion ${id}` };
  const keys: Keys = new Map();
  // Solve each pose, plus a blended pose halfway between neighbours: Euler keys interpolated on
  // their own can swing a limb through the floor, the solved midpoint keeps it above.
  for (let i = 0; i < seq.length; i++) {
    const [s, p] = seq[i]!; addSolved(keys, sk, s, solve(sk, aimOf(sk, POSES[p]!)));
    const next = seq[i + 1]; if (!next) continue;
    const A = aimOf(sk, POSES[p]!), B = aimOf(sk, POSES[next[1]]!);
    const mid: Aim = { dirs: {}, contact: A.contact === "seat" || B.contact === "seat" ? (A.contact === B.contact ? A.contact : "feet") : "feet", seat: Math.max(A.seat ?? 0.19, B.seat ?? 0.19) + 0.03 };
    for (const n of new Set([...Object.keys(A.dirs), ...Object.keys(B.dirs)])) { const a = A.dirs[n], b = B.dirs[n]; mid.dirs[n] = a && b ? a.clone().add(b).normalize() : (a ?? b)!.clone(); }
    if (A.contact !== B.contact) mid.contact = "seat";
    addSolved(keys, sk, (s + next[0]) / 2, solve(sk, mid));
  }
  return writeKeys(o, keys, t, "bezier");
}

/* ---------------- speech gestures ---------------- */

/**
 * Arm and hand gestures from a speech envelope (`bps` buckets/s; `toScene(i)` maps bucket i to
 * scene time). Each phrase lifts the hands from the sides into the space in front of the chest,
 * the leading hand alternating per phrase; stressed syllables are beats (forearm chops down, the
 * wrist flicks, the arm pushes out); pauses drop the hands back. `exaggeration` widens every move
 * (1 = conversational, 2 = animated, 3 = theatrical) while elbows stay inside natural limits.
 */
export function applySpeechGestures(o: ModelObject, bones: BoneInfo[], env: Float32Array, bps: number, toScene: (i: number) => Flicks | null, exaggeration = 1, seed = 3): number | { error: string } {
  const sk = new Skeleton(bones); const err = rigError(sk); if (err) return { error: err };
  const n = env.length; if (!n) return 0;
  let rs = (seed >>> 0) || 1; const rand = () => { rs ^= rs << 13; rs >>>= 0; rs ^= rs >> 17; rs ^= rs << 5; rs >>>= 0; return rs / 4294967296; };
  const on = 0.08; const raw: [number, number][] = [];
  for (let i = 0; i < n;) { if (env[i]! <= on) { i++; continue; } let j = i; while (j < n && env[j]! > on) j++; const last = raw[raw.length - 1]; if (last && i - last[1] < 0.35 * bps) last[1] = j; else raw.push([i, j]); i = j; }
  const ph = raw.filter(([a, b]) => b - a >= 0.15 * bps); if (!ph.length) return 0;
  const peaks: number[] = [];
  for (const [a, b] of ph) for (let i = a + 1; i < b - 1; i++) { const v = env[i]!; if (v < env[i - 1]! || v < env[i + 1]! || v < 0.3) continue; if (peaks.length && i - peaks[peaks.length - 1]! < 0.22 * bps) continue; peaks.push(i); }
  const x = Math.max(0.3, Math.min(3, exaggeration));
  const lead = ph.map((_, k) => (k % 2 ? "l" : "r") as Side), width = ph.map(() => 0.7 + rand() * 0.6);
  const up: Record<Side, Float32Array> = { l: new Float32Array(n), r: new Float32Array(n) }, beat: Record<Side, Float32Array> = { l: new Float32Array(n), r: new Float32Array(n) };
  const rise = Math.round(0.35 * bps), fall = Math.round(0.55 * bps);
  ph.forEach(([a, b], k) => { for (const s of SIDES) { const amt = s === lead[k] ? 1 : 0.5; for (let i = Math.max(0, a - rise); i < Math.min(n, b + fall); i++) { const f = i < a ? (i - (a - rise)) / rise : i > b ? 1 - (i - b) / fall : 1; up[s][i] = Math.max(up[s][i]!, amt * f * f * (3 - 2 * f)); } } });
  for (const p of peaks) {
    const k = ph.findIndex(([a, b]) => p >= a && p < b); if (k < 0) continue; const s = lead[k]!, other: Side = s === "l" ? "r" : "l";
    for (let i = Math.max(0, p - Math.round(0.06 * bps)); i < Math.min(n, p + Math.round(0.45 * bps)); i++) { const dt = (i - p) / bps + 0.06; const v = (dt < 0.08 ? Math.sin((dt / 0.08) * Math.PI / 2) : Math.exp(-(dt - 0.08) / 0.12)) * env[p]!; beat[s][i] = Math.max(beat[s][i]!, v); beat[other][i] = Math.max(beat[other][i]!, 0.35 * v); }
  }
  const keys: Keys = new Map(); const step = Math.max(1, Math.round(bps / 15));
  const lerp = (a: THREE.Vector3, b: THREE.Vector3, f: number) => a.clone().lerp(b, f).normalize();
  let t0: Flicks | null = null;
  for (let i = 0; i < n; i += step) {
    const ts = toScene(i); if (ts === null) continue; t0 ??= ts; const s = (ts - t0) / secondsToFlicks(1);
    const k = ph.findIndex(([a, b]) => i >= a - rise && i < b + fall); const w = k >= 0 ? width[k]! : 1;
    const side = (sd: Side) => {
      const u = Math.min(1, up[sd][i]! * Math.min(1.25, 0.75 + 0.25 * x)), bt = beat[sd][i]!;
      // Gesture space: upper arm down-forward-out, forearm forward and up toward the centre, palm up-forward.
      const armG = V(0.3 + 0.1 * w * x, -0.85, 0.25 + 0.12 * x), foreG = V(-0.25 - 0.08 * x, 0.25 + 0.12 * x, 1), handG = V(-0.15, 0.25 + 0.1 * x, 1);
      // Beat: arm pushes out and the forearm chops down, more with exaggeration.
      const arm = lerp(ARMS_DOWN.arm, armG, u).add(new THREE.Vector3(0.1 * bt * x, -0.05 * bt * x, 0.25 * bt * x)).normalize();
      const fore = lerp(ARMS_DOWN.fore, foreG, u).add(new THREE.Vector3(0, -0.45 * bt * x, 0.1 * bt)).normalize();
      const hand = lerp(ARMS_DOWN.hand, handG, u).add(new THREE.Vector3(0, -0.6 * bt * x, 0)).normalize();
      return sd === "l" ? { arm, fore, hand } : { arm: M(arm), fore: M(fore), hand: M(hand) };
    };
    const L = side("l"), R = side("r");
    const lean = (beat.l[i]! + beat.r[i]!) * 3 * x;
    const spec: PoseSpec = { ...POSES.stand!, lean, head: -lean * 0.5, arm: L.arm, fore: L.fore, hand: L.hand, armR: R.arm, foreR: R.fore, handR: R.hand };
    const aim = aimOf(sk, spec);
    // Only the upper body: legs stay as they are.
    for (const kk of ["lUpLeg", "lLeg", "lFoot", "rUpLeg", "rLeg", "rFoot"]) { const nm = sk.key[kk]; if (nm) delete aim.dirs[nm]; }
    addSolved(keys, sk, s, solve(sk, aim), false);
  }
  if (t0 === null) return 0;
  return writeKeys(o, keys, t0, "linear");
}

/** Joint angles (degrees from rest) at time t, for readouts. */
export function jointAngles(o: ModelObject, names: string[], t: Flicks): Record<string, Vec3> {
  const out: Record<string, Vec3> = {}; for (const n of names) { const p = o.poses[n]; if (p) out[n] = evaluate(p.rotation, t) as Vec3; } return out;
}

/** Back-compat helper used by the harness: the mapped skeleton (or an error). */
export function humanoidRig(bones: BoneInfo[]): Skeleton | { error: string } { const sk = new Skeleton(bones); const e = rigError(sk); return e ? { error: e } : sk; }
