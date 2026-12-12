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
import { type BodyAxes, checkJointLimit, ROLE_LIMIT_NAME } from "./joint-limits";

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
  /** Name each bone's joint limit is looked up by (its role's standard name where it has one). */
  limitName: string[];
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
  const limitName = [...names];
  for (const n of map.spine) limitName[idx.get(n)!] = "Spine";
  for (const n of map.neck) limitName[idx.get(n)!] = "Neck";
  for (const [r, i] of Object.entries(role)) if (i !== undefined && ROLE_LIMIT_NAME[r]) limitName[i] = ROLE_LIMIT_NAME[r]!;
  return {
    n: bones.length, names, parent, order, idx, pos, rot, restW, restP, dirL, limitName,
    map, role, spine: map.spine.map((n) => idx.get(n)!), neck: map.neck.map((n) => idx.get(n)!), chestTop, hips,
    body, B, ground, hipH, headH, ankleH, leg, arm, restF,
  };
}

interface Pose { W: Quat[]; P: Vec3[]; L: Quat[] }

/** Forward kinematics. `want[i]` = wanted world rotation (null keeps the rest local); `rootP` = hips world position. */
function fk(rig: Rig, want: (Quat | null)[], rootP: Vec3, limits: boolean, slack?: readonly number[]): Pose {
  const W: Quat[] = new Array(rig.n), P: Vec3[] = new Array(rig.n), L: Quat[] = new Array(rig.n);
  for (const i of rig.order) {
    const p = rig.parent[i]!; const pw = p >= 0 ? W[p]! : ID;
    let l = want[i] ? quatNormalize(quatMul(quatConj(pw), want[i]!)) : rig.rot[i]!;
    if (limits && want[i] && p >= 0) { const dl = rig.dirL[i]; if (dl) l = checkJointLimit(rig.limitName[i]!, l, rig.rot[i]!, dl, rig.restW[p]!, rig.body, slack?.[i] ?? 0, rig.dirL[p] ?? undefined).q; }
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
  /** Keep arms out of the torso and legs out of each other (no deeper than the recording). Default true. */
  clearance?: boolean;
  /** The target's torso radius around the hips–chest line (skeleton units), e.g. measured from its mesh. Default 0.1 × hip height. */
  torsoRadius?: number;
  /** Planted feet to pin (source frames, inclusive), in place of finding them from the source's own feet. Used by motion capture, which finds them with its own sensitivity setting. */
  footContacts?: readonly { side: "L" | "R"; start: number; end: number }[];
  /** Keep hands that touch or rest still with IK. Default true. */
  handContacts?: boolean;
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
    // Take away the travel (a line fitted around each frame, so steady walking cancels right up to the
    // clip's ends) and keep the sway.
    disp = disp.map((_d, t) => {
      let c = 0, sx = 0, sxx = 0; let sy: Vec3 = [0, 0, 0], sxy: Vec3 = [0, 0, 0];
      for (let j = Math.max(0, t - w); j <= Math.min(nF - 1, t + w); j++) { const x = j - t; c++; sx += x; sxx += x * x; sy = add(sy, disp[j]!); sxy = add(sxy, mul(disp[j]!, x)); }
      const den = c * sxx - sx * sx;
      const at = den > 1e-9 ? mul(sub(mul(sy, sxx), mul(sxy, sx)), 1 / den) : mul(sy, 1 / c);
      return sub(disp[t]!, at);
    });
  }
  const tHipsRest = T.restP[T.hips]!;
  const rootAt = (t: number): Vec3 => {
    if (!parts.body) return tHipsRest;
    const hsrc = dot(sP[t]![S.hips]!, S.body.up) - sGround;
    return add(add(horiz(tHipsRest, up), disp[t]!), mul(up, T.ground + k * hsrc));
  };
  const wants: (Quat | null)[][] = []; const roots: Vec3[] = []; const poses: Pose[] = [];
  // A performer can go past the table's ranges (it is a conservative average), so each joint may go
  // as far past its limit as the recording itself does on this skeleton at that frame, and no further.
  const slack: number[][] = [];
  for (let t = 0; t < nF; t++) {
    wants.push(wantAt(t)); roots.push(rootAt(t));
    const s: number[] = new Array(T.n).fill(0);
    if (limits) { const free = fk(T, wants[t]!, roots[t]!, false); for (let i = 0; i < T.n; i++) { const p = T.parent[i]!; const dl = T.dirL[i]; if (wants[t]![i] && p >= 0 && dl) s[i] = checkJointLimit(T.limitName[i]!, free.L[i]!, T.rot[i]!, dl, T.restW[p]!, T.body, 0, T.dirL[p] ?? undefined).over; } }
    slack.push(s); poses.push(fk(T, wants[t]!, roots[t]!, limits, s));
  }
  // ---- floor: lift the hips where a foot or toe would go under
  const footBones = (["footL", "footR", "toeL", "toeR"] as const).map((r) => T.role[r]).filter((i): i is number => i !== undefined);
  if (parts.body) for (let t = 0; t < nF; t++) {
    const low = Math.min(...footBones.map((i) => dot(poses[t]!.P[i]!, up)));
    if (low < T.ground - 1e-4 * T.hipH) { roots[t] = add(roots[t]!, mul(up, T.ground - low)); poses[t] = fk(T, wants[t]!, roots[t]!, limits, slack[t]); }
  }
  // ---- clearance: arms out of the torso and legs out of each other, no deeper than in the recording
  if (parts.body && opts.clearance !== false) {
    const rTs = 0.1 * S.hipH, rLs = 0.04 * S.hipH, rTt = opts.torsoRadius ?? 0.1 * T.hipH, rLt = 0.04 * T.hipH, ratio = T.hipH / S.hipH;
    const segPt = (p: Vec3, a: Vec3, b: Vec3): Vec3 => { const ab = sub(b, a); const kk = clamp(dot(sub(p, a), ab) / Math.max(1e-12, dot(ab, ab)), 0, 1); return add(a, mul(ab, kk)); };
    const armPts = (P: Vec3[], R: Partial<Record<RetargetRole, number>>, side: "L" | "R"): Vec3[] => { const ua = P[R[`upperArm${side}`]!]!, fa = P[R[`foreArm${side}`]!]!, h = P[R[`hand${side}`]!]!; return [lerp3(ua, fa, 0.75), fa, lerp3(fa, h, 0.5), h]; };
    const armDeep = (P: Vec3[], rig: Rig, side: "L" | "R", rT: number, rL: number) => { let best = { d: -Infinity, p: ZERO as Vec3, c: ZERO as Vec3 }; for (const p of armPts(P, rig.role, side)) { const c = segPt(p, P[rig.hips]!, P[rig.chestTop]!); const d = rT + rL - len(sub(p, c)); if (d > best.d) best = { d, p, c }; } return best; };
    const closest = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => { let best = { dist: Infinity, p: a, q: c }; for (let i = 0; i <= 12; i++) { const p = lerp3(a, b, i / 12); const q = segPt(p, c, d); const dd = len(sub(p, q)); if (dd < best.dist) best = { dist: dd, p, q }; } return best; };
    const kids: number[][] = T.names.map(() => []); for (let i = 0; i < T.n; i++) { const p = T.parent[i]!; if (p >= 0) kids[p]!.push(i); }
    const below = (i: number): number[] => { const out = [i]; for (let k = 0; k < out.length; k++) out.push(...kids[out[k]!]!); return out; };
    const chain: Partial<Record<RetargetRole, number[]>> = {};
    for (const r of ["upperArmL", "upperArmR", "thighL", "thighR"] as const) { const i = T.role[r]; if (i !== undefined) chain[r] = below(i); }
    const swing = (want: (Quat | null)[], P: Vec3[], W: Quat[], r: "upperArmL" | "upperArmR" | "thighL" | "thighR", p: Vec3, out: Vec3, push: number) => {
      const A = P[T.role[r]!]!; const v = sub(p, A); const axis = norm(cross(v, out)); if (len(axis) < 0.5) return;
      const Q = quatFromAxisAngle(axis, Math.atan2(push, len(v)) * (180 / Math.PI));
      for (const i of chain[r]!) if (want[i]) want[i] = quatNormalize(quatMul(Q, want[i]!)); else if (i === T.role[r]) want[i] = quatNormalize(quatMul(Q, W[i]!));
    };
    for (let t = 0; t < nF; t++) {
      for (let it = 0; it < 3; it++) {
        const pose = poses[t]!; const want = [...wants[t]!]; let moved = false;
        for (const side of ["L", "R"] as const) {
          const tg = armDeep(pose.P, T, side, rTt, rLt); const sd = armDeep(sP[t]!, S, side, rTs, rLs);
          const e = tg.d - Math.max(0, sd.d) * ratio;
          if (e > 1e-4 * T.hipH) { let out = norm(sub(tg.p, tg.c)); if (len(out) < 0.5) out = mul(T.body.left, side === "L" ? 1 : -1); swing(want, pose.P, pose.W, `upperArm${side}`, tg.p, out, e * 1.05); moved = true; }
        }
        const legT = closest(pose.P[T.role.shinL!]!, pose.P[T.role.footL!]!, pose.P[T.role.shinR!]!, pose.P[T.role.footR!]!);
        const legS = closest(sP[t]![S.role.shinL!]!, sP[t]![S.role.footL!]!, sP[t]![S.role.shinR!]!, sP[t]![S.role.footR!]!);
        const eL = (2 * rLt - legT.dist) - Math.max(0, 2 * rLs - legS.dist) * ratio;
        if (eL > 1e-4 * T.hipH) {
          let n = norm(sub(legT.p, legT.q)); if (len(n) < 0.5) n = T.body.left;
          swing(want, pose.P, pose.W, "thighL", legT.p, n, eL * 0.55); swing(want, pose.P, pose.W, "thighR", legT.q, mul(n, -1), eL * 0.55); moved = true;
        }
        if (!moved) break;
        wants[t] = want; poses[t] = fk(T, want, roots[t]!, limits, slack[t]);
      }
    }
  }
  // Which way a knee or elbow bends for leg/arm IK: toward where it already points, so a pin that
  // barely pulls barely changes the limb; the bone's own forward axis decides only when the limb
  // is close to straight.
  const axisPole = (W: readonly Quat[], upper: number, sign: 1 | -1): Vec3 => mul(rotateVec(W[upper]!, rotateVec(quatConj(T.restW[upper]!), T.body.fwd)), sign);
  const bendPole = (p: Pose, upper: number, lower: number, end: number, sign: 1 | -1): Vec3 => {
    const A = p.P[upper]!, AB = sub(p.P[lower]!, A); const u = norm(sub(p.P[end]!, A));
    const off = sub(AB, mul(u, dot(AB, u)));
    const bone = axisPole(p.W, upper, sign);
    return add(off, mul(bone, 0.05 * len(AB)));
  };
  // ---- contacts, found on the source
  const contacts: RetargetContact[] = []; const goals: [string, Vec3][][] = source.frames.map(() => []);
  if (parts.body && opts.contacts !== false && nF >= 3) {
    const runs = (flags: boolean[], minLen: number): [number, number][] => { const out: [number, number][] = []; let s = -1; for (let t = 0; t <= flags.length; t++) { if (t < flags.length && flags[t]) { if (s < 0) s = t; } else if (s >= 0) { if (t - s >= minLen) out.push([s, t - 1]); s = -1; } } return out; };
    const speed = (bi: number, t: number) => { const a = sP[Math.max(0, t - 1)]![bi]!, b = sP[Math.min(nF - 1, t + 1)]![bi]!; const dt = (Math.min(nF - 1, t + 1) - Math.max(0, t - 1)) / fps; return dt > 0 ? len(sub(b, a)) / dt / S.hipH : 0; };
    const blend = Math.max(2, Math.round(fps / 8));
    // A foot pin follows the recording's own movement (a heel pivot), but not the last couple of
    // centimetres of capture jitter: within that it stays put. A still hand follows it exactly.
    const deadband = 0.02 * T.hipH;
    const follow = (d: Vec3): Vec3 => { const l = len(d); return l <= deadband ? ZERO : mul(d, 1 - deadband / l); };
    // Goals per frame: [bone, goal, weight].
    const legGoal: Map<number, { goal: Vec3; w: number }>[] = source.frames.map(() => new Map());
    const armGoal: Map<number, { goal: Vec3; w: number }>[] = source.frames.map(() => new Map());
    const addSpan = (store: Map<number, { goal: Vec3; w: number }>[], bi: number, s: number, e: number, pin: (t: number) => Vec3) => {
      for (let t = Math.max(0, s - blend); t <= Math.min(nF - 1, e + blend); t++) {
        // Eased in and out, so the limb doesn't jolt where a pin starts or ends.
        const lin = t < s ? 1 - (s - t) / (blend + 1) : t > e ? 1 - (t - e) / (blend + 1) : 1;
        const w = lin * lin * (3 - 2 * lin);
        const cur = store[t]!.get(bi); if (cur && cur.w >= w) continue;
        // Outside the span the correction fades, not the position (the limb may be moving fast there).
        const edge = Math.min(Math.max(t, s), e); const g = pin(edge);
        store[t]!.set(bi, { goal: t === edge ? g : add(poses[t]!.P[bi]!, sub(g, poses[edge]!.P[bi]!)), w });
      }
    };
    for (const side of ["L", "R"] as const) {
      const sf = S.role[`foot${side}`]!, tf = T.role[`foot${side}`]!;
      const sRestAnkle = S.ankleH[side] / S.hipH;
      const given = opts.footContacts?.filter((c) => c.side === side).map((c): [number, number] => [Math.max(0, Math.round(c.start)), Math.min(nF - 1, Math.round(c.end))]).filter(([s, e]) => e >= s);
      const flags = given ? [] : source.frames.map((_f, t) => (dot(sP[t]![sf]!, S.body.up) - sGround) / S.hipH < sRestAnkle + 0.08 && speed(sf, t) < 0.4);
      for (const [s, e] of given ?? runs(flags, 3)) {
        contacts.push({ kind: "foot", side, start: s, end: e });
        // The pin follows the recording's own foot (a heel pivot or a shuffle stays), scaled to the target.
        let avg: Vec3 = [0, 0, 0], sAvg: Vec3 = [0, 0, 0]; for (let t = s; t <= e; t++) { avg = add(avg, poses[t]!.P[tf]!); sAvg = add(sAvg, sP[t]![sf]!); } avg = mul(avg, 1 / (e - s + 1)); sAvg = mul(sAvg, 1 / (e - s + 1));
        const minUp = T.ground + T.ankleH[side] * 0.9;
        if (dot(avg, up) < minUp) avg = add(avg, mul(up, minUp - dot(avg, up)));
        addSpan(legGoal, tf, s, e, (t) => add(avg, follow(mul(rotateVec(M, sub(sP[t]![sf]!, sAvg)), k))));
      }
    }
    // Two planted feet mustn't stand inside each other: where the shorter plant would, it moves
    // aside as a whole (a constant offset, so it still doesn't slide), no closer than the recording.
    if (opts.clearance !== false) {
      const rLs = 0.04 * S.hipH, rLt = 0.04 * T.hipH, ratio = T.hipH / S.hipH;
      const feet = contacts.filter((c) => c.kind === "foot" && c.side);
      for (const c of feet) {
        const side = c.side!; const os = side === "L" ? "R" : "L";
        const me = T.role[`foot${side}`]!, other = T.role[`foot${os}`]!, sMe = S.role[`foot${side}`]!, sOther = S.role[`foot${os}`]!;
        let push = 0; let dir: Vec3 = [0, 0, 0];
        for (let t = c.start; t <= c.end; t++) {
          const o = feet.find((x) => x.side === os && x.start <= t && x.end >= t);
          if (!o || o.end - o.start < c.end - c.start || (o.end - o.start === c.end - c.start && side === "L")) continue;
          const gm = legGoal[t]!.get(me)?.goal, go = legGoal[t]!.get(other)?.goal; if (!gm || !go) continue;
          const need = 2 * rLt * 1.05 - Math.max(0, 2 * rLs - len(sub(sP[t]![sMe]!, sP[t]![sOther]!))) * ratio;
          const d = sub(gm, go); const h = sub(d, mul(up, dot(d, up)));
          dir = add(dir, h);
          push = Math.max(push, need - len(d));
        }
        if (push <= 0) continue;
        dir = len(dir) > 1e-9 ? norm(dir) : mul(T.body.left, side === "L" ? 1 : -1);
        for (let t = Math.max(0, c.start - blend); t <= Math.min(nF - 1, c.end + blend); t++) { const g = legGoal[t]!.get(me); if (g) g.goal = add(g.goal, mul(dir, push)); }
      }
    }
    // Hands together.
    const shL = S.role.handL!, shR = S.role.handR!, thL = T.role.handL!, thR = T.role.handR!;
    const together = source.frames.map((_f, t) => len(sub(sP[t]![shL]!, sP[t]![shR]!)) < 0.12 * S.hipH);
    const togetherRuns = opts.handContacts === false ? [] : runs(together, 3);
    for (const [s, e] of togetherRuns) {
      contacts.push({ kind: "hands", start: s, end: e });
      const mid = (t: number) => mul(add(poses[t]!.P[thL]!, poses[t]!.P[thR]!), 0.5);
      const sep = (t: number) => mul(rotateVec(M, sub(sP[t]![shR]!, sP[t]![shL]!)), k);
      addSpan(armGoal, thL, s, e, (t) => sub(mid(t), mul(sep(t), 0.5)));
      addSpan(armGoal, thR, s, e, (t) => add(mid(t), mul(sep(t), 0.5)));
    }
    // A hand resting on something: still in the world for a while (not while the hands are together).
    for (const side of ["L", "R"] as const) {
      const sh = S.role[`hand${side}`]!, th = T.role[`hand${side}`]!;
      const flags = source.frames.map((_f, t) => opts.handContacts !== false && speed(sh, t) < 0.1 && !together[t]);
      for (const [s, e] of runs(flags, Math.max(5, Math.round(fps / 4)))) {
        contacts.push({ kind: "hand", side, start: s, end: e });
        let avg: Vec3 = [0, 0, 0], sAvg: Vec3 = [0, 0, 0]; for (let t = s; t <= e; t++) { avg = add(avg, poses[t]!.P[th]!); sAvg = add(sAvg, sP[t]![sh]!); } avg = mul(avg, 1 / (e - s + 1)); sAvg = mul(sAvg, 1 / (e - s + 1));
        addSpan(armGoal, th, s, e, (t) => add(avg, mul(rotateVec(M, sub(sP[t]![sh]!, sAvg)), k)));
      }
    }
    // ---- solve
    // The swivel each limb used last frame: kept unless another is clearly closer, so a limb held
    // against its limits doesn't flick between swivels from frame to frame.
    const lastSwivel = new Map<number, number>();
    for (let t = 0; t < nF; t++) {
      if (!legGoal[t]!.size && !armGoal[t]!.size) { lastSwivel.clear(); continue; }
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
      if (drop > 0) { roots[t] = sub(roots[t]!, mul(up, drop)); pose = fk(T, wants[t]!, roots[t]!, limits, slack[t]); }
      const want = [...wants[t]!];
      const jobs: { upper: number; lower: number; end: number; goal: Vec3; sign: 1 | -1; endW: Quat; pole: Vec3 }[] = [];
      for (const { bi, goal, w } of legG) {
        const side = bi === T.role.footL ? "L" : "R";
        const upper = T.role[`thigh${side}`]!, lower = T.role[`shin${side}`]!;
        jobs.push({ upper, lower, end: bi, goal, sign: 1, endW: pose.W[bi]!, pole: bendPole(pose, upper, lower, bi, 1) });
        if (w >= 1) goals[t]!.push([T.names[bi]!, goal]);
      }
      for (const [bi, g] of armGoal[t]!) {
        const side = bi === T.role.handL ? "L" : "R";
        const goal = lerp3(pose.P[bi]!, g.goal, g.w);
        const upper = T.role[`upperArm${side}`]!, lower = T.role[`foreArm${side}`]!;
        jobs.push({ upper, lower, end: bi, goal, sign: -1, endW: pose.W[bi]!, pole: bendPole(pose, upper, lower, bi, -1) });
        if (g.w >= 1) goals[t]!.push([T.names[bi]!, goal]);
      }
      // Solve, let the joint limits have their say, and solve again from there until the ends land.
      let cur = pose;
      for (let it = 0; it < 6; it++) {
        const W = cur.W, P = cur.P; let worst = 0;
        for (const j of jobs) {
          const err = len(sub(P[j.end]!, j.goal)); worst = Math.max(worst, err);
          if (it > 0 && err < 5e-4 * T.hipH) continue;
          // First from the limb's own bend; where the joint limits push back, from the bone's axis.
          const pole = it === 0 ? j.pole : bendPole(cur, j.upper, j.lower, j.end, j.sign);
          const r = twoBone(P[j.upper]!, P[j.lower]!, P[j.end]!, j.goal, pole, W[j.upper]!, W[j.lower]!);
          want[j.upper] = r.upper; want[j.lower] = r.lower; want[j.end] = j.endW;
        }
        if (it > 0 && worst < 5e-4 * T.hipH) break;
        cur = fk(T, want, roots[t]!, limits, slack[t]);
      }
      // Where a limit still keeps an end off its goal, swing the knee or elbow around the
      // root–goal line (the bend stays natural, the limb just turns) and keep the closest.
      if (limits) for (const j of jobs) {
        const errOf = (p: Pose) => len(sub(p.P[j.end]!, j.goal));
        let best = errOf(cur); if (best < 5e-4 * T.hipH) { lastSwivel.delete(j.end); continue; }
        const base = cur; let bestWant = want.slice();
        const prev = lastSwivel.get(j.end); let chosen: number | undefined;
        for (const a of prev === undefined ? SWIVELS : [prev, ...SWIVELS.filter((x) => x !== prev)]) {
          const W = base.W, P = base.P; const w2 = bestWant.slice();
          const axis = norm(sub(j.goal, P[j.upper]!));
          const pole = rotateVec(quatFromAxisAngle(axis, a), axisPole(W, j.upper, j.sign));
          let p2 = base;
          for (let k2 = 0; k2 < 5; k2++) {
            const r = twoBone(p2.P[j.upper]!, p2.P[j.lower]!, p2.P[j.end]!, j.goal, k2 === 0 ? pole : axisPole(p2.W, j.upper, j.sign), p2.W[j.upper]!, p2.W[j.lower]!);
            w2[j.upper] = r.upper; w2[j.lower] = r.lower; w2[j.end] = j.endW;
            p2 = fk(T, w2, roots[t]!, limits, slack[t]);
          }
          const e = errOf(p2);
          const margin = prev === undefined || a === prev ? 1e-6 : 2e-3;
          if (e < best - margin * T.hipH) { best = e; cur = p2; want.splice(0, want.length, ...w2); chosen = a; }
          if (best < 5e-4 * T.hipH) break;
        }
        if (chosen === undefined) lastSwivel.delete(j.end); else lastSwivel.set(j.end, chosen);
        bestWant = want;
      }
      wants[t] = want;
      poses[t] = cur;
    }
    // Free feet that the settle pushed under the floor come back up.
    for (let t = 0; t < nF; t++) {
      let pose = poses[t]!; let changed = false; const want = [...wants[t]!];
      for (const side of ["L", "R"] as const) {
        const f = T.role[`foot${side}`]!; const h = dot(pose.P[f]!, up) - T.ground; const need = T.ankleH[side] * 0.9;
        if (h >= need - 1e-6 * T.hipH || legGoal[t]!.has(f)) continue;
        const th = T.role[`thigh${side}`]!, sh = T.role[`shin${side}`]!;
        const pole = bendPole(pose, th, T.role[`shin${side}`]!, f, 1);
        const r = twoBone(pose.P[th]!, pose.P[sh]!, pose.P[f]!, add(pose.P[f]!, mul(up, need - h)), pole, pose.W[th]!, pose.W[sh]!);
        want[th] = r.upper; want[sh] = r.lower; want[f] = pose.W[f]!;
        changed = true;
      }
      if (changed) { wants[t] = want; pose = fk(T, want, roots[t]!, limits, slack[t]); poses[t] = pose; }
    }
  }
  // ---- knees apart: where the shins still cross deeper than in the recording, turn each leg about
  // its hip–ankle line (the ankle and foot stay put, so planted feet don't move).
  if (parts.body && opts.clearance !== false) {
    const rLs = 0.04 * S.hipH, rLt = 0.04 * T.hipH, ratio = T.hipH / S.hipH;
    const segPt = (p: Vec3, a: Vec3, b: Vec3): Vec3 => { const ab = sub(b, a); const kk = clamp(dot(sub(p, a), ab) / Math.max(1e-12, dot(ab, ab)), 0, 1); return add(a, mul(ab, kk)); };
    const closest = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => { let best = { dist: Infinity, p: a, q: c }; for (let i = 0; i <= 16; i++) { const p = lerp3(a, b, i / 16); const q = segPt(p, c, d); const dd = len(sub(p, q)); if (dd < best.dist) best = { dist: dd, p, q }; } return best; };
    const R = T.role;
    for (let t = 0; t < nF; t++) {
      for (let it = 0; it < 4; it++) {
        const pose = poses[t]!;
        const legT = closest(pose.P[R.shinL!]!, pose.P[R.footL!]!, pose.P[R.shinR!]!, pose.P[R.footR!]!);
        const legS = closest(sP[t]![S.role.shinL!]!, sP[t]![S.role.footL!]!, sP[t]![S.role.shinR!]!, sP[t]![S.role.footR!]!);
        const e = (2 * rLt - legT.dist) - Math.max(0, 2 * rLs - legS.dist) * ratio;
        if (e <= 1e-4 * T.hipH) break;
        let n = norm(sub(legT.p, legT.q)); if (len(n) < 0.5) n = T.body.left;
        const want = [...wants[t]!]; let moved = false;
        for (const [side, p, out] of [["L", legT.p, n], ["R", legT.q, mul(n, -1)]] as const) {
          const th = R[`thigh${side}`]!, sh = R[`shin${side}`]!, f = R[`foot${side}`]!;
          const A = pose.P[th]!; const axis = norm(sub(pose.P[f]!, A));
          const rad = sub(sub(p, A), mul(axis, dot(sub(p, A), axis))); const rl = len(rad); if (rl < 0.02 * T.hipH) continue;
          const tang = norm(cross(axis, rad)); const g = dot(tang, out); if (Math.abs(g) < 0.2) continue;
          const ang = clamp((e * 0.55) / (rl * Math.abs(g)), 0, 0.6) * Math.sign(g) * (180 / Math.PI);
          const Q = quatFromAxisAngle(axis, ang);
          want[th] = quatNormalize(quatMul(Q, pose.W[th]!)); want[sh] = quatNormalize(quatMul(Q, pose.W[sh]!)); want[f] = pose.W[f]!;
          moved = true;
        }
        if (!moved) break;
        wants[t] = want; poses[t] = fk(T, want, roots[t]!, limits, slack[t]);
      }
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

// ---------------------------------------------------------------- checks
export interface RetargetCheck {
  /** Worst excess over a joint limit, in degrees (0 = every joint in range). */
  limit: { over: number; bone?: string; frame?: number };
  /** Worst sideways slide of a planted foot away from where the recording keeps it (skeleton units). */
  footSlide: { max: number; side?: "L" | "R"; frame?: number };
  /** Worst distance of a hand or foot from its contact goal (skeleton units). */
  contact: { max: number; bone?: string; frame?: number };
  /** Per frame: how deep any arm point sits inside the torso, or the shins inside each other (skeleton units). */
  inside: number[];
  /** Per frame: which part `inside` measures ("left arm", "legs"). */
  insidePart: string[];
}

/**
 * Measures a retargeted clip on its target: joint limits, planted-foot slide, contact error and
 * limbs inside the body. `torsoRadius` and `limbRadius` default to 0.1 and 0.04 of hip height.
 * With `baseline` (the same clip retargeted with limits, contacts and clearance off), joint limits
 * count only how far a joint goes past where the recording itself took it.
 */
export function checkRetarget(target: { bones: readonly RigBone[]; overrides?: Partial<Record<RetargetRole, string | null>> }, clip: RetargetClip, opts: { torsoRadius?: number; limbRadius?: number; baseline?: RetargetClip } = {}): RetargetCheck {
  const T = prepare(target.bones, target.overrides);
  if ("missing" in T) throw new Error(missingMessage("target", T.missing));
  const out: RetargetCheck = { limit: { over: 0 }, footSlide: { max: 0 }, contact: { max: 0 }, inside: [], insidePart: [] };
  const driven = new Set(clip.driven.map((n) => T.idx.get(n)).filter((i): i is number => i !== undefined));
  clip.rot.forEach((L, t) => {
    for (const i of driven) {
      const p = T.parent[i]!; const dl = T.dirL[i]; if (p < 0 || !dl) continue;
      const base = opts.baseline?.rot[t]?.[i];
      const own = base ? checkJointLimit(T.limitName[i]!, base, T.rot[i]!, dl, T.restW[p]!, T.body, 0, T.dirL[p] ?? undefined).over : 0;
      const over = checkJointLimit(T.limitName[i]!, L[i]!, T.rot[i]!, dl, T.restW[p]!, T.body, 0, T.dirL[p] ?? undefined).over - own;
      if (over > out.limit.over) out.limit = { over, bone: T.names[i]!, frame: t };
    }
  });
  const up = clip.up; const flat = (v: Vec3) => sub(v, mul(up, dot(v, up)));
  for (const c of clip.contacts) {
    if (c.kind !== "foot" || !c.side) continue;
    const f = T.role[`foot${c.side}`]!; const name = T.names[f]!;
    for (let t = c.start; t <= c.end; t++) { const g = clip.goals[t]!.find(([n]) => n === name)?.[1]; if (!g) continue; const d = len(sub(flat(clip.joints[t]![f]!), flat(g))); if (d > out.footSlide.max) out.footSlide = { max: d, side: c.side, frame: t }; }
  }
  clip.goals.forEach((gs, t) => { for (const [name, g] of gs) { const i = T.idx.get(name); if (i === undefined) continue; const d = len(sub(clip.joints[t]![i]!, g)); if (d > out.contact.max) out.contact = { max: d, bone: name, frame: t }; } });
  const rT = opts.torsoRadius ?? 0.1 * T.hipH, rL = opts.limbRadius ?? 0.04 * T.hipH;
  const segDist = (p: Vec3, a: Vec3, b: Vec3) => { const ab = sub(b, a); const k = clamp(dot(sub(p, a), ab) / Math.max(1e-12, dot(ab, ab)), 0, 1); return len(sub(p, add(a, mul(ab, k)))); };
  const segSeg = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => { let m = Infinity; for (let k = 0; k <= 8; k++) { const p = lerp3(a, b, k / 8); m = Math.min(m, segDist(p, c, d)); } return m; };
  const R = T.role;
  for (const J of clip.joints) {
    let deep = 0; let part = "";
    const hipsP = J[T.hips]!, chest = J[T.chestTop]!;
    for (const side of ["L", "R"] as const) {
      const ua = J[R[`upperArm${side}`]!]!, fa = J[R[`foreArm${side}`]!]!, h = J[R[`hand${side}`]!]!;
      for (const p of [lerp3(ua, fa, 0.75), fa, lerp3(fa, h, 0.5), h]) { const d = rT + rL - segDist(p, hipsP, chest); if (d > deep) { deep = d; part = side === "L" ? "left arm" : "right arm"; } }
    }
    const kL = J[R.shinL!]!, aL = J[R.footL!]!, kR = J[R.shinR!]!, aR = J[R.footR!]!;
    const legs = 2 * rL - segSeg(kL, aL, kR, aR); if (legs > deep) { deep = legs; part = "legs"; }
    out.inside.push(Math.max(0, deep)); out.insidePart.push(part);
  }
  return out;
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

/** Knee/elbow swivels tried when a joint limit keeps a hand or foot off its goal: near first, then all round. */
const SWIVELS = (() => { const out: number[] = []; for (let a = 10; a <= 180; a += 10) out.push(a, -a); return out; })();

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
