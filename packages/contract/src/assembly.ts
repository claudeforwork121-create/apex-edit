/**
 * CAD assemblies (Onshape-style): instances of Part Studios placed by mates.
 *
 * Every instance has a rigid placement in assembly space (mm, Z up). Mates join two mate
 * connectors (coordinate frames on the parts) and leave the joint's own motion free:
 *   - fastened: no motion,
 *   - revolute: rotation about the connectors' shared Z axis (value = angle in degrees),
 *   - slider:   translation along the shared Z axis (value = offset in mm),
 *   - cylindrical: rotation about and translation along Z (value = angle, `dofs.tz` = offset),
 *   - planar:   translation in the connectors' XY plane and rotation about Z (value = X offset,
 *               `dofs.ty`, `dofs.rz`),
 *   - ball:     any rotation about the shared origin (value = turn about Z, `dofs.ry` tilt,
 *               `dofs.rx` roll, applied Z then Y then X).
 * Solved, connector B's frame equals connector A's frame moved by the joint value and turned
 * 180° about its X axis when `flip` is set (flip makes the Z axes face each other, which is
 * what two touching faces want).
 *
 * Mates are walked outwards from the ground as a tree. A mate that closes a loop (a four-bar
 * linkage, a slider-crank) is satisfied by moving the free values of the mates on the loop:
 * values with keyframes, or on mates marked `drive`, stay as set and the rest follow.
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

export type MateType = "fastened" | "revolute" | "slider" | "cylindrical" | "planar" | "ball";

/** One motion a mate allows, in the connector's frame: rotation about or translation along an axis. */
export type MateDof = "rz" | "tz" | "tx" | "ty" | "ry" | "rx";

/**
 * The motions each mate type allows. The first one is the mate's `value`; the others live in
 * `AssemblyMate.dofs`. Angles in degrees, lengths in mm.
 */
export const MATE_DOFS: Record<MateType, readonly MateDof[]> = {
  fastened: [], revolute: ["rz"], slider: ["tz"], cylindrical: ["rz", "tz"], planar: ["tx", "ty", "rz"], ball: ["rz", "ry", "rx"],
};
export const isAngleDof = (d: MateDof) => d[0] === "r";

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
  /** Values of the type's other motions (`MATE_DOFS[type]` after the first). Missing = 0. */
  dofs?: Partial<Record<MateDof, Animatable<number>>>;
  /** Clamps for those other motions. */
  dofLimits?: Partial<Record<MateDof, { min: number; max: number }>>;
  /**
   * In a closed loop, keep this mate's values and move the other mates to follow (Onshape's
   * driving mate). Values with keyframes always drive.
   */
  drive?: boolean;
}

/**
 * How a relation couples two motions (Onshape's mate relations):
 *   - gear:   a turn drives a turn (ratio = turns of B per turn of A, e.g. 20 teeth driving 40 = 0.5),
 *   - rack:   a turn drives a slide (ratio = mm per turn: π × the pinion's pitch diameter),
 *   - screw:  a cylindrical mate's turn drives its own slide (ratio = lead, mm per turn),
 *   - linear: a slide drives a slide (ratio = mm per mm).
 */
export type RelationType = "gear" | "rack" | "screw" | "linear";

/** Which kind of motion each side of a relation couples. */
export const RELATION_KINDS: Record<RelationType, readonly ["angle" | "length", "angle" | "length"]> = {
  gear: ["angle", "angle"], rack: ["angle", "length"], screw: ["angle", "length"], linear: ["length", "length"],
};

/** One side of a relation: a mate and one of its motions (default: its first motion of the right kind). */
export interface RelationSide { mate: Id; dof?: MateDof }

/**
 * Couples one mate motion to another: B = k · A + offset, with k from `ratio` (see `RelationType`)
 * and `reverse`. Whichever side is keyed or driving leads (A when both or neither are); the
 * other follows and stops being set by its own value.
 */
export interface MateRelation {
  id: Id;
  name: string;
  type: RelationType;
  a: RelationSide;
  /** For a screw, the same mate as `a` (its slide). */
  b: RelationSide;
  /** See `RelationType`; must not be 0. */
  ratio: number;
  /** Turn the other way (gears in mesh turn opposite ways; a screw becomes left-handed). */
  reverse?: boolean;
  /** B's value when A is 0 (degrees or mm): phases gear teeth, places a rack. */
  offset?: number;
  suppressed?: boolean;
}

export interface AssemblyDoc {
  id: Id;
  name: string;
  units: CadUnits;
  instances: AssemblyInstance[];
  mates: AssemblyMate[];
  /** Gear, rack, screw and linear relations between mates. */
  relations?: MateRelation[];
  /** Length of the assembly's own animation preview, flicks (default 5 s). */
  duration?: Flicks;
  /**
   * Last "Send to 3D": the STEP file written and the snapshot 3D objects made from it carry
   * (see `ModelObject.assembly`): instance id → node name in the file, and the placement each
   * instance was written at.
   */
  sent?: { path: string; at: string; instances: AssemblyInstance[]; mates: AssemblyMate[]; relations?: MateRelation[]; nodes: Record<Id, string>; rest: Record<Id, RigidPose> };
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
  /** Every motion's value per mate (solved values for loop mates, measured for loop-closing ones). */
  dofValues?: Record<Id, Partial<Record<MateDof, number>>>;
  /** Independent constraints the loop-closing mates add (subtracted from the degrees of freedom). */
  loopRank?: number;
  /** Degrees of freedom left (see `assemblyDof`). */
  dof?: number;
  /** Mates that close a loop (their values are measured from the others, not used to place parts). */
  closing?: Id[];
  /** Status of every relation ("ok", "suppressed", "invalid" when a mate or motion is missing, "conflict"). */
  relations?: Record<Id, MateStatus>;
  /** Motions set by a relation: mate id → motion → relation id. */
  followed?: Record<Id, Partial<Record<MateDof, Id>>>;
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

/**
 * Motion a mate allows, at a value: rotation about Z (revolute), move along Z (slider). `dofs`
 * gives the other motions of cylindrical, planar and ball mates (missing ones are 0).
 */
export function jointPose(type: MateType, value: number, dofs?: Partial<Record<MateDof, number>>): RigidPose {
  const d = (k: MateDof) => dofs?.[k] ?? 0;
  switch (type) {
    case "revolute": return { p: [0, 0, 0], q: quatFromAxisAngle([0, 0, 1], value) };
    case "slider": return { p: [0, 0, value], q: [0, 0, 0, 1] };
    case "cylindrical": return { p: [0, 0, d("tz")], q: quatFromAxisAngle([0, 0, 1], value) };
    case "planar": return { p: [value, d("ty"), 0], q: quatFromAxisAngle([0, 0, 1], d("rz")) };
    case "ball": return { p: [0, 0, 0], q: quatNormalize(quatMul(quatMul(quatFromAxisAngle([0, 0, 1], value), quatFromAxisAngle([0, 1, 0], d("ry"))), quatFromAxisAngle([1, 0, 0], d("rx")))) };
    default: return IDENTITY_POSE;
  }
}
/** Joint pose from a full set of motion values (`MATE_DOFS[type]` keys). */
function jointFrom(type: MateType, v: Partial<Record<MateDof, number>>): RigidPose {
  const first = MATE_DOFS[type][0];
  return jointPose(type, first ? v[first] ?? 0 : 0, v);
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

/** Every motion value a mate uses at a time (keyframes evaluated, limits applied). */
export function mateDofValues(m: AssemblyMate, t: Flicks = 0, override?: Animatable<number>): Partial<Record<MateDof, number>> {
  const dofs = MATE_DOFS[m.type] ?? []; const out: Partial<Record<MateDof, number>> = {};
  dofs.forEach((d, i) => {
    if (i === 0) { out[d] = mateValue(m, t, override); return; }
    const src = m.dofs?.[d]; let v = src ? evaluate(src, t) : 0;
    if (!Number.isFinite(v)) v = 0;
    out[d] = clampTo(v, m.dofLimits?.[d]);
  });
  return out;
}
const clampTo = (v: number, l?: { min: number; max: number }) => (l ? Math.max(Math.min(l.min, l.max), Math.min(Math.max(l.min, l.max), v)) : v);

/** Placement of B that satisfies the mate given A's placement (and the reverse). */
export function placeOther(m: AssemblyMate, value: number, known: RigidPose, knownIsA: boolean, dofs?: Partial<Record<MateDof, number>>): RigidPose {
  const ca = connectorPose(m.a.connector), cb = connectorPose(m.b.connector);
  // W_b · C_b = W_a · C_a · J · F
  const link = composePose(composePose(jointPose(m.type, value, dofs), m.flip ? FLIP : IDENTITY_POSE), invertPose(cb));
  if (knownIsA) return composePose(composePose(known, ca), link);
  return composePose(known, invertPose(composePose(ca, link)));
}

/** Tolerances for a mate that closes a loop: closer than this counts as satisfied. */
export const MATE_TOL = { mm: 1e-4, deg: 1e-4 };

/**
 * Place every instance at time `t`. Mates are walked from the ground outwards (in list order),
 * so the assembly forms a tree. A mate that closes a loop is then satisfied by moving the free
 * values of the mates on that loop (Levenberg–Marquardt; see `solveLoops`); it's "ok" when that
 * works, "redundant" when nothing on the loop can move and it already holds, otherwise
 * "conflict". Instances no mate reaches keep `pose`.
 * `overrides` replaces mate values (a sent assembly's per-object keyframes).
 */
export function solveAssembly(asm: Pick<AssemblyDoc, "instances" | "mates" | "relations">, t: Flicks = 0, overrides?: Record<Id, Animatable<number>>): AssemblySolution {
  return solveCore(asm, t, overrides).sol;
}

interface SolveCore { sol: AssemblySolution; tree: TreeStep[]; parent: Record<Id, { mate: AssemblyMate; from: Id }>; closing: AssemblyMate[]; edges: RelEdge[] }

function solveCore(asm: Pick<AssemblyDoc, "instances" | "mates" | "relations">, t: Flicks, overrides?: Record<Id, Animatable<number>>): SolveCore {
  const inst = new Map(asm.instances.map((i) => [i.id, i]));
  const poses: Record<Id, RigidPose> = {}; const status: Record<Id, MateStatus> = {}; const values: Record<Id, number> = {};
  const dofValues: Record<Id, Partial<Record<MateDof, number>>> = {};
  const rootOf: Record<Id, Id> = {};
  const live: AssemblyMate[] = [];
  for (const m of asm.mates) {
    if (m.suppressed) { status[m.id] = "suppressed"; continue; }
    if (!inst.has(m.a.instance) || !inst.has(m.b.instance) || m.a.instance === m.b.instance) { status[m.id] = "invalid"; continue; }
    dofValues[m.id] = mateDofValues(m, t, overrides?.[m.id]);
    values[m.id] = primaryOf(m, dofValues[m.id]!);
    live.push(m);
  }
  // Relations set the motions that follow (before anything is placed).
  const relStatus: Record<Id, MateStatus> = {};
  const edges = linkRelations(asm.relations, new Map(live.map((m) => [m.id, m])), overrides, relStatus);
  if (edges.length) {
    applyRelations(edges, dofValues, relStatus);
    for (const m of live) values[m.id] = primaryOf(m, dofValues[m.id]!);
  }
  // Driving mates join the tree first, so the mate that closes a loop is one that can follow;
  // then mates in relations (a relation can't act through a loop-closing mate).
  const drives = (m: AssemblyMate) => MATE_DOFS[m.type].some((d) => isDriven(m, d, overrides));
  const related = new Set(edges.flatMap((e) => [e.fm.id, e.lm.id]));
  live.sort((x, y) => Number(drives(y)) - Number(drives(x)) || Number(related.has(y.id)) - Number(related.has(x.id)));
  const used = new Set<Id>();
  const tree: TreeStep[] = [];
  const parent: Record<Id, { mate: AssemblyMate; from: Id }> = {};
  const grow = (root: Id) => {
    let progress = true;
    while (progress) {
      progress = false;
      for (const m of live) {
        if (used.has(m.id)) continue;
        const ha = m.a.instance in poses, hb = m.b.instance in poses;
        if (ha === hb) continue;
        const known = ha ? m.a.instance : m.b.instance, other = ha ? m.b.instance : m.a.instance;
        poses[other] = placeOther(m, values[m.id]!, poses[known]!, ha, dofValues[m.id]);
        tree.push({ m, known, other, knownIsA: ha }); parent[other] = { mate: m, from: known };
        rootOf[other] = root; used.add(m.id); status[m.id] = "ok"; progress = true;
        // With relations, start over after each placement so mates earlier in the order (the
        // related ones) join the tree whenever they can, rather than closing a loop.
        if (related.size) break;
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
  const closing = live.filter((m) => !used.has(m.id));
  // A loop-closing mate's values are measured, so a relation through one can't hold.
  const closingIds = new Set(closing.map((m) => m.id));
  const active = edges.filter((e) => {
    if (closingIds.has(e.fm.id) || closingIds.has(e.lm.id)) { relStatus[e.rel.id] = "conflict"; return false; }
    return true;
  });
  let loopRank = 0;
  if (closing.length) loopRank = solveLoops({ tree, parent, closing, poses, dofValues, values, status, t, overrides, edges: active });
  const roots = new Set(floating.map((id) => rootOf[id]));
  let dof = roots.size * 6 - loopRank;
  for (const s of tree) dof += MATE_DOFS[s.m.type]?.length ?? 0;
  dof -= active.filter((e) => relStatus[e.rel.id] === "ok").length;
  const followed: Record<Id, Partial<Record<MateDof, Id>>> = {};
  for (const e of active) (followed[e.fm.id] ??= {})[e.fd] = e.rel.id;
  const sol: AssemblySolution = { poses, status, values, grounded, floating, rootOf, dofValues, loopRank, dof: Math.max(0, dof), closing: closing.map((m) => m.id) };
  if (asm.relations?.length) { sol.relations = relStatus; sol.followed = followed; }
  return { sol, tree, parent, closing, edges: active };
}

/** Degrees of freedom left: 6 per floating group, plus each tree mate's motions, minus what loops take away. */
export function assemblyDof(asm: Pick<AssemblyDoc, "instances" | "mates" | "relations">, sol: AssemblySolution): number {
  if (sol.dof !== undefined) return sol.dof;
  const roots = new Set(sol.floating.map((id) => sol.rootOf[id]));
  const joints = asm.mates.filter((m) => sol.status[m.id] === "ok").reduce((n, m) => n + (MATE_DOFS[m.type]?.length ?? 0), 0);
  return roots.size * 6 + joints;
}

/* ---------------- relations ---------------- */

/** The motion a relation side couples on a mate of the given type (undefined when it has none of that kind). */
export function relationDof(r: Pick<MateRelation, "type" | "a" | "b">, side: "a" | "b", type: MateType): MateDof | undefined {
  const angle = RELATION_KINDS[r.type][side === "a" ? 0 : 1] === "angle";
  const dofs = MATE_DOFS[type] ?? []; const want = r[side].dof;
  if (want) return dofs.includes(want) && isAngleDof(want) === angle ? want : undefined;
  return dofs.find((d) => isAngleDof(d) === angle);
}
/** B = factor · A + offset, in degrees and mm. */
export function relationFactor(r: Pick<MateRelation, "type" | "ratio" | "reverse">): number {
  const [ka, kb] = RELATION_KINDS[r.type];
  return (r.reverse ? -1 : 1) * r.ratio * (ka === "angle" && kb === "length" ? 1 / 360 : 1);
}

/** A relation as it acts: the follower motion = k · leader motion + off. */
interface RelEdge { rel: MateRelation; fm: AssemblyMate; fd: MateDof; lm: AssemblyMate; ld: MateDof; k: number; off: number }
const motionKey = (m: AssemblyMate, d: MateDof) => `${m.id}\u0000${d}`;

/**
 * Turn relations into leader → follower links, leaders before followers. The keyed or driving
 * side leads (A when both or neither are). A motion follows at most one relation and a chain of
 * relations can't come back to where it started; a relation that would break either rule, or
 * whose two sides are both keyed or driving, is a conflict and does nothing.
 */
function linkRelations(rels: MateRelation[] | undefined, live: Map<Id, AssemblyMate>, overrides: Record<Id, Animatable<number>> | undefined, status: Record<Id, MateStatus>): RelEdge[] {
  if (!rels?.length) return [];
  const byFollower = new Map<string, RelEdge>();
  const rootKey = (key: string) => { let at = key; for (let g = 0; byFollower.has(at) && g < 1e4; g++) { const e = byFollower.get(at)!; at = motionKey(e.lm, e.ld); } return at; };
  for (const r of rels) {
    if (r.suppressed) { status[r.id] = "suppressed"; continue; }
    const ma = live.get(r.a.mate), mb = live.get(r.b.mate);
    const da = ma && relationDof(r, "a", ma.type), db = mb && relationDof(r, "b", mb.type);
    const k = relationFactor(r);
    if (!ma || !mb || !da || !db || !Number.isFinite(k) || Math.abs(k) < 1e-12 || (ma === mb && da === db)) { status[r.id] = "invalid"; continue; }
    const off = Number.isFinite(r.offset) ? r.offset! : 0;
    const drA = isDriven(ma, da, overrides), drB = isDriven(mb, db, overrides);
    if (drA && drB) { status[r.id] = "conflict"; continue; }
    const forward: RelEdge = { rel: r, fm: mb, fd: db, lm: ma, ld: da, k, off };
    const backward: RelEdge = { rel: r, fm: ma, fd: da, lm: mb, ld: db, k: 1 / k, off: -off / k };
    const tries = drB ? [backward] : drA ? [forward] : [forward, backward];
    const ok = tries.find((e) => { const f = motionKey(e.fm, e.fd); return !byFollower.has(f) && rootKey(motionKey(e.lm, e.ld)) !== f; });
    if (!ok) { status[r.id] = "conflict"; continue; }
    byFollower.set(motionKey(ok.fm, ok.fd), ok); status[r.id] = "ok";
  }
  // Leaders before followers: order by how many links lie above each follower.
  const depth = (e: RelEdge) => { let n = 0; let at = motionKey(e.lm, e.ld); for (; byFollower.has(at) && n < 1e4; n++) { const u = byFollower.get(at)!; at = motionKey(u.lm, u.ld); } return n; };
  return [...byFollower.values()].map((e) => ({ e, d: depth(e) })).sort((x, y) => x.d - y.d).map((x) => x.e);
}

const limitOf = (m: AssemblyMate, d: MateDof) => (MATE_DOFS[m.type][0] === d ? m.limits : m.dofLimits?.[d]);
const propagate = (edges: RelEdge[], vals: Record<Id, Partial<Record<MateDof, number>>>) => {
  for (const e of edges) vals[e.fm.id]![e.fd] = e.k * (vals[e.lm.id]![e.ld] ?? 0) + e.off;
};

/**
 * Set every follower from its leader. A follower's limits hold by holding back the motion at the
 * head of its chain (a rack at its end stop stops the pinion), so the relation stays exact; when
 * limits along a chain can't all hold, the follower is clamped and the relation is a conflict.
 */
function applyRelations(edges: RelEdge[], vals: Record<Id, Partial<Record<MateDof, number>>>, status: Record<Id, MateStatus>): void {
  const byFollower = new Map(edges.map((e) => [motionKey(e.fm, e.fd), e]));
  for (let pass = 0; pass < 6; pass++) {
    propagate(edges, vals);
    let moved = false;
    for (const e of edges) {
      const v = vals[e.fm.id]![e.fd]!; const c = clampTo(v, limitOf(e.fm, e.fd));
      if (Math.abs(c - v) <= 1e-9) continue;
      // Walk up to the head of the chain and hold it where this follower meets its limit.
      let want = (c - e.off) / e.k; let up = e;
      for (let g = 0; g < 1e4; g++) {
        const above = byFollower.get(motionKey(up.lm, up.ld)); if (!above) break;
        want = (want - above.off) / above.k; up = above;
      }
      const before = vals[up.lm.id]![up.ld] ?? 0; const held = clampTo(want, limitOf(up.lm, up.ld));
      if (Math.abs(held - before) > 1e-12) { vals[up.lm.id]![up.ld] = held; moved = true; }
    }
    if (!moved) break;
  }
  propagate(edges, vals);
  for (const e of edges) {
    const v = vals[e.fm.id]![e.fd]!; const c = clampTo(v, limitOf(e.fm, e.fd));
    if (Math.abs(c - v) > 1e-9 * Math.max(1, Math.abs(v))) { vals[e.fm.id]![e.fd] = c; status[e.rel.id] = "conflict"; }
  }
}

/* ---------------- closed loops ---------------- */

/** Single-driver continuation grids (see `solveLoops`), keyed by everything that shapes them. */
const loopCache = new Map<string, number[][]>();

interface TreeStep { m: AssemblyMate; known: Id; other: Id; knownIsA: boolean }
interface LoopParam { m: AssemblyMate; d: MateDof; limits?: { min: number; max: number }; driven: boolean; /** Rest value when not the mate's own (a relation follower). */ rest?: number }

const primaryOf = (m: AssemblyMate, v: Partial<Record<MateDof, number>>) => { const f = MATE_DOFS[m.type]?.[0]; return f ? v[f] ?? 0 : 0; };

/** Whether a motion keeps its set value when a loop is solved. */
function isDriven(m: AssemblyMate, d: MateDof, overrides?: Record<Id, Animatable<number>>): boolean {
  if (m.drive) return true;
  const primary = MATE_DOFS[m.type][0] === d;
  const src = primary ? overrides?.[m.id] ?? m.value : m.dofs?.[d];
  return !!src?.keyframes?.length;
}
/** The value a driven motion has with no animation (where continuation starts). */
function restValue(m: AssemblyMate, d: MateDof): number {
  const primary = MATE_DOFS[m.type][0] === d;
  const v = (primary ? m.value?.value : m.dofs?.[d]?.value) ?? 0;
  return clampTo(Number.isFinite(v) ? v : 0, primary ? m.limits : m.dofLimits?.[d]);
}

/** Connector frame of a side in assembly space (B's includes the flip, so solved B equals A · J). */
function sideFrame(m: AssemblyMate, poses: Record<Id, RigidPose>, b: boolean): RigidPose {
  if (!b) return composePose(poses[m.a.instance]!, connectorPose(m.a.connector));
  const w = composePose(poses[m.b.instance]!, connectorPose(m.b.connector));
  return m.flip ? composePose(w, FLIP) : w;
}
/** A's frame → B's frame, in A's frame: what the joint should account for. */
const relOf = (m: AssemblyMate, poses: Record<Id, RigidPose>) => composePose(invertPose(sideFrame(m, poses, false)), sideFrame(m, poses, true));

function rotVec(q: Quat): Vec3 {
  const n = quatNormalize(q[3] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q);
  const s = Math.hypot(n[0], n[1], n[2]); if (s < 1e-12) return [2 * n[0], 2 * n[1], 2 * n[2]];
  const k = (2 * Math.atan2(s, n[3])) / s; return [n[0] * k, n[1] * k, n[2] * k];
}

/** What's left of a closing mate after its own motions: zero when the mate holds. Rotations are scaled by `L` (mm). */
function mateResidual(type: MateType, rel: RigidPose, L: number, out: number[]): void {
  const p = rel.p;
  if (type === "fastened" || type === "slider") { const r = rotVec(rel.q); out.push(r[0] * L, r[1] * L, r[2] * L); }
  else if (type !== "ball") { const z = rotateVec(rel.q, [0, 0, 1]); out.push(z[0] * L, z[1] * L); }
  if (type === "fastened" || type === "revolute" || type === "ball") out.push(p[0], p[1], p[2]);
  else if (type === "slider" || type === "cylindrical") out.push(p[0], p[1]);
  else if (type === "planar") out.push(p[2]);
}

/** The joint values that best explain a relative placement (for a loop-closing mate's readout). */
export function measureJoint(type: MateType, rel: RigidPose): Partial<Record<MateDof, number>> {
  const D = 180 / Math.PI; const x = rotateVec(rel.q, [1, 0, 0]);
  const rz = Math.atan2(x[1], x[0]) * D;
  switch (type) {
    case "revolute": return { rz };
    case "slider": return { tz: rel.p[2] };
    case "cylindrical": return { rz, tz: rel.p[2] };
    case "planar": return { tx: rel.p[0], ty: rel.p[1], rz };
    case "ball": {
      // R = Rz(a) · Ry(b) · Rx(c): read from the rotated X and the rotated Z/Y axes.
      const y = rotateVec(rel.q, [0, 1, 0]), z = rotateVec(rel.q, [0, 0, 1]);
      const b = Math.asin(Math.max(-1, Math.min(1, -x[2])));
      return Math.abs(x[2]) < 0.9999999 ? { rz, ry: b * D, rx: Math.atan2(y[2], z[2]) * D } : { rz: Math.atan2(-y[0], y[1]) * D, ry: b * D, rx: 0 };
    }
    default: return {};
  }
}

interface LoopCtx {
  tree: TreeStep[]; parent: Record<Id, { mate: AssemblyMate; from: Id }>; closing: AssemblyMate[];
  poses: Record<Id, RigidPose>; dofValues: Record<Id, Partial<Record<MateDof, number>>>; values: Record<Id, number>;
  status: Record<Id, MateStatus>; t: Flicks; overrides?: Record<Id, Animatable<number>>;
  /** Active relations, leaders first. */
  edges?: RelEdge[];
}

/**
 * Satisfy loop-closing mates by moving the free motions of the tree mates on their loops.
 * Driven motions (keyed, or on `drive` mates) are walked from their rest value to the value at
 * `t` in small steps, re-solving each step from the last, so a linkage stays on the branch it
 * was built in (and every frame solves the same way, whatever order frames are asked in).
 * Returns the number of independent constraints the loops add.
 */
function solveLoops(c: LoopCtx): number {
  // Tree mates on each loop: the paths from both ends up to where they meet (or to their grounds).
  const onLoop = new Set<Id>();
  const pathUp = (id: Id) => { const out: Id[] = []; let at = id; for (let guard = 0; c.parent[at] && guard < 1e5; guard++) { out.push(c.parent[at]!.mate.id); at = c.parent[at]!.from; } return out; };
  for (const m of c.closing) {
    const pa = pathUp(m.a.instance), pb = pathUp(m.b.instance);
    const sb = new Set(pb), sa = new Set(pa);
    for (const x of pa) if (!sb.has(x)) onLoop.add(x);
    for (const x of pb) if (!sa.has(x)) onLoop.add(x);
  }
  const edges = c.edges ?? [];
  const byFollower = new Map(edges.map((e) => [motionKey(e.fm, e.fd), e]));
  const headOf = (m: AssemblyMate, d: MateDof): { m: AssemblyMate; d: MateDof } => {
    let at = { m, d };
    for (let g = 0; g < 1e4; g++) { const e = byFollower.get(motionKey(at.m, at.d)); if (!e) break; at = { m: e.lm, d: e.ld }; }
    return at;
  };
  const all: LoopParam[] = []; const followers: { m: AssemblyMate; d: MateDof; limits?: { min: number; max: number } }[] = [];
  for (const s of c.tree) {
    if (!onLoop.has(s.m.id)) continue;
    MATE_DOFS[s.m.type].forEach((d, i) => {
      const limits = i === 0 ? s.m.limits : s.m.dofLimits?.[d];
      if (byFollower.has(motionKey(s.m, d))) { followers.push({ m: s.m, d, ...(limits ? { limits } : {}) }); return; }
      all.push({ m: s.m, d, driven: isDriven(s.m, d, c.overrides), ...(limits ? { limits } : {}) });
    });
  }
  // A relation follower on the loop moves with its leader when the leader is on the loop too
  // (it's recomputed whenever parts are placed); otherwise its value is fixed, like a driver.
  const params = new Set(all.map((p) => motionKey(p.m, p.d)));
  const restOf = (m: AssemblyMate, d: MateDof): number => { const e = byFollower.get(motionKey(m, d)); return e ? e.k * restOf(e.lm, e.ld) + e.off : restValue(m, d); };
  for (const f of followers) {
    const h = headOf(f.m, f.d);
    if (!params.has(motionKey(h.m, h.d))) all.push({ ...f, driven: true, rest: restOf(f.m, f.d) });
  }
  const linked = edges.filter((e) => { const h = headOf(e.fm, e.fd); return params.has(motionKey(h.m, h.d)); });
  const leaders = new Set(linked.map((e) => { const h = headOf(e.fm, e.fd); return motionKey(h.m, h.d); }));
  const free = all.filter((p) => !p.driven), driven = all.filter((p) => p.driven);
  // Length scale: rotations become mm at this radius so both kinds of error weigh alike.
  let L = 10;
  for (const s of c.tree) for (const side of [s.m.a, s.m.b]) L = Math.max(L, Math.hypot(...side.connector.origin));
  for (const m of c.closing) for (const side of [m.a, m.b]) L = Math.max(L, Math.hypot(...side.connector.origin));

  const vals = c.dofValues; const poses = c.poses;
  const place = () => {
    if (linked.length) propagate(linked, vals);
    for (const s of c.tree) poses[s.other] = placeOther(s.m, primaryOf(s.m, vals[s.m.id]!), poses[s.known]!, s.knownIsA, vals[s.m.id]);
  };
  const residual = (): number[] => { place(); const r: number[] = []; for (const m of c.closing) mateResidual(m.type, relOf(m, poses), L, r); return r; };
  const get = (p: LoopParam) => vals[p.m.id]![p.d] ?? 0;
  const put = (p: LoopParam, v: number) => { vals[p.m.id]![p.d] = clampTo(v, p.limits); };
  const sq = (r: number[]) => r.reduce((s, x) => s + x * x, 0);
  const tol = 1e-10 * L;
  const jacobian = (ps: LoopParam[], r0: number[]): number[][] => {
    const J = r0.map(() => new Array<number>(ps.length).fill(0));
    ps.forEach((p, j) => {
      const v = get(p); const h = isAngleDof(p.d) ? 1e-5 : 1e-5 * L;
      vals[p.m.id]![p.d] = v + h; const rp = residual();
      vals[p.m.id]![p.d] = v - h; const rm = residual();
      vals[p.m.id]![p.d] = v;
      for (let i = 0; i < r0.length; i++) J[i]![j] = (rp[i]! - rm[i]!) / (2 * h);
    });
    residual();
    return J;
  };
  const lm = (stop = tol): number => {
    if (!free.length) return 0;
    let r = residual(); let cost = sq(r); let lambda = 1e-3;
    for (let it = 0; it < 100 && cost > stop * stop; it++) {
      const J = jacobian(free, r); const n = free.length;
      const A = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => J.reduce((s, row) => s + row[i]! * row[j]!, 0)));
      const g = Array.from({ length: n }, (_, i) => J.reduce((s, row, k) => s + row[i]! * r[k]!, 0));
      const x0 = free.map(get); let accepted = false;
      while (lambda < 1e12) {
        const M = A.map((row, i) => row.map((v, j) => (i === j ? v + lambda * (v + 1e-9) : v)));
        const step = solveLinear(M, g.map((v) => -v));
        if (!step) { lambda *= 10; continue; }
        free.forEach((p, i) => put(p, x0[i]! + step[i]!));
        const rn = residual(); const cn = sq(rn);
        if (cn < cost) { r = rn; const gain = cost - cn; cost = cn; lambda = Math.max(1e-9, lambda / 3); accepted = true; if (gain < 1e-30) it = 1e9; break; }
        free.forEach((p, i) => put(p, x0[i]!)); lambda *= 4;
      }
      if (!accepted) { residual(); break; }
    }
    return cost;
  };
  /**
   * LM, and if it stalls (a straight, folded-flat start is a singular pose), retry from a fixed
   * set of nudged starts; the first that closes wins, so results stay deterministic.
   */
  const robust = (stop = tol) => {
    if (!free.length) return;
    const start = free.map(get);
    if (lm(stop) <= stop * stop) return;
    let best = { cost: sq(residual()), x: free.map(get) };
    for (let k = 1; k <= 8; k++) {
      const mag = 30 * Math.ceil(k / 2) * (k % 2 ? 1 : -1);
      free.forEach((p, i) => put(p, start[i]! + (i % 2 ? -mag : mag) * (isAngleDof(p.d) ? 1 : L / 180)));
      const cost = lm(stop);
      if (cost < best.cost) best = { cost, x: free.map(get) };
      if (cost <= stop * stop) return;
    }
    free.forEach((p, i) => put(p, best.x[i]!)); residual();
  };

  // Continuation on driven motions that are away from their rest value.
  const target = driven.map(get), rest = driven.map((p) => p.rest ?? restValue(p.m, p.d));
  const moving = driven.map((_, i) => i).filter((i) => Math.abs(target[i]! - rest[i]!) > 1e-12);
  const stepOf = (p: LoopParam) => (isAngleDof(p.d) ? 10 : 0.1 * L);
  const predict = (from: number[], back: number[] | undefined, f = 1) => free.forEach((p, i) => put(p, from[i]! + (back ? (from[i]! - back[i]!) * f : 0)));
  if (free.length && moving.length === 1) {
    // One driver (the usual mechanism): solutions on a fixed grid of driver values are cached,
    // so playback costs one solve a frame and stays independent of frame order.
    const di = moving[0]!, dp = driven[di]!; const h = stepOf(dp);
    const dir = Math.sign(target[di]! - rest[di]!); const span = Math.abs(target[di]! - rest[di]!);
    const n = Math.min(Math.floor(span / h), 2000);
    const rootPoses = Object.keys(poses).filter((id) => !c.tree.some((s) => s.other === id)).sort().map((id) => poses[id]);
    const key = JSON.stringify([c.tree.map((s) => s.m), c.closing, rootPoses, dir, di]);
    let grid = loopCache.get(key);
    if (!grid) { grid = []; loopCache.set(key, grid); if (loopCache.size > 64) loopCache.delete(loopCache.keys().next().value!); }
    const stored = free.map(get);
    for (let k = grid.length; k <= n; k++) {
      vals[dp.m.id]![dp.d] = rest[di]! + dir * k * h;
      if (k === 0) { free.forEach((p, i) => put(p, stored[i]!)); robust(1e-3 * L); } else { predict(grid[k - 1]!, grid[k - 2]); lm(1e-3 * L); }
      grid.push(free.map(get));
    }
    vals[dp.m.id]![dp.d] = target[di]!;
    predict(grid[n]!, grid[n - 1], (span - n * h) / h);
    robust();
  } else if (free.length && moving.length) {
    let steps = 0;
    for (const i of moving) steps = Math.max(steps, Math.ceil(Math.abs(target[i]! - rest[i]!) / stepOf(driven[i]!)));
    steps = Math.min(steps, 200);
    // Intermediate steps only need to stay on the branch; the last one is solved exactly.
    let before: number[] | undefined; // solution two steps back
    for (let k = 0; k <= steps; k++) {
      driven.forEach((p, i) => { vals[p.m.id]![p.d] = rest[i]! + ((target[i]! - rest[i]!) * k) / steps; });
      const prev = free.map(get); // solution one step back
      if (before) predict(prev, before);
      if (k === 0 || k === steps) robust(k === steps ? tol : 1e-3 * L); else lm(1e-3 * L);
      before = k === 0 ? undefined : prev;
    }
  } else robust();
  residual();
  // Free angles read best within ±180° (a full turn is the same pose), except relation leaders:
  // a turn of a gear isn't a full turn of the gear it drives.
  for (const p of free) if (isAngleDof(p.d) && !p.limits && !leaders.has(motionKey(p.m, p.d))) { const v = get(p); vals[p.m.id]![p.d] = v - 360 * Math.round(v / 360); }
  residual();
  for (const s of c.tree) c.values[s.m.id] = primaryOf(s.m, vals[s.m.id]!);

  // Status and the closing mates' own readouts.
  for (const m of c.closing) {
    const rel = relOf(m, poses); const meas = measureJoint(m.type, rel);
    vals[m.id] = meas; c.values[m.id] = primaryOf(m, meas);
    const want = composePose(sideFrame(m, poses, false), jointFrom(m.type, meas));
    const d = poseDistance(want, sideFrame(m, poses, true));
    const ok = d.mm <= Math.max(MATE_TOL.mm, 1e-7 * L) && d.deg <= MATE_TOL.deg;
    const moves = all.length > 0 && free.length > 0;
    c.status[m.id] = ok ? (moves ? "ok" : "redundant") : "conflict";
  }
  if (!all.length) return 0;
  return rankOf(jacobian(all, residual()));
}

/* ---------------- dragging a mated part ---------------- */

export interface AssemblyDragResult {
  /** New values of every motion the drag changed, per mate (write them back with keys at `t` where keyed). */
  values: Record<Id, Partial<Record<MateDof, number>>>;
  /** Placements with those values. */
  poses: Record<Id, RigidPose>;
  /** Distance (mm) left between the grabbed point and the target: 0 when the mates let it get there. */
  error: number;
  /** Whether every loop-closing mate still holds (to 1e-6 of the assembly's size). */
  closed: boolean;
}

/**
 * Drag a mated part: change the values of the mates between it and the ground (and of every
 * mate on a loop with them) so the point `grab` (the part's own space, mm) comes as close as the
 * mates allow to `target` (assembly space), with loops kept closed and limits respected. With
 * several ways to get there (a chain of ball joints, say), the motions change as little as they
 * can. Keyed and driving mates move too: the drag is the user setting their value.
 * Returns null when the part isn't held by a mate path to the ground (floating groups and fixed
 * parts move rigidly or not at all) or nothing on its path can move.
 * Start each step of a drag from the previous step's values (write them back first) so it tracks
 * smoothly and stays on the branch it started in.
 */
export function dragAssembly(asm: Pick<AssemblyDoc, "instances" | "mates" | "relations">, t: Flicks, instance: Id, grab: Vec3, target: Vec3, opts?: { overrides?: Record<Id, Animatable<number>> }): AssemblyDragResult | null {
  const core = solveCore(asm, t, opts?.overrides);
  const { sol, tree, parent, closing, edges } = core;
  if (!sol.grounded.includes(instance) || asm.instances.find((i) => i.id === instance)?.fixed) return null;
  const pathUp = (id: Id) => { const out: Id[] = []; let at = id; for (let g = 0; parent[at] && g < 1e5; g++) { out.push(parent[at]!.mate.id); at = parent[at]!.from; } return out; };
  const movable = new Set<Id>(pathUp(instance));
  if (!movable.size) return null;
  // Loops that share a mate with the path come along (their other mates follow), and so do
  // mates coupled to a moving one by a relation (drag a gear and the gear driving it turns).
  for (let grew = true; grew;) {
    grew = false;
    for (const m of closing) {
      const pa = pathUp(m.a.instance), pb = pathUp(m.b.instance); const sa = new Set(pa), sb = new Set(pb);
      const loop = [...pa.filter((x) => !sb.has(x)), ...pb.filter((x) => !sa.has(x))];
      if (loop.some((x) => movable.has(x)) && loop.some((x) => !movable.has(x))) { for (const x of loop) movable.add(x); grew = true; }
    }
    for (const e of edges) {
      if (movable.has(e.fm.id) !== movable.has(e.lm.id)) { movable.add(e.fm.id); movable.add(e.lm.id); grew = true; }
    }
  }
  const followerKeys = new Set(edges.map((e) => motionKey(e.fm, e.fd)));
  const leaderKeys = new Set(edges.map((e) => motionKey(e.lm, e.ld)));
  const vals: Record<Id, Partial<Record<MateDof, number>>> = {};
  for (const [id, v] of Object.entries(sol.dofValues ?? {})) vals[id] = { ...v };
  const params: LoopParam[] = [];
  for (const s of tree) {
    if (!movable.has(s.m.id)) continue;
    MATE_DOFS[s.m.type].forEach((d, i) => {
      if (followerKeys.has(motionKey(s.m, d))) return; // set from its leader
      const limits = i === 0 ? s.m.limits : s.m.dofLimits?.[d]; params.push({ m: s.m, d, driven: false, ...(limits ? { limits } : {}) });
    });
  }
  if (!params.length) return null;
  let L = 10;
  for (const s of tree) for (const side of [s.m.a, s.m.b]) L = Math.max(L, Math.hypot(...side.connector.origin));
  for (const m of closing) for (const side of [m.a, m.b]) L = Math.max(L, Math.hypot(...side.connector.origin));
  L = Math.max(L, Math.hypot(...grab));
  const poses: Record<Id, RigidPose> = {}; for (const [id, p] of Object.entries(sol.poses)) poses[id] = clonePose(p);
  const get = (p: LoopParam) => vals[p.m.id]![p.d] ?? 0;
  const put = (p: LoopParam, v: number) => { vals[p.m.id]![p.d] = clampTo(v, p.limits); };
  const x0 = params.map(get);
  // Only parts downstream of a moving mate change.
  const moved = new Set<Id>(); const steps: TreeStep[] = [];
  for (const s of tree) if (movable.has(s.m.id) || moved.has(s.known)) { steps.push(s); moved.add(s.other); }
  // Connector frames don't change during a drag: W_b = W_a · C_a · J · F · C_b⁻¹ (or its inverse).
  const fixedParts = steps.map((s) => ({ ca: connectorPose(s.m.a.connector), fcb: composePose(s.m.flip ? FLIP : IDENTITY_POSE, invertPose(connectorPose(s.m.b.connector))) }));
  const place = () => {
    if (edges.length) propagate(edges, vals);
    steps.forEach((s, i) => {
      const { ca, fcb } = fixedParts[i]!; const v = vals[s.m.id]!;
      const j = jointPose(s.m.type, primaryOf(s.m, v), v);
      poses[s.other] = s.knownIsA ? composePose(composePose(composePose(poses[s.known]!, ca), j), fcb) : composePose(poses[s.known]!, invertPose(composePose(composePose(ca, j), fcb)));
    });
  };
  // Each step is a constrained Gauss–Newton step: the loops' linearised residuals must reach
  // zero (equality constraints, solved through the KKT system), and within that the grabbed
  // point moves toward the target. A light pull back to the start values picks the smallest
  // change when several motions could do the same thing.
  const reg = 1e-3, W = 1e3;
  let nl = 0;
  const residual = (): number[] => {
    place(); const r: number[] = [];
    for (const m of closing) mateResidual(m.type, relOf(m, poses), L, r);
    nl = r.length;
    const g = transformPoint(poses[instance]!, grab); r.push(g[0] - target[0], g[1] - target[1], g[2] - target[2]);
    params.forEach((p, i) => r.push((get(p) - x0[i]!) * reg * (isAngleDof(p.d) ? (L * Math.PI) / 180 : 1)));
    return r;
  };
  const sq = (r: number[], from = 0, to = r.length) => { let a = 0; for (let i = from; i < to; i++) a += r[i]! * r[i]!; return a; };
  // Merit for accepting a step: open loops cost far more than distance to the target.
  const merit = (r: number[]) => W * W * sq(r, 0, nl) + sq(r, nl);
  let r = residual(); let cost = merit(r); let lambda = 1e-4; const n = params.length;
  for (let it = 0; it < 40; it++) {
    const J = r.map(() => new Array<number>(n).fill(0));
    params.forEach((p, j) => {
      const v = get(p); const h = isAngleDof(p.d) ? 1e-5 : 1e-5 * L;
      vals[p.m.id]![p.d] = v + h; const rp = residual(); vals[p.m.id]![p.d] = v - h; const rm = residual(); vals[p.m.id]![p.d] = v;
      for (let i = 0; i < r.length; i++) J[i]![j] = (rp[i]! - rm[i]!) / (2 * h);
    });
    residual();
    const A = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => { let s = 0; for (let k = nl; k < r.length; k++) s += J[k]![i]! * J[k]![j]!; return s; }));
    const g = Array.from({ length: n }, (_, i) => { let s = 0; for (let k = nl; k < r.length; k++) s += J[k]![i]! * r[k]!; return s; });
    const xs = params.map(get); let accepted = false; let gain = 0;
    while (lambda < 1e12) {
      // [A + λD  Jcᵀ] [dx]   [-g ]
      // [Jc      -εI] [μ ] = [-rc]   (ε keeps redundant loop rows solvable)
      const K: number[][] = [];
      for (let i = 0; i < n; i++) K.push([...A[i]!.map((v, j) => (i === j ? v + lambda * (v + 1e-9) : v)), ...Array.from({ length: nl }, (_, k) => J[k]![i]!)]);
      for (let k = 0; k < nl; k++) K.push([...J[k]!, ...Array.from({ length: nl }, (_, q) => (q === k ? -1e-12 * L * L : 0))]);
      const sol = solveLinear(K, [...g.map((v) => -v), ...r.slice(0, nl).map((v) => -v)]);
      if (!sol) { lambda *= 10; continue; }
      const step = sol.slice(0, n);
      // Keep each step small (a quarter turn, a quarter of the size) so the drag can't jump branches.
      const big = Math.max(...step.map((s, i) => Math.abs(s) / (isAngleDof(params[i]!.d) ? 90 : L / 4)), 1);
      params.forEach((p, i) => put(p, xs[i]! + step[i]! / big));
      const rn = residual(); const cn = merit(rn);
      if (cn < cost) { gain = cost - cn; r = rn; cost = cn; lambda = Math.max(1e-12, lambda / 4); accepted = true; break; }
      params.forEach((p, i) => put(p, xs[i]!)); lambda = Math.max(lambda * 4, 1e-6);
    }
    if (!accepted) { r = residual(); break; }
    // Done when a step stops paying (the pull back to the start keeps the cost above zero).
    // Done when the point is on target with the loops closed (the pull back to the start only
    // breaks ties, so it needn't converge), or when a step stops paying (target out of reach).
    if (sq(r, nl, nl + 3) < 1e-6 && sq(r, 0, nl) < 1e-14 * L * L) break;
    if (gain < 1e-9 * cost) break;
  }
  place();
  const loops: number[] = []; for (const m of closing) mateResidual(m.type, relOf(m, poses), L, loops);
  const closed = Math.sqrt(sq(loops)) <= 1e-6 * L;
  const values: Record<Id, Partial<Record<MateDof, number>>> = {};
  params.forEach((p, i) => {
    let v = get(p);
    if (Math.abs(v - x0[i]!) < 1e-9) return;
    if (isAngleDof(p.d) && !p.limits && !leaderKeys.has(motionKey(p.m, p.d))) v = x0[i]! + (v - x0[i]! - 360 * Math.round((v - x0[i]!) / 360)); // no full extra turns
    (values[p.m.id] ??= {})[p.d] = v;
  });
  const gw = transformPoint(poses[instance]!, grab);
  return { values, poses, error: Math.hypot(gw[0] - target[0], gw[1] - target[1], gw[2] - target[2]), closed };
}

/** Gaussian elimination with partial pivoting; null when singular. */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length; const M = A.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    if (Math.abs(M[piv]![c]!) < 1e-300) return null;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    for (let r = c + 1; r < n; r++) { const f = M[r]![c]! / M[c]![c]!; if (f) for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!; }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = M[r]![n]!; for (let k = r + 1; k < n; k++) s -= M[r]![k]! * x[k]!; x[r] = s / M[r]![r]!; }
  return x.every(Number.isFinite) ? x : null;
}
/** Numerical rank (columns normalised first, so mm and degree motions compare fairly). */
function rankOf(J: number[][]): number {
  if (!J.length || !J[0]!.length) return 0;
  const cols = J[0]!.length;
  const M = J.map((r) => [...r]);
  for (let j = 0; j < cols; j++) { const n = Math.hypot(...M.map((r) => r[j]!)); if (n > 0) for (const r of M) r[j]! /= n; }
  let rank = 0; const rows = M.length;
  for (let c = 0; c < cols && rank < rows; c++) {
    let piv = rank; for (let r = rank + 1; r < rows; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    if (Math.abs(M[piv]![c]!) < 1e-6) continue;
    [M[rank], M[piv]] = [M[piv]!, M[rank]!];
    for (let r = rank + 1; r < rows; r++) { const f = M[r]![c]! / M[rank]![c]!; for (let k = c; k < cols; k++) M[r]![k]! -= f * M[rank]![k]!; }
    rank++;
  }
  return rank;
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
