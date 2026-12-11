/**
 * Motion retargeting: play one humanoid's motion (a recorded clip, a mannequin move, another
 * character's animation) on another humanoid, whatever its rest pose (T or A), bone lengths,
 * naming or number of spine bones.
 *
 * How the match works:
 * - Where each limb points is copied in body space, so rest poses and bone lengths don't matter.
 *   Each mapped bone gets a frame (its pointing direction plus the body's forward) on both rigs,
 *   and the target bone turns so its frame matches the source's, mapped from one body to the other.
 * - Hands, feet, toes, fingers and the jaw copy their turn relative to the limb they hang from.
 * - The spine and neck bend is spread over however many spine and neck bones the target has.
 * - The target's joint limits apply.
 * - Root motion is scaled by the leg-length ratio (blendable toward the height ratio).
 * - Foot contacts are pinned with leg IK and the hips settle so legs never over-stretch; hand
 *   contacts (hands together, a hand resting on something) are kept with arm IK.
 *
 * Pure math, no three.js, so the editor, the renderer and the proof run always agree.
 * Rigs are described by their rest bones (`Model3DInfo.bones`); everything is in the skeleton's
 * own space (the space of the top bone's parent), so Z-up rigs and centimetre rigs work too.
 */
import type { Id, Keyframe, Vec3 } from "./project";
import { FLICKS_PER_SECOND, type Flicks } from "./time";
import { anyPerp, eulerFromQuat, type Quat, quatConj, quatFromAxisAngle, quatFromBasis, quatMul, quatNormalize, rotateVec } from "./assembly";
import { HUMANOID_REQUIRED, mapHumanoidPartial, normBone, type Role } from "./humanoid";
import { type BodyAxes, checkJointLimit } from "./joint-limits";

export type FingerName = "thumb" | "index" | "middle" | "ring" | "pinky";
export const FINGER_NAMES: readonly FingerName[] = ["thumb", "index", "middle", "ring", "pinky"];
export type FingerRole = `${FingerName}${1 | 2 | 3}${"L" | "R"}`;
export type RetargetRole = Role | "shoulderL" | "shoulderR" | "jaw" | FingerRole;

/** A rest bone as `Model3DInfo.bones` describes it (local to its parent; parents first). */
export interface RigBone { name: string; parent?: string; pos?: Vec3; rot?: Quat }

/** Roles a rig needs before motion can be copied onto or from it. */
export const RETARGET_REQUIRED: readonly Role[] = [...HUMANOID_REQUIRED, "handL", "handR"];

export interface RigMap {
  /** Role → bone name. */
  roles: Partial<Record<RetargetRole, string>>;
  /** Bones between the hips and the neck (bottom up), which share the torso's bend. */
  spine: string[];
  /** Bones from the neck up to (not including) the head. */
  neck: string[];
  /** Required roles no bone was found for (empty when the rig can be used). */
  missing: Role[];
}

const ROLE_WORDS: Record<string, string> = {
  hips: "hips", spine: "spine", chest: "chest", neck: "neck", head: "head", jaw: "jaw",
  shoulder: "shoulder", upperArm: "upper arm", foreArm: "forearm", hand: "hand",
  thigh: "thigh", shin: "shin", foot: "foot", toe: "toes",
};
/** Plain-words name of a role, for messages and the mapping table: "left upper arm", "right index 2". */
export function roleLabel(r: RetargetRole): string {
  const m = /^(.*?)([123])?([LR])$/.exec(r);
  if (!m || (!m[2] && !ROLE_WORDS[m[1]!])) return ROLE_WORDS[r] ?? r;
  const side = m[3] === "L" ? "left" : "right";
  return m[2] ? `${side} ${m[1]} ${m[2]}` : `${side} ${ROLE_WORDS[m[1]!]}`;
}

/** Every role in display order (torso, arms, legs, fingers, face). */
export function allRoles(): RetargetRole[] {
  const out: RetargetRole[] = ["hips", "spine", "chest", "neck", "head", "jaw"];
  for (const S of ["L", "R"] as const) out.push(`shoulder${S}`, `upperArm${S}`, `foreArm${S}`, `hand${S}`);
  for (const S of ["L", "R"] as const) out.push(`thigh${S}`, `shin${S}`, `foot${S}`, `toe${S}`);
  for (const S of ["L", "R"] as const) for (const f of FINGER_NAMES) for (const n of [1, 2, 3] as const) out.push(`${f}${n}${S}`);
  return out;
}

/** VRM (VRoid) names read as plain ones: "J_Bip_L_UpperArm" → "LeftUpperArm", "J_Bip_C_Hips" → "Hips". */
export function vrmAlias(name: string): string {
  const m = /^J_(?:Bip|Adj|Sec)_([LCR])_(.+)$/i.exec(name.replace(/^.*[|]/, ""));
  if (!m) return name;
  const s = m[1]!.toUpperCase();
  return s === "C" ? m[2]! : `${s === "L" ? "Left" : "Right"}${m[2]!}`;
}

const FINGER_RE: Record<FingerName, RegExp> = { thumb: /thumb/, index: /index|pointer/, middle: /middle|mid\d/, ring: /ring/, pinky: /pinky|little|small/ };

/**
 * Find which bone plays which part. `overrides` (from the editable mapping table) win; a null
 * override unmaps a role.
 */
export function mapRig(bones: readonly RigBone[], overrides?: Partial<Record<RetargetRole, string | null>>): RigMap {
  const names = bones.map((b) => b.name);
  const aliased = names.map(vrmAlias);
  const back = new Map(aliased.map((a, i) => [a, names[i]!] as const));
  const auto = mapHumanoidPartial(aliased);
  const roles: Partial<Record<RetargetRole, string>> = {};
  for (const [r, n] of Object.entries(auto)) if (n) roles[r as Role] = back.get(n) ?? n;
  const parent = new Map(bones.map((b) => [b.name, b.parent] as const));
  const kids = new Map<string, string[]>();
  for (const b of bones) if (b.parent) { const k = kids.get(b.parent) ?? []; k.push(b.name); kids.set(b.parent, k); }
  const isAncestor = (a: string, b: string) => { for (let p = parent.get(b); p; p = parent.get(p)) if (p === a) return true; return false; };
  // Apply overrides early so structure (shoulders, fingers, chains) follows the user's choices.
  const applyOverrides = () => { for (const [r, n] of Object.entries(overrides ?? {})) { if (n === null) delete roles[r as RetargetRole]; else if (n && names.includes(n)) roles[r as RetargetRole] = n; } };
  applyOverrides();
  // A foot "toe" mapped onto a finger-less end bone of the leg is fine; a chest outside the torso path isn't used.
  const torsoTop = roles.neck ?? roles.head;
  const torsoPath = new Set<string>();
  if (torsoTop && roles.hips) for (let p = parent.get(torsoTop); p && p !== roles.hips; p = parent.get(p)) torsoPath.add(p);
  for (const S of ["L", "R"] as const) {
    const ua = roles[`upperArm${S}`];
    const p = ua ? parent.get(ua) : undefined;
    if (p && !roles[`shoulder${S}`] && p !== roles.hips && !torsoPath.has(p) && p !== roles.neck && p !== roles.head) roles[`shoulder${S}`] = p;
    // Fingers: chains below the hand, by keyword.
    const hand = roles[`hand${S}`];
    if (!hand) continue;
    const below: { n: string; depth: number }[] = [];
    const walk = (n: string, d: number) => { for (const k of kids.get(n) ?? []) { below.push({ n: k, depth: d }); walk(k, d + 1); } };
    walk(hand, 1);
    for (const f of FINGER_NAMES) {
      if ([1, 2, 3].some((i) => overrides?.[`${f}${i}${S}` as FingerRole] !== undefined)) continue;
      let chain = below.filter(({ n }) => { const k = normBone(vrmAlias(n)); return FINGER_RE[f].test(k) && !/(end|nub|tip|top)$/.test(k); }).sort((a, b) => a.depth - b.depth).map((x) => x.n);
      if (chain.length >= 4 && !(kids.get(chain[chain.length - 1]!) ?? []).length) chain = chain.slice(0, -1);
      if (chain.length >= 4) chain = chain.slice(1);
      chain.slice(0, 3).forEach((n, i) => { roles[`${f}${i + 1}${S}` as FingerRole] = n; });
    }
  }
  if (!roles.jaw && roles.head && overrides?.jaw === undefined) {
    const jaw = names.find((n) => /jaw/.test(normBone(vrmAlias(n))) && isAncestor(roles.head!, n));
    if (jaw) roles.jaw = jaw;
  }
  applyOverrides();
  // Torso chains from the tree (not from names), so extra or missing spine bones just work.
  const spine: string[] = []; const neck: string[] = [];
  const top = roles.neck ?? roles.head;
  if (top && roles.hips && isAncestor(roles.hips, top)) {
    for (let p = parent.get(top); p && p !== roles.hips; p = parent.get(p)) spine.unshift(p);
    if (roles.neck && roles.head && isAncestor(roles.neck, roles.head)) for (let p: string | undefined = roles.head; p && p !== roles.neck; p = parent.get(p)) { if (p !== roles.head) neck.unshift(p); }
    if (roles.neck) neck.unshift(roles.neck);
  }
  const missing = RETARGET_REQUIRED.filter((r) => !roles[r]);
  return { roles, spine, neck, missing };
}

// ---------------------------------------------------------------- vector helpers
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => { const l = len(a); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; };
const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const ID: Quat = [0, 0, 0, 1];
const ZERO: Vec3 = [0, 0, 0];

export function quatSlerp(a: Quat, b: Quat, t: number): Quat {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let c: Quat = b;
  if (d < 0) { d = -d; c = [-b[0], -b[1], -b[2], -b[3]]; }
  if (d > 0.9995) return quatNormalize([a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t, a[2] + (c[2] - a[2]) * t, a[3] + (c[3] - a[3]) * t]);
  const th = Math.acos(d), s = Math.sin(th), wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return [a[0] * wa + c[0] * wb, a[1] * wa + c[1] * wb, a[2] * wa + c[2] * wb, a[3] * wa + c[3] * wb];
}
/** Shortest rotation taking direction `u` to direction `v`. */
export function quatArc(u: Vec3, v: Vec3): Quat {
  const a = norm(u), b = norm(v); const d = dot(a, b);
  if (d < -0.999999) { const p = anyPerp(a); return [p[0], p[1], p[2], 0]; }
  const c = cross(a, b);
  return quatNormalize([c[0], c[1], c[2], 1 + d]);
}
/** Frame whose z is `z0` and whose y leans toward `hint` (or `alt` when `hint` is nearly parallel). */
function frameFrom(z0: Vec3, hint: Vec3, alt: Vec3): Quat {
  const z = norm(z0);
  const h = Math.abs(dot(norm(hint), z)) > 0.9 ? alt : hint;
  const y = norm(sub(h, mul(z, dot(h, z))));
  return quatFromBasis(cross(y, z), y, z);
}

// ---------------------------------------------------------------- prepared rig
type FrameKey = RetargetRole | "chestTop";
const DIR_CHILD: Partial<Record<RetargetRole, RetargetRole>> = {
  shoulderL: "upperArmL", upperArmL: "foreArmL", foreArmL: "handL", thighL: "shinL", shinL: "footL",
  shoulderR: "upperArmR", upperArmR: "foreArmR", foreArmR: "handR", thighR: "shinR", shinR: "footR",
};
const REL_PARENT = (r: RetargetRole): RetargetRole | "chestTop" | null => {
  if (r === "handL" || r === "handR") return r === "handL" ? "foreArmL" : "foreArmR";
  if (r === "footL" || r === "footR") return r === "footL" ? "shinL" : "shinR";
  if (r === "toeL" || r === "toeR") return r === "toeL" ? "footL" : "footR";
  if (r === "jaw") return "head";
  const f = /^(thumb|index|middle|ring|pinky)[123]([LR])$/.exec(r);
  if (f) return `hand${f[2] as "L" | "R"}`;
  return null;
};

interface Rig {
  n: number; names: string[]; parent: number[]; order: number[]; idx: Map<string, number>;
  pos: Vec3[]; rot: Quat[]; restW: Quat[]; restP: Vec3[]; dirL: (Vec3 | null)[];
  map: RigMap; role: Partial<Record<RetargetRole, number>>; spine: number[]; neck: number[]; chestTop: number; hips: number;
  body: BodyAxes; B: Quat;
  /** Height of the floor along `up` (lowest foot or toe joint at rest), hip and head height above it. */
  ground: number; hipH: number; headH: number;
  ankleH: { L: number; R: number }; leg: { L: number; R: number }; arm: { L: number; R: number };
  restF: Map<FrameKey, Quat>;
}

function prepare(bones: readonly RigBone[], overrides?: Partial<Record<RetargetRole, string | null>>): Rig | { missing: Role[] } {
  const map = mapRig(bones, overrides);
  if (map.missing.length) return { missing: map.missing };
  const names = bones.map((b) => b.name);
  const idx = new Map(names.map((n, i) => [n, i] as const));
  const parent = bones.map((b) => (b.parent !== undefined ? idx.get(b.parent) ?? -1 : -1));
  // Parents first (Model3DInfo promises it, but be safe).
  const order: number[] = []; const seen = new Uint8Array(bones.length);
  const visit = (i: number) => { if (seen[i]) return; seen[i] = 1; const p = parent[i]!; if (p >= 0) visit(p); order.push(i); };
  for (let i = 0; i < bones.length; i++) visit(i);
  const pos = bones.map((b) => b.pos ?? ZERO); const rot = bones.map((b) => quatNormalize(b.rot ?? ID));
  const restW: Quat[] = new Array(bones.length); const restP: Vec3[] = new Array(bones.length);
  for (const i of order) { const p = parent[i]!; const pw = p >= 0 ? restW[p]! : ID; restW[i] = quatMul(pw, rot[i]!); restP[i] = p >= 0 ? add(restP[p]!, rotateVec(pw, pos[i]!)) : pos[i]!; }
  const children: number[][] = bones.map(() => []);
  for (let i = 0; i < bones.length; i++) { const p = parent[i]!; if (p >= 0) children[p]!.push(i); }
  const dirL = bones.map((_b, i) => { const k = children[i]!.map((c) => pos[c]!).sort((a, b) => len(b) - len(a))[0]; return k && len(k) > 1e-9 ? norm(k) : null; });
  const role: Partial<Record<RetargetRole, number>> = {};
  for (const [r, n] of Object.entries(map.roles)) { const i = idx.get(n); if (i !== undefined) role[r as RetargetRole] = i; }
  const P = (r: RetargetRole) => restP[role[r]!]!;
  const hips = role.hips!;
  // Body axes: left = between the thighs, up = hips toward neck/head.
  // Up is the skeleton axis nearest hips→head (rest poses stand upright; a forward-leaning neck
  // mustn't tilt the floor), left runs between the thighs, forward follows.
  const rough = norm(sub(P("head"), P("hips")));
  const ax = [0, 1, 2].sort((a, b) => Math.abs(rough[b]!) - Math.abs(rough[a]!))[0]!;
  const up: Vec3 = [0, 0, 0]; up[ax] = Math.sign(rough[ax]!) || 1;
  let left = sub(P("thighL"), P("thighR")); left = norm(sub(left, mul(up, dot(left, up))));
  const fwd = norm(cross(left, up));
  const body: BodyAxes = { left, up, fwd };
  const B = quatFromBasis(left, up, fwd);
  const feet = (["footL", "footR", "toeL", "toeR"] as const).filter((r) => role[r] !== undefined).map((r) => dot(P(r), up));
  const ground = Math.min(...feet);
  const hipH = dot(P("hips"), up) - ground; const headH = dot(P("head"), up) - ground;
  const seg = (a: RetargetRole, b: RetargetRole) => len(sub(P(b), P(a)));
  const leg = { L: seg("thighL", "shinL") + seg("shinL", "footL"), R: seg("thighR", "shinR") + seg("shinR", "footR") };
  const arm = { L: seg("upperArmL", "foreArmL") + seg("foreArmL", "handL"), R: seg("upperArmR", "foreArmR") + seg("foreArmR", "handR") };
  const ankleH = { L: dot(P("footL"), up) - ground, R: dot(P("footR"), up) - ground };
  const neckIdx = role.neck ?? role.head!;
  const chestTop = map.spine.length ? idx.get(map.spine[map.spine.length - 1]!)! : parent[neckIdx]!;
  const restF = new Map<FrameKey, Quat>();
  restF.set("hips", B); restF.set("chestTop", B); restF.set("head", B); if (role.neck !== undefined) restF.set("neck", B);
  for (const [r, c] of Object.entries(DIR_CHILD) as [RetargetRole, RetargetRole][]) {
    if (role[r] === undefined || role[c] === undefined) continue;
    restF.set(r, frameFrom(sub(P(c), P(r)), fwd, up));
  }
  const resolve = (r: RetargetRole): Quat | undefined => { if (restF.has(r)) return restF.get(r); const p = REL_PARENT(r); return p ? (p === "chestTop" ? B : resolve(p)) : undefined; };
  for (const r of allRoles()) if (role[r] !== undefined && !restF.has(r)) { const f = resolve(r); if (f) restF.set(r, f); }
  return {
    n: bones.length, names, parent, order, idx, pos, rot, restW, restP, dirL,
    map, role, spine: map.spine.map((n) => idx.get(n)!), neck: map.neck.map((n) => idx.get(n)!), chestTop, hips,
    body, B, ground, hipH, headH, ankleH, leg, arm, restF,
  };
}

interface Pose { W: Quat[]; P: Vec3[]; L: Quat[] }

/** Forward kinematics. `want[i]` = wanted world rotation (null keeps the rest local); `rootP` = hips world position. */
function fk(rig: Rig, want: (Quat | null)[], rootP: Vec3, limits: boolean): Pose {
  const W: Quat[] = new Array(rig.n), P: Vec3[] = new Array(rig.n), L: Quat[] = new Array(rig.n);
  for (const i of rig.order) {
    const p = rig.parent[i]!; const pw = p >= 0 ? W[p]! : ID;
    let l = want[i] ? quatNormalize(quatMul(quatConj(pw), want[i]!)) : rig.rot[i]!;
    if (limits && want[i] && p >= 0) { const dl = rig.dirL[i]; if (dl) l = checkJointLimit(rig.names[i]!, l, rig.rot[i]!, dl, rig.restW[p]!, rig.body).q; }
    L[i] = l; W[i] = quatMul(pw, l);
    P[i] = i === rig.hips ? rootP : p >= 0 ? add(P[p]!, rotateVec(pw, rig.pos[i]!)) : rig.pos[i]!;
  }
  return { W, P, L };
}

// ---------------------------------------------------------------- the clip
export interface SourceFrame {
  /** Local rotation per bone name (bones left out stay at rest). */
  rot: Record<string, Quat>;
  /** Hips local position (in the hips' parent space); left out = rest. */
  hips?: Vec3;
}
export interface RetargetOptions {
  /** Frames per second of `frames`. */
  fps: number;
  /** Keep the character on the spot (turns and sway stay). */
  inPlace?: boolean;
  /** 0..1: how much root motion follows the target's leg length (1) rather than its overall height (0). Default 1. */
  proportion?: number;
  /** Turn the clip so the character starts facing its own forward. Default true. */
  faceForward?: boolean;
  /** Which parts to copy. Default all. */
  parts?: { body?: boolean; hands?: boolean; face?: boolean };
  /** Pin feet and keep hand contacts with IK. Default true. */
  contacts?: boolean;
  /** Apply the target's joint limits. Default true. */
  limits?: boolean;
}
export interface RetargetContact { kind: "foot" | "hands" | "hand"; side?: "L" | "R"; start: number; end: number }
export interface RetargetClip {
  /** Per frame: each target bone's local rotation (index = target bone index). */
  rot: Quat[][];
  /** Per frame: the hips' local position. */
  hipsPos: Vec3[];
  /** Per frame: target joint positions (skeleton space), for checks and previews. */
  joints: Vec3[][];
  /** Target bone names (index order of `rot`/`joints`). */
  bones: string[];
  /** Bones the clip drives (others stay at rest). */
  driven: string[];
  source: RigMap; target: RigMap;
  contacts: RetargetContact[];
  /** Contact goals per frame (skeleton space), for checks: [bone name, goal] pairs. */
  goals: [string, Vec3][][];
  /** Floor height along `up` and the target's up axis (skeleton space). */
  ground: number; up: Vec3; hipHeight: number;
  warnings: string[];
}
export type RetargetError = { error: string; side: "source" | "target"; missing: Role[] };

/** Retarget a clip. Returns per-frame local rotations for the target, or which bones are missing. */
export function retargetClip(
  source: { bones: readonly RigBone[]; frames: readonly SourceFrame[]; overrides?: Partial<Record<RetargetRole, string | null>> },
  target: { bones: readonly RigBone[]; overrides?: Partial<Record<RetargetRole, string | null>> },
  opts: RetargetOptions,
): RetargetClip | RetargetError {
  const S = prepare(source.bones, source.overrides);
  if ("missing" in S) return { error: missingMessage("source", S.missing), side: "source", missing: S.missing };
  const T = prepare(target.bones, target.overrides);
  if ("missing" in T) return { error: missingMessage("target", T.missing), side: "target", missing: T.missing };
  const warnings: string[] = [];
  const nF = source.frames.length;
  const fps = opts.fps > 0 ? opts.fps : 30;
  const parts = { body: opts.parts?.body !== false, hands: opts.parts?.hands !== false, face: opts.parts?.face !== false };
  const limits = opts.limits !== false;
  const up = T.body.up;
  // ---- source poses (skeleton space)
  const sW: Quat[][] = [], sP: Vec3[][] = [];
  for (const f of source.frames) {
    const W: Quat[] = new Array(S.n), P: Vec3[] = new Array(S.n);
    for (const i of S.order) {
      const p = S.parent[i]!; const pw = p >= 0 ? W[p]! : ID;
      const l = f.rot[S.names[i]!] ? quatNormalize(f.rot[S.names[i]!]!) : S.rot[i]!;
      W[i] = quatMul(pw, l);
      const lp = i === S.hips && f.hips ? f.hips : S.pos[i]!;
      P[i] = p >= 0 ? add(P[p]!, rotateVec(pw, lp)) : lp;
    }
    sW.push(W); sP.push(P);
  }
  // Face the clip forward: remove the hips' heading at frame 0.
  if (opts.faceForward !== false && nF) {
    const h0 = sW[0]![S.hips]!; const d = quatMul(h0, quatConj(S.restW[S.hips]!));
    const f = rotateVec(d, S.body.fwd); const fh = norm(sub(f, mul(S.body.up, dot(f, S.body.up))));
    if (len(fh) > 0.5) {
      const ang = Math.atan2(dot(cross(fh, S.body.fwd), S.body.up), dot(fh, S.body.fwd)) * (180 / Math.PI);
      const Y = quatFromAxisAngle(S.body.up, ang); const c = sP[0]![S.hips]!;
      for (let t = 0; t < nF; t++) for (let i = 0; i < S.n; i++) { sW[t]![i] = quatMul(Y, sW[t]![i]!); sP[t]![i] = add(c, rotateVec(Y, sub(sP[t]![i]!, c))); }
    }
  }
  const M = quatMul(T.B, quatConj(S.B));
  const sGround = (() => { let g = Infinity; for (const P of sP) for (const r of ["footL", "footR", "toeL", "toeR"] as const) { const i = S.role[r]; if (i !== undefined) g = Math.min(g, dot(P[i]!, S.body.up)); } return Number.isFinite(g) ? g : S.ground; })();
  const prop = clamp(opts.proportion ?? 1, 0, 1);
  const k = (T.headH / S.headH) * (1 - prop) + (T.hipH / S.hipH) * prop;
  // ---- per-frame wanted world rotations and root position
  const srcF = (t: number, key: FrameKey): Quat | null => {
    const bi = key === "chestTop" ? S.chestTop : S.role[key];
    const F = S.restF.get(key); if (bi === undefined || !F) return null;
    const D = quatMul(sW[t]![bi]!, quatConj(S.restW[bi]!));
    return quatMul(M, quatMul(D, F));
  };
  const wantAt = (t: number): (Quat | null)[] => {
    const want: (Quat | null)[] = new Array(T.n).fill(null);
    const set = (bi: number | undefined, Fm: Quat | null, Ft: Quat | undefined) => { if (bi === undefined || !Fm || !Ft) return; want[bi] = quatNormalize(quatMul(quatMul(Fm, quatConj(Ft)), T.restW[bi]!)); };
    if (parts.body) {
      const fh = srcF(t, "hips")!; const fc = srcF(t, "chestTop") ?? fh; const fhead = srcF(t, "head") ?? fc;
      set(T.hips, fh, T.B);
      T.spine.forEach((bi, j) => set(bi, quatSlerp(fh, fc, (j + 1) / T.spine.length), T.B));
      if (T.chestTop >= 0 && !T.spine.includes(T.chestTop) && T.chestTop !== T.hips) set(T.chestTop, fc, T.B);
      T.neck.forEach((bi, j) => set(bi, quatSlerp(fc, fhead, (j + 1) / (T.neck.length + 1)), T.B));
      set(T.role.head, fhead, T.B);
      for (const r of ["shoulderL", "upperArmL", "foreArmL", "handL", "thighL", "shinL", "footL", "toeL", "shoulderR", "upperArmR", "foreArmR", "handR", "thighR", "shinR", "footR", "toeR"] as const) {
        if (r.startsWith("shoulder") && S.role[r] === undefined) continue; // target shoulder rides the chest
        set(T.role[r], srcF(t, r), T.restF.get(r));
      }
    }
    if (parts.hands) for (const r of allRoles()) if (/^(thumb|index|middle|ring|pinky)/.test(r) && S.role[r] !== undefined) set(T.role[r], srcF(t, r), T.restF.get(r));
    if (parts.face && S.role.jaw !== undefined) set(T.role.jaw, srcF(t, "jaw"), T.restF.get("jaw"));
    return want;
  };
  const hips0 = nF ? sP[0]![S.hips]! : S.restP[S.hips]!;
  const horiz = (v: Vec3, u: Vec3): Vec3 => sub(v, mul(u, dot(v, u)));
  let disp: Vec3[] = source.frames.map((_f, t) => mul(rotateVec(M, horiz(sub(sP[t]![S.hips]!, hips0), S.body.up)), k));
  if (opts.inPlace) {
    const w = Math.max(1, Math.round(fps / 2));
    disp = disp.map((_d, t) => { let a: Vec3 = [0, 0, 0]; let c = 0; for (let j = Math.max(0, t - w); j <= Math.min(nF - 1, t + w); j++) { a = add(a, disp[j]!); c++; } return sub(disp[t]!, mul(a, 1 / c)); });
  }
  const tHipsRest = T.restP[T.hips]!;
  const rootAt = (t: number): Vec3 => {
    if (!parts.body) return tHipsRest;
    const hsrc = dot(sP[t]![S.hips]!, S.body.up) - sGround;
    return add(add(horiz(tHipsRest, up), disp[t]!), mul(up, T.ground + k * hsrc));
  };
  const wants: (Quat | null)[][] = []; const roots: Vec3[] = []; const poses: Pose[] = [];
  for (let t = 0; t < nF; t++) { wants.push(wantAt(t)); roots.push(rootAt(t)); poses.push(fk(T, wants[t]!, roots[t]!, limits)); }
  // ---- floor: lift the hips where a foot or toe would go under
  const footBones = (["footL", "footR", "toeL", "toeR"] as const).map((r) => T.role[r]).filter((i): i is number => i !== undefined);
  if (parts.body) for (let t = 0; t < nF; t++) {
    const low = Math.min(...footBones.map((i) => dot(poses[t]!.P[i]!, up)));
    if (low < T.ground - 1e-4 * T.hipH) { roots[t] = add(roots[t]!, mul(up, T.ground - low)); poses[t] = fk(T, wants[t]!, roots[t]!, limits); }
  }
  // ---- contacts, found on the source
  const contacts: RetargetContact[] = []; const goals: [string, Vec3][][] = source.frames.map(() => []);
  if (parts.body && opts.contacts !== false && nF >= 3) {
    const runs = (flags: boolean[], minLen: number): [number, number][] => { const out: [number, number][] = []; let s = -1; for (let t = 0; t <= flags.length; t++) { if (t < flags.length && flags[t]) { if (s < 0) s = t; } else if (s >= 0) { if (t - s >= minLen) out.push([s, t - 1]); s = -1; } } return out; };
    const speed = (bi: number, t: number) => { const a = sP[Math.max(0, t - 1)]![bi]!, b = sP[Math.min(nF - 1, t + 1)]![bi]!; const dt = (Math.min(nF - 1, t + 1) - Math.max(0, t - 1)) / fps; return dt > 0 ? len(sub(b, a)) / dt / S.hipH : 0; };
    const blend = Math.max(2, Math.round(fps / 8));
    // Goals per frame: [bone, goal, weight].
    const legGoal: Map<number, { goal: Vec3; w: number }>[] = source.frames.map(() => new Map());
    const armGoal: Map<number, { goal: Vec3; w: number }>[] = source.frames.map(() => new Map());
    const addSpan = (store: Map<number, { goal: Vec3; w: number }>[], bi: number, s: number, e: number, pin: (t: number) => Vec3) => {
      for (let t = Math.max(0, s - blend); t <= Math.min(nF - 1, e + blend); t++) {
        const w = t < s ? 1 - (s - t) / (blend + 1) : t > e ? 1 - (t - e) / (blend + 1) : 1;
        const cur = store[t]!.get(bi); if (cur && cur.w >= w) continue;
        store[t]!.set(bi, { goal: pin(Math.min(Math.max(t, s), e)), w });
      }
    };
    for (const side of ["L", "R"] as const) {
      const sf = S.role[`foot${side}`]!, tf = T.role[`foot${side}`]!;
      const sRestAnkle = S.ankleH[side] / S.hipH;
      const flags = source.frames.map((_f, t) => (dot(sP[t]![sf]!, S.body.up) - sGround) / S.hipH < sRestAnkle + 0.08 && speed(sf, t) < 0.4);
      for (const [s, e] of runs(flags, 3)) {
        contacts.push({ kind: "foot", side, start: s, end: e });
        let avg: Vec3 = [0, 0, 0]; for (let t = s; t <= e; t++) avg = add(avg, poses[t]!.P[tf]!); avg = mul(avg, 1 / (e - s + 1));
        const minUp = T.ground + T.ankleH[side] * 0.9;
        if (dot(avg, up) < minUp) avg = add(avg, mul(up, minUp - dot(avg, up)));
        addSpan(legGoal, tf, s, e, () => avg);
      }
    }
    // Hands together.
    const shL = S.role.handL!, shR = S.role.handR!, thL = T.role.handL!, thR = T.role.handR!;
    const together = source.frames.map((_f, t) => len(sub(sP[t]![shL]!, sP[t]![shR]!)) < 0.12 * S.hipH);
    const togetherRuns = runs(together, 3);
    for (const [s, e] of togetherRuns) {
      contacts.push({ kind: "hands", start: s, end: e });
      for (let t = s; t <= e; t++) {
        const mid = mul(add(poses[t]!.P[thL]!, poses[t]!.P[thR]!), 0.5);
        const sep = mul(rotateVec(M, sub(sP[t]![shR]!, sP[t]![shL]!)), k);
        armGoal[t]!.set(thL, { goal: sub(mid, mul(sep, 0.5)), w: 1 }); armGoal[t]!.set(thR, { goal: add(mid, mul(sep, 0.5)), w: 1 });
      }
    }
    // A hand resting on something: still in the world for a while (not while the hands are together).
    for (const side of ["L", "R"] as const) {
      const sh = S.role[`hand${side}`]!, th = T.role[`hand${side}`]!;
      const flags = source.frames.map((_f, t) => speed(sh, t) < 0.1 && !together[t]);
      for (const [s, e] of runs(flags, Math.max(5, Math.round(fps / 4)))) {
        contacts.push({ kind: "hand", side, start: s, end: e });
        let avg: Vec3 = [0, 0, 0]; for (let t = s; t <= e; t++) avg = add(avg, poses[t]!.P[th]!); avg = mul(avg, 1 / (e - s + 1));
        for (let t = s; t <= e; t++) if (!armGoal[t]!.has(th)) armGoal[t]!.set(th, { goal: avg, w: 1 });
      }
    }
    // ---- solve
    for (let t = 0; t < nF; t++) {
      if (!legGoal[t]!.size && !armGoal[t]!.size) continue;
      let pose = poses[t]!;
      const legG = [...legGoal[t]!].map(([bi, g]) => ({ bi, goal: lerp3(pose.P[bi]!, g.goal, g.w), w: g.w }));
      // Hips settle so planted legs can reach.
      let drop = 0;
      for (const { bi } of legG) {
        const side = bi === T.role.footL ? "L" : "R"; const A = pose.P[T.role[`thigh${side}`]!]!; const g = legG.find((x) => x.bi === bi)!.goal;
        const R = 0.995 * T.leg[side]; const v = sub(g, A); const a = dot(v, up); const c = dot(v, v) - R * R;
        if (c <= 0) continue;
        const disc = a * a - c;
        drop = Math.max(drop, disc >= 0 ? -a - Math.sqrt(disc) : Math.max(0, -a));
      }
      drop = Math.min(drop, 0.5 * T.hipH);
      if (drop > 0) { roots[t] = sub(roots[t]!, mul(up, drop)); pose = fk(T, wants[t]!, roots[t]!, limits); }
      const want = [...wants[t]!];
      const W = pose.W, P = pose.P;
      const solve2 = (upper: number, lower: number, end: number, goal: Vec3, sign: 1 | -1, record: boolean) => {
        const pole = mul(rotateVec(W[upper]!, rotateVec(quatConj(T.restW[upper]!), T.body.fwd)), sign);
        const r = twoBone(P[upper]!, P[lower]!, P[end]!, goal, pole, W[upper]!, W[lower]!);
        want[upper] = r.upper; want[lower] = r.lower; want[end] = W[end]!;
        if (record) goals[t]!.push([T.names[end]!, goal]);
      };
      for (const { bi, goal, w } of legG) {
        const side = bi === T.role.footL ? "L" : "R";
        solve2(T.role[`thigh${side}`]!, T.role[`shin${side}`]!, bi, goal, 1, w >= 1);
      }
      for (const [bi, g] of armGoal[t]!) {
        const side = bi === T.role.handL ? "L" : "R";
        solve2(T.role[`upperArm${side}`]!, T.role[`foreArm${side}`]!, bi, g.goal, -1, true);
      }
      wants[t] = want;
      poses[t] = fk(T, want, roots[t]!, limits);
    }
    // Free feet that the settle pushed under the floor come back up.
    for (let t = 0; t < nF; t++) {
      let pose = poses[t]!; let changed = false; const want = [...wants[t]!];
      for (const side of ["L", "R"] as const) {
        const f = T.role[`foot${side}`]!; const h = dot(pose.P[f]!, up) - T.ground; const need = T.ankleH[side] * 0.9;
        if (h >= need - 1e-6 * T.hipH || legGoal[t]!.has(f)) continue;
        const th = T.role[`thigh${side}`]!, sh = T.role[`shin${side}`]!;
        const pole = rotateVec(pose.W[th]!, rotateVec(quatConj(T.restW[th]!), T.body.fwd));
        const r = twoBone(pose.P[th]!, pose.P[sh]!, pose.P[f]!, add(pose.P[f]!, mul(up, need - h)), pole, pose.W[th]!, pose.W[sh]!);
        want[th] = r.upper; want[sh] = r.lower; want[f] = pose.W[f]!;
        changed = true;
      }
      if (changed) { wants[t] = want; pose = fk(T, want, roots[t]!, limits); poses[t] = pose; }
    }
  }
  if (!S.role.toeL && T.role.toeL) warnings.push("The source has no toe bones, so the toes stay at rest.");
  if (parts.hands && !FINGER_NAMES.some((f) => S.role[`${f}1L`] !== undefined) && FINGER_NAMES.some((f) => T.role[`${f}1L`] !== undefined)) warnings.push("The source has no finger bones, so the fingers stay at rest.");
  const driven = new Set<number>(); for (const w of wants) w.forEach((q, i) => { if (q) driven.add(i); });
  if (parts.body) driven.add(T.hips);
  const hp = T.parent[T.hips]!;
  return {
    rot: poses.map((p) => p.L),
    hipsPos: poses.map((p, t) => { const pw = hp >= 0 ? p.W[hp]! : ID; const pp = hp >= 0 ? p.P[hp]! : ZERO; return rotateVec(quatConj(pw), sub(roots[t]!, pp)); }),
    joints: poses.map((p) => p.P),
    bones: T.names, driven: [...driven].sort((a, b) => a - b).map((i) => T.names[i]!),
    source: S.map, target: T.map, contacts, goals,
    ground: T.ground, up, hipHeight: T.hipH, warnings,
  };
}

function missingMessage(side: "source" | "target", missing: Role[]): string {
  const what = side === "source" ? "The motion's skeleton" : "This model";
  return `${what} can't be matched: no bone found for the ${missing.map((r) => roleLabel(r)).join(", ")}. Pick them in the mapping table.`;
}

/**
 * Two-bone IK: new world rotations for the upper and lower bone that bring `C` (the end joint) to
 * `T`. The middle joint points toward `pole` (the upper bone's own knee-forward or elbow-back
 * axis), so the joint bends only its natural way and the upper bone keeps its twist.
 */
function twoBone(A: Vec3, B: Vec3, C: Vec3, T: Vec3, pole: Vec3, upperW: Quat, lowerW: Quat): { upper: Quat; lower: Quat } {
  const l1 = len(sub(B, A)), l2 = len(sub(C, B));
  const toT = sub(T, A); let d = len(toT);
  const u = d > 1e-9 ? mul(toT, 1 / d) : norm(sub(C, A));
  d = clamp(d, Math.abs(l1 - l2) + 1e-6 * (l1 + l2), (l1 + l2) * 0.99999);
  const perp = (v: Vec3, axis: Vec3) => sub(v, mul(axis, dot(v, axis)));
  let n = perp(pole, u);
  if (len(n) < 1e-6) n = perp(sub(B, A), u);
  n = norm(n);
  const cosA = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1); const sinA = Math.sqrt(1 - cosA * cosA);
  const B2 = add(A, add(mul(u, l1 * cosA), mul(n, l1 * sinA)));
  const C2 = add(A, mul(u, d));
  const z0 = norm(sub(B, A)), z1 = norm(sub(B2, A));
  let y0 = perp(pole, z0); if (len(y0) < 1e-6) y0 = anyPerp(z0); y0 = norm(y0);
  let y1 = perp(n, z1); if (len(y1) < 1e-6) y1 = anyPerp(z1); y1 = norm(y1);
  const F0 = quatFromBasis(cross(y0, z0), y0, z0), F1 = quatFromBasis(cross(y1, z1), y1, z1);
  const Q = quatMul(F1, quatConj(F0));
  const r2 = quatArc(rotateVec(Q, sub(C, B)), sub(C2, B2));
  return { upper: quatNormalize(quatMul(Q, upperW)), lower: quatNormalize(quatMul(r2, quatMul(Q, lowerW))) };
}

// ---------------------------------------------------------------- keys
/** The Euler (XYZ degrees) closest to `prev` that gives the same turn as `e`. */
export function unwrapEuler(e: Vec3, prev: Vec3): Vec3 {
  const near = (x: number, p: number) => x + 360 * Math.round((p - x) / 360);
  const a: Vec3 = [near(e[0], prev[0]), near(e[1], prev[1]), near(e[2], prev[2])];
  const b: Vec3 = [near(e[0] + 180, prev[0]), near(180 - e[1], prev[1]), near(e[2] + 180, prev[2])];
  const da = Math.abs(a[0] - prev[0]) + Math.abs(a[1] - prev[1]) + Math.abs(a[2] - prev[2]);
  const db = Math.abs(b[0] - prev[0]) + Math.abs(b[1] - prev[1]) + Math.abs(b[2] - prev[2]);
  return db < da ? b : a;
}

/** Indices to keep so straight-line interpolation stays within `tol` of every sample (per component). */
export function reduceKeys(values: readonly Vec3[], tol: number): number[] {
  const n = values.length; if (n <= 2) return values.map((_v, i) => i);
  const keep = new Uint8Array(n); keep[0] = 1; keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!; let worst = -1, wi = -1;
    const va = values[a]!, vb = values[b]!;
    for (let i = a + 1; i < b; i++) {
      const f = (i - a) / (b - a); const v = values[i]!;
      const err = Math.max(Math.abs(va[0] + (vb[0] - va[0]) * f - v[0]), Math.abs(va[1] + (vb[1] - va[1]) * f - v[1]), Math.abs(va[2] + (vb[2] - va[2]) * f - v[2]));
      if (err > worst) { worst = err; wi = i; }
    }
    if (worst > tol && wi > 0) { keep[wi] = 1; stack.push([a, wi], [wi, b]); }
  }
  const out: number[] = []; for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

export interface BakedBone { rotation: Keyframe<Vec3>[]; position?: Keyframe<Vec3>[] }
export interface BakeOptions {
  /** Frames per second of the clip. */
  fps: number;
  /** Scene time of the clip's first frame. */
  start: Flicks;
  /** Frame range to bake (inclusive). Default all. */
  range?: [number, number];
  newId: () => Id;
  /** Allowed error when thinning keys: degrees (default 0.5) and hips movement as a fraction of hip height (default 0.002). */
  tolerance?: number; posTolerance?: number;
}

/**
 * Turn a retargeted clip into ordinary pose keys (`ModelObject.poses[bone]`): rotation as the
 * Euler offset from the bone's rest, position (hips only) as the offset from rest, linear keys,
 * thinned so the curves stay editable.
 */
export function bakeRetarget(target: readonly RigBone[], clip: RetargetClip, opts: BakeOptions): Record<string, BakedBone> {
  const out: Record<string, BakedBone> = {};
  const n = clip.rot.length; if (!n) return out;
  const [a, b] = opts.range ? [clamp(Math.round(opts.range[0]), 0, n - 1), clamp(Math.round(opts.range[1]), 0, n - 1)] : [0, n - 1];
  const tol = opts.tolerance ?? 0.5;
  const timeOf = (i: number) => opts.start + Math.round(((i - a) / opts.fps) * FLICKS_PER_SECOND);
  const idx = new Map(clip.bones.map((nm, i) => [nm, i] as const));
  const restRot = new Map(target.map((bn) => [bn.name, quatNormalize(bn.rot ?? ID)] as const));
  const restPos = new Map(target.map((bn) => [bn.name, bn.pos ?? ZERO] as const));
  const hipsName = clip.target.roles.hips;
  for (const name of clip.driven) {
    const bi = idx.get(name); if (bi === undefined) continue;
    const r0 = restRot.get(name) ?? ID;
    const eul: Vec3[] = []; let prev: Vec3 = [0, 0, 0];
    for (let t = a; t <= b; t++) { const off = quatMul(quatConj(r0), clip.rot[t]![bi]!); const e = unwrapEuler(eulerFromQuat(off), prev); eul.push(e); prev = e; }
    const keys = reduceKeys(eul, tol).map((j) => ({ id: opts.newId(), t: timeOf(a + j), v: eul[j]!.map((x) => Math.round(x * 1000) / 1000) as Vec3, interp: "linear" as const }));
    const baked: BakedBone = { rotation: keys };
    if (name === hipsName) {
      const p0 = restPos.get(name) ?? ZERO;
      const offs: Vec3[] = []; for (let t = a; t <= b; t++) offs.push(sub(clip.hipsPos[t]!, p0));
      const ptol = (opts.posTolerance ?? 0.002) * clip.hipHeight;
      baked.position = reduceKeys(offs, ptol).map((j) => ({ id: opts.newId(), t: timeOf(a + j), v: offs[j]!.map((x) => Math.round(x * 1e5) / 1e5) as Vec3, interp: "linear" as const }));
    }
    out[name] = baked;
  }
  return out;
}
