/**
 * Natural joint limits for humanoid skeletons, shared by posing (engine), retargeting (contract)
 * and the retarget proof run, so they all agree on what a body can do: knees and elbows bend one
 * way, hips and shoulders swing within their real ranges, spines and necks share a bend, fingers
 * curl toward the palm.
 *
 * Each limited bone's rotation away from its rest pose is split into *swing* (where the bone
 * points) and *twist* (roll around itself). Swing is limited by an elliptical cone whose reach
 * differs per direction (forward, back, out, in, measured in the body's own frame, which turns
 * with the parent bone), twist by a symmetric range. Bones we don't recognise (tails, wings,
 * props, mechanical rigs) stay free.
 */
import type { Vec3 } from "./project";
import { type Quat, quatConj, quatFromAxisAngle, quatMul, quatNormalize, rotateVec } from "./assembly";

/** Bone name without rig prefixes; VRM "J_Bip_L_UpperArm" reads as "LeftUpperArm". */
export const limitCanon = (n: string): string =>
  n.replace(/^(mixamorig\d*[:_]?|armature[|:_]|def[-_]|b[-_]|bip0?1[ _]?|cc_base_|rig[:_])/i, "")
    .replace(/^j_bip_([lcr])_/i, (_m, s: string) => (s.toLowerCase() === "l" ? "Left" : s.toLowerCase() === "r" ? "Right" : ""));

export type LimitAxis = "fwd" | "up" | "out";
/** Degrees: swing toward +a1, −a1, +a2, −a2 (body axes, "out" = away from the midline), and ±twist. */
export interface JointLimit { a1: LimitAxis; a2: LimitAxis; lim: [number, number, number, number]; twist: number }

const L = (a1: LimitAxis, a2: LimitAxis, p1: number, m1: number, p2: number, m2: number, twist: number): JointLimit => ({ a1, a2, lim: [p1, m1, p2, m2], twist });

/** Ranges (from rest; T-pose or A-pose rigs), loosely after standard clinical ranges of motion. */
export const JOINT_LIMIT_TABLE: readonly [RegExp, JointLimit][] = [
  [/^(left|right)?_?(upleg|thigh|upperleg)(_[lr])?$/i, L("fwd", "out", 125, 30, 50, 30, 45)],
  [/^(left|right)?_?(leg|calf|lowerleg|shin|knee)(_[lr])?$/i, L("fwd", "out", 2, 150, 4, 4, 10)],
  [/^(left|right)?_?(foot|ankle)(_[lr])?$/i, L("up", "out", 25, 50, 20, 30, 10)],
  [/^(left|right)?_?(toebase|toe|ball)(_[lr])?$/i, L("up", "out", 60, 30, 5, 5, 3)],
  [/^(left|right)?_?(shoulder|clavicle)(_[lr])?$/i, L("up", "fwd", 30, 10, 25, 15, 10)],
  [/^(left|right)?_?(arm|upperarm)(_[lr])?$/i, L("up", "fwd", 80, 95, 130, 50, 80)],
  [/^(left|right)?_?(forearm|lowerarm|elbow)(_[lr])?$/i, L("fwd", "up", 150, 3, 12, 12, 85)],
  [/^(left|right)?_?hand(_[lr])?$/i, L("up", "fwd", 70, 80, 25, 35, 10)],
  [/^(left|right)?_?hand_?thumb\d?|thumb_\d+(_[lr])?$/i, L("up", "fwd", 60, 60, 60, 60, 30)],
  [/^(left|right)?_?hand_?(index|middle|ring|pinky|little)1$|^(index|middle|ring|pinky)_01(_[lr])?$/i, L("up", "fwd", 10, 90, 20, 20, 5)],
  [/^(left|right)?_?hand_?(index|middle|ring|pinky|little)[23]$|^(index|middle|ring|pinky)_0[23](_[lr])?$/i, L("up", "fwd", 3, 110, 3, 3, 5)],
  [/^(spine\d?|spine_0\d|chest|upperchest)$/i, L("fwd", "out", 30, 20, 20, 20, 20)],
  [/^(neck|neck_0\d)$/i, L("fwd", "out", 45, 40, 35, 35, 45)],
  [/^head$/i, L("fwd", "out", 30, 30, 25, 25, 40)],
  [/^jaw$/i, L("up", "out", 2, 30, 8, 8, 5)],
];

export function limitFor(name: string): JointLimit | null {
  const c = limitCanon(name);
  if (/(end|nub|tip|top)$/i.test(c)) return null;
  for (const [re, l] of JOINT_LIMIT_TABLE) if (re.test(c)) return l;
  return null;
}
/** +1 for the character's left side, −1 for the right, 0 for the middle. */
export const limitSide = (name: string): 1 | -1 | 0 => { const c = limitCanon(name); return /^left|_l$|\bl_|left/i.test(c) ? 1 : /^right|_r$|\br_|right/i.test(c) ? -1 : 0; };

const D2R = Math.PI / 180;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; };
const angleTo = (a: Vec3, b: Vec3) => { const d = dot(norm(a), norm(b)); return Math.acos(Math.max(-1, Math.min(1, d))); };

/** Body axes at rest (skeleton space): the character's left, up and forward. */
export interface BodyAxes { left: Vec3; up: Vec3; fwd: Vec3 }

/**
 * Check (and optionally clamp) one bone's local rotation `q` against its limit.
 * `q0` is its rest local rotation, `dirL` its rest direction toward its longest child (in its own
 * space), `parentRestWorld` the parent's rest world rotation. Returns the excess in degrees
 * (0 = within range) and the clamped rotation.
 */
export function checkJointLimit(name: string, q: Quat, q0: Quat, dirL: Vec3, parentRestWorld: Quat, body: BodyAxes): { over: number; q: Quat } {
  const lim = limitFor(name);
  if (!lim) return { over: 0, q };
  // Work in the parent's space: q = D · q0, where D is the turn away from rest.
  const D = quatMul(q, quatConj(q0));
  const dir0 = norm(rotateVec(q0, dirL));
  // Swing–twist split of D about the rest direction.
  const r: Vec3 = [D[0], D[1], D[2]]; const proj = scale(dir0, dot(r, dir0));
  let twist: Quat = [proj[0], proj[1], proj[2], D[3]];
  twist = Math.hypot(...twist) < 1e-6 ? [0, 0, 0, 1] : quatNormalize(twist);
  const swing = quatMul(D, quatConj(twist));
  // Body axes in parent space.
  const toParent = quatConj(parentRestWorld);
  const side = limitSide(name) || 1;
  const axis = (a: LimitAxis): Vec3 => rotateVec(toParent, a === "fwd" ? body.fwd : a === "up" ? body.up : scale(body.left, side));
  const perp = (v: Vec3) => norm(sub(v, scale(dir0, dot(v, dir0))));
  const A1 = perp(axis(lim.a1)); const a2 = axis(lim.a2); const A2 = perp(sub(a2, scale(A1, dot(a2, A1))));
  const d1 = rotateVec(swing, dir0); const ang = angleTo(dir0, d1);
  let over = 0; let newSwing = swing;
  if (ang > 1e-6) {
    const s = norm(sub(d1, scale(dir0, dot(d1, dir0))));
    const a = dot(s, A1), c = dot(s, A2);
    const la = (a >= 0 ? lim.lim[0] : lim.lim[1]) * D2R || 0.5 * D2R, lc = (c >= 0 ? lim.lim[2] : lim.lim[3]) * D2R || 0.5 * D2R;
    const max = 1 / Math.sqrt((a / la) ** 2 + (c / lc) ** 2);
    if (ang > max) { newSwing = quatFromAxisAngle(cross(dir0, s), max / D2R); over = Math.max(over, (ang - max) / D2R); }
  }
  let tAng = 2 * Math.acos(Math.min(1, Math.abs(twist[3])));
  const tSign = Math.sign(dot([twist[0], twist[1], twist[2]], dir0)) * Math.sign(twist[3] || 1);
  let newTwist = twist;
  if (tAng > Math.PI) tAng = 2 * Math.PI - tAng;
  if (tAng > lim.twist * D2R) { newTwist = quatFromAxisAngle(dir0, tSign * lim.twist); over = Math.max(over, tAng / D2R - lim.twist); }
  if (over <= 0) return { over: 0, q };
  return { over, q: quatNormalize(quatMul(quatMul(newSwing, newTwist), q0)) };
}

/** Body axes from rest joint positions (skeleton space), found the same way as the engine's posing does. */
export function bodyAxesFrom(names: string[], pos: (name: string) => Vec3, hips: string): BodyAxes {
  const find = (re: RegExp) => names.find((n) => re.test(limitCanon(n)));
  const lu = find(/^(left_?upleg|thigh_l|leftupperleg)$/i), ru = find(/^(right_?upleg|thigh_r|rightupperleg)$/i);
  const chest = find(/^(spine2|spine_03|upperchest|chest|neck)$/i) ?? find(/^spine/i);
  const left: Vec3 = lu && ru ? norm(sub(pos(lu), pos(ru))) : [1, 0, 0];
  let up: Vec3 = chest ? norm(sub(pos(chest), pos(hips))) : [0, 1, 0];
  up = norm(sub(up, scale(left, dot(up, left))));
  return { left, up, fwd: norm(cross(left, up)) };
}
