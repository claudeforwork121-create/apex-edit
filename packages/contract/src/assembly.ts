/**
 * CAD assemblies (Onshape-style): instances of Part Studios placed by mates.
 *
 * Every instance has a rigid placement in assembly space (mm, Z up). Mates join two mate
 * connectors (coordinate frames on the parts) and leave the joint's own motion free:
 *   - fastened: no motion,
 *   - revolute: rotation about the connectors' shared Z axis (value = angle in degrees),
 *   - slider:   translation along the shared Z axis (value = offset in mm).
 * Solved, connector B's frame equals connector A's frame moved by the joint value and turned
 * 180° about its X axis when `flip` is set (flip makes the Z axes face each other, which is
 * what two touching faces want).
 *
 * The solver here is shared by the CAD workspace and the engine (a sent assembly moves its
 * parts at scene time), so both always agree on where a part is.
 */
import type { Animatable, Id, Vec3 } from "./project";
import type { CadUnits } from "./cad";
import { evaluate } from "./animation";
import type { Flicks } from "./time";

/** Unit quaternion [x, y, z, w]. */
export type Quat = [number, number, number, number];

/** A rigid placement: rotate by `q`, then move by `p` (mm). */
export interface RigidPose { p: Vec3; q: Quat }

/** A coordinate frame on a part (part space, mm): origin, unit Z (joint axis) and unit X. */
export interface MateConnector {
  origin: Vec3;
  z: Vec3;
  x: Vec3;
  /** How it was picked, for display ("Face", "Hole edge", "Cylinder"). */
  label?: string;
}

export interface AssemblyInstance {
  id: Id;
  /** The Part Studio (`Project.parts[].id`) this instance shows. */
  partId: Id;
  name: string;
  /** Placement used when no mate reaches this instance (and always for fixed ones). */
  pose: RigidPose;
  /** Fixed in place (Onshape "Fix"). With no fixed instance, the first instance is the ground. */
  fixed?: boolean;
  hidden?: boolean;
  /** Overrides the part's colour (#rrggbb). */
  color?: string;
}

export type MateType = "fastened" | "revolute" | "slider";

export interface MateSide { instance: Id; connector: MateConnector }

export interface AssemblyMate {
  id: Id;
  name: string;
  type: MateType;
  a: MateSide;
  b: MateSide;
  /** Turn connector B 180° about its X axis (Z axes oppose). */
  flip?: boolean;
  /** Revolute: degrees about Z. Slider: mm along Z. Keyframes animate it (scene time once sent to 3D). */
  value?: Animatable<number>;
  /** Clamp for the value (degrees or mm). */
  limits?: { min: number; max: number };
  suppressed?: boolean;
}

export interface AssemblyDoc {
  id: Id;
  name: string;
  units: CadUnits;
  instances: AssemblyInstance[];
  mates: AssemblyMate[];
  /** Length of the assembly's own animation preview, flicks (default 5 s). */
  duration?: Flicks;
  /**
   * Last "Send to 3D": the STEP file written and the snapshot 3D objects made from it carry
   * (see `ModelObject.assembly`): instance id → node name in the file, and the placement each
   * instance was written at.
   */
  sent?: { path: string; at: string; instances: AssemblyInstance[]; mates: AssemblyMate[]; nodes: Record<Id, string>; rest: Record<Id, RigidPose> };
}

export type MateStatus = "ok" | "redundant" | "conflict" | "invalid" | "suppressed" | "unused";

export interface AssemblySolution {
  /** Placement of every instance. */
  poses: Record<Id, RigidPose>;
  status: Record<Id, MateStatus>;
  /** Mate values used (evaluated at the time, clamped to the limits). */
  values: Record<Id, number>;
  /** Instances held by the ground (fixed, or mated to something fixed). */
  grounded: Id[];
  /** Instances in groups with nothing fixed: they keep their own placement and can be moved freely. */
  floating: Id[];
  /** Instance whose placement anchors each instance's group. */
  rootOf: Record<Id, Id>;
}

/* ---------------- rigid maths ---------------- */

export const IDENTITY_POSE: RigidPose = { p: [0, 0, 0], q: [0, 0, 0, 1] };

export function quatMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}
export const quatConj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
export function quatNormalize(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}
export function rotateVec(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}
export function quatFromAxisAngle(axis: Vec3, deg: number): Quat {
  const l = Math.hypot(axis[0], axis[1], axis[2]) || 1; const h = (deg * Math.PI) / 360; const s = Math.sin(h) / l;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h)];
}
/** Axis (unit) and angle (degrees, 0..180) of a rotation. */
export function quatToAxisAngle(q: Quat): { axis: Vec3; deg: number } {
  const n = quatNormalize(q[3] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q);
  const s = Math.hypot(n[0], n[1], n[2]);
  if (s < 1e-12) return { axis: [0, 0, 1], deg: 0 };
  return { axis: [n[0] / s, n[1] / s, n[2] / s], deg: (2 * Math.atan2(s, n[3]) * 180) / Math.PI };
}
/** Rotation whose columns are the given orthonormal axes. */
export function quatFromBasis(x: Vec3, y: Vec3, z: Vec3): Quat {
  const m00 = x[0], m10 = x[1], m20 = x[2], m01 = y[0], m11 = y[1], m21 = y[2], m02 = z[0], m12 = z[1], m22 = z[2];
  const tr = m00 + m11 + m22; let q: Quat;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4]; }
  else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]; }
  else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s]; }
  else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s]; }
  return quatNormalize(q);
}
/** Euler XYZ (degrees, three.js order: R = Rx·Ry·Rz) → quaternion, and back. */
export function quatFromEuler(e: Vec3): Quat {
  const r = (d: number) => (d * Math.PI) / 360;
  const [c1, c2, c3] = [Math.cos(r(e[0])), Math.cos(r(e[1])), Math.cos(r(e[2]))], [s1, s2, s3] = [Math.sin(r(e[0])), Math.sin(r(e[1])), Math.sin(r(e[2]))];
  return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3];
}
export function eulerFromQuat(q: Quat): Vec3 {
  const [x, y, z, w] = quatNormalize(q);
  const m11 = 1 - 2 * (y * y + z * z), m12 = 2 * (x * y - w * z), m13 = 2 * (x * z + w * y);
  const m22 = 1 - 2 * (x * x + z * z), m23 = 2 * (y * z - w * x), m32 = 2 * (y * z + w * x), m33 = 1 - 2 * (x * x + y * y);
  const D = 180 / Math.PI; const ry = Math.asin(Math.max(-1, Math.min(1, m13)));
  if (Math.abs(m13) < 0.9999999) return [Math.atan2(-m23, m33) * D, ry * D, Math.atan2(-m12, m11) * D];
  return [Math.atan2(m32, m22) * D, ry * D, 0];
}

export const composePose = (a: RigidPose, b: RigidPose): RigidPose => {
  const r = rotateVec(a.q, b.p);
  return { p: [a.p[0] + r[0], a.p[1] + r[1], a.p[2] + r[2]], q: quatNormalize(quatMul(a.q, b.q)) };
};
export const invertPose = (a: RigidPose): RigidPose => {
  const qi = quatConj(a.q); const r = rotateVec(qi, a.p);
  return { p: [-r[0], -r[1], -r[2]], q: qi };
};
export const transformPoint = (a: RigidPose, v: Vec3): Vec3 => { const r = rotateVec(a.q, v); return [r[0] + a.p[0], r[1] + a.p[1], r[2] + a.p[2]]; };

/** Distance (mm) and angle (degrees) between two placements. */
export function poseDistance(a: RigidPose, b: RigidPose): { mm: number; deg: number } {
  const d = quatMul(quatConj(a.q), b.q); const w = Math.min(1, Math.abs(d[3]));
  return { mm: Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]), deg: (2 * Math.acos(w) * 180) / Math.PI };
}

/** The connector as a placement in its part's space (orthonormalised). */
export function connectorPose(c: MateConnector): RigidPose {
  const nz = norm(c.z);
  let x = sub(c.x, scale(nz, dot(c.x, nz)));
  if (Math.hypot(...x) < 1e-9) x = anyPerp(nz);
  const nx = norm(x); const ny = crossV(nz, nx);
  return { p: [...c.origin] as Vec3, q: quatFromBasis(nx, ny, nz) };
}

/** Motion a mate allows, at a value: rotation about Z (revolute), move along Z (slider). */
export function jointPose(type: MateType, value: number): RigidPose {
  if (type === "revolute") return { p: [0, 0, 0], q: quatFromAxisAngle([0, 0, 1], value) };
  if (type === "slider") return { p: [0, 0, value], q: [0, 0, 0, 1] };
  return IDENTITY_POSE;
}
const FLIP: RigidPose = { p: [0, 0, 0], q: [1, 0, 0, 0] };

/** The value a mate uses at a time (keyframes evaluated, limits applied). */
export function mateValue(m: AssemblyMate, t: Flicks = 0, override?: Animatable<number>): number {
  if (m.type === "fastened") return 0;
  const src = override ?? m.value;
  let v = src ? evaluate(src, t) : 0;
  if (!Number.isFinite(v)) v = 0;
  if (m.limits) v = Math.max(Math.min(m.limits.min, m.limits.max), Math.min(Math.max(m.limits.min, m.limits.max), v));
  return v;
}

/** Placement of B that satisfies the mate given A's placement (and the reverse). */
export function placeOther(m: AssemblyMate, value: number, known: RigidPose, knownIsA: boolean): RigidPose {
  const ca = connectorPose(m.a.connector), cb = connectorPose(m.b.connector);
  // W_b · C_b = W_a · C_a · J · F
  const link = composePose(composePose(jointPose(m.type, value), m.flip ? FLIP : IDENTITY_POSE), invertPose(cb));
  if (knownIsA) return composePose(composePose(known, ca), link);
  return composePose(known, invertPose(composePose(ca, link)));
}

/** Tolerances for a mate that closes a loop: closer than this counts as satisfied. */
export const MATE_TOL = { mm: 1e-4, deg: 1e-4 };

/**
 * Place every instance at time `t`. Mates are walked from the ground outwards (in list order),
 * so the assembly forms a tree; a mate that closes a loop is checked and marked "redundant"
 * when it already holds, otherwise "conflict". Instances no mate reaches keep `pose`.
 * `overrides` replaces mate values (a sent assembly's per-object keyframes).
 */
export function solveAssembly(asm: Pick<AssemblyDoc, "instances" | "mates">, t: Flicks = 0, overrides?: Record<Id, Animatable<number>>): AssemblySolution {
  const inst = new Map(asm.instances.map((i) => [i.id, i]));
  const poses: Record<Id, RigidPose> = {}; const status: Record<Id, MateStatus> = {}; const values: Record<Id, number> = {};
  const rootOf: Record<Id, Id> = {};
  const live: AssemblyMate[] = [];
  for (const m of asm.mates) {
    if (m.suppressed) { status[m.id] = "suppressed"; continue; }
    if (!inst.has(m.a.instance) || !inst.has(m.b.instance) || m.a.instance === m.b.instance) { status[m.id] = "invalid"; continue; }
    values[m.id] = mateValue(m, t, overrides?.[m.id]);
    live.push(m);
  }
  const used = new Set<Id>();
  const grow = (root: Id) => {
    let progress = true;
    while (progress) {
      progress = false;
      for (const m of live) {
        if (used.has(m.id)) continue;
        const ha = m.a.instance in poses, hb = m.b.instance in poses;
        if (ha === hb) continue;
        const known = ha ? m.a.instance : m.b.instance, other = ha ? m.b.instance : m.a.instance;
        poses[other] = placeOther(m, values[m.id]!, poses[known]!, ha);
        rootOf[other] = root; used.add(m.id); status[m.id] = "ok"; progress = true;
      }
    }
  };
  const fixed = asm.instances.filter((i) => i.fixed);
  const ground = fixed.length ? fixed : asm.instances.slice(0, 1);
  for (const g of ground) { poses[g.id] = clonePose(g.pose); rootOf[g.id] = g.id; }
  for (const g of ground) grow(g.id);
  const grounded = Object.keys(poses);
  const floating: Id[] = [];
  for (const i of asm.instances) {
    if (i.id in poses) continue;
    poses[i.id] = clonePose(i.pose); rootOf[i.id] = i.id; grow(i.id);
  }
  for (const i of asm.instances) if (!grounded.includes(i.id)) floating.push(i.id);
  // Loop-closing mates (and mates between two fixed instances).
  for (const m of live) {
    if (used.has(m.id)) continue;
    const want = placeOther(m, values[m.id]!, poses[m.a.instance]!, true);
    const d = poseDistance(want, poses[m.b.instance]!);
    status[m.id] = d.mm <= MATE_TOL.mm * Math.max(1, Math.hypot(...want.p) * 1e-3) && d.deg <= MATE_TOL.deg ? "redundant" : "conflict";
  }
  return { poses, status, values, grounded, floating, rootOf };
}

/** Degrees of freedom left: 6 per floating group plus one per revolute or slider mate in the tree. */
export function assemblyDof(asm: Pick<AssemblyDoc, "instances" | "mates">, sol: AssemblySolution): number {
  const roots = new Set(sol.floating.map((id) => sol.rootOf[id]));
  const joints = asm.mates.filter((m) => sol.status[m.id] === "ok" && m.type !== "fastened").length;
  return roots.size * 6 + joints;
}

/* ---------------- small vector helpers ---------------- */
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const crossV = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function norm(a: Vec3): Vec3 { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1]; }
/** A unit vector perpendicular to `n` (stable choice). */
export function anyPerp(n: Vec3): Vec3 {
  const a: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return norm(sub(a, scale(n, dot(a, n))));
}
const clonePose = (p: RigidPose): RigidPose => ({ p: [...p.p] as Vec3, q: [...p.q] as Quat });
