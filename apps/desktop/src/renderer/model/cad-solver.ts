/**
 * 2D sketch constraint solver for the Part Studio (basic set, Onshape-like behaviour).
 *
 * Unknowns: every point's x/y (except fixed points) and every circle's radius.
 * Each constraint contributes residuals in millimetres (angles as scaled sines); a damped
 * Gauss-Newton (Levenberg-Marquardt) step with a numeric Jacobian drives them to zero while
 * moving the geometry as little as possible. Degrees of freedom come from the Jacobian's rank,
 * and per-entity "fully defined" status from its null space.
 */
import type { CadSketchFeature, SketchConstraint, SketchCurve, SketchPoint } from "@apex/contract";

export interface SolveResult {
  points: SketchPoint[];
  curves: SketchCurve[];
  ok: boolean;
  /** Remaining degrees of freedom (0 = fully defined). */
  dof: number;
  /** Point and curve ids still free to move (drawn blue). */
  free: Set<string>;
  /** Constraints that can't be satisfied together (drawn red). */
  conflicts: string[];
  iterations: number;
  residual: number;
}

export interface SolveOptions {
  /** Soft target for a dragged point (weak residuals; the constraints win). */
  drag?: { id: string; x: number; y: number };
  maxIterations?: number;
  /** Skip the null-space analysis (cheaper while dragging). */
  skipAnalysis?: boolean;
}

type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type NewConstraint = DistOmit<SketchConstraint, "id">;
export type DimSpec = DistOmit<Extract<SketchConstraint, { value: number }>, "id" | "value">;
type Sk = Pick<CadSketchFeature, "points" | "curves" | "constraints">;
const ANG = 100; // angle residual scale: sin(err) * 100 ≈ mm-sized

interface Model {
  vars: Float64Array;
  /** var index of each point's x (y = +1), or -1 for fixed points. */
  px: Map<string, number>;
  fixedPos: Map<string, [number, number]>;
  rIdx: Map<string, number>;
  curves: Map<string, SketchCurve>;
  /** Per-solve orientation choices (signs, tangent kind) taken from the start geometry. */
  sign: Map<string, number>;
}

function buildModel(sk: Sk): Model {
  const fixed = new Set(sk.constraints.filter((c) => c.type === "fixed").map((c) => (c as { p: string }).p));
  const vals: number[] = [];
  const px = new Map<string, number>(); const fixedPos = new Map<string, [number, number]>();
  for (const p of sk.points) {
    if (fixed.has(p.id)) { fixedPos.set(p.id, [p.x, p.y]); px.set(p.id, -1); continue; }
    px.set(p.id, vals.length); vals.push(p.x, p.y);
  }
  const rIdx = new Map<string, number>();
  for (const c of sk.curves) if (c.type === "circle") { rIdx.set(c.id, vals.length); vals.push(c.r); }
  return { vars: Float64Array.from(vals), px, fixedPos, rIdx, curves: new Map(sk.curves.map((c) => [c.id, c])), sign: new Map() };
}

type V = Float64Array;
const P = (m: Model, v: V, id: string): [number, number] => {
  const i = m.px.get(id);
  if (i === undefined) throw new Error(`missing point ${id}`);
  return i < 0 ? m.fixedPos.get(id)! : [v[i]!, v[i + 1]!];
};
const radius = (m: Model, v: V, c: SketchCurve): number => {
  if (c.type === "circle") return v[m.rIdx.get(c.id)!]!;
  if (c.type === "arc") { const cc = P(m, v, c.c), a = P(m, v, c.a); return Math.hypot(a[0] - cc[0], a[1] - cc[1]); }
  return NaN;
};
const centre = (m: Model, v: V, c: SketchCurve): [number, number] => P(m, v, c.type === "line" ? c.a : c.c);
const lineVec = (m: Model, v: V, c: SketchCurve): [number, number] => {
  if (c.type !== "line") return [NaN, NaN];
  const a = P(m, v, c.a), b = P(m, v, c.b); return [b[0] - a[0], b[1] - a[1]];
};
const len2 = (u: [number, number]) => Math.hypot(u[0], u[1]) || 1e-12;
const crossN = (u: [number, number], w: [number, number]) => (u[0] * w[1] - u[1] * w[0]) / (len2(u) * len2(w));
const dotN = (u: [number, number], w: [number, number]) => (u[0] * w[0] + u[1] * w[1]) / (len2(u) * len2(w));
const distToLine = (p: [number, number], a: [number, number], b: [number, number]) => ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / len2([b[0] - a[0], b[1] - a[1]]);

/** Residuals of one constraint (empty when it doesn't apply to the referenced geometry). */
function residuals(m: Model, v: V, c: SketchConstraint): number[] {
  const C = (id: string) => m.curves.get(id);
  switch (c.type) {
    case "coincident": { const a = P(m, v, c.a), b = P(m, v, c.b); return [a[0] - b[0], a[1] - b[1]]; }
    case "fixed": return [];
    case "pointOnCurve": {
      const cu = C(c.curve); if (!cu) return []; const p = P(m, v, c.p);
      if (cu.type === "line") return [distToLine(p, P(m, v, cu.a), P(m, v, cu.b))];
      const cc = centre(m, v, cu); return [Math.hypot(p[0] - cc[0], p[1] - cc[1]) - radius(m, v, cu)];
    }
    case "midpoint": {
      const l = C(c.line); if (!l || l.type !== "line") return []; const p = P(m, v, c.p), a = P(m, v, l.a), b = P(m, v, l.b);
      return [p[0] - (a[0] + b[0]) / 2, p[1] - (a[1] + b[1]) / 2];
    }
    case "horizontal": case "vertical": {
      const l = C(c.line); if (!l || l.type !== "line") return []; const a = P(m, v, l.a), b = P(m, v, l.b);
      return [c.type === "horizontal" ? a[1] - b[1] : a[0] - b[0]];
    }
    case "parallel": case "perpendicular": {
      const a = C(c.a), b = C(c.b); if (a?.type !== "line" || b?.type !== "line") return [];
      const u = lineVec(m, v, a), w = lineVec(m, v, b);
      return [ANG * (c.type === "parallel" ? crossN(u, w) : dotN(u, w))];
    }
    case "equal": {
      const a = C(c.a), b = C(c.b); if (!a || !b) return [];
      if (a.type === "line" && b.type === "line") return [len2(lineVec(m, v, a)) - len2(lineVec(m, v, b))];
      if (a.type !== "line" && b.type !== "line") return [radius(m, v, a) - radius(m, v, b)];
      return [];
    }
    case "tangent": {
      let a = C(c.a), b = C(c.b); if (!a || !b) return [];
      if (a.type !== "line" && b.type === "line") [a, b] = [b, a];
      if (a.type === "line" && b.type !== "line") {
        const cc = centre(m, v, b); const d = distToLine(cc, P(m, v, a.a), P(m, v, a.b));
        const s = m.sign.get(c.id) ?? (d >= 0 ? 1 : -1); m.sign.set(c.id, s);
        return [s * d - radius(m, v, b)];
      }
      if (a.type !== "line" && b.type !== "line") {
        const c1 = centre(m, v, a), c2 = centre(m, v, b); const d = Math.hypot(c1[0] - c2[0], c1[1] - c2[1]);
        const r1 = radius(m, v, a), r2 = radius(m, v, b);
        const kind = m.sign.get(c.id) ?? (Math.abs(d - (r1 + r2)) <= Math.abs(d - Math.abs(r1 - r2)) ? 1 : -1); m.sign.set(c.id, kind);
        return [kind > 0 ? d - (r1 + r2) : d - Math.abs(r1 - r2)];
      }
      return [];
    }
    case "distance": {
      const a = C(c.a);
      if (a?.type === "line" && !c.b) return [len2(lineVec(m, v, a)) - c.value];
      if (!c.b) return [];
      const b = C(c.b);
      if (!a && b?.type === "line") { // point to line
        const d = distToLine(P(m, v, c.a), P(m, v, b.a), P(m, v, b.b));
        const s = m.sign.get(c.id) ?? (d >= 0 ? 1 : -1); m.sign.set(c.id, s); return [s * d - c.value];
      }
      if (a || b) return [];
      const p = P(m, v, c.a), q = P(m, v, c.b); return [Math.hypot(q[0] - p[0], q[1] - p[1]) - c.value];
    }
    case "horizontalDistance": case "verticalDistance": {
      const p = P(m, v, c.a), q = P(m, v, c.b); const k = c.type === "horizontalDistance" ? 0 : 1;
      const d = q[k] - p[k]; const s = m.sign.get(c.id) ?? (d >= 0 ? 1 : -1); m.sign.set(c.id, s);
      return [s * d - c.value];
    }
    case "radius": case "diameter": {
      const cu = C(c.curve); if (!cu || cu.type === "line") return [];
      return [(c.type === "radius" ? 1 : 2) * radius(m, v, cu) - c.value];
    }
    case "angle": {
      const a = C(c.a), b = C(c.b); if (a?.type !== "line" || b?.type !== "line") return [];
      const u = lineVec(m, v, a), w = lineVec(m, v, b);
      const th = Math.atan2(u[0] * w[1] - u[1] * w[0], u[0] * w[0] + u[1] * w[1]);
      const s = m.sign.get(c.id) ?? (th >= 0 ? 1 : -1); m.sign.set(c.id, s);
      const target = s * (c.value * Math.PI) / 180;
      return [ANG * Math.sin(th - target)];
    }
  }
}

/** Implicit geometry rules: arc endpoints share the radius; circle radius stays positive. */
function implicit(m: Model, v: V): number[] {
  const out: number[] = [];
  for (const c of m.curves.values()) {
    if (c.type === "arc") { const cc = P(m, v, c.c), a = P(m, v, c.a), b = P(m, v, c.b); out.push(Math.hypot(a[0] - cc[0], a[1] - cc[1]) - Math.hypot(b[0] - cc[0], b[1] - cc[1])); }
  }
  return out;
}

function allResiduals(m: Model, v: V, cons: SketchConstraint[], drag?: SolveOptions["drag"]): { r: number[]; owner: (string | null)[] } {
  const r: number[] = []; const owner: (string | null)[] = [];
  for (const c of cons) { let rs: number[] = []; try { rs = residuals(m, v, c); } catch { rs = []; } for (const x of rs) { r.push(x); owner.push(c.id); } }
  for (const x of implicit(m, v)) { r.push(x); owner.push(null); }
  if (drag) {
    const i = m.px.get(drag.id);
    if (i !== undefined && i >= 0) { r.push(1e-3 * (v[i]! - drag.x), 1e-3 * (v[i + 1]! - drag.y)); owner.push("__drag", "__drag"); }
  }
  return { r, owner };
}

function jacobian(m: Model, v: V, cons: SketchConstraint[], drag: SolveOptions["drag"], r0: number[]): number[][] {
  const n = v.length; const J: number[][] = r0.map(() => new Array<number>(n).fill(0));
  for (let j = 0; j < n; j++) {
    const h = 1e-7 * Math.max(1, Math.abs(v[j]!));
    const old = v[j]!; v[j] = old + h;
    const r1 = allResiduals(m, v, cons, drag).r; v[j] = old;
    for (let i = 0; i < r0.length; i++) J[i]![j] = (r1[i]! - r0[i]!) / h;
  }
  return J;
}

/** Solve (JᵀJ + λ diag) δ = −Jᵀr by Cholesky-free Gaussian elimination with partial pivoting. */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length; const M = A.map((row, i) => [...row, b[i]!]);
  for (let k = 0; k < n; k++) {
    let p = k; for (let i = k + 1; i < n; i++) if (Math.abs(M[i]![k]!) > Math.abs(M[p]![k]!)) p = i;
    if (Math.abs(M[p]![k]!) < 1e-300) return null;
    [M[k], M[p]] = [M[p]!, M[k]!];
    for (let i = k + 1; i < n; i++) { const f = M[i]![k]! / M[k]![k]!; if (!f) continue; for (let j = k; j <= n; j++) M[i]![j]! -= f * M[k]![j]!; }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { let s = M[i]![n]!; for (let j = i + 1; j < n; j++) s -= M[i]![j]! * x[j]!; x[i] = s / M[i]![i]!; }
  return x;
}

const sq = (r: number[]) => r.reduce((s, x) => s + x * x, 0);

/** Null-space columns of J (RREF with tolerance). Returns indices of variables that can still move. */
function freeVariables(J: number[][], n: number): { rank: number; free: Set<number> } {
  const M = J.map((r) => [...r]); const rows = M.length; let rank = 0; const pivots: number[] = [];
  const scale = Math.max(1e-12, ...M.flat().map(Math.abs));
  const tol = 1e-8 * scale;
  for (let col = 0; col < n && rank < rows; col++) {
    let p = rank; for (let i = rank + 1; i < rows; i++) if (Math.abs(M[i]![col]!) > Math.abs(M[p]![col]!)) p = i;
    if (Math.abs(M[p]![col]!) <= tol) continue;
    [M[rank], M[p]] = [M[p]!, M[rank]!];
    const piv = M[rank]![col]!; for (let j = col; j < n; j++) M[rank]![j]! /= piv;
    for (let i = 0; i < rows; i++) if (i !== rank) { const f = M[i]![col]!; if (f) for (let j = col; j < n; j++) M[i]![j]! -= f * M[rank]![j]!; }
    pivots.push(col); rank++;
  }
  const isPivot = new Set(pivots); const free = new Set<number>();
  // Each non-pivot column spans a null vector: itself (1) and −(its entries) on pivot variables.
  for (let col = 0; col < n; col++) {
    if (isPivot.has(col)) continue;
    free.add(col);
    pivots.forEach((pc, row) => { if (Math.abs(M[row]![col]!) > 1e-7) free.add(pc); });
  }
  return { rank, free };
}

export function solveSketch(sk: Sk, opts: SolveOptions = {}): SolveResult {
  const m = buildModel(sk);
  const cons = sk.constraints;
  const v = m.vars; const n = v.length;
  let { r } = allResiduals(m, v, cons, opts.drag);
  let cost = sq(r); let lambda = 1e-3; let it = 0;
  const maxIt = opts.maxIterations ?? 100;
  // Move the dragged point straight to the target first so the solve starts close to what the user wants.
  if (opts.drag) { const i = m.px.get(opts.drag.id); if (i !== undefined && i >= 0) { v[i] = opts.drag.x; v[i + 1] = opts.drag.y; ({ r } = allResiduals(m, v, cons, opts.drag)); cost = sq(r); } }
  const iterate = (drag: SolveOptions["drag"]) => {
  ({ r } = allResiduals(m, v, cons, drag)); cost = sq(r); lambda = 1e-3;
  while (it < maxIt && cost > 1e-24 && n > 0) {
    it++;
    const J = jacobian(m, v, cons, drag, r);
    const JtJ: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0)); const g = new Array<number>(n).fill(0);
    for (let i = 0; i < r.length; i++) { const row = J[i]!; for (let a = 0; a < n; a++) { const ra = row[a]!; if (!ra) continue; g[a]! += ra * r[i]!; for (let b = 0; b < n; b++) JtJ[a]![b]! += ra * row[b]!; } }
    let improved = false;
    for (let tries = 0; tries < 12; tries++) {
      const A = JtJ.map((row, a) => row.map((x, b) => (a === b ? x + lambda : x)));
      const d = solveLinear(A, g.map((x) => -x));
      if (!d) { lambda *= 10; continue; }
      const trial = Float64Array.from(v, (x, i) => x + d[i]!);
      const rt = allResiduals(m, trial, cons, drag).r; const ct = sq(rt);
      if (ct < cost) { v.set(trial); r = rt; cost = ct; lambda = Math.max(1e-9, lambda / 10); improved = true; break; }
      lambda *= 10;
    }
    if (!improved) break;
  }
  };
  // With a drag: settle near the target first, then satisfy the constraints exactly from there.
  if (opts.drag) iterate(opts.drag);
  iterate(undefined);
  // Constraint-only residual (drag excluded) decides success.
  const pure = allResiduals(m, v, cons);
  const resid = Math.sqrt(sq(pure.r));
  const ok = pure.r.every((x) => Math.abs(x) < 1e-6);
  const conflicts = ok ? [] : [...new Set(pure.r.map((x, i) => (Math.abs(x) >= 1e-6 ? pure.owner[i] : null)).filter((x): x is string => !!x))];

  const points = sk.points.map((p) => { const i = m.px.get(p.id)!; return i < 0 ? p : { ...p, x: v[i]!, y: v[i + 1]! }; });
  const curves = sk.curves.map((c) => (c.type === "circle" ? { ...c, r: Math.abs(v[m.rIdx.get(c.id)!]!) } : c));

  let dof = n; const free = new Set<string>();
  if (!opts.skipAnalysis) {
    const J = pure.r.length ? jacobian(m, v, cons, undefined, pure.r) : [];
    const fv = freeVariables(J, n);
    dof = n - fv.rank;
    const varOwner: string[] = [];
    for (const [id, i] of m.px) if (i >= 0) { varOwner[i] = id; varOwner[i + 1] = id; }
    for (const [id, i] of m.rIdx) varOwner[i] = id;
    for (const i of fv.free) if (varOwner[i]) free.add(varOwner[i]!);
    // A curve is free if any of its points (or its radius) can move.
    for (const c of sk.curves) {
      const pts = c.type === "line" ? [c.a, c.b] : c.type === "arc" ? [c.c, c.a, c.b] : [c.c];
      if (pts.some((p) => free.has(p))) free.add(c.id);
    }
  }
  return { points, curves, ok, dof, free, conflicts, iterations: it, residual: resid };
}

/** Value a dimension constraint currently measures (for creating a dimension at the current size). */
export function measure(sk: Sk, c: DimSpec): number {
  const m = buildModel(sk);
  const probe = { ...c, id: "__probe", value: 0 } as SketchConstraint;
  m.sign.clear();
  if (probe.type === "angle") {
    const a = m.curves.get(probe.a), b = m.curves.get(probe.b);
    if (a?.type !== "line" || b?.type !== "line") return 0;
    const u = lineVec(m, m.vars, a), w = lineVec(m, m.vars, b);
    return Math.abs(Math.atan2(u[0] * w[1] - u[1] * w[0], u[0] * w[0] + u[1] * w[1])) * 180 / Math.PI;
  }
  const r = residuals(m, m.vars, probe);
  return Math.abs(r[0] ?? 0);
}
