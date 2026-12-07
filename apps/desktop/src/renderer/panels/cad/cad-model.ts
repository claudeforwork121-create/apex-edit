/** Part Studio document helpers: ids, units, planes, new features, sketch edits. */
import type {
  CadFeature, CadPlane, CadPlaneRef, CadSketchFeature, CadUnits, PartDoc, SketchConstraint, SketchCurve, SketchPoint, Vec3,
} from "@apex/contract";
import { solveSketch, type SolveResult, type DimSpec, type NewConstraint } from "../../model/cad-solver";
export type { DimSpec, NewConstraint };

export const uid = (p = "f"): string => `${p}_${Math.random().toString(36).slice(2, 10)}`;

/* ---------------- units ---------------- */

export const MM_PER: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, '"': 25.4, inch: 25.4, ft: 304.8, "'": 304.8 };

/** Format a length (mm) in the part's display units. */
export function fmtLen(mm: number, units: CadUnits, digits?: number): string {
  if (units === "in") { const v = mm / 25.4; return `${trim(v, digits ?? 4)} in`; }
  return `${trim(mm, digits ?? 3)} mm`;
}
export const fmtAngle = (deg: number): string => `${trim(deg, 3)}°`;
function trim(v: number, d: number): string { const s = v.toFixed(d); return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s; }

/**
 * Parse a length typed by the user into mm. Accepts numbers in the part units, explicit units
 * ("12.7 mm", "0.5in", '1/4"', "3 cm"), fractions and + − × ÷ with parentheses ("2*6.35 + 1/8 in").
 */
export function parseLength(text: string, units: CadUnits): number | null {
  return parseExpr(text, units === "in" ? 25.4 : 1, MM_PER);
}
/** Parse an angle in degrees ("30", "30 deg", "0.5 rad", "45+15"). */
export function parseAngle(text: string): number | null {
  return parseExpr(text, 1, { deg: 1, "°": 1, rad: 180 / Math.PI });
}

function parseExpr(text: string, defaultScale: number, unitTable: Record<string, number>): number | null {
  // Numbers are in the default unit unless they carry their own ("2*6.35", "1 in + 5"); the whole
  // expression is evaluated in the default unit and converted at the end.
  const s = text.trim().toLowerCase().replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-");
  if (!s) return null;
  const frac = /^(\d+)\s+(\d+)\s*\/\s*(\d+)\s*([a-z"'°]+)?$|^(\d+)\s*\/\s*(\d+)\s*([a-z"'°]+)?$/.exec(s);
  if (frac) {
    const whole = frac[1] ? Number(frac[1]) : 0;
    const v = whole + (frac[1] ? Number(frac[2]) / Number(frac[3]) : Number(frac[5]) / Number(frac[6]));
    const u = frac[4] ?? frac[7];
    if (u) { const k = unitTable[u]; return k === undefined ? null : v * k; }
    return v * defaultScale;
  }
  let i = 0;
  const ws = () => { while (s[i] === " ") i++; };
  const unitNames = Object.keys(unitTable).sort((a, b) => b.length - a.length);
  const atom = (): number => {
    ws();
    if (s[i] === "(") { i++; const v = sum(); ws(); if (s[i] !== ")") throw new Error(")"); i++; return v; }
    if (s[i] === "-") { i++; return -atom(); }
    if (s[i] === "+") { i++; return atom(); }
    const m = /^\d*\.?\d+(e[-+]?\d+)?/.exec(s.slice(i)); if (!m) throw new Error("num");
    i += m[0].length; let v = Number(m[0]); ws();
    const u = unitNames.find((n) => s.startsWith(n, i) && !/[a-z]/.test(s[i + n.length] ?? ""));
    if (u) { i += u.length; v = (v * unitTable[u]!) / defaultScale; }
    return v;
  };
  const product = (): number => {
    let v = atom();
    for (;;) { ws(); const op = s[i]; if (op !== "*" && op !== "/") return v; i++; const r = atom(); v = op === "*" ? v * r : v / r; }
  };
  const sum = (): number => {
    let v = product();
    for (;;) { ws(); const op = s[i]; if (op !== "+" && op !== "-") return v; i++; const r = product(); v = op === "+" ? v + r : v - r; }
  };
  try {
    const v = sum(); ws();
    if (i !== s.length || !Number.isFinite(v)) return null;
    return v * defaultScale;
  } catch { return null; }
}

/* ---------------- planes ---------------- */

export function resolvePlane(ref: CadPlaneRef): CadPlane {
  if (ref.kind === "frame") return ref.plane;
  const base: Record<string, CadPlane> = {
    Top: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] },
    Front: { origin: [0, 0, 0], normal: [0, -1, 0], xDir: [1, 0, 0] },
    Right: { origin: [0, 0, 0], normal: [1, 0, 0], xDir: [0, 1, 0] },
  };
  const p = base[ref.name]!;
  return ref.offset ? { ...p, origin: [p.normal[0] * ref.offset, p.normal[1] * ref.offset, p.normal[2] * ref.offset] } : p;
}
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const yDir = (p: CadPlane): Vec3 => cross(p.normal, p.xDir);
export const planeToWorld = (p: CadPlane, x: number, y: number): Vec3 => {
  const yd = yDir(p);
  return [p.origin[0] + p.xDir[0] * x + yd[0] * y, p.origin[1] + p.xDir[1] * x + yd[1] * y, p.origin[2] + p.xDir[2] * x + yd[2] * y];
};
export const worldToPlane = (p: CadPlane, w: Vec3): [number, number] => {
  const d: Vec3 = [w[0] - p.origin[0], w[1] - p.origin[1], w[2] - p.origin[2]]; const yd = yDir(p);
  return [d[0] * p.xDir[0] + d[1] * p.xDir[1] + d[2] * p.xDir[2], d[0] * yd[0] + d[1] * yd[1] + d[2] * yd[2]];
};
export const planeLabel = (ref: CadPlaneRef): string => ref.kind === "std" ? (ref.offset ? `${ref.name} + ${ref.offset} mm` : ref.name) : (ref.label ?? "Face");

/* ---------------- documents ---------------- */

export function newPart(name: string, units: CadUnits = "mm"): PartDoc {
  return { id: uid("part"), name, units, features: [], color: "#9aa4ae" };
}

const TYPE_NAMES: Record<CadFeature["type"], string> = {
  sketch: "Sketch", extrude: "Extrude", revolve: "Revolve", fillet: "Fillet", chamfer: "Chamfer", shell: "Shell", hole: "Hole", pattern: "Pattern",
};
export const typeName = (t: CadFeature["type"]): string => TYPE_NAMES[t];
export function nextName(part: PartDoc, t: CadFeature["type"]): string {
  const base = TYPE_NAMES[t]; let n = 1;
  const names = new Set(part.features.map((f) => f.name));
  while (names.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

export function newSketch(part: PartDoc, plane: CadPlaneRef): CadSketchFeature {
  return { id: uid("sk"), name: nextName(part, "sketch"), type: "sketch", plane, points: [], curves: [], constraints: [] };
}

/** Sensible defaults for a new feature of each type, given the part's latest sketch. */
export function defaultFeature(part: PartDoc, t: Exclude<CadFeature["type"], "sketch">): CadFeature {
  const lastSketch = [...part.features].reverse().find((f) => f.type === "sketch") as CadSketchFeature | undefined;
  const hasBody = part.features.some((f) => (f.type === "extrude" || f.type === "revolve") && !f.suppressed);
  const inch = part.units === "in";
  const name = nextName(part, t);
  const id = uid(t.slice(0, 2));
  switch (t) {
    case "extrude": return { id, name, type: "extrude", sketch: lastSketch?.id ?? "", end: "blind", depth: inch ? 25.4 : 10, op: hasBody ? "add" : "new" };
    case "revolve": {
      const axis = lastSketch?.curves.find((c) => c.type === "line" && c.construction) ?? lastSketch?.curves.find((c) => c.type === "line");
      return { id, name, type: "revolve", sketch: lastSketch?.id ?? "", axis: axis?.id ?? "", angle: 360, op: hasBody ? "add" : "new" };
    }
    case "fillet": return { id, name, type: "fillet", edges: [], radius: inch ? 3.175 : 2 };
    case "chamfer": return { id, name, type: "chamfer", edges: [], distance: inch ? 1.5875 : 1 };
    case "shell": return { id, name, type: "shell", faces: [], thickness: inch ? 3.175 : 2 };
    case "hole": return { id, name, type: "hole", sketch: lastSketch?.id ?? "", style: "simple", diameter: inch ? 6.35 : 6, end: "throughAll", depth: inch ? 12.7 : 10, cbDiameter: inch ? 11.1125 : 11, cbDepth: inch ? 6.35 : 6, csDiameter: inch ? 12.7 : 12, csAngle: 90 };
    case "pattern": {
      const last = [...part.features].reverse().find((f) => f.type === "extrude" || f.type === "hole" || f.type === "revolve");
      return { id, name, type: "pattern", kind: "linear", features: last ? [last.id] : [], count: 3, direction: [1, 0, 0], spacing: inch ? 25.4 : 20, axis: { origin: [0, 0, 0], dir: [0, 0, 1] }, angle: 360 };
    }
  }
}

/* ---------------- sketch edits ---------------- */

export type SketchGeom = Pick<CadSketchFeature, "points" | "curves" | "constraints">;

/** Solve and write the solved positions back (keeps the input when the solve diverges badly). */
export function resolve(sk: SketchGeom, drag?: { id: string; x: number; y: number }): { geom: SketchGeom; result: SolveResult } {
  const result = solveSketch(sk, drag ? { drag, skipAnalysis: true } : {});
  return { geom: { points: result.points, curves: result.curves, constraints: sk.constraints }, result };
}

export const curvePoints = (c: SketchCurve): string[] => c.type === "line" ? [c.a, c.b] : c.type === "arc" ? [c.c, c.a, c.b] : [c.c];

/** Remove entities and anything that depends on them (constraints, curves on deleted points, orphan points). */
export function deleteEntities(sk: SketchGeom, ids: Set<string>): SketchGeom {
  const curves = sk.curves.filter((c) => !ids.has(c.id) && !curvePoints(c).some((p) => ids.has(p)));
  const usedPts = new Set(curves.flatMap(curvePoints));
  const deletedCurvePts = new Set(sk.curves.filter((c) => ids.has(c.id)).flatMap(curvePoints));
  const points = sk.points.filter((p) => !ids.has(p.id) && (usedPts.has(p.id) || !deletedCurvePts.has(p.id)));
  const alive = new Set([...points.map((p) => p.id), ...curves.map((c) => c.id)]);
  const refs = (c: SketchConstraint): string[] => Object.entries(c).filter(([k, v]) => typeof v === "string" && !["id", "type"].includes(k)).map(([, v]) => v as string);
  const constraints = sk.constraints.filter((c) => !ids.has(c.id) && refs(c).every((r) => alive.has(r)));
  return { points, curves, constraints };
}

export function addPoint(sk: SketchGeom, x: number, y: number, construction = false): { sk: SketchGeom; id: string } {
  const id = uid("p");
  const p: SketchPoint = { id, x, y, ...(construction ? { construction } : {}) };
  return { sk: { ...sk, points: [...sk.points, p] }, id };
}

/** The sketch origin as a fixed point (created on first use). */
export function originPoint(sk: SketchGeom, sketchId: string): { sk: SketchGeom; id: string } {
  const id = `${sketchId}:origin`;
  if (sk.points.some((p) => p.id === id)) return { sk, id };
  return { sk: { ...sk, points: [...sk.points, { id, x: 0, y: 0, construction: true }], constraints: [...sk.constraints, { id: uid("k"), type: "fixed", p: id }] }, id };
}

export function addConstraint(sk: SketchGeom, c: NewConstraint & { id?: string }): SketchGeom {
  return { ...sk, constraints: [...sk.constraints, { ...c, id: c.id ?? uid("k") } as SketchConstraint] };
}

/** Constraints that apply to a selection (Onshape's toolbar logic). */
export function applicableConstraints(sk: SketchGeom, sel: string[]): { type: string; label: string; key?: string; make: () => NewConstraint }[] {
  const P = sel.filter((id) => sk.points.some((p) => p.id === id));
  const C = sel.map((id) => sk.curves.find((c) => c.id === id)).filter((c): c is SketchCurve => !!c);
  const L = C.filter((c) => c.type === "line"); const R = C.filter((c) => c.type !== "line");
  const out: ReturnType<typeof applicableConstraints> = [];
  const only = (n: number) => sel.length === n;
  if (only(2) && P.length === 2) out.push({ type: "coincident", label: "Coincident", key: "I", make: () => ({ type: "coincident", a: P[0]!, b: P[1]! }) });
  if (only(2) && P.length === 1 && C.length === 1) {
    out.push({ type: "pointOnCurve", label: "Coincident (on curve)", key: "I", make: () => ({ type: "pointOnCurve", p: P[0]!, curve: C[0]!.id }) });
    if (L.length === 1) out.push({ type: "midpoint", label: "Midpoint", key: "M", make: () => ({ type: "midpoint", p: P[0]!, line: L[0]!.id }) });
  }
  if (L.length >= 1 && sel.length === L.length) {
    out.push({ type: "horizontal", label: "Horizontal", key: "H", make: () => ({ type: "horizontal", line: L[0]!.id }) });
    out.push({ type: "vertical", label: "Vertical", key: "V", make: () => ({ type: "vertical", line: L[0]!.id }) });
  }
  if (only(2) && L.length === 2) {
    out.push({ type: "parallel", label: "Parallel", key: "B", make: () => ({ type: "parallel", a: L[0]!.id, b: L[1]!.id }) });
    out.push({ type: "perpendicular", label: "Perpendicular", make: () => ({ type: "perpendicular", a: L[0]!.id, b: L[1]!.id }) });
    out.push({ type: "equal", label: "Equal", key: "E", make: () => ({ type: "equal", a: L[0]!.id, b: L[1]!.id }) });
  }
  if (only(2) && R.length === 2) {
    out.push({ type: "equal", label: "Equal", key: "E", make: () => ({ type: "equal", a: R[0]!.id, b: R[1]!.id }) });
    out.push({ type: "tangent", label: "Tangent", key: "T", make: () => ({ type: "tangent", a: R[0]!.id, b: R[1]!.id }) });
  }
  if (only(2) && L.length === 1 && R.length === 1) out.push({ type: "tangent", label: "Tangent", key: "T", make: () => ({ type: "tangent", a: L[0]!.id, b: R[0]!.id }) });
  if (P.length >= 1 && sel.length === P.length) out.push({ type: "fixed", label: "Fix", key: "F", make: () => ({ type: "fixed", p: P[0]! }) });
  return out;
}

/** Horizontal/vertical constraints applied to every selected line (the toolbar applies to all). */
export function applyToSelection(sk: SketchGeom, sel: string[], type: string): SketchGeom {
  const opts = applicableConstraints(sk, sel).filter((o) => o.type === type);
  if (!opts.length) return sk;
  if (type === "horizontal" || type === "vertical") {
    let out = sk;
    for (const id of sel) if (sk.curves.find((c) => c.id === id)?.type === "line") out = addConstraint(out, { type, line: id } as NewConstraint);
    return out;
  }
  if (type === "fixed") {
    let out = sk; for (const id of sel) out = addConstraint(out, { type: "fixed", p: id }); return out;
  }
  return addConstraint(sk, opts[0]!.make());
}

/** Which dimension a selection makes (Onshape's Dimension tool). */
export function dimensionFor(sk: SketchGeom, sel: string[]): DimSpec | null {
  const P = sel.filter((id) => sk.points.some((p) => p.id === id));
  const C = sel.map((id) => sk.curves.find((c) => c.id === id)).filter((c): c is SketchCurve => !!c);
  if (sel.length === 1 && C[0]?.type === "line") return { type: "distance", a: C[0].id };
  if (sel.length === 1 && C[0]?.type === "circle") return { type: "diameter", curve: C[0].id };
  if (sel.length === 1 && C[0]?.type === "arc") return { type: "radius", curve: C[0].id };
  if (sel.length === 2 && P.length === 2) return { type: "distance", a: P[0]!, b: P[1]! };
  if (sel.length === 2 && P.length === 1 && C[0]?.type === "line") return { type: "distance", a: P[0]!, b: C[0].id };
  if (sel.length === 2 && C.length === 2 && C.every((c) => c.type === "line")) return { type: "angle", a: C[0]!.id, b: C[1]!.id };
  return null;
}

export const isAngle = (c: SketchConstraint): boolean => c.type === "angle";
