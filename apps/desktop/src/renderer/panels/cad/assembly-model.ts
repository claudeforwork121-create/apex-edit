/**
 * Assembly helpers: new documents, inserting instances, and mate connectors inferred from what
 * was clicked (a planar face, a cylinder, a round or straight edge). Everything here works in
 * the part's own space (mm) on the kernel's mesh data, so it's pure and unit-tested.
 */
import {
  anyPerp, constant, FLICKS_PER_SECOND, solveAssembly, transformPoint,
  type AssemblyDoc, type AssemblyInstance, type AssemblyMate, type CadMeshBody, type Flicks, type Id, type Keyframe,
  type MateConnector, type MateType, type PartDoc, type RigidPose, type Vec3,
} from "@apex/contract";
import { uid } from "./cad-model";

export const MATE_NAMES: Record<MateType, string> = { fastened: "Fastened", revolute: "Revolute", slider: "Slider" };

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
  return { id: uid("mate"), name: `${MATE_NAMES[type]} ${n}`, type, a, b, flip: true, ...(type === "fastened" ? {} : { value: constant(0) }) };
}

/** Set a mate's value; with keyframes, set (or add) the key at `t` instead. */
export function setMateValue(m: AssemblyMate, v: number, t: Flicks): void {
  const keys = m.value?.keyframes;
  if (!keys?.length) { m.value = { value: v }; return; }
  const k = keys.find((x) => Math.abs(x.t - t) < FLICKS_PER_SECOND / 1000);
  if (k) k.v = v;
  else { keys.push({ id: uid("k"), t, v, interp: "bezier" } as Keyframe<number>); keys.sort((x, y) => x.t - y.t); }
  m.value!.value = v;
}
/** Add a key at `t` (current value), or remove the key that's there. */
export function toggleMateKey(m: AssemblyMate, v: number, t: Flicks): void {
  m.value ??= { value: v };
  const keys = (m.value.keyframes ??= []);
  const i = keys.findIndex((x) => Math.abs(x.t - t) < FLICKS_PER_SECOND / 1000);
  if (i >= 0) { keys.splice(i, 1); if (!keys.length) { delete m.value.keyframes; m.value.value = v; } }
  else { keys.push({ id: uid("k"), t, v, interp: "bezier" } as Keyframe<number>); keys.sort((x, y) => x.t - y.t); }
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
  return { origin: [...hit] as Vec3, z: norm(f.normal), x: anyPerp(norm(f.normal)), label: "Face" };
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
