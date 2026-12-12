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
    .replace(/^j_bip_([lcr])_/i, (_m, s: string) => (s.toLowerCase() === "l" ? "Left" : s.toLowerCase() === "r" ? "Right" : ""))
    // Game rigs: "L_UpperArm_Jnt_44", "R_LowerArmIK_Jnt_66" read as "LeftUpperArm", "RightLowerArm".
    .replace(/[_.]?jnt[_.]?\d*$/i, "")
    .replace(/^([lr])[_.](?=[a-z])/i, (_m, s: string) => (s.toLowerCase() === "l" ? "Left" : "Right"))
    .replace(/(arm|leg)ik$/i, "$1");

export type LimitAxis = "fwd" | "up" | "out";
/** Degrees: swing toward +a1, −a1, +a2, −a2 (body axes, "out" = away from the midline), and ±twist. */
export interface JointLimit {
  a1: LimitAxis; a2: LimitAxis; lim: [number, number, number, number]; twist: number;
  /** A hinge (knee, elbow) can always straighten in line with its parent, even when its rest pose is bent. */
  hinge?: boolean;
}

const L = (a1: LimitAxis, a2: LimitAxis, p1: number, m1: number, p2: number, m2: number, twist: number): JointLimit => ({ a1, a2, lim: [p1, m1, p2, m2], twist });

/** Ranges (from rest; T-pose or A-pose rigs), loosely after standard clinical ranges of motion. */
export const JOINT_LIMIT_TABLE: readonly [RegExp, JointLimit][] = [
  [/^(left|right)?_?(upleg|thigh|upperleg)(_[lr])?$/i, L("fwd", "out", 125, 30, 50, 30, 45)],
  // Knee: a hinge, but the shin turns about 30° on the thigh once the knee is bent.
  [/^(left|right)?_?(leg|calf|lowerleg|shin|knee)(_[lr])?$/i, { ...L("fwd", "out", 2, 150, 6, 6, 30), hinge: true }],
  [/^(left|right)?_?(foot|ankle)(_[lr])?$/i, L("up", "out", 25, 50, 20, 30, 10)],
  [/^(left|right)?_?(toebase|toes?|ball)(_[lr])?$/i, L("up", "out", 60, 30, 5, 5, 3)],
  [/^(left|right)?_?(shoulder|clavicle)(_[lr])?$/i, L("up", "fwd", 30, 10, 25, 15, 10)],
  [/^(left|right)?_?(arm|upperarm)(_[lr])?$/i, L("up", "fwd", 80, 95, 130, 50, 80)],
  // Elbow: many people straighten a few degrees past flat.
  [/^(left|right)?_?(forearm|lowerarm|elbow)(_[lr])?$/i, { ...L("fwd", "up", 150, 8, 12, 12, 85), hinge: true }],
  [/^(left|right)?_?hand(_[lr])?$/i, L("up", "fwd", 70, 80, 25, 35, 10)],
  [/^(left|right)?_?(hand_?)?thumb_?\d*$|^thumb_\d+(_[lr])?$/i, L("up", "fwd", 60, 60, 60, 60, 30)],
  [/^(left|right)?_?(hand_?)?(index|middle|ring|pinky|little)_?0?1$|^(index|middle|ring|pinky)_01(_[lr])?$/i, L("up", "fwd", 10, 90, 20, 20, 5)],
  [/^(left|right)?_?(hand_?)?(index|middle|ring|pinky|little)_?0?[23]$|^(index|middle|ring|pinky)_0[23](_[lr])?$/i, L("up", "fwd", 3, 110, 3, 3, 5)],
  [/^((upper|lower|mid)?spine\d?|spine_0\d|chest|upperchest)$/i, L("fwd", "out", 30, 20, 20, 20, 20)],
  [/^(neck|neck_0\d)$/i, L("fwd", "out", 45, 40, 35, 35, 45)],
  [/^head$/i, L("fwd", "out", 30, 30, 25, 25, 40)],
  [/^jaw$/i, L("up", "out", 2, 30, 8, 8, 5)],
];

/** The name the limit table knows each retarget role by, for rigs whose own names it can't read. */
export const ROLE_LIMIT_NAME: Readonly<Record<string, string>> = (() => {
  const out: Record<string, string> = { spine: "Spine", chest: "Spine2", neck: "Neck", head: "Head", jaw: "Jaw" };
  for (const [s, w] of [["L", "Left"], ["R", "Right"]] as const) {
    Object.assign(out, { [`shoulder${s}`]: `${w}Shoulder`, [`upperArm${s}`]: `${w}Arm`, [`foreArm${s}`]: `${w}ForeArm`, [`hand${s}`]: `${w}Hand`, [`thigh${s}`]: `${w}UpLeg`, [`shin${s}`]: `${w}Leg`, [`foot${s}`]: `${w}Foot`, [`toe${s}`]: `${w}ToeBase` });
    for (const f of ["thumb", "index", "middle", "ring", "pinky"]) for (const k of [1, 2, 3]) out[`${f}${k}${s}`] = `${w}Hand${f[0]!.toUpperCase()}${f.slice(1)}${k}`;
  }
  return out;
})();

export function limitFor(name: string): JointLimit | null {
  const c = limitCanon(name);
  if (/(end|nub|tip|top)$/i.test(c)) return null;
  for (const [re, l] of JOINT_LIMIT_TABLE) if (re.test(c)) return l;
  return null;
}
/** +1 for the character's left side, −1 for the right, 0 for the middle. */
export const limitSide = (name: string): 1 | -1 | 0 => { const c = limitCanon(name); return /^left|_l$|\bl_|left/i.test(c) ? 1 : /^right|_r$|\br_|right/i.test(c) ? -1 : 0; };

const D2R = Math.PI / 180;
/** Ranges under this many degrees (a knee bending backwards, a finger sideways) never take slack. */
const SLACK_MIN = 10;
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
 * (0 = within range) and the clamped rotation. `slack` (degrees) widens every range of 10° or
 * more, e.g. to allow a recorded performer's own reach past the table. `parentDir` (the parent bone's
 * direction in its own space) lets a hinge whose rest pose is bent straighten fully.
 */
export function checkJointLimit(name: string, q: Quat, q0: Quat, dirL: Vec3, parentRestWorld: Quat, body: BodyAxes, slack = 0, parentDir?: Vec3): { over: number; q: Quat } {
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
    let da = a >= 0 ? lim.lim[0] : lim.lim[1], dc = c >= 0 ? lim.lim[2] : lim.lim[3];
    if (lim.hinge && parentDir) {
      const beta = angleTo(dir0, parentDir) / D2R;
      if (beta > 0.05) { const st = perp(parentDir); const ea = beta * dot(st, A1), ec = beta * dot(st, A2); if (ea * a > 0) da += Math.abs(ea); if (ec * c > 0) dc += Math.abs(ec); }
    }
    const la = da * D2R || 0.5 * D2R, lc = dc * D2R || 0.5 * D2R;
    // Slack only widens ways the joint really moves (a knee never gets to bend backwards).
    const open = (da >= SLACK_MIN ? a * a : 0) + (dc >= SLACK_MIN ? c * c : 0);
    const max = 1 / Math.sqrt((a / la) ** 2 + (c / lc) ** 2) + slack * open * D2R;
    if (ang > max) { newSwing = quatFromAxisAngle(cross(dir0, s), Math.min(180, max / D2R)); over = Math.max(over, (ang - max) / D2R); }
  }
  let tAng = 2 * Math.acos(Math.min(1, Math.abs(twist[3])));
  const tSign = Math.sign(dot([twist[0], twist[1], twist[2]], dir0)) * Math.sign(twist[3] || 1);
  let newTwist = twist;
  if (tAng > Math.PI) tAng = 2 * Math.PI - tAng;
  const tLim = lim.twist + (lim.twist >= SLACK_MIN ? slack : 0);
  if (tAng > tLim * D2R) { newTwist = quatFromAxisAngle(dir0, tSign * tLim); over = Math.max(over, tAng / D2R - tLim); }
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
