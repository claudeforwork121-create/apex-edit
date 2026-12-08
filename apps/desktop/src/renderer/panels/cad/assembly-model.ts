/**
 * Assembly helpers: new documents, inserting instances, and mate connectors inferred from what
 * was clicked (a planar face, a cylinder, a round or straight edge). Everything here works in
 * the part's own space (mm) on the kernel's mesh data, so it's pure and unit-tested.
 */
import {
  anyPerp, composePose, connectorPose, constant, evaluate, FLICKS_PER_SECOND, invertPose, MATE_DOFS, quatConj, quatMul, relationDof, rotateVec, solveAssembly, transformPoint,
  type Animatable, type AssemblyDoc, type AssemblyInstance, type AssemblyMate, type CadMeshBody, type Flicks, type Id, type Keyframe,
  type MateConnector, type MateDof, type MateRelation, type MateType, type PartDoc, type RelationType, type RigidPose, type Vec3,
} from "@apex/contract";
import { uid } from "./cad-model";

export const MATE_NAMES: Record<MateType, string> = { fastened: "Fastened", revolute: "Revolute", slider: "Slider", cylindrical: "Cylindrical", planar: "Planar", ball: "Ball" };
export const MATE_TYPES: MateType[] = ["fastened", "revolute", "slider", "cylindrical", "planar", "ball"];
/** What each motion is called in the mate dialog and lists. */
export const DOF_LABELS: Record<MateDof, string> = { rz: "Angle", tz: "Offset", tx: "X offset", ty: "Y offset", ry: "Tilt", rx: "Roll" };
export function dofLabel(type: MateType, d: MateDof): string { return type === "ball" && d === "rz" ? "Turn" : DOF_LABELS[d]; }
/** Default limits when Limits is ticked. */
export const defaultLimits = (d: MateDof) => (d[0] === "r" ? { min: -90, max: 90 } : { min: 0, max: 50 });

/** The animatable behind one motion of a mate (the first motion is `value`). */
export function dofTrack(m: Pick<AssemblyMate, "type" | "value" | "dofs">, d: MateDof): Animatable<number> | undefined {
  return MATE_DOFS[m.type][0] === d ? m.value : m.dofs?.[d];
}
export function dofLimit(m: Pick<AssemblyMate, "type" | "limits" | "dofLimits">, d: MateDof) {
  return MATE_DOFS[m.type][0] === d ? m.limits : m.dofLimits?.[d];
}
export function setDofLimit(m: AssemblyMate, d: MateDof, l: { min: number; max: number } | undefined): void {
  if (MATE_DOFS[m.type][0] === d) { if (l) m.limits = l; else delete m.limits; return; }
  if (l) (m.dofLimits ??= {})[d] = l;
  else if (m.dofLimits) { delete m.dofLimits[d]; if (!Object.keys(m.dofLimits).length) delete m.dofLimits; }
}
/** Whether any motion of the mate has keyframes. */
export const mateKeyed = (m: AssemblyMate) => MATE_DOFS[m.type].some((d) => !!dofTrack(m, d)?.keyframes?.length);
/** Every key time on the mate's motions. */
export const mateKeyTimes = (m: AssemblyMate): Flicks[] => MATE_DOFS[m.type].flatMap((d) => dofTrack(m, d)?.keyframes?.map((k) => k.t) ?? []);

/** Give a mate a value track for every motion its type has (so each can be keyed). */
export function ensureDofs(m: AssemblyMate): AssemblyMate {
  const dofs = MATE_DOFS[m.type];
  if (!dofs.length) return m;
  m.value ??= constant(0);
  for (const d of dofs.slice(1)) (m.dofs ??= {})[d] ??= constant(0);
  return m;
}

export function newAssembly(name: string): AssemblyDoc {
  return { id: uid("asm"), name, units: "mm", instances: [], mates: [], duration: 5 * FLICKS_PER_SECOND };
}

/** "Bracket", "Bracket 2", … unique within the assembly. */
export function uniqueName(asm: AssemblyDoc, base: string, except?: Id): string {
  const taken = new Set(asm.instances.filter((i) => i.id !== except).map((i) => i.name));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

type Box = { min: Vec3; max: Vec3 };
/** Bounding box of a set of bodies moved by a pose (the 8 corners, transformed). */
export function placedBox(bodies: Pick<CadMeshBody, "bbox">[], pose: RigidPose): Box | null {
  let out: Box | null = null;
  for (const b of bodies) for (let k = 0; k < 8; k++) {
    const c: Vec3 = [k & 1 ? b.bbox.max[0] : b.bbox.min[0], k & 2 ? b.bbox.max[1] : b.bbox.min[1], k & 4 ? b.bbox.max[2] : b.bbox.min[2]];
    const w = transformPoint(pose, c);
    if (!out) out = { min: [...w] as Vec3, max: [...w] as Vec3 };
    else for (let i = 0; i < 3; i++) { out.min[i] = Math.min(out.min[i]!, w[i]!); out.max[i] = Math.max(out.max[i]!, w[i]!); }
  }
  return out;
}

/**
 * A new instance of `part`. The first one is fixed at the origin; later ones go beside what's
 * already there (+X, 20 mm gap) so they don't overlap before they're mated.
 */
export function makeInstance(asm: AssemblyDoc, part: PartDoc, bodiesOf: (partId: Id) => Pick<CadMeshBody, "bbox">[] | null): AssemblyInstance {
  const first = asm.instances.length === 0;
  const pose: RigidPose = { p: [0, 0, 0], q: [0, 0, 0, 1] };
  if (!first) {
    const sol = solveAssembly(asm);
    let maxX = -Infinity;
    for (const i of asm.instances) { const b = placedBox(bodiesOf(i.partId) ?? [], sol.poses[i.id]!); if (b) maxX = Math.max(maxX, b.max[0]); }
    const own = bodiesOf(part.id);
    const minX = own?.length ? Math.min(...own.map((b) => b.bbox.min[0])) : 0;
    if (Number.isFinite(maxX)) pose.p = [maxX + 20 - minX, 0, 0];
  }
  return { id: uid("inst"), partId: part.id, name: uniqueName(asm, part.name), pose, ...(first ? { fixed: true } : {}) };
}

export function newMate(asm: AssemblyDoc, type: MateType, a: AssemblyMate["a"], b: AssemblyMate["b"]): AssemblyMate {
  const n = asm.mates.filter((m) => m.type === type).length + 1;
  return ensureDofs({ id: uid("mate"), name: `${MATE_NAMES[type]} ${n}`, type, a, b, flip: true });
}

function setTrack(a: Animatable<number> | undefined, v: number, t: Flicks): Animatable<number> {
  const keys = a?.keyframes;
  if (!a || !keys?.length) return { value: v };
  const k = keys.find((x) => Math.abs(x.t - t) < FLICKS_PER_SECOND / 1000);
  if (k) k.v = v;
  else { keys.push({ id: uid("k"), t, v, interp: "bezier" } as Keyframe<number>); keys.sort((x, y) => x.t - y.t); }
  a.value = v;
  return a;
}
/** Set one motion of a mate; with keyframes, set (or add) the key at `t` instead. */
export function setMateDof(m: AssemblyMate, d: MateDof, v: number, t: Flicks): void {
  if (MATE_DOFS[m.type][0] === d) m.value = setTrack(m.value, v, t);
  else (m.dofs ??= {})[d] = setTrack(m.dofs?.[d], v, t);
}
/** Set a mate's first motion (its `value`). */
export function setMateValue(m: AssemblyMate, v: number, t: Flicks): void {
  const d = MATE_DOFS[m.type][0]; if (d) setMateDof(m, d, v, t);
}
/**
 * Key every motion of the mate at `t` (at the values given, e.g. the solved ones), or remove
 * the keys that are there when the first motion already has one.
 */
export function toggleMateKey(m: AssemblyMate, v: number | Partial<Record<MateDof, number>>, t: Flicks): void {
  const dofs = MATE_DOFS[m.type]; if (!dofs.length) return;
  const at = (d: MateDof) => (typeof v === "number" ? (d === dofs[0] ? v : evaluateOr(dofTrack(m, d), t)) : v[d] ?? evaluateOr(dofTrack(m, d), t));
  const near = (x: Keyframe<number>) => Math.abs(x.t - t) < FLICKS_PER_SECOND / 1000;
  const removing = !!dofTrack(m, dofs[0]!)?.keyframes?.some(near);
  for (const d of dofs) {
    const val = at(d);
    const tr = dofTrack(m, d) ?? { value: val };
    const keys = (tr.keyframes ??= []);
    const i = keys.findIndex(near);
    if (removing) { if (i >= 0) keys.splice(i, 1); if (!keys.length) { delete tr.keyframes; tr.value = val; } }
    else if (i < 0) { keys.push({ id: uid("k"), t, v: val, interp: "bezier" } as Keyframe<number>); keys.sort((x, y) => x.t - y.t); }
    if (d === dofs[0]) m.value = tr; else (m.dofs ??= {})[d] = tr;
  }
}
const evaluateOr = (a: Animatable<number> | undefined, t: Flicks) => (a ? evaluate(a, t) : 0);
/** Drop every keyframe on the mate, keeping the values at `t`. */
export function clearMateKeys(m: AssemblyMate, v: Partial<Record<MateDof, number>>): void {
  for (const d of MATE_DOFS[m.type]) {
    const tr = dofTrack(m, d); if (!tr?.keyframes) continue;
    const next = { value: v[d] ?? tr.value };
    if (d === MATE_DOFS[m.type][0]) m.value = next; else m.dofs![d] = next;
  }
}

/**
 * After an edit, store the loop-solved values of free motions on the mates themselves, so the
 * document holds the configuration on screen and later solves start from it. Drivers (keyed or
 * `drive`) are taken at their rest value, so the stored values match the un-animated pose.
 */
export function settleLoops(asm: AssemblyDoc): void {
  const rest: AssemblyDoc = {
    ...asm,
    mates: asm.mates.map((m) => {
      if (!mateKeyed(m)) return m;
      const dofs = m.dofs ? Object.fromEntries(Object.entries(m.dofs).map(([k, a]) => [k, { value: a!.value }])) : undefined;
      return { ...m, ...(m.value ? { value: { value: m.value.value } } : {}), ...(dofs ? { dofs } : {}), drive: true };
    }),
  };
  const sol = solveAssembly(rest, 0);
  if (!sol.loopRank) return; // no loop moved anything
  for (const m of asm.mates) {
    if (m.drive || mateKeyed(m) || sol.status[m.id] !== "ok") continue;
    const v = sol.dofValues?.[m.id]; if (!v) continue;
    for (const d of MATE_DOFS[m.type]) {
      const tr = dofTrack(m, d); const nv = v[d]; if (nv === undefined) continue;
      if (Math.abs((tr?.value ?? 0) - nv) < 1e-9) continue;
      if (d === MATE_DOFS[m.type][0]) m.value = { value: nv }; else (m.dofs ??= {})[d] = { value: nv };
    }
  }
}

/* ---------------- relations ---------------- */

export const RELATION_TYPES: RelationType[] = ["gear", "rack", "screw", "linear"];
export const RELATION_NAMES: Record<RelationType, string> = { gear: "Gear", rack: "Rack and pinion", screw: "Screw", linear: "Linear" };
/** Mates that can be side `side` of a relation of this type (screws need a cylindrical mate). */
export function relationMates(asm: Pick<AssemblyDoc, "mates">, type: RelationType, side: "a" | "b"): AssemblyMate[] {
  return asm.mates.filter((m) => !m.suppressed && (type !== "screw" || m.type === "cylindrical") && !!relationDof({ type, a: { mate: m.id }, b: { mate: m.id } }, side, m.type));
}

/** ISO metric coarse thread pitch (mm) by nominal diameter: the lead a screw relation starts with. */
const ISO_COARSE: [number, number][] = [[1.6, 0.35], [2, 0.4], [2.5, 0.45], [3, 0.5], [4, 0.7], [5, 0.8], [6, 1], [8, 1.25], [10, 1.5], [12, 1.75], [14, 2], [16, 2], [20, 2.5], [24, 3], [30, 3.5], [36, 4]];
export function coarsePitch(diameter: number): number {
  let best = ISO_COARSE[0]!; for (const e of ISO_COARSE) if (Math.abs(e[0] - diameter) < Math.abs(best[0] - diameter)) best = e;
  return best[1];
}
/** Diameter in a connector label ("Cylinder Ø8"), if any. */
export const labelDiameter = (c: MateConnector) => { const m = /Ø([\d.]+)/.exec(c.label ?? ""); return m ? Number(m[1]) : null; };

/** The side of a mate that moves when its value changes: the instance that isn't fixed (B when neither is). */
export function movingSide(asm: Pick<AssemblyDoc, "instances">, m: AssemblyMate): "a" | "b" {
  const fixed = (id: Id) => !!asm.instances.find((i) => i.id === id)?.fixed;
  return fixed(m.b.instance) && !fixed(m.a.instance) ? "a" : "b";
}

type Bodies = (instanceId: Id) => Pick<CadMeshBody, "bbox">[] | null;

/** Size of a part across a mate's axis (mm): its outer diameter for a gear, from the part's box in the connector's frame. */
export function sizeAcross(asm: AssemblyDoc, m: AssemblyMate, bodies: Bodies): number | null {
  const side = movingSide(asm, m); const s = m[side];
  const list = bodies(s.instance); if (!list?.length) return null;
  const frame = invertPose(connectorPose(s.connector));
  let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of list) for (let k = 0; k < 8; k++) {
    const c = transformPoint(frame, [k & 1 ? b.bbox.max[0] : b.bbox.min[0], k & 2 ? b.bbox.max[1] : b.bbox.min[1], k & 4 ? b.bbox.max[2] : b.bbox.min[2]]);
    lo = [Math.min(lo[0], c[0]), Math.min(lo[1], c[1]), Math.min(lo[2], c[2])]; hi = [Math.max(hi[0], c[0]), Math.max(hi[1], c[1]), Math.max(hi[2], c[2])];
  }
  const d = Math.max(hi[0] - lo[0], hi[1] - lo[1]);
  return d > 1e-6 && Number.isFinite(d) ? d : null;
}

/** How a mate's moving part turns (world rotation vector, radians per degree) or slides (mm per mm) when one motion goes up. */
function motionRate(asm: AssemblyDoc, m: AssemblyMate, d: MateDof, t: Flicks): { w: Vec3; v: Vec3; at: RigidPose } | null {
  if (MATE_DOFS[m.type][0] !== d) return null;
  const plain = { ...asm, relations: [] };
  const s0 = solveAssembly(plain, t); const v0 = s0.dofValues?.[m.id]?.[d] ?? 0;
  const s1 = solveAssembly(plain, t, { [m.id]: { value: v0 + 1 } });
  const id = m[movingSide(asm, m)].instance; const p0 = s0.poses[id], p1 = s1.poses[id];
  if (!p0 || !p1) return null;
  const dq = quatMul(p1.q, quatConj(p0.q)); const sgn = dq[3] < 0 ? -2 : 2;
  const frame = composePose(p0, connectorPose(m[movingSide(asm, m)].connector));
  return { w: [dq[0] * sgn, dq[1] * sgn, dq[2] * sgn], v: [p1.p[0] - p0.p[0], p1.p[1] - p0.p[1], p1.p[2] - p0.p[2]], at: frame };
}

/**
 * Starting values for a new relation between two mates: the ratio from the parts' sizes across
 * their axes (gear: driving size ÷ driven size; rack: π × the pinion's size; screw: the ISO coarse
 * pitch for the cylinder's diameter), and the direction that makes meshing gears turn opposite
 * ways and a rack move with the pinion's edge nearest it.
 */
export function suggestRelation(asm: AssemblyDoc, type: RelationType, aId: Id, bId: Id, bodies: Bodies, t: Flicks = 0): { ratio: number; reverse: boolean } {
  const a = asm.mates.find((m) => m.id === aId), b = asm.mates.find((m) => m.id === bId);
  if (!a || !b) return { ratio: 1, reverse: false };
  const r = { type, a: { mate: aId }, b: { mate: bId } };
  const da = relationDof(r, "a", a.type), db = relationDof(r, "b", b.type);
  if (type === "screw") {
    const dia = labelDiameter(a.a.connector) ?? labelDiameter(a.b.connector);
    return { ratio: dia ? coarsePitch(dia) : 1, reverse: false };
  }
  if (type === "linear" || !da || !db) return { ratio: 1, reverse: false };
  const sa = sizeAcross(asm, a, bodies);
  const ra = motionRate(asm, a, da, t), rb = motionRate(asm, b, db, t);
  const dot = (x: Vec3, y: Vec3) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  if (type === "gear") {
    const sb = sizeAcross(asm, b, bodies);
    const ratio = sa && sb ? sa / sb : 1;
    return { ratio: round4(ratio), reverse: ra && rb ? dot(ra.w, rb.w) > 0 : true };
  }
  // Rack: the pinion's edge nearest the rack moves at ω × (rack − pinion axis).
  const ratio = sa ? Math.PI * sa : 100;
  if (!ra || !rb) return { ratio: round4(ratio), reverse: false };
  const rackId = b[movingSide(asm, b)].instance;
  const box = bodies(rackId)?.[0]?.bbox; const sol = solveAssembly({ ...asm, relations: [] }, t);
  const centre = box ? transformPoint(sol.poses[rackId]!, [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]) : sol.poses[rackId]!.p;
  const axis = rotateVec(ra.at.q, [0, 0, 1]); const rel: Vec3 = [centre[0] - ra.at.p[0], centre[1] - ra.at.p[1], centre[2] - ra.at.p[2]];
  const along = dot(rel, axis); const off: Vec3 = [rel[0] - axis[0] * along, rel[1] - axis[1] * along, rel[2] - axis[2] * along];
  const w = ra.w; const edge: Vec3 = [w[1] * off[2] - w[2] * off[1], w[2] * off[0] - w[0] * off[2], w[0] * off[1] - w[1] * off[0]];
  return { ratio: round4(ratio), reverse: dot(edge, rb.v) < 0 };
}
const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

export function newRelation(asm: Pick<AssemblyDoc, "relations">, type: RelationType, a: Id, b: Id, ratio = 1, reverse = false): MateRelation {
  const n = (asm.relations ?? []).filter((r) => r.type === type).length + 1;
  return { id: uid("rel"), name: `${RELATION_NAMES[type]} ${n}`, type, a: { mate: a }, b: { mate: type === "screw" ? a : b }, ratio, ...(reverse ? { reverse } : {}) };
}
/** Drop relations that point at mates no longer in the assembly. */
export function pruneRelations(asm: AssemblyDoc): void {
  if (!asm.relations) return;
  const ids = new Set(asm.mates.map((m) => m.id));
  asm.relations = asm.relations.filter((r) => ids.has(r.a.mate) && ids.has(r.b.mate));
  if (!asm.relations.length) delete asm.relations;
}

/* ---------------- connector inference ---------------- */

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addV = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Eigen-decomposition of a symmetric 3×3 matrix (Jacobi). Eigenvalues ascending, vectors as columns. */
export function symEigen3(m: number[][]): { values: number[]; vectors: Vec3[] } {
  const a = m.map((r) => [...r]); const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[0]![1]! ** 2 + a[0]![2]! ** 2 + a[1]![2]! ** 2;
    if (off < 1e-30) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (Math.abs(a[p]![q]!) < 1e-300) continue;
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * a[p]![q]!);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { const akp = a[k]![p]!, akq = a[k]![q]!; a[k]![p] = c * akp - s * akq; a[k]![q] = s * akp + c * akq; }
      for (let k = 0; k < 3; k++) { const apk = a[p]![k]!, aqk = a[q]![k]!; a[p]![k] = c * apk - s * aqk; a[q]![k] = s * apk + c * aqk; }
      for (let k = 0; k < 3; k++) { const vkp = v[k]![p]!, vkq = v[k]![q]!; v[k]![p] = c * vkp - s * vkq; v[k]![q] = s * vkp + c * vkq; }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[i]![i]! - a[j]![j]!);
  return { values: order.map((i) => a[i]![i]!), vectors: order.map((i) => [v[0]![i]!, v[1]![i]!, v[2]![i]!] as Vec3) };
}

/** Least-squares circle through 2D points (Kåsa). */
export function fitCircle2(pts: [number, number][]): { c: [number, number]; r: number; rms: number } | null {
  if (pts.length < 3) return null;
  // Centre the data for conditioning.
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length, my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sz = 0, sxz = 0, syz = 0; const n = pts.length;
  for (const [x0, y0] of pts) { const x = x0 - mx, y = y0 - my, z = x * x + y * y; sxx += x * x; sxy += x * y; syy += y * y; sx += x; sy += y; sz += z; sxz += x * z; syz += y * z; }
  // Solve [sxx sxy sx; sxy syy sy; sx sy n] [D E F]ᵀ = -[sxz syz sz]ᵀ
  const M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]]; const rhs = [-sxz, -syz, -sz];
  const det = (A: number[][]) => A[0]![0]! * (A[1]![1]! * A[2]![2]! - A[1]![2]! * A[2]![1]!) - A[0]![1]! * (A[1]![0]! * A[2]![2]! - A[1]![2]! * A[2]![0]!) + A[0]![2]! * (A[1]![0]! * A[2]![1]! - A[1]![1]! * A[2]![0]!);
  const d = det(M); if (Math.abs(d) < 1e-18 * Math.max(1, sxx * syy * n)) return null;
  const col = (k: number) => M.map((row, i) => row.map((x, j) => (j === k ? rhs[i]! : x)));
  const D = det(col(0)) / d, E = det(col(1)) / d, F = det(col(2)) / d;
  const cx = -D / 2, cy = -E / 2; const r2 = cx * cx + cy * cy - F; if (!(r2 > 0)) return null;
  const r = Math.sqrt(r2);
  const rms = Math.sqrt(pts.reduce((s, p) => s + (Math.hypot(p[0] - mx - cx, p[1] - my - cy) - r) ** 2, 0) / n);
  return { c: [cx + mx, cy + my], r, rms };
}

function covariance(vs: Vec3[], centre: Vec3 | null): number[][] {
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const v0 of vs) { const v = centre ? sub(v0, centre) : v0; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[i]![j]! += v[i]! * v[j]!; }
  return m;
}
const mean = (vs: Vec3[]): Vec3 => mul(vs.reduce((s, v) => addV(s, v), [0, 0, 0] as Vec3), 1 / Math.max(1, vs.length));

/** Circle through 3D points: centre, unit normal, radius, or null when they don't lie on one. */
export function fitCircle3(pts: Vec3[]): { c: Vec3; n: Vec3; r: number } | null {
  const uniq: Vec3[] = [];
  for (const p of pts) if (!uniq.some((q) => len(sub(p, q)) < 1e-9)) uniq.push(p);
  if (uniq.length < 3) return null;
  const m = mean(uniq); const e = symEigen3(covariance(uniq, m));
  const n = norm(e.vectors[0]!); const span = Math.sqrt(Math.max(e.values[2]!, 0) / uniq.length);
  if (span < 1e-9 || Math.sqrt(Math.max(e.values[0]!, 0) / uniq.length) > 1e-4 * Math.max(1, span)) return null; // not planar
  const x = norm(e.vectors[2]!), y = cross(n, x);
  const fit = fitCircle2(uniq.map((p) => { const d = sub(p, m); return [dot(d, x), dot(d, y)]; }));
  if (!fit || fit.rms > 1e-3 * Math.max(1, fit.r) || fit.r > 1e5) return null;
  return { c: addV(m, addV(mul(x, fit.c[0]), mul(y, fit.c[1]))), n, r: fit.r };
}

const vec = (a: Float32Array, i: number): Vec3 => [a[i * 3]!, a[i * 3 + 1]!, a[i * 3 + 2]!];

/** Mate connector for a clicked face, in part space. `hit` is where it was clicked (part space). */
export function connectorFromFace(body: CadMeshBody, faceIndex: number, hit: Vec3): MateConnector | null {
  const f = body.faces.find((x) => x.index === faceIndex); if (!f) return null;
  if (f.plane) return { origin: [...f.center] as Vec3, z: norm(f.normal), x: norm(f.plane.xDir), label: "Face" };
  const vi = new Set<number>(); for (let i = f.start; i < f.start + f.count; i++) vi.add(body.indices[i]!);
  const verts = [...vi].map((i) => vec(body.positions, i)), normals = [...vi].map((i) => norm(vec(body.normals, i)));
  if (verts.length >= 6) {
    // A cylinder's normals all lie in one plane: its axis is the direction they never point along.
    const e = symEigen3(covariance(normals, null));
    const axis = norm(e.vectors[0]!);
    if (e.values[0]! / normals.length < 1e-6 && e.values[1]! / normals.length > 1e-3) {
      const x = anyPerp(axis), y = cross(axis, x);
      const fit = fitCircle2(verts.map((v) => [dot(v, x), dot(v, y)]));
      if (fit && fit.rms < 1e-3 * Math.max(1, fit.r)) {
        const along = verts.map((v) => dot(v, axis)); const lo = Math.min(...along), hi = Math.max(...along);
        const atHi = Math.abs(dot(hit, axis) - hi) <= Math.abs(dot(hit, axis) - lo);
        const h = atHi ? hi : lo;
        const origin = addV(addV(mul(x, fit.c[0]), mul(y, fit.c[1])), mul(axis, h));
        return { origin, z: atHi ? axis : mul(axis, -1), x, label: `Cylinder Ø${round(fit.r * 2)}` };
      }
    }
  }
  const sphere = verts.length >= 8 ? fitSphere(verts) : null;
  if (sphere && sphere.rms < 1e-3 * Math.max(1, sphere.r)) {
    // A ball: the centre, Z pointing out through where it was clicked.
    const z = norm(sub(hit, sphere.c));
    return { origin: sphere.c, z, x: anyPerp(z), label: `Sphere Ø${round(sphere.r * 2)}` };
  }
  return { origin: [...hit] as Vec3, z: norm(f.normal), x: anyPerp(norm(f.normal)), label: "Face" };
}

/** Least-squares sphere through 3D points (algebraic fit, centred). */
export function fitSphere(pts: Vec3[]): { c: Vec3; r: number; rms: number } | null {
  const m = mean(pts);
  // |p|² + D·x + E·y + F·z + G = 0 on centred points: 4×4 normal equations.
  const A = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]; const b = [0, 0, 0, 0];
  for (const p0 of pts) {
    const p = sub(p0, m); const row = [p[0], p[1], p[2], 1]; const z = -dot(p, p);
    for (let i = 0; i < 4; i++) { b[i]! += row[i]! * z; for (let j = 0; j < 4; j++) A[i]![j]! += row[i]! * row[j]!; }
  }
  const x = solve4(A, b); if (!x) return null;
  const c: Vec3 = [-x[0]! / 2, -x[1]! / 2, -x[2]! / 2]; const r2 = dot(c, c) - x[3]!; if (!(r2 > 0)) return null;
  const r = Math.sqrt(r2);
  const rms = Math.sqrt(pts.reduce((s, p) => s + (len(sub(sub(p, m), c)) - r) ** 2, 0) / pts.length);
  // Points must cover the sphere in more than one plane (a circle fits infinitely many spheres).
  const e = symEigen3(covariance(pts, m)); if (e.values[0]! / pts.length < 1e-6 * r * r) return null;
  return { c: addV(c, m), r, rms };
}
function solve4(A: number[][], b: number[]): number[] | null {
  const M = A.map((r, i) => [...r, b[i]!]); const n = 4;
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    if (Math.abs(M[p]![c]!) < 1e-12) return null;
    [M[c], M[p]] = [M[p]!, M[c]!];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r]![c]! / M[c]![c]!; for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!; }
  }
  return M.map((r, i) => r[n]! / M[i]![i]!);
}

/**
 * Mate connector for a clicked edge: a round edge gives its centre and axis (Z pointing out of the
 * flat face it bounds, when there is one); a straight edge gives its midpoint and direction.
 */
export function connectorFromEdge(body: CadMeshBody, edgeIndex: number): MateConnector | null {
  const e = body.edges.find((x) => x.index === edgeIndex); if (!e) return null;
  const pts: Vec3[] = []; for (let i = e.start; i < e.start + e.count; i++) pts.push(vec(body.edgeLines, i));
  if (!pts.length) return null;
  const circle = fitCircle3(pts);
  if (circle) {
    let z = circle.n;
    const scale = Math.max(1, circle.r);
    const face = body.faces.find((f) => f.plane && Math.abs(dot(f.normal, circle.n)) > 0.999 && Math.abs(dot(sub(circle.c, f.center), f.normal)) < 1e-4 * scale);
    if (face) z = norm(face.normal);
    return { origin: circle.c, z, x: anyPerp(z), label: `Round edge Ø${round(circle.r * 2)}` };
  }
  const a = pts[0]!, b = pts[pts.length - 1]!; const d = sub(b, a);
  if (len(d) < 1e-9) return null;
  const z = norm(d);
  return { origin: [...e.mid] as Vec3, z, x: anyPerp(z), label: "Edge" };
}

function round(v: number): string { const s = v.toFixed(3); return s.replace(/0+$/, "").replace(/\.$/, ""); }
