/**
 * Natural joint limits for humanoid skeletons, so posing can't produce a pose a body couldn't make:
 * knees and elbows bend one way, hips and shoulders swing within their real ranges, spines and
 * necks share a bend, fingers curl toward the palm.
 *
 * Each limited bone's rotation away from its rest pose is split into *swing* (where the bone
 * points) and *twist* (roll around itself). Swing is limited by an elliptical cone whose reach
 * differs per direction (forward, back, out, in, measured in the body's own frame, which turns
 * with the parent bone), twist by a symmetric range. Bones we don't recognise (tails, wings,
 * props, mechanical rigs) stay free.
 */
import * as THREE from "three";

const canon = (n: string) => n.replace(/^(mixamorig\d*[:_]?|armature[|:_]|def[-_]|b[-_]|bip0?1[ _]?|cc_base_|rig[:_])/i, "").replace(/^j_bip_([lcr])_/i, (_m, s: string) => (s.toLowerCase() === "l" ? "Left" : s.toLowerCase() === "r" ? "Right" : ""));

type Axis = "fwd" | "up" | "out";
/** Degrees: swing toward +a1, −a1, +a2, −a2 (body axes, "out" = away from the midline), and ±twist. */
interface Limit { a1: Axis; a2: Axis; lim: [number, number, number, number]; twist: number }

const L = (a1: Axis, a2: Axis, p1: number, m1: number, p2: number, m2: number, twist: number): Limit => ({ a1, a2, lim: [p1, m1, p2, m2], twist });

/** Ranges (from rest; T-pose or A-pose rigs), loosely after standard clinical ranges of motion. */
const TABLE: [RegExp, Limit][] = [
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

export function limitFor(name: string): Limit | null {
  const c = canon(name);
  if (/(end|nub|tip|top)$/i.test(c)) return null;
  for (const [re, l] of TABLE) if (re.test(c)) return l;
  return null;
}
const sideOf = (name: string): 1 | -1 | 0 => { const c = canon(name); return /^left|_l$|\bl_|left/i.test(c) ? 1 : /^right|_r$|\br_|right/i.test(c) ? -1 : 0; };

const isBone = (o: THREE.Object3D | null | undefined): o is THREE.Bone => !!o && (o as THREE.Bone).isBone;
const D2R = Math.PI / 180;

export class JointLimits {
  private readonly restLocal = new Map<THREE.Bone, THREE.Quaternion>();
  private readonly restWorld = new Map<THREE.Bone, THREE.Quaternion>();
  private readonly childDir = new Map<THREE.Bone, THREE.Vector3>();
  /** Body axes in world space at rest (character's left, up, forward). */
  private readonly body: { left: THREE.Vector3; up: THREE.Vector3; fwd: THREE.Vector3 };
  enabled = true;

  /** `rest` = each bone's local rotation in its rest (unposed) state. */
  constructor(hips: THREE.Bone, rest: Map<THREE.Bone, THREE.Quaternion>) {
    const parentWorld = hips.parent ? hips.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
    const posW = new Map<THREE.Bone, THREE.Vector3>();
    const walk = (b: THREE.Bone, pw: THREE.Quaternion, pp: THREE.Vector3) => {
      const ql = rest.get(b) ?? b.quaternion.clone(); this.restLocal.set(b, ql.clone());
      const w = pw.clone().multiply(ql); this.restWorld.set(b, w);
      const p = pp.clone().add(b.position.clone().applyQuaternion(pw)); posW.set(b, p);
      const kids = b.children.filter(isBone);
      const longest = kids.sort((x, y) => y.position.length() - x.position.length())[0];
      if (longest && longest.position.lengthSq() > 0) this.childDir.set(b, longest.position.clone().normalize());
      for (const k of kids) walk(k, w, p);
    };
    walk(hips, parentWorld, hips.parent ? hips.parent.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3());
    const find = (re: RegExp) => [...posW.keys()].find((b) => re.test(canon(b.name)));
    const lu = find(/^(left_?upleg|thigh_l|leftupperleg)$/i), ru = find(/^(right_?upleg|thigh_r|rightupperleg)$/i);
    const chest = find(/^(spine2|spine_03|upperchest|chest|neck)$/i) ?? find(/^spine/i);
    const left = lu && ru ? posW.get(lu)!.clone().sub(posW.get(ru)!).normalize() : new THREE.Vector3(1, 0, 0);
    let up = chest ? posW.get(chest)!.clone().sub(posW.get(hips)!).normalize() : new THREE.Vector3(0, 1, 0);
    up = up.sub(left.clone().multiplyScalar(up.dot(left))).normalize();
    this.body = { left, up, fwd: new THREE.Vector3().crossVectors(left, up).normalize() };
  }

  /** Clamp `b`'s local rotation to its range; returns true if it had to change. */
  clamp(b: THREE.Bone): boolean { return this.check(b, true) > 1e-6; }
  /** Degrees by which `b` is outside its range (0 = fine), without changing it. */
  excess(b: THREE.Bone): number { return this.check(b, false); }

  /**
   * A straight hinge-like joint (knee, elbow, finger) gets bent a few degrees its natural way, so
   * a solver starting from it folds it the right way instead of the wrong one.
   */
  prebend(b: THREE.Bone, deg = 6): void {
    if (!this.enabled) return;
    const lim = limitFor(b.name); const q0 = this.restLocal.get(b); const dirL = this.childDir.get(b);
    if (!lim || !q0 || !dirL || !b.parent) return;
    const sorted = [...lim.lim].sort((x, y) => y - x);
    if (sorted[0]! < 60 || sorted[1]! > sorted[0]! * 0.5) return; // only clearly one-way joints
    const D = b.quaternion.clone().multiply(q0.clone().invert());
    const dir0 = dirL.clone().applyQuaternion(q0).normalize();
    if (dir0.angleTo(dir0.clone().applyQuaternion(D)) > 5 * D2R) return; // already bent
    const { A1, A2 } = this.axes(b, lim, dir0);
    const k = lim.lim.indexOf(sorted[0]!); const want = (k === 0 ? A1 : k === 1 ? A1.clone().negate() : k === 2 ? A2 : A2.clone().negate());
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3().crossVectors(dir0, want).normalize(), deg * D2R);
    b.quaternion.copy(q.multiply(D).multiply(q0)); b.updateMatrixWorld(true);
  }

  private axes(b: THREE.Bone, lim: Limit, dir0: THREE.Vector3): { A1: THREE.Vector3; A2: THREE.Vector3 } {
    const pRest = isBone(b.parent) ? this.restWorld.get(b.parent) : undefined;
    const toParent = (pRest ? pRest.clone() : b.parent!.getWorldQuaternion(new THREE.Quaternion())).invert();
    const side = sideOf(b.name) || 1;
    const axis = (a: Axis) => (a === "fwd" ? this.body.fwd : a === "up" ? this.body.up : this.body.left.clone().multiplyScalar(side)).clone().applyQuaternion(toParent);
    const perp = (v: THREE.Vector3) => v.sub(dir0.clone().multiplyScalar(v.dot(dir0))).normalize();
    const A1 = perp(axis(lim.a1)); const a2 = axis(lim.a2); const A2 = perp(a2.sub(A1.clone().multiplyScalar(a2.dot(A1))));
    return { A1, A2 };
  }

  private check(b: THREE.Bone, apply: boolean): number {
    if (!this.enabled) return 0;
    const lim = limitFor(b.name); const q0 = this.restLocal.get(b); const dirL = this.childDir.get(b);
    if (!lim || !q0 || !dirL || !b.parent) return 0;
    // Work in the parent's space: q = D · q0, where D is the turn away from rest.
    const D = b.quaternion.clone().multiply(q0.clone().invert());
    const dir0 = dirL.clone().applyQuaternion(q0).normalize(); // rest bone direction, parent space
    // Swing–twist split of D about the rest direction.
    const r = new THREE.Vector3(D.x, D.y, D.z); const proj = dir0.clone().multiplyScalar(r.dot(dir0));
    let twist = new THREE.Quaternion(proj.x, proj.y, proj.z, D.w); if (twist.lengthSq() < 1e-12) twist = new THREE.Quaternion(); else twist.normalize();
    const swing = D.clone().multiply(twist.clone().invert());
    // Body axes in parent space: rest axes turned with whatever the parent has turned since rest.
    const { A1, A2 } = this.axes(b, lim, dir0);
    // Swing as a direction change.
    const d1 = dir0.clone().applyQuaternion(swing); const ang = dir0.angleTo(d1);
    let over = 0; let newSwing = swing;
    if (ang > 1e-6) {
      const s = d1.clone().sub(dir0.clone().multiplyScalar(d1.dot(dir0))).normalize();
      const a = s.dot(A1), c = s.dot(A2);
      const la = (a >= 0 ? lim.lim[0] : lim.lim[1]) * D2R || 0.5 * D2R, lc = (c >= 0 ? lim.lim[2] : lim.lim[3]) * D2R || 0.5 * D2R;
      const max = 1 / Math.sqrt((a / la) ** 2 + (c / lc) ** 2);
      if (ang > max) { newSwing = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3().crossVectors(dir0, s).normalize(), max); over = Math.max(over, (ang - max) / D2R); }
    }
    // Twist range.
    let tAng = 2 * Math.acos(Math.min(1, Math.abs(twist.w))); const tSign = Math.sign(new THREE.Vector3(twist.x, twist.y, twist.z).dot(dir0)) * Math.sign(twist.w || 1);
    let newTwist = twist;
    if (tAng > Math.PI) tAng = 2 * Math.PI - tAng;
    if (tAng > lim.twist * D2R) { newTwist = new THREE.Quaternion().setFromAxisAngle(dir0, tSign * lim.twist * D2R); over = Math.max(over, tAng / D2R - lim.twist); }
    if (over <= 0 || !apply) return over;
    b.quaternion.copy(newSwing.multiply(newTwist).multiply(q0)); b.updateMatrixWorld(true);
    return over;
  }
}
